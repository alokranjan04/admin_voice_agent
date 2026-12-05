import { NextResponse } from 'next/server';
import { verifyGateway } from '@/lib/voice/gatewayAuth';
import { getSession } from '@/lib/voice/sessions';
import { executeVoiceTool } from '@/lib/voice/tools';

export const dynamic = 'force-dynamic';

/** Body: { sessionId, name, args, callerId } → { result } */
export async function POST(req: Request) {
    const denied = verifyGateway(req);
    if (denied) return denied;
    const { sessionId, name, args, callerId } = await req.json().catch(() => ({}));
    try {
        const session = await getSession(sessionId);
        if (!session) return NextResponse.json({ result: { success: false, error: 'Session expired' } });
        if (!session.agent.tools.includes(name)) {
            return NextResponse.json({ result: { success: false, error: `Tool ${name} is not enabled for this agent` } });
        }
        const callerPhone = session.context.userPhone || (/^\+?\d{6,}$/.test(callerId || '') ? callerId : '');
        const result = await executeVoiceTool(name, args, callerPhone);
        console.log(`[Gateway Tool] ${sessionId} ${name}`, JSON.stringify(args), '→', JSON.stringify(result).slice(0, 300));
        return NextResponse.json({ result });
    } catch (e: any) {
        console.error(`[Gateway Tool] ${name} failed:`, e);
        return NextResponse.json({ result: { success: false, error: e.message || 'Tool failed' } });
    }
}
