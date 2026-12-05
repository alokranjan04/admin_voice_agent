import { NextResponse } from 'next/server';
import { createRateLimiter } from '@/lib/rate-limit';
import { saveAgent, setInboundAgent } from '@/lib/voice/agents';
import { buildDemoAgent, DEMO_AGENT_ID } from '@/lib/voice/demoAgent';

// Rate limit: 3 requests per IP per 10 minutes
const limiter = createRateLimiter({ windowMs: 10 * 60 * 1000, maxRequests: 3 });

/**
 * Ensure the site's demo agent ("Voice AI Assistant") exists and return its id.
 * Formerly created/updated a Vapi assistant; now writes voice_agents/demo-voice-ai-assistant.
 */
export async function POST(req: Request) {
    const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || req.headers.get('x-real-ip') || 'unknown';
    if (limiter.check(ip)) {
        console.warn(`[Demo Agent API] Rate limited IP: ${ip}`);
        return NextResponse.json({ error: 'Too many requests. Please wait a few minutes and try again.' }, { status: 429 });
    }
    try {
        await saveAgent(buildDemoAgent());
        try {
            await setInboundAgent(DEMO_AGENT_ID);
        } catch (err) {
            console.warn('[Demo Agent] Failed to set inbound agent:', err);
        }
        return NextResponse.json({ assistantId: DEMO_AGENT_ID });
    } catch (error: any) {
        console.error('[Demo Agent API Error]', error.message);
        return NextResponse.json({ error: error.message }, { status: 500 });
    }
}
