"use client";

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { sendGAEvent } from '@next/third-parties/google';
import { Mic, Loader2, CalendarCheck } from 'lucide-react';
import DemoBookingModal, { DemoVoice } from './DemoBookingModal';
import { loadVoiceClient } from '@/services/agent-ui/voiceService';
interface DemoCallButtonProps {
    customClass?: string;
    text?: string;
}

export default function DemoCallButton({ customClass, text }: DemoCallButtonProps) {
    const [callStatus, setCallStatus] = useState<'idle' | 'loading' | 'active'>('idle');
    const [isPulsing, setIsPulsing] = useState(false);
    const [isModalOpen, setIsModalOpen] = useState(false);
    const clientRef = useRef<any>(null);
    const listenersRef = useRef(new Set<(role: 'user' | 'assistant', text: string) => void>());

    // Load the shared voice client early so the click → mic permission path stays short.
    useEffect(() => {
        loadVoiceClient().catch(err => console.error('Voice client failed to load:', err));
        return () => clientRef.current?.stop();
    }, []);

    const voice: DemoVoice = useMemo(() => ({
        subscribe: (cb) => {
            listenersRef.current.add(cb);
            return () => { listenersRef.current.delete(cb); };
        },
        sendText: (t) => clientRef.current?.sendText(t),
        setMuted: (m) => clientRef.current?.setMuted(m),
    }), []);

    const startCall = async () => {
        if (callStatus !== 'idle') return;
        setCallStatus('loading');
        try {
            await loadVoiceClient();
            const Client = (window as any).TYJVoiceClient;
            const client = new Client({
                appUrl: '',
                onStatus: (s: string) => {
                    if (s === 'connected') setCallStatus('active');
                    if (s === 'disconnected') { setCallStatus('idle'); setIsPulsing(false); }
                },
                onTranscript: (role: string, t: string) => {
                    listenersRef.current.forEach(cb => cb(role === 'model' ? 'assistant' : 'user', t));
                },
                onVolume: (v: number) => setIsPulsing(v > 0.12),
                onError: (msg: string) => console.error('Voice error:', msg),
            });
            clientRef.current = client;

            const res = await fetch('/api/generate-demo-agent', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' }
            });
            if (!res.ok) {
                const errorData = await res.json().catch(() => ({}));
                console.error("Failed to generate demo agent. Error details:", errorData);
                throw new Error(errorData.error || 'Failed to generate demo agent');
            }
            const data = await res.json();
            await client.start({ assistantId: data.assistantId });
        } catch (err: any) {
            console.error("Failed to start Demo Voice call:", err);
            setCallStatus('idle');
        }
    };

    const endCall = () => {
        clientRef.current?.stop();
    };

    const handleOpenModal = () => {
        setIsModalOpen(true);
        try {
            sendGAEvent('event', 'book_demo_click', { category: 'engagement', label: 'Header Voice Demo CTA' });
        } catch (e) {
            console.error("GA Error:", e);
        }
    };

    return (
        <div className="relative flex items-center justify-center">
            {callStatus === 'active' && !isModalOpen && (
                <>
                    <div className={`absolute w-full h-full rounded-full border-2 border-rose-500/30 transition-all duration-300 ${isPulsing ? 'scale-150 opacity-0 animate-ping' : 'scale-110 opacity-100'}`} />
                    <div className={`absolute w-full h-full rounded-full border border-red-500/50 transition-all duration-300 ${isPulsing ? 'scale-125 opacity-20 animate-ping animation-delay-150' : 'scale-100 opacity-100'}`} />
                </>
            )}

            <button
                onClick={handleOpenModal}
                className={customClass || "relative z-20 flex items-center justify-center px-8 py-4 rounded-xl font-black text-[10px] uppercase tracking-[0.2em] transition-all duration-500 shadow-2xl cursor-pointer bg-[#CC0000] text-white hover:bg-[#AA0000] hover:scale-105 shadow-red-900/40 active:scale-95"}
            >
                <div className="flex items-center gap-2">
                    {callStatus === 'active' ? (
                        <div className="w-2 h-2 rounded-full bg-green-400 animate-pulse" />
                    ) : (
                        <Mic className={customClass ? "w-5 h-5 text-white" : "w-4 h-4 text-white"} />
                    )}
                    <span className="hidden sm:inline">{text || 'Book a Demo'}</span>
                    <span className="sm:hidden">{text ? text : <CalendarCheck className="w-4 h-4" />}</span>
                </div>
            </button>

            <DemoBookingModal
                isOpen={isModalOpen}
                onClose={() => setIsModalOpen(false)}
                voice={voice}
                callStatus={callStatus}
                startCall={startCall}
                endCall={endCall}
            />
        </div>
    );
}
