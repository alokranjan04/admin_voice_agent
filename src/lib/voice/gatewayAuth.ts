import { timingSafeEqual } from 'crypto';
import { NextResponse } from 'next/server';

/** Requests from the voice gateway carry X-Voice-Gateway-Secret = VOICE_GATEWAY_SECRET. */
export function verifyGateway(req: Request): NextResponse | null {
    const expected = process.env.VOICE_GATEWAY_SECRET || '';
    const got = req.headers.get('x-voice-gateway-secret') || '';
    if (!expected) {
        return NextResponse.json({ error: 'VOICE_GATEWAY_SECRET is not configured' }, { status: 500 });
    }
    const a = Buffer.from(got);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    return null;
}

export const CORS_HEADERS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};
