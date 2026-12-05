import { NextResponse } from 'next/server';
import { verifyAuth } from '@/lib/auth-guard';
import { deleteAgent } from '@/lib/voice/agents';

/** Body: { assistantId } — deletes voice_agents/{assistantId}. */
export async function POST(req: Request) {
    const auth = await verifyAuth(req);
    if (auth instanceof NextResponse) return auth;
    try {
        const { assistantId } = await req.json();
        if (!assistantId) return NextResponse.json({ error: 'assistantId is required' }, { status: 400 });
        await deleteAgent(assistantId);
        return NextResponse.json({ success: true });
    } catch (e: any) {
        console.error('[Voice Agent Delete]', e.message);
        return NextResponse.json({ error: e.message }, { status: 500 });
    }
}
