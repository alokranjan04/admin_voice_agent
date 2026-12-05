import axios from 'axios';
import { AgentConfiguration } from '../types';
import { auth } from './firebase';

/** Firebase ID token header for authenticated API calls (empty when signed out). */
async function getAuthHeaders(): Promise<Record<string, string>> {
    const user = auth?.currentUser;
    if (!user) return {};
    try {
        return { Authorization: `Bearer ${await user.getIdToken()}` };
    } catch {
        return {};
    }
}

/** Create or update the Gemini Live voice agent for this configuration. Returns { id }. */
export const saveVoiceAgent = async (config: AgentConfiguration): Promise<{ id: string; voiceName?: string }> => {
    try {
        const response = await axios.post('/api/voice/agent', config, { headers: await getAuthHeaders() });
        return response.data;
    } catch (error: any) {
        const errData = error.response?.data;
        const errMsg = errData?.error || errData?.message || error.message;
        console.error('Voice agent save failed:', errMsg);
        throw new Error(errMsg);
    }
};

/** Have the agent phone a number (Twilio → voice gateway → Gemini Live). */
export const makeOutboundCall = async (phoneNumber: string, assistantId: string) => {
    try {
        const response = await axios.post('/api/voice/call', { phoneNumber, assistantId }, { headers: await getAuthHeaders() });
        return response.data;
    } catch (error: any) {
        throw new Error(`Outbound Call Failed: ${error.response?.data?.error || error.message}`);
    }
};
