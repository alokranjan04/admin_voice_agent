import { NextResponse } from 'next/server';
import { verifyAuth } from '@/lib/auth-guard';
import { buildBusinessAgent, saveAgent } from '@/lib/voice/agents';

/**
 * Create or update the voice agent for an admin AgentConfiguration (replaces /api/vapi/assistant).
 * Body: the AgentConfiguration. Returns { id } — stored by the admin as config.vapi.assistantId.
 */
export async function POST(req: Request) {
    const auth = await verifyAuth(req);
    if (auth instanceof NextResponse) return auth;
    try {
        const config = await req.json();
        if (!config?.metadata) return NextResponse.json({ error: 'Missing configuration' }, { status: 400 });
        const agent = await saveAgent(buildBusinessAgent(config));
        console.log(`[Voice Agent] Saved ${agent.id} (${agent.name}), voice=${agent.voiceName}, tools=${agent.tools.join(',')}`);
        return NextResponse.json({ id: agent.id, voiceName: agent.voiceName });
    } catch (e: any) {
        console.error('[Voice Agent] Save failed:', e);
        return NextResponse.json({ error: e.message }, { status: 500 });
    }
}
