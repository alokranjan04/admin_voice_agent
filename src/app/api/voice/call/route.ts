import { NextResponse } from 'next/server';
import { createRateLimiter } from '@/lib/rate-limit';
import { getAdminAuth } from '@/lib/firebase-admin';
import { createSession, resolveAgent } from '@/lib/voice/sessions';
import { placeOutboundCall } from '@/lib/voice/twilio';
import { CORS_HEADERS } from '@/lib/voice/gatewayAuth';

export const dynamic = 'force-dynamic';

// Anonymous "Call me" requests from public widgets are billable: keep them rare per IP.
const publicLimiter = createRateLimiter({ windowMs: 10 * 60 * 1000, maxRequests: 3 });

export async function OPTIONS() {
    return NextResponse.json({}, { headers: CORS_HEADERS });
}

async function isSignedIn(req: Request): Promise<boolean> {
    const h = req.headers.get('authorization') || '';
    if (!h.startsWith('Bearer ')) return false;
    try {
        await getAdminAuth().verifyIdToken(h.slice(7));
        return true;
    } catch {
        return false;
    }
}

/**
 * Have the agent phone someone (replaces /api/vapi/call).
 * Body: { phoneNumber, assistantId?, orgId?, agentId?, metadata?: {userName,userEmail} }
 */
export async function POST(req: Request) {
    try {
        if (!(await isSignedIn(req))) {
            const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
            if (publicLimiter.check(ip)) {
                return NextResponse.json({ error: 'Too many call requests. Please try again later.' }, { status: 429, headers: CORS_HEADERS });
            }
        }
        const body = await req.json();
        if (!body.phoneNumber) {
            return NextResponse.json({ error: 'Missing phoneNumber' }, { status: 400, headers: CORS_HEADERS });
        }
        const agent = await resolveAgent({ assistantId: body.assistantId, orgId: body.orgId, agentId: body.agentId });
        if (!agent) return NextResponse.json({ error: 'Agent not found' }, { status: 404, headers: CORS_HEADERS });

        const m = body.metadata || {};
        const session = await createSession(agent, {
            channel: 'phone-out',
            userName: m.userName || m.name || '',
            userEmail: m.userEmail || m.email || '',
            userPhone: body.phoneNumber,
            orgId: body.orgId || agent.metadata?.orgId || '',
            agentId: body.agentId || agent.metadata?.agentId || '',
        });
        const call = await placeOutboundCall(body.phoneNumber, session.id);
        return NextResponse.json({ success: true, callSid: call.sid }, { headers: CORS_HEADERS });
    } catch (e: any) {
        console.error('[Voice Call] Failed:', e);
        return NextResponse.json({ error: e.message || 'Call failed' }, { status: 500, headers: CORS_HEADERS });
    }
}
