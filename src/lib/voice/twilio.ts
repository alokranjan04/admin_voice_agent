/**
 * Outbound phone calls via the Twilio REST API (replaces Vapi /call).
 * Twilio dials the number and, when answered, opens a bidirectional media stream to the
 * voice gateway's /stream endpoint, passing the session id as a <Parameter>.
 */
import { gatewayUrl } from './sessions';

function xmlAttr(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function toE164(raw: string): string {
    let n = String(raw || '').replace(/[\s()-]/g, '');
    if (!n.startsWith('+')) n = n.length === 10 ? `+91${n}` : `+${n}`;
    return n;
}

export function streamTwiml(sessionId: string): string {
    const ws = gatewayUrl().replace(/^http/, 'ws') + '/stream';
    return '<?xml version="1.0" encoding="UTF-8"?><Response><Connect>'
        + `<Stream url="${xmlAttr(ws)}"><Parameter name="session_id" value="${xmlAttr(sessionId)}"/></Stream>`
        + '</Connect></Response>';
}

export async function placeOutboundCall(to: string, sessionId: string): Promise<{ sid: string }> {
    const sid = process.env.TWILIO_ACCOUNT_SID || process.env.VITE_TWILIO_ACCOUNT_SID;
    const token = process.env.TWILIO_AUTH_TOKEN || process.env.VITE_TWILIO_AUTH_TOKEN;
    const from = (process.env.TWILIO_PHONE_NUMBER || process.env.VITE_TWILIO_PHONE_NUMBER || '').replace(/\s/g, '');
    const missing = [!sid && 'TWILIO_ACCOUNT_SID', !token && 'TWILIO_AUTH_TOKEN', !from && 'TWILIO_PHONE_NUMBER',
        !gatewayUrl() && 'VOICE_GATEWAY_URL'].filter(Boolean);
    if (missing.length) throw new Error(`Outbound calling is not configured: missing ${missing.join(', ')}`);

    const body = new URLSearchParams({ To: toE164(to), From: toE164(from), Twiml: streamTwiml(sessionId) });
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Calls.json`, {
        method: 'POST',
        headers: {
            Authorization: 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64'),
            'Content-Type': 'application/x-www-form-urlencoded',
        },
        body,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Twilio rejected the call: ${data.message || res.status}`);
    return { sid: data.sid };
}
