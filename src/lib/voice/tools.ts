/**
 * Voice agent tools: Gemini Live function declarations and their server-side execution.
 *
 * The voice gateway (voice-gateway/, Python) receives tool calls from Gemini Live and
 * POSTs them to /api/voice/gateway/tool, which runs executeVoiceTool() here. Keeping the
 * declarations in this file means the gateway never needs its own copy of them.
 */
import { checkAvailability, findAvailableSlots, createEvent, cancelEvent } from '@/services/calendarService';

export type VoiceToolName =
    | 'getCurrentDateTime'
    | 'checkAvailability'
    | 'findAvailableSlots'
    | 'createEvent'
    | 'cancelEvent'
    | 'end_call';

export const CALENDAR_TOOLS: VoiceToolName[] = [
    'getCurrentDateTime', 'checkAvailability', 'findAvailableSlots', 'createEvent', 'cancelEvent',
];

/** Gemini Live (BidiGenerateContent) function declarations, keyed by tool name. */
const DECLARATIONS: Record<VoiceToolName, any> = {
    getCurrentDateTime: {
        name: 'getCurrentDateTime',
        description: "Get today's date, the current time and the day of the week in the business time zone. Call it before resolving words like 'today', 'tomorrow' or 'next Monday'.",
        parameters: { type: 'OBJECT', properties: {} },
    },
    checkAvailability: {
        name: 'checkAvailability',
        description: 'Check whether a specific date and time is free for an appointment.',
        parameters: {
            type: 'OBJECT',
            properties: {
                date: { type: 'STRING', description: 'Date in YYYY-MM-DD format' },
                time: { type: 'STRING', description: 'Time in HH:MM 24-hour format, e.g. 15:30' },
                service: { type: 'STRING', description: 'Service or meeting type, if known' },
            },
            required: ['date'],
        },
    },
    findAvailableSlots: {
        name: 'findAvailableSlots',
        description: 'List the free appointment slots on a date. Use it to offer times to the caller.',
        parameters: {
            type: 'OBJECT',
            properties: {
                date: { type: 'STRING', description: 'Date in YYYY-MM-DD format' },
                service: { type: 'STRING', description: 'Service or meeting type, if known' },
                duration: { type: 'NUMBER', description: 'Duration in minutes' },
            },
            required: ['date'],
        },
    },
    createEvent: {
        name: 'createEvent',
        description: 'Book the appointment. Call it ONLY after checking availability and after the caller confirmed date, time, name and purpose. Use the pre-verified name, email and phone from the instructions instead of asking again.',
        parameters: {
            type: 'OBJECT',
            properties: {
                date: { type: 'STRING', description: 'Date in YYYY-MM-DD format' },
                time: { type: 'STRING', description: 'Time in HH:MM 24-hour format' },
                service: { type: 'STRING', description: 'What the booking is for' },
                name: { type: 'STRING', description: "Caller's full name as confirmed" },
                email: { type: 'STRING', description: "Caller's email as confirmed (spelled back)" },
                phone: { type: 'STRING', description: "Caller's phone number" },
                duration: { type: 'NUMBER', description: 'Duration in minutes' },
                company: { type: 'STRING', description: "Caller's company, if collected" },
                industry: { type: 'STRING', description: "Caller's industry, if collected" },
            },
            required: ['date', 'time', 'name'],
        },
    },
    cancelEvent: {
        name: 'cancelEvent',
        description: 'Cancel an existing appointment. Use ONLY when the caller explicitly asks to cancel.',
        parameters: {
            type: 'OBJECT',
            properties: {
                date: { type: 'STRING', description: 'Date of the appointment in YYYY-MM-DD format' },
                time: { type: 'STRING', description: 'Time of the appointment in HH:MM 24-hour format' },
                name: { type: 'STRING', description: 'Name used for the booking' },
                email: { type: 'STRING', description: 'Email used for the booking' },
            },
            required: ['date'],
        },
    },
    end_call: {
        name: 'end_call',
        description: 'Hang up. Call it only after you have said goodbye and the caller has nothing else to ask.',
        parameters: { type: 'OBJECT', properties: {} },
    },
};

export function toolDeclarations(names: VoiceToolName[]): any[] {
    const decls = names.map(n => DECLARATIONS[n]).filter(Boolean);
    return decls.length ? [{ function_declarations: decls }] : [];
}

/** Tools whose successful result means the gateway should hang up after the next spoken turn. */
export const CALL_ENDING_TOOLS: VoiceToolName[] = ['end_call'];

function timeZone() {
    return process.env.TIMEZONE || 'Asia/Kolkata';
}

export async function executeVoiceTool(name: string, rawArgs: any, callerPhone = ''): Promise<any> {
    const args = (rawArgs && typeof rawArgs === 'object') ? rawArgs : {};
    switch (name) {
        case 'getCurrentDateTime': {
            const now = new Date();
            const tz = timeZone();
            return {
                success: true,
                humanReadable: now.toLocaleString('en-US', {
                    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
                    hour: 'numeric', minute: 'numeric', hour12: true, timeZone: tz,
                }),
                currentDate: now.toLocaleDateString('en-CA', { timeZone: tz }),
                dayOfWeek: now.toLocaleDateString('en-US', { weekday: 'long', timeZone: tz }),
                timeZone: tz,
            };
        }
        case 'checkAvailability':
            return checkAvailability(args.date, args.time, args.service);
        case 'findAvailableSlots':
            return findAvailableSlots(args.date, args.service, args.duration);
        case 'createEvent':
            return createEvent({
                date: args.date,
                time: args.time,
                service: args.service,
                customerName: args.name || args.customerName || 'Customer',
                customerEmail: args.email || args.customerEmail,
                customerPhone: args.phone || args.customerPhone || callerPhone,
                duration: args.duration,
                company: args.company,
                industry: args.industry,
                problem: args.problem,
            } as any);
        case 'cancelEvent':
            return cancelEvent({
                date: args.date,
                time: args.time,
                name: args.name || args.customerName,
                email: args.email || args.customerEmail,
                callerPhone,
            });
        case 'end_call':
            return { success: true };
        default:
            return { success: false, error: `Unknown tool: ${name}` };
    }
}
