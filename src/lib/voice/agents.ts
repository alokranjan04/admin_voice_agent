/**
 * Voice agent definitions (replaces Vapi assistants).
 *
 * An agent is stored in Firestore `voice_agents/{id}`. Its id plays the role the Vapi
 * assistantId used to play, so existing links (/business/{slug}/{id}), `config.vapi.assistantId`
 * and `temporary_assistants/{id}` keep working.
 */
import { randomUUID } from 'crypto';
import { adminDb } from '@/lib/firebase-admin';
import { CALENDAR_TOOLS, VoiceToolName } from './tools';
import { LANGUAGE_NAMES, normalizeLanguage, toGeminiVoice } from './voices';

export { GEMINI_VOICES, LANGUAGE_NAMES, isFemaleVoice, normalizeLanguage, toGeminiVoice } from './voices';

export type VoiceAgentKind = 'business' | 'lead' | 'demo';

export interface VoiceAgentSpec {
    id: string;
    kind: VoiceAgentKind;
    name: string;
    /** Static instructions; may contain {{leadName}} {{leadEmail}} {{leadPhone}} placeholders. */
    systemPrompt: string;
    /** What the agent says first. May contain the same placeholders. */
    firstMessage: string;
    /** Gemini prebuilt voice name, e.g. Aoede. */
    voiceName: string;
    /** ISO 639-1 code: en, hi, fr ... */
    language: string;
    tools: VoiceToolName[];
    /** orgId, agentId, leadName, leadEmail, leadPhone, leadCompany ... */
    metadata: Record<string, string>;
    createdAt?: string;
    updatedAt?: string;
}

const COLLECTION = 'voice_agents';

// ---------------------------------------------------------------- Firestore

function db() {
    if (!adminDb) throw new Error('Firestore Admin is not initialised (check FIREBASE_* env vars)');
    return adminDb;
}

export function newAgentId(): string {
    return randomUUID();
}

export async function saveAgent(spec: Omit<VoiceAgentSpec, 'id'> & { id?: string }): Promise<VoiceAgentSpec> {
    const id = spec.id || newAgentId();
    const now = new Date().toISOString();
    const full: VoiceAgentSpec = { ...spec, id, updatedAt: now, createdAt: spec.createdAt || now } as VoiceAgentSpec;
    await db().collection(COLLECTION).doc(id).set(stripUndefined(full), { merge: true });
    return full;
}

export async function getAgent(id: string): Promise<VoiceAgentSpec | null> {
    if (!id) return null;
    const snap = await db().collection(COLLECTION).doc(id).get();
    return snap.exists ? ({ id, ...(snap.data() as any) } as VoiceAgentSpec) : null;
}

export async function deleteAgent(id: string): Promise<void> {
    if (!id) return;
    await db().collection(COLLECTION).doc(id).delete();
}

/** Inbound phone calls are answered by the agent stored here (set by the lead/demo flows). */
export async function setInboundAgent(agentId: string): Promise<void> {
    await db().collection('voice_settings').doc('inbound').set({ agentId, updatedAt: new Date().toISOString() });
}

export async function getInboundAgentId(): Promise<string> {
    const snap = await db().collection('voice_settings').doc('inbound').get();
    return (snap.exists && (snap.data() as any)?.agentId) || process.env.DEFAULT_INBOUND_ASSISTANT_ID || 'demo-voice-ai-assistant';
}

function stripUndefined<T>(obj: T): T {
    return JSON.parse(JSON.stringify(obj));
}

// ---------------------------------------------------------------- business agents

function fill(text: string, values: Record<string, string>): string {
    let out = text || '';
    for (const [pattern, value] of Object.entries(values)) {
        out = out.replace(new RegExp(pattern, 'gi'), value);
    }
    return out;
}

/**
 * Build an agent from an admin AgentConfiguration / BusinessConfig (`config.vapi` holds the
 * voice settings; the field name is kept so existing Firestore documents still load).
 */
export function buildBusinessAgent(config: any, id?: string): Omit<VoiceAgentSpec, 'id'> & { id?: string } {
    const v = config?.vapi || {};
    const companyName = config?.metadata?.businessName || 'the company';
    const roleDesc = config?.metadata?.primaryUseCase || 'Voice AI Support Assistant';
    const userName = v.transcriber?.userName || v.userName || '';
    const replacements = {
        '{{COMPANY_NAME}}': companyName,
        '{{Company name}}': companyName,
        '{{ROLE_DESCRIPTION}}': roleDesc,
        '{{DEPARTMENT_NAME}}': 'Customer Support',
    };

    let systemPrompt = fill(v.systemPrompt || defaultBusinessPrompt(config), replacements);
    if (v.knowledgeBase && !/knowledge base/i.test(systemPrompt)) {
        systemPrompt += `\n\n# KNOWLEDGE BASE / FAQs\n${fill(v.knowledgeBase, replacements)}`;
    }

    const firstMessage = fill(
        v.firstMessage || (userName
            ? `Hello {{leadName}}! Thank you for calling ${companyName}. How can I help you today?`
            : `Hello, thank you for calling ${companyName}! How can I help you today?`),
        {
            ...replacements,
            '{{USER_NAME}}': '{{leadName}}',
            '{{User Name}}': '{{leadName}}',
            '{{Name}}': '{{leadName}}',
        },
    );

    const calendarOn = config?.integrations?.googleCalendar === true
        || config?.integrations?.googleCalendar?.isConnected === true;

    return {
        id: id || v.assistantId || undefined,
        kind: 'business',
        name: String(companyName),
        systemPrompt,
        firstMessage,
        voiceName: toGeminiVoice(v.voiceId),
        language: normalizeLanguage(v.transcriber?.language),
        tools: calendarOn ? [...CALENDAR_TOOLS, 'end_call'] : ['getCurrentDateTime', 'end_call'],
        metadata: {
            leadName: v.transcriber?.userName || v.userName || '',
            leadEmail: v.transcriber?.userEmail || v.userEmail || '',
            leadPhone: v.transcriber?.userPhone || v.userPhone || '',
            leadCompany: String(companyName),
            orgId: config?.metadata?.orgId || '',
            agentId: config?.metadata?.agentId || '',
        },
    };
}

function defaultBusinessPrompt(config: any): string {
    const companyName = config?.metadata?.businessName || 'the company';
    const services = (config?.services || [])
        .map((s: any) => `- ${s.name}${s.description ? `: ${s.description}` : ''}`).join('\n') || 'None listed';
    return `You are the AI voice assistant for ${companyName}.
Help callers with questions about the business and book appointments when they ask.

Business context:
Description: ${config?.metadata?.description || ''}
Industry: ${config?.metadata?.industry || ''}
Services:
${services}

Tone: ${config?.conversation?.tone || 'friendly and professional'}.
Allowed topics: ${config?.safety?.allowedTopics || 'the business and its services'}.
Do not discuss: ${config?.safety?.disallowedTopics || 'unrelated topics'}.`;
}
