import { BusinessConfig } from '@/types/agent-ui/types';

/**
 * Browser voice for the agent UI: Gemini Live through the voice gateway.
 * Replaces the Vapi web SDK. Same public surface as the old VapiService so the
 * components (AgentInterface, ChatWidget) only changed their import.
 *
 * Prompt building, tool calls (calendar), summaries, emails and saving the call record
 * all happen server-side now (see src/lib/voice and voice-gateway/).
 */

export interface LogEntry {
    type: 'user' | 'model' | 'system' | 'tool';
    text: string;
    text_processed?: string;
    timestamp: Date;
}

type Status = 'disconnected' | 'connecting' | 'connected';

let clientScript: Promise<void> | null = null;

/** Load /voice-client.js once (shared with the embeddable widgets). */
export function loadVoiceClient(baseUrl = ''): Promise<void> {
    if (typeof window === 'undefined') return Promise.reject(new Error('Browser only'));
    if ((window as any).TYJVoiceClient) return Promise.resolve();
    if (!clientScript) {
        clientScript = new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = `${baseUrl}/voice-client.js`;
            s.async = true;
            s.onload = () => resolve();
            s.onerror = () => { clientScript = null; reject(new Error('Failed to load the voice client')); };
            document.head.appendChild(s);
        });
    }
    return clientScript;
}

export class VoiceService {
    private client: any = null;
    private pendingSessionMetadata: any = {};
    public onStatusChange: (status: Status) => void = () => { };
    public onVolumeChange: (volume: number) => void = () => { };
    public onLog: (entry: LogEntry) => void = () => { };

    private log(type: LogEntry['type'], text: string) {
        this.onLog({ type, text, timestamp: new Date() });
    }

    /** User details from the welcome form, used for the NEXT call only. */
    public setSessionMetadata(metadata: any) {
        this.pendingSessionMetadata = { ...this.pendingSessionMetadata, ...metadata };
    }

    public setMuted(muted: boolean) {
        this.client?.setMuted(muted);
    }

    public async connect(config: BusinessConfig, options: { muteAssistant?: boolean, assistantId?: string } = {}) {
        if (this.client && this.client.status !== 'disconnected') return;
        this.onStatusChange('connecting');
        this.log('system', 'Connecting to voice agent...');

        const pending = this.pendingSessionMetadata;
        this.pendingSessionMetadata = {};
        const url = new URLSearchParams(window.location.search);
        const t = config.vapi?.transcriber || {};
        const metadata = {
            userName: pending.userName || pending.name || url.get('uName') || t.userName || '',
            userEmail: pending.userEmail || pending.email || url.get('uEmail') || t.userEmail || '',
            userPhone: pending.userPhone || pending.phone || url.get('uPhone') || t.userPhone || '',
        };

        const assistantId = options.assistantId || config.vapi?.assistantId || '';
        const orgId = localStorage.getItem('tenant_org_id') || '';
        const agentId = localStorage.getItem('tenant_agent_id') || '';

        try {
            await loadVoiceClient();
            const Client = (window as any).TYJVoiceClient;
            this.client = new Client({
                appUrl: '',
                onStatus: (s: Status) => {
                    this.onStatusChange(s);
                    if (s === 'connected') this.log('system', 'Call started');
                    if (s === 'disconnected') this.log('system', 'Call ended. The summary will be emailed and saved.');
                },
                onTranscript: (role: string, text: string) => this.log(role === 'model' ? 'model' : 'user', text),
                onVolume: (v: number) => this.onVolumeChange(v),
                onError: (msg: string) => this.log('system', `Voice error: ${msg}`),
                onEvent: (ev: any) => { if (ev.type === 'tool') this.log('tool', `Executing tool: ${ev.name}`); },
            });
            await this.client.start({
                assistantId: assistantId || undefined,
                orgId: orgId || undefined,
                agentId: agentId || undefined,
                // Unsaved agents (no id anywhere): let the server build the agent from this config.
                config: assistantId || (orgId && agentId) ? undefined : config,
                metadata,
                textOnly: !!options.muteAssistant,
            });
        } catch (e: any) {
            console.error('[Voice] Failed to start', e);
            this.log('system', `Failed to connect: ${e.message}`);
            this.onStatusChange('disconnected');
        }
    }

    public sendTextMessage(text: string) {
        if (!this.client) return;
        this.log('user', text);
        this.client.sendText(text);
    }

    public disconnect() {
        this.client?.stop();
    }
}

export const voiceService = new VoiceService();
