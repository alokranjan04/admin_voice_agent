import { NextResponse } from 'next/server';
import { createRateLimiter } from '@/lib/rate-limit';
import { createSession, gatewayUrl, resolveAgent } from '@/lib/voice/sessions';
import { CORS_HEADERS } from '@/lib/voice/gatewayAuth';

export const dynamic = 'force-dynamic';

// Public (website widgets, embeds): limit sessions per IP.
const limiter = createRateLimiter({ windowMs: 10 * 60 * 1000, maxRequests: 30 });

export async function OPTIONS() {
    return NextResponse.json({}, { headers: CORS_HEADERS });
}

/**
 * Start a browser voice/chat session.
 * Body: { assistantId?, orgId?, agentId?, config?, metadata?: {userName,userEmail,userPhone}, textOnly? }
 * Returns: { sessionId, wsUrl } — the browser opens wsUrl (voice gateway /web).
 */
export async function POST(req: Request) {
    const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || req.headers.get('x-real-ip') || 'unknown';
    if (limiter.check(ip)) {
        return NextResponse.json({ error: 'Too many sessions. Please wait a few minutes.' }, { status: 429, headers: CORS_HEADERS });
    }
    try {
        const body = await req.json().catch(() => ({}));
        const gw = gatewayUrl();
        if (!gw) {
            return NextResponse.json({ error: 'Voice gateway is not configured (VOICE_GATEWAY_URL).' }, { status: 500, headers: CORS_HEADERS });
        }
        const agent = await resolveAgent({
            assistantId: body.assistantId, orgId: body.orgId, agentId: body.agentId, config: body.config,
        });
        if (!agent) {
            return NextResponse.json({ error: 'Agent not found.' }, { status: 404, headers: CORS_HEADERS });
        }
        const m = body.metadata || {};
        const session = await createSession(agent, {
            channel: 'web',
            userName: m.userName || m.name || '',
            userEmail: m.userEmail || m.email || '',
            userPhone: m.userPhone || m.phone || '',
            orgId: body.orgId || agent.metadata?.orgId || '',
            agentId: body.agentId || agent.metadata?.agentId || '',
            textOnly: !!body.textOnly,
        });
        return NextResponse.json({
            sessionId: session.id,
            wsUrl: `${gw.replace(/^http/, 'ws')}/web?session=${session.id}`,
            agentName: agent.name,
        }, { headers: CORS_HEADERS });
    } catch (e: any) {
        console.error('[Voice Session] Failed:', e);
        return NextResponse.json({ error: e.message || 'Failed to start session' }, { status: 500, headers: CORS_HEADERS });
    }
}
