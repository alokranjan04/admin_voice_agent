/**
 * Voice sessions: one per browser conversation or phone call.
 *
 * The Next.js app decides WHAT the agent is (prompt, voice, tools) and stores a short-lived
 * session in Firestore `voice_sessions/{id}`. The voice gateway only receives the session id
 * (in the browser WebSocket URL or the Twilio stream parameters) and fetches the resolved
 * Gemini Live setup from /api/voice/gateway/session. Prompts and keys never reach the browser.
 */
import { randomBytes } from 'crypto';
import { adminDb, getAgentConfig } from '@/lib/firebase-admin';
import {
    VoiceAgentSpec, buildBusinessAgent, getAgent, saveAgent, isFemaleVoice, LANGUAGE_NAMES, normalizeLanguage,
} from './agents';
import { buildDemoAgent, DEMO_AGENT_ID } from './demoAgent';
import { buildLeadAgent } from './leadAgent';
import { CALL_ENDING_TOOLS, toolDeclarations } from './tools';

export type VoiceChannel = 'web' | 'phone-in' | 'phone-out';

export interface SessionContext {
    channel: VoiceChannel;
    userName?: string;
    userEmail?: string;
    userPhone?: string;
    orgId?: string;
    agentId?: string;
    /** Text-only chat: the browser keeps the mic muted. */
    textOnly?: boolean;
}

export interface VoiceSession {
    id: string;
    agent: VoiceAgentSpec;
    context: SessionContext;
    createdAt: string;
    expiresAt: string;
}

const COLLECTION = 'voice_sessions';
const SESSION_TTL_MS = 15 * 60 * 1000; // time allowed between creating a session and connecting

function db() {
    if (!adminDb) throw new Error('Firestore Admin is not initialised (check FIREBASE_* env vars)');
    return adminDb;
}

export function gatewayUrl(): string {
    return (process.env.VOICE_GATEWAY_URL || process.env.NEXT_PUBLIC_VOICE_GATEWAY_URL || '').replace(/\/$/, '');
}

// ---------------------------------------------------------------- agent resolution

export interface AgentRef {
    assistantId?: string;
    orgId?: string;
    agentId?: string;
    /** Inline AgentConfiguration/BusinessConfig sent by the browser (unsaved agents). */
    config?: any;
}

/**
 * Find the agent for a session. Order: stored voice agent → built-in demo agent → lead agent
 * rebuilt from temporary_assistants (agents created before the Vapi removal) → tenant agent
 * config → inline config.
 */
export async function resolveAgent(ref: AgentRef): Promise<VoiceAgentSpec | null> {
    const id = String(ref.assistantId || '').trim();
    if (id) {
        const stored = await getAgent(id);
        if (stored) return stored;

        if (id === DEMO_AGENT_ID) return saveAgent(buildDemoAgent());

        const lead = await db().collection('temporary_assistants').doc(id).get();
        if (lead.exists) {
            const d = lead.data() as any;
            return saveAgent(buildLeadAgent({
                name: d.leadName || '', company: d.company || '', email: d.leadEmail || '',
                phone: d.leadPhone || '', industry: d.industry || '', companyDetails: d.companyDetails || '',
                researchSummary: d.researchSummary || '', industryFAQs: d.industryFAQs || '',
                strategicQuestionnaire: d.questionnaire || '', language: d.language || 'English',
            }, id));
        }
    }

    if (ref.orgId && ref.agentId) {
        const cfg = await getAgentConfig(ref.orgId, ref.agentId);
        if (cfg) {
            // Built fresh from the tenant config each time, so admin edits apply immediately.
            const spec = buildBusinessAgent({
                ...cfg, metadata: { ...(cfg.metadata || {}), orgId: ref.orgId, agentId: ref.agentId },
            });
            return { ...spec, id: id || `${ref.orgId}_${ref.agentId}` } as VoiceAgentSpec;
        }
    }

    if (ref.config) {
        const spec = buildBusinessAgent(ref.config);
        return { ...spec, id: spec.id || 'inline' } as VoiceAgentSpec;
    }
    return null;
}

// ---------------------------------------------------------------- sessions

export async function createSession(agent: VoiceAgentSpec, context: SessionContext): Promise<VoiceSession> {
    const id = randomBytes(24).toString('base64url');
    const now = Date.now();
    const session: VoiceSession = {
        id,
        agent,
        context: JSON.parse(JSON.stringify(context)),
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + SESSION_TTL_MS).toISOString(),
    };
    await db().collection(COLLECTION).doc(id).set(JSON.parse(JSON.stringify(session)));
    return session;
}

export async function getSession(id: string): Promise<VoiceSession | null> {
    if (!id || !/^[A-Za-z0-9_-]{20,64}$/.test(id)) return null;
    const snap = await db().collection(COLLECTION).doc(id).get();
    if (!snap.exists) return null;
    const s = snap.data() as VoiceSession;
    if (new Date(s.expiresAt).getTime() < Date.now()) return null;
    return s;
}

