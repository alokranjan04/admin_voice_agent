import { NextResponse } from 'next/server';
import { verifyGateway } from '@/lib/voice/gatewayAuth';
import { getInboundAgentId } from '@/lib/voice/agents';
import { createSession, gatewaySetup, getSession, resolveAgent } from '@/lib/voice/sessions';

export const dynamic = 'force-dynamic';

/**
 * Called by the voice gateway when a conversation starts.
 *   ?id=<sessionId>                      browser session / outbound call
 *   ?inbound=1&from=<caller number>      inbound phone call: start a session for the inbound agent
 * Returns the Gemini Live setup (model, voice, instructions, tool declarations).
 */
export async function GET(req: Request) {
    const denied = verifyGateway(req);
    if (denied) return denied;
    try {
        const url = new URL(req.url);
        const id = url.searchParams.get('id') || '';
        if (id) {
            const session = await getSession(id);
            if (!session) return NextResponse.json({ error: 'Session not found or expired' }, { status: 404 });
            return NextResponse.json(gatewaySetup(session));
        }
        if (url.searchParams.get('inbound')) {
            const from = (url.searchParams.get('from') || '').slice(0, 32);
            const agent = await resolveAgent({ assistantId: await getInboundAgentId() });
            if (!agent) return NextResponse.json({ error: 'No inbound agent configured' }, { status: 404 });
            const session = await createSession(agent, {
                channel: 'phone-in',
                userPhone: /^\+?\d{6,}$/.test(from) ? from : '',
            });
            return NextResponse.json(gatewaySetup(session));
        }
        return NextResponse.json({ error: 'Missing id' }, { status: 400 });
    } catch (e: any) {
        console.error('[Gateway Session] Failed:', e);
        return NextResponse.json({ error: e.message }, { status: 500 });
    }
}
