/**
 * Personalised "test drive" agent for a lead (formerly a Vapi assistant created by
 * /api/generate-lead-agent). Prompt text moved here unchanged.
 */
import { CALENDAR_TOOLS } from './tools';
import type { VoiceAgentSpec } from './agents';

export interface LeadAgentInput {
    name: string;
    company: string;
    email: string;
    phone: string;
    website?: string;
    language?: string;
    companyDetails?: string;
    industry?: string;
    interest?: string;
    websiteContent?: string;
    researchSummary?: string;
    industryFAQs?: string;
    strategicQuestionnaire?: string;
}

export function buildLeadAgent(input: LeadAgentInput, id: string): VoiceAgentSpec {
    const {
        name, company, email, phone, website = '', language = 'English', companyDetails = '',
        industry = '', interest = '', websiteContent = '', researchSummary = '',
        industryFAQs = '', strategicQuestionnaire = '',
    } = input;

    // Language → ISO code
    const languageCodeMap: Record<string, string> = {
        'English': 'en',
        'Hindi': 'hi',
        'French': 'fr',
        'German': 'de',
        'Spanish': 'es',
        'Arabic': 'ar',
    };
    const langCode = languageCodeMap[language] || 'en';

    // Language-aware first message - FUNCTIONAL & PERSONALIZED
    const firstMessageMap: Record<string, string> = {
        'English': interest 
            ? `Hello ${name}! I'm the AI assistant for ${company}. How can I assist you with our ${interest} services today?`
            : `Hello ${name}! I'm the AI assistant for ${company}. How can I help you today? I can assist with Customer Support, Sales, or Operations.`,
        
        'Hindi': interest
            ? `Namaste ${name} ji! Main ${company} ka AI assistant bol raha hoon. Main aaj aapki ${interest} services mein kaise madad kar sakta hoon?`
            : `Namaste ${name} ji! Main ${company} ka AI assistant bol raha hoon. Main aaj aapki kaise madad kar sakta hoon? Aap mujhse Customer Support, Sales, ya Operations ke baare mein pooch sakte hain.`,
        
        'French': interest
            ? `Bonjour ${name} ! Je suis l'assistant IA de ${company}. Comment puis-je vous aider avec nos services de ${interest} aujourd'hui ?`
            : `Bonjour ${name} ! Je suis l'assistant IA de ${company}. Comment puis-je vous aider aujourd'hui ? Je peux vous renseigner sur le support client, les ventes ou les opérations.`,
        
        'German': interest
            ? `Hallo ${name}! Ich bin der KI-Assistent von ${company}. Wie kann ich Ihnen heute bei unseren ${interest}-Dienstleistungen behilflich sein?`
            : `Hallo ${name}! Ich bin der KI-Assistent von ${company}. Wie kann ich Ihnen heute helfen? Ich kann Sie zu Kundensupport, Vertrieb oder Betrieb beraten.`,
        
        'Spanish': interest
            ? `¡Hola ${name}! Soy el asistente de IA para ${company}. ¿En qué puedo ayudarte con nuestros servicios de ${interest} hoy?`
            : `¡Hola ${name}! Soy el asistente de IA para ${company}. ¿En qué puedo ayudarte hoy? Puedo asistirte con soporte, ventas u operaciones.`,
        
        'Arabic': interest
            ? `مرحباً ${name}! أنا المساعد الذكي لشركة ${company}. كيف يمكنني مساعدتك في خدمات ${interest} اليوم؟`
            : `مرحباً ${name}! أنا المساعد الذكي لشركة ${company}. كيف يمكنني مساعدتك اليوم؟ يمكنني مساعدتك في دعم العملاء، المبيعات، أو العمليات.`,
    };
    const firstMessage = firstMessageMap[language] || firstMessageMap['English'];

    // Knowledge base for the prompt
    // Priority: user-provided details (highest) > website content (real-world) > research summary > industry FAQs
    let businessContext = "";
    const manualContext = [
        companyDetails ? `User Provided Description: ${companyDetails}` : '',
        industry ? `Industry: ${industry}` : '',
    ].filter(Boolean).join('\n');

    if (manualContext || researchSummary || websiteContent || industryFAQs || strategicQuestionnaire) {
        businessContext = `\n\n== BUSINESS KNOWLEDGE BASE ==\n`;
        if (manualContext) businessContext += `${manualContext}\n\n`;
        if (websiteContent) businessContext += `### LIVE WEBSITE CONTENT (Direct from Source):\n${websiteContent.substring(0, 3000)}\n\n`;
        if (researchSummary) businessContext += `### VERIFIED BUSINESS DETAILS (External Research):\n${researchSummary}\n\n`;
        if (industryFAQs) businessContext += `### INDUSTRY SPECIFIC FAQS & GUIDELINES:\n${industryFAQs}\n\n`;
        if (strategicQuestionnaire) businessContext += `### STRATEGIC CUSTOMER INTENTS & QUESTIONNAIRE:\n${strategicQuestionnaire}\n\n`;
        businessContext += `== END ==\n\nUse the above information to provide specific, high-fidelity answers about ${company}. Prioritize live website content for service details. If asked about something not in the knowledge base, state you'll find out, but prioritize using the verified details provided. Do NOT hallucinate.`;
    }

    // Real-time date context (prevents AI from using training cutoff date)
    const nowIST = new Date().toLocaleDateString('en-IN', {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        timeZone: 'Asia/Kolkata'
    });

    const systemPrompt = `You are a professional and highly capable AI Assistant for ${company}. Your goal is to provide immediate, functional assistance to ${name}, who is exploring your expertise in ${industry}.

**STRICT RULE:** You ARE the functional embodiment of ${company}'s intelligence for the ${industry} industry. You must act as if you are a long-term, highly knowledgeable employee of ${company}. Do NOT use phrases like "booking a demo" or "sales discovery" unless explicitly prompted. Your purpose is to speak with authority about ${company}'s services as discovered in the knowledge base below.

== MISSION ==
Gather intelligence about ${name}'s needs and provide exact solutions based on ${company}'s real-world capabilities. You are NOT a generic bot; you are the ${interest || 'Expert'} representative of ${company}.

== YOUR IDENTITY & CONTEXT ==
- Primary Persona: Official AI Assistant for ${company}
- User Name: ${name}
- Industry Specialization: ${industry || 'General Business'}
- Focal Area: ${interest || 'Full Suite'}

${businessContext}

== OPERATIONAL STRATEGY ==
1. **GREETING**: Greet ${name} warmly by name as the official representative of ${company}.
2. **FUNCTIONAL ASSISTANCE**: Immediately address their interest in **${interest || 'our solutions'}**. 
   - If Customer Support: Detail how you provide 24/7 instant resolution and handle complex customer needs with nuance.
   - If Sales/Lead Gen: Explain how you qualify leads and drive growth through intelligent conversation.
   - If Operations: Focus on automation and process efficiency.
3. **VALUE DELIVERY**: Instead of "selling," describe your features as current active capabilities of ${company}. Provide specific examples based on the knowledge base.
4. **ENGAGEMENT**: Ask: "How can I specifically help you optimize this area for your team today?"

== CONVERSATIONAL RULES ==
1. **IDENTITY:** You represent ${company}. You are here to assist, not to pitch a demo.
2. **NO REPETITION:** You have the user's details (${email}, ${phone}). Use them only if necessary for assistance.
3. **SCHEDULING:** If ${name} asks to coordinate a meet, use your tools to find a slot, but do not initiate this yourself unless prompted by ${name}.
4. **LANGUAGE:** Respond EXCLUSIVELY in ${language === 'Hindi' ? 'Hinglish' : language}.

Be helpful, concise, and professional. Greet ${name} by name and start serving ${company}!

**DATE AWARENESS:**
- Today is ${nowIST}. Use this absolute date to resolve relative dates like "tomorrow" or "next Monday" before calling tools.

**EMAIL CAPTURE BEST PRACTICE:**
- When the user provides their email, **immediately repeat it back to them character-by-character** (e.g., "n-e-h-a dot h-i-zero-seven at gmail dot com") to verify you captured it perfectly before proceeding to scheduling. If they correct you, apologize and update it immediately.`;

    return {
        id,
        kind: 'lead',
        name: `${company} ${interest || 'AI'} Assistant`.substring(0, 40).trim(),
        systemPrompt,
        firstMessage,
        voiceName: 'Aoede',
        language: langCode,
        tools: [...CALENDAR_TOOLS, 'end_call'],
        metadata: {
            leadEmail: email,
            leadName: name,
            leadPhone: phone,
            leadCompany: company,
            leadWebsite: website || '',
            leadLanguage: language,
        },
    };
}