export async function deleteSession(id: string): Promise<void> {
    if (id) await db().collection(COLLECTION).doc(id).delete().catch(() => undefined);
}

// ---------------------------------------------------------------- gateway payload

function known(v?: string): string {
    const s = String(v || '').trim();
    return s && !['unknown', 'undefined', 'null', 'n/a'].includes(s.toLowerCase()) ? s : '';
}

/** Caller details: what the browser/phone gave us, else what the agent was created with. */
export function callerDetails(session: VoiceSession) {
    const m = session.agent.metadata || {};
    const c = session.context;
    return {
        name: known(c.userName) || known(m.leadName),
        email: known(c.userEmail) || known(m.leadEmail),
        phone: known(c.userPhone) || known(m.leadPhone),
    };
}

function fillPlaceholders(text: string, d: { name: string; email: string; phone: string }): string {
    return (text || '')
        .replace(/{{\s*leadName\s*}}/gi, d.name || 'Unknown')
        .replace(/{{\s*leadEmail\s*}}/gi, d.email || 'Unknown')
        .replace(/{{\s*leadPhone\s*}}/gi, d.phone || 'Unknown');
}

function languageRule(lang: string, female: boolean): string {
    const code = normalizeLanguage(lang);
    if (code === 'en') {
        return 'Speak English. If the caller switches language, you may follow them, but never switch on your own.';
    }
    const name = LANGUAGE_NAMES[code];
    const gender = code === 'hi' && female
        ? ' You are a woman: use feminine Hindi grammar ("kar sakti hoon", "bataungi").' : '';
    return `Speak ${name}${code === 'hi' ? ' (natural conversational Hindi; Hinglish is fine)' : ''}. Understand the caller in ${name} or English and always answer what they actually asked.${gender}`;
}

/** Everything the gateway needs to open the Gemini Live session for this conversation. */
export function gatewaySetup(session: VoiceSession) {
    const agent = session.agent;
    const d = callerDetails(session);
    const tz = process.env.TIMEZONE || 'Asia/Kolkata';
    const now = new Date().toLocaleString('en-US', {
        weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: tz,
    });
    const phone = session.context.channel !== 'web';
    const hasCalendar = agent.tools.includes('createEvent');
    const firstMessage = fillPlaceholders(agent.firstMessage, d).trim();

    const header = [
        '# LIVE CONVERSATION RULES (read first)',
        `- You are speaking with a person in real time ${phone ? 'over a phone call' : 'through a website voice widget'}. Keep every turn short and natural: one or two sentences, then stop and listen.`,
        '- Ask one question per turn. Never invent names, numbers, dates, emails or prices: if you did not hear something clearly, ask again.',
        `- Today is ${now} (${tz}). Use it to resolve "today", "tomorrow", "next Monday".`,
        `- ${languageRule(agent.language, isFemaleVoice(agent.voiceName))}`,
        '',
        '# CALLER (pre-verified before the conversation)',
        `- Name: ${d.name || 'Unknown'}`,
        `- Email: ${d.email || 'Unknown'}`,
        `- Phone: ${d.phone || 'Unknown'}`,
        '- Never ask again for a field that is not "Unknown"; use these exact values in tool calls. Only ask for a field that is "Unknown".',
        '- When the caller tells you an email address, spell it back character by character and get a yes before using it.',
    ];
    if (hasCalendar) {
        header.push(
            '',
            '# CALENDAR TOOLS',
            '- Never book without first calling checkAvailability or findAvailableSlots, and trust their results: if a slot is available, say so.',
            '- After createEvent succeeds, confirm the booking in one sentence. Do not read out links or ids.',
            '- If a tool returns needsReauth, tell the caller the calendar connection has expired and the business will follow up.',
        );
    }
    if (agent.tools.includes('end_call')) {
        header.push('', '# ENDING', '- When the conversation is finished, say a short goodbye and then call end_call.');
    }
    header.push(
        '',
        '# OPENING',
        firstMessage
            ? `When you receive the message [CALL_STARTED], begin by saying exactly: "${firstMessage}"`
            : 'When you receive the message [CALL_STARTED], greet the caller briefly and ask how you can help.',
        '',
        '# AGENT INSTRUCTIONS',
    );

    return {
        sessionId: session.id,
        agentId: agent.id,
        agentName: agent.name,
        channel: session.context.channel,
        textOnly: !!session.context.textOnly,
        model: process.env.GEMINI_LIVE_MODEL || 'models/gemini-3.1-flash-live-preview',
        voiceName: agent.voiceName || 'Aoede',
        systemInstruction: header.join('\n') + '\n' + fillPlaceholders(agent.systemPrompt, d),
        tools: toolDeclarations(agent.tools),
        callEndingTools: CALL_ENDING_TOOLS.filter(t => agent.tools.includes(t)),
    };
}
