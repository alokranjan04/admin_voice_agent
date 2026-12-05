/**
 * Gemini Live voices and languages. Client-safe (no server imports): used by the admin UI
 * and by the server-side agent builder.
 */

export const GEMINI_VOICES: { id: string; name: string; gender: 'female' | 'male' }[] = [
    { id: 'Aoede', name: 'Aoede (female, warm)', gender: 'female' },
    { id: 'Kore', name: 'Kore (female, firm)', gender: 'female' },
    { id: 'Leda', name: 'Leda (female, youthful)', gender: 'female' },
    { id: 'Zephyr', name: 'Zephyr (female, bright)', gender: 'female' },
    { id: 'Puck', name: 'Puck (male, upbeat)', gender: 'male' },
    { id: 'Charon', name: 'Charon (male, informative)', gender: 'male' },
    { id: 'Fenrir', name: 'Fenrir (male, excitable)', gender: 'male' },
    { id: 'Orus', name: 'Orus (male, firm)', gender: 'male' },
];

const LEGACY_FEMALE_VOICES = new Set([
    'leah', 'mia', 'jess', 'tara', 'zoe', 'paige', 'emma', 'kylie', 'savannah', 'hana', 'lily', 'clara',
    'nico', 'kai', 'nova', 'shimmer', 'alloy', 'sarah', 'ava', 'willa', 'bihbv24mwmergaszh58o',
    'hi-in-swaraneural', 'hi-in-ananyaneural', 'hi-in-neerjaneural', 'en-in-neerjaneural',
    'en-us-jennyneural', 'en-gb-sonianeural', 'en-au-natashaneural', 'aura-asteria-en', 'exavitqu4vr4xnsdxmal',
]);

/** Map any stored voice id (Gemini, or a legacy Vapi/ElevenLabs/Azure id) to a Gemini voice. */
export function toGeminiVoice(voiceId?: string): string {
    const raw = String(voiceId || '').trim();
    const match = GEMINI_VOICES.find(v => v.id.toLowerCase() === raw.toLowerCase());
    if (match) return match.id;
    if (!raw) return 'Aoede';
    const lower = raw.toLowerCase();
    return LEGACY_FEMALE_VOICES.has(lower) || lower.includes('female') ? 'Aoede' : 'Puck';
}

export function isFemaleVoice(voiceName: string): boolean {
    return GEMINI_VOICES.find(v => v.id === voiceName)?.gender === 'female';
}

export const LANGUAGE_NAMES: Record<string, string> = {
    en: 'English', hi: 'Hindi', ar: 'Arabic', fr: 'French', de: 'German', es: 'Spanish',
    pt: 'Portuguese', zh: 'Chinese', ja: 'Japanese', ko: 'Korean', it: 'Italian', nl: 'Dutch',
    pl: 'Polish', ru: 'Russian', ta: 'Tamil', te: 'Telugu', bn: 'Bengali', gu: 'Gujarati',
    mr: 'Marathi', pa: 'Punjabi', ur: 'Urdu', kn: 'Kannada', ml: 'Malayalam',
};

export function normalizeLanguage(lang?: string): string {
    const raw = String(lang || 'en').trim();
    const byName = Object.entries(LANGUAGE_NAMES).find(([, n]) => n.toLowerCase() === raw.toLowerCase());
    if (byName) return byName[0];
    const code = raw.toLowerCase().split('-')[0];
    return LANGUAGE_NAMES[code] ? code : 'en';
}
