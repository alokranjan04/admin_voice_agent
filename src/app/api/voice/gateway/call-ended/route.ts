import { NextResponse } from 'next/server';
import { verifyGateway } from '@/lib/voice/gatewayAuth';
import { deleteSession, getSession } from '@/lib/voice/sessions';
import { handleCallEnded } from '@/lib/voice/postcall';

export const dynamic = 'force-dynamic';

/** Body: { sessionId, transcript: [{role,text}], durationSec, callerId, recordingUri, toolCalls } */
export async function POST(req: Request) {
    const denied = verifyGateway(req);
    if (denied) return denied;
    const body = await req.json().catch(() => ({}));
    try {
        const session = await getSession(body.sessionId);
        if (!session) return NextResponse.json({ error: 'Session not found' }, { status: 404 });
        const result = await handleCallEnded(session, body);
        await deleteSession(session.id);
        return NextResponse.json(result);
    } catch (e: any) {
        console.error('[Gateway Call Ended] Failed:', e);
        return NextResponse.json({ error: e.message }, { status: 500 });
    }
}
