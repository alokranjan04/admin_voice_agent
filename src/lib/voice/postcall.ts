/**
 * After a conversation ends the gateway POSTs the transcript here (via
 * /api/voice/gateway/call-ended). Replaces Vapi's end-of-call-report webhook and the
 * browser-side summary/email/save that the old Vapi web client did.
 */
import nodemailer from 'nodemailer';
import { adminDb } from '@/lib/firebase-admin';
import { VoiceSession, callerDetails } from './sessions';

export interface CallEndedReport {
    transcript: { role: 'user' | 'model'; text: string }[];
    durationSec?: number;
    callerId?: string;
    recordingUri?: string;
    /** Arguments of successful tool calls, e.g. createEvent {name,email,phone}. */
    toolCalls?: { name: string; args: any; success: boolean }[];
}

function geminiKey(): string {
    return (process.env.GEMINI_API_KEY || process.env.NEXT_PUBLIC_GEMINI_API_KEY || '').trim().replace(/^["']|["']$/g, '');
}

async function summarize(transcriptText: string): Promise<string> {
    const key = geminiKey();
    if (!key) return 'Summary unavailable (GEMINI_API_KEY not set).';
    const prompt = `Summarize this conversation concisely (max 200 words). Focus on the customer's intent and any booking details.\n\nTranscript:\n${transcriptText}`;
    for (const model of [process.env.GEMINI_SUMMARY_MODEL || 'gemini-flash-latest', 'gemini-flash-lite-latest']) {
        try {
            const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
                body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
            });
            if (res.ok) {
                const data = await res.json();
                const text = data.candidates?.[0]?.content?.parts?.map((p: any) => p.text).join('') || '';
                if (text) return text.trim();
            } else {
                console.warn(`[PostCall] Summary with ${model} failed: ${res.status}`);
            }
        } catch (e: any) {
            console.warn(`[PostCall] Summary with ${model} failed:`, e.message);
        }
    }
    return 'Summary unavailable.';
}

function escapeHtml(s: string): string {
    return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

async function sendSummaryEmail(opts: {
    to: string; companyName: string; customerName: string; summary: string; transcript: string;
}): Promise<{ status: string; error?: string }> {
    const user = process.env.GMAIL_USER;
    const pass = process.env.GMAIL_APP_PASSWORD;
    if (!user || !pass) return { status: 'skipped', error: 'GMAIL_USER / GMAIL_APP_PASSWORD not set' };
    const owner = process.env.NEXT_PUBLIC_NOTIFICATION_EMAIL || user;
    const to = opts.to || owner;
    try {
        const transporter = nodemailer.createTransport({ service: 'gmail', auth: { user, pass } });
        await transporter.sendMail({
            from: `"${opts.companyName} AI Voice Agent" <${user}>`,
            to,
            bcc: to === owner ? undefined : owner,
            subject: `Your AI Call Summary — ${opts.companyName} Voice Agent`,
            html: `
<div style="font-family: Arial, sans-serif; max-width: 620px; margin: 0 auto; padding: 32px 20px; color: #1a1a1a;">
  <h1 style="color: #4f46e5; font-size: 24px; margin-bottom: 4px;">Your Call Summary</h1>
  <p style="color: #6b7280; margin-top: 0;">Hi ${escapeHtml(opts.customerName)}, here's a recap of your conversation with the ${escapeHtml(opts.companyName)} AI Voice Agent.</p>
  <div style="background: #f8fafc; border-left: 4px solid #4f46e5; padding: 18px; margin: 24px 0;">
    <h2 style="margin: 0 0 10px; font-size: 16px;">AI Summary</h2>
    <p style="white-space: pre-wrap; line-height: 1.6; margin: 0;">${escapeHtml(opts.summary)}</p>
  </div>
  <h2 style="font-size: 16px;">Full Transcript</h2>
  <pre style="white-space: pre-wrap; background: #111827; color: #e5e7eb; padding: 18px; border-radius: 8px; font-size: 13px; line-height: 1.7;">${escapeHtml(opts.transcript)}</pre>
</div>`,
        });
        return { status: 'sent' };
    } catch (e: any) {
        console.error('[PostCall] Email failed:', e.message);
        return { status: 'failed', error: e.message };
    }
}

export async function handleCallEnded(session: VoiceSession, report: CallEndedReport) {
    const lines = (report.transcript || []).filter(t => t.text?.trim());
    if (!lines.length) {
        console.log(`[PostCall] Session ${session.id}: empty transcript, nothing to save.`);
        return { saved: false };
    }
    const transcript = lines.map(t => `${t.role === 'model' ? 'AI' : 'USER'}: ${t.text.trim()}`).join('\n');

    // Details the caller confirmed during the call win over pre-call details.
    const details = callerDetails(session);
    for (const call of report.toolCalls || []) {
        if (!call.success || !['createEvent', 'cancelEvent'].includes(call.name)) continue;
        const a = call.args || {};
        details.name = a.name || a.customerName || details.name;
        details.email = a.email || a.customerEmail || details.email;
        details.phone = a.phone || a.customerPhone || details.phone;
    }
    if (!details.phone && report.callerId && /^\+?\d{6,}$/.test(report.callerId)) details.phone = report.callerId;

    const summary = await summarize(transcript);
    const companyName = session.agent.metadata?.leadCompany || session.agent.name || 'Voice AI';
    const email = await sendSummaryEmail({
        to: details.email, companyName, customerName: details.name || 'there', summary, transcript,
    });

    const orgId = session.context.orgId || session.agent.metadata?.orgId;
    const agentId = session.context.agentId || session.agent.metadata?.agentId;
    const record = {
        summary,
        transcript,
        metadata: {
            userName: details.name || null, userEmail: details.email || null, userPhone: details.phone || null,
            name: details.name || null, email: details.email || null, phone: details.phone || null,
            voiceAgentId: session.agent.id, sessionId: session.id,
        },
        channel: session.context.channel,
        type: session.context.channel === 'web' ? 'web_call' : (session.context.channel === 'phone-out' ? 'outbound_lead' : 'inbound_call'),
        durationSec: report.durationSec ?? null,
        recordingUri: report.recordingUri || null,
        emailStatus: email.status,
        emailError: email.error || null,
        createdAt: new Date().toISOString(),
    };

    if (adminDb) {
        const col = orgId && agentId
            ? adminDb.collection('organizations').doc(orgId).collection('agents').doc(agentId).collection('summaries')
            : adminDb.collection('summaries');
        await col.add(record);

        if (session.agent.kind === 'lead') {
            await adminDb.collection('temporary_assistants').doc(session.agent.id).set({
                summary, transcript, status: 'completed', lastUpdatedAt: new Date().toISOString(),
            }, { merge: true }).catch(() => undefined);
        }
    }
    console.log(`[PostCall] Session ${session.id}: saved (${lines.length} lines), email ${email.status}.`);
    return { saved: true, emailStatus: email.status };
}
