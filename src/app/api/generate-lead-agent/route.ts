import { NextResponse } from 'next/server';
import nodemailer from 'nodemailer';
import { researchBusiness } from '@/services/researchService';
import { summarizeBusinessResearch, extractServicesFromResearch, generateIndustryFAQs, generateCustomerIntentQuestionnaire } from '@/services/geminiService';
import { adminDb } from '@/lib/firebase-admin';
import { createRateLimiter } from '@/lib/rate-limit';
import { newAgentId, saveAgent, setInboundAgent } from '@/lib/voice/agents';
import { buildLeadAgent } from '@/lib/voice/leadAgent';
import { createSession } from '@/lib/voice/sessions';
import { placeOutboundCall } from '@/lib/voice/twilio';

export const dynamic = 'force-dynamic';

// Rate limit: 3 requests per IP per 10 minutes — prevents credit abuse
const limiter = createRateLimiter({ windowMs: 10 * 60 * 1000, maxRequests: 3 });

export async function POST(req: Request) {
    try {
        // Rate limit check (public route — no Firebase auth required)
        const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
            || req.headers.get('x-real-ip')
            || 'unknown';
        if (limiter.check(ip)) {
            console.warn(`[Generate Agent API] Rate limited IP: ${ip}`);
            return NextResponse.json(
                { error: 'Too many requests. Please wait a few minutes and try again.' },
                { status: 429 }
            );
        }

        const body = await req.json();
        const { name, company, email, phone, website, deliveryOption, language = 'English', companyDetails = '', industry = '', interest = '' } = body;

        console.log(`[Generate Agent API DEBUG] Received Request: company=${company}, deliveryOption=${deliveryOption}`);

        if (!name || !company || !email || !phone) {
            return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
        }

        const gmailUser = process.env.GMAIL_USER;
        const gmailPass = process.env.GMAIL_APP_PASSWORD;

        if (!gmailUser || !gmailPass) {
            console.error('[Generate Agent API] Missing GMAIL_USER / GMAIL_APP_PASSWORD');
            return NextResponse.json({ error: 'Server configuration error' }, { status: 500 });
        }

        // host for the Test Drive link
        const host = req.headers.get('host') || 'localhost:3000';
        const protocol = (host.includes('localhost') || host.includes('127.0.0.1')) ? 'http' : 'https';

        // 0. Scrape website content using Jina AI Reader (handles JS-rendered sites)
        let websiteContent = '';
        if (website) {
            try {
                console.log(`[Generate Agent API] Scraping via Jina AI: ${website}`);
                const jinaUrl = `https://r.jina.ai/${website}`;
                const siteRes = await fetch(jinaUrl, {
                    headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'text/plain' },
                    signal: AbortSignal.timeout(12000)
                });
                if (siteRes.ok) {
                    const text = await siteRes.text();
                    websiteContent = text.trim().substring(0, 5000);
                    console.log(`[Generate Agent API] Scraped ${websiteContent.length} chars from ${website}`);
                }
            } catch (scrapeErr) {
                console.warn(`[Generate Agent API] Scraping failed for ${website}:`, scrapeErr);
            }
        }

        // 0.5 Smart Research Step: Skip if services are already provided (Edit Mode)
        let researchSummary = '';
        let extractedServices: Array<{ name: string, description: string }> = body.services || [];
        const needsResearch = extractedServices.length === 0 && (!website || websiteContent.length < 1000);

        if (needsResearch) {
            try {
                const searchQuery = `${company} ${industry} ${interest} reviews testimonials services location details`.trim();
                console.log(`[Generate Agent API] Performing Smart Research for: ${searchQuery}`);
                const researchData = await researchBusiness(searchQuery);

                if (researchData.webResults.length > 0 || (researchData.placesResults && researchData.placesResults.length > 0)) {
                    // Extract summary FOR THE AI
                    researchSummary = await summarizeBusinessResearch(company, companyDetails || industry, researchData);
                    // Extract structured services FOR THE UI
                    extractedServices = await extractServicesFromResearch(company, researchData);
                    console.log(`[Generate Agent API] Research complete. Summary: ${researchSummary.substring(0, 50)}...`);
                } else {
                    console.log(`[Generate Agent API] No research results found for "${company}".`);
                }
            } catch (researchErr) {
                console.warn(`[Generate Agent API] Smart Research failed:`, researchErr);
            }
        }

        // 0.7 Always try to extract structured services (either from Research or Scraped Content)
        if (extractedServices.length === 0 && (websiteContent || researchSummary)) {
            try {
                // Use whichever content we have (prioritize research for accuracy if available)
                const mockResearchData = researchSummary ? { webResults: [{ snippet: researchSummary }] } : { webResults: [{ snippet: websiteContent }] };
                extractedServices = await extractServicesFromResearch(company, mockResearchData);
                console.log(`[Generate Agent API] Extracted ${extractedServices.length} services from existing context.`);
            } catch (serviceErr) {
                console.warn(`[Generate Agent API] Fallback service extraction failed:`, serviceErr);
            }
        }
        // 0.8 Industry FAQ Step: Generate common questions for training
        let industryFAQs = '';
        try {
            console.log(`[Generate Agent API] Generating Industry FAQs for ${company} (${industry})`);
            const faqContext = companyDetails || researchSummary || websiteContent || "General industry knowledge";
            industryFAQs = await generateIndustryFAQs(company, industry || "General Business", interest || "Customer Support", faqContext);
            console.log(`[Generate Agent API] FAQ generated. Length: ${industryFAQs.length}`);
        } catch (faqErr) {
            console.warn(`[Generate Agent API] FAQ generation failed:`, faqErr);
        }

        // 0.9 Strategic Questionnaire Step: Deep training roadmap
        let strategicQuestionnaire = '';
        try {
            console.log(`[Generate Agent API] Generating Strategic Questionnaire for ${company}`);
            const questContext = companyDetails || researchSummary || websiteContent || "General industry knowledge";
            strategicQuestionnaire = await generateCustomerIntentQuestionnaire(company, industry || "General Business", interest || "Customer Support", questContext);
            console.log(`[Generate Agent API] Questionnaire generated. Length: ${strategicQuestionnaire.length}`);
        } catch (questErr) {
            console.warn(`[Generate Agent API] Questionnaire generation failed:`, questErr);
        }

        // 1. Create the voice agent (Gemini Live via the voice gateway)
        const assistantId = newAgentId();
        const agent = buildLeadAgent({
            name, company, email, phone, website, language, companyDetails, industry, interest,
            websiteContent, researchSummary, industryFAQs, strategicQuestionnaire,
        }, assistantId);
        await saveAgent(agent);
        console.log(`[Generate Agent API] Created voice agent ${assistantId}`);

        // Inbound calls to the Twilio number are answered by the newest lead agent
        // (same behaviour as linking the Vapi phone number to the new assistant).
        try {
            await setInboundAgent(assistantId);
        } catch (linkErr) {
            console.warn('[Generate Agent API] Failed to set inbound agent:', linkErr);
        }

        // TRACK FOR CLEANUP (Expires in 30 mins)
        if (adminDb) {
            try {
                const expiry = new Date(Date.now() + 30 * 60 * 1000);
                await adminDb.collection('temporary_assistants').doc(assistantId).set({
                    assistantId,
                    company: company,
                    leadEmail: email,
                    leadName: name,
                    leadPhone: phone,
                    language,
                    industry: industry || '',
                    companyDetails: companyDetails || '',
                    services: extractedServices || [],
                    researchSummary: researchSummary || '',
                    industryFAQs: industryFAQs || '',
                    questionnaire: strategicQuestionnaire || '',
                    expiresAt: expiry.toISOString(),
                    createdAt: new Date().toISOString()
                });
                console.log(`[Generate Agent API] Assistant ${assistantId} tracked successfully.`);
            } catch (dbErr: any) {
                console.warn('[Generate Agent API] Failed to log tracking info to Firebase:', dbErr.message);
            }
        }

        // 2. Test Drive link
        const orgSlug = company.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
        const testLink = `${protocol}://${host}/business/${orgSlug || 'agent'}/${assistantId}`;

        // 3. Outbound call via Twilio if requested
        let callStatus = 'not_requested';
        let callError = null;
        if (deliveryOption === 'call') {
            try {
                const session = await createSession(agent, {
                    channel: 'phone-out', userName: name, userEmail: email, userPhone: phone,
                });
                const call = await placeOutboundCall(phone, session.id);
                console.log(`[Generate Agent API] Outbound call dispatched (${call.sid})`);
                callStatus = 'success';
            } catch (err: any) {
                console.error('[Generate Agent API] Outbound call failed:', err);
                callStatus = 'failed';
                callError = err.message || 'Internal error during call dispatch.';
            }
        }

        // 4. Send the Email Confirmation / Link (ONLY if we actually have an email and it's not JUST a call trigger)
        // If they click "Call Me Now" on the success screen, the form might send empty email or we may not want to spam.
        if (email && email.includes('@') && deliveryOption !== 'call') {
            const transporter = nodemailer.createTransport({
                service: 'gmail',
                auth: { user: gmailUser, pass: gmailPass }
            });

            const deliveryMessage = `Click the secure link below to interact with your new digital employee!`;

            const mailOptions = {
                from: `"${company} AI Voice Agent" <${gmailUser}>`,
                to: email, // Bcc ourselves to track leads
                bcc: gmailUser,
                subject: `Your Custom Voice AI Agent for ${company} is Ready! 🚀`,
                html: `
                    <div style="font-family: 'Inter', Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 40px 20px; background-color: #ffffff; color: #1a1a1a;">
                        <div style="text-align: center; margin-bottom: 30px;">
                            <h1 style="color: #4f46e5; margin: 0; font-size: 28px;">Your Real AI is Alive, ${name || 'there'}!</h1>
                        </div>
                        <p style="font-size: 16px; line-height: 1.6; color: #4b5563;">
                            Hi ${name || 'there'},<br><br>
                            We have prepared your personalized AI strategy for <strong>${company || 'your business'}</strong>.
                            <br><br>
                            <strong>${deliveryMessage}</strong>
                        </p>
                        <div style="background-color: #f8fafc; border-left: 4px solid #4f46e5; padding: 20px; margin: 30px 0; border-radius: 0 8px 8px 0;">
                            <h3 style="margin-top: 0; color: #1e293b; font-size: 18px;">Talk to your Agent online anytime:</h3>
                            <a href="${testLink}" style="display: inline-block; background-color: #4f46e5; color: #ffffff; padding: 14px 28px; text-decoration: none; font-weight: bold; border-radius: 6px; font-size: 16px; margin-top: 10px;">
                                Open My Voice Agent →
                            </a>
                        </div>
                        <p style="font-size: 14px; color: #6b7280; text-align: center; margin-top: 40px;">
                            If you have any questions, simply reply to this email.<br>— The Voice AI Team
                        </p>
                    </div>
                `
            };

            const info = await transporter.sendMail(mailOptions);
            console.log('[Generate Agent API] Email sent:', info.messageId);
        } else {
            console.log('[Generate Agent API] Skipping email: either no valid email provided or this is just a call trigger.');
        }
        return NextResponse.json({
            success: true,
            assistantId,
            testLink,
            services: extractedServices,
            callStatus,
            callError
        });

    } catch (error: any) {
        console.error('[Generate Agent API] Error:', error);
        return NextResponse.json({ error: error.message || 'Internal Server Error' }, { status: 500 });
    }
}
