import { NextResponse } from 'next/server';
import { adminDb } from '@/lib/firebase-admin';
import { deleteAgent } from '@/lib/voice/agents';

/**
 * API Route to cleanup temporary "Test Drive" agents (voice_agents + tracking docs).
 * Should be triggered by a cron job (e.g., every 30 mins).
 */
export async function GET(req: Request) {
    try {
        if (!adminDb) {
            return NextResponse.json({ error: 'Firestore Admin not initialized' }, { status: 500 });
        }

        // 1. Fetch expired agents
        const now = new Date().toISOString();
        const expiredSnapshot = await adminDb.collection('temporary_assistants')
            .where('expiresAt', '<=', now)
            .limit(50) // Batch of 50 per run
            .get();

        if (expiredSnapshot.empty) {
            return NextResponse.json({ message: 'No expired agents to cleanup' });
        }

        const results = {
            found: expiredSnapshot.size,
            deletedAgents: 0,
            deletedFirebase: 0,
            errors: [] as string[]
        };

        // 2. Process deletions
        for (const doc of expiredSnapshot.docs) {
            const data = doc.data();
            const assistantId = data.assistantId;

            try {
                // Delete the voice agent definition
                await deleteAgent(assistantId);
                results.deletedAgents++;

                // Delete from Firebase tracking
                await doc.ref.delete();
                results.deletedFirebase++;

            } catch (err: any) {
                console.error(`[Cleanup] Error cleaning up ${assistantId}:`, err);
                results.errors.push(`${assistantId}: ${err.message}`);
            }
        }

        return NextResponse.json({
            success: true,
            ...results
        });

    } catch (error: any) {
        console.error('[Cleanup API] Global Error:', error);
        return NextResponse.json({ error: error.message }, { status: 500 });
    }
}
