import { NextResponse } from "next/server";
import crypto from "crypto";
import { db, withTenant } from "@/lib/db";
import { tenantSettings, vacancies } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { executeAIRequest } from "@/lib/ai/gateway";
import { z } from "zod";
import arcjet, { tokenBucket } from "@arcjet/next";

const aj = arcjet({
  key: process.env.ARCJET_KEY || 'aj_mock_123',
  characteristics: ['ip.src'],
  rules: [
    tokenBucket({
      mode: process.env.ARCJET_KEY ? 'LIVE' : 'DRY_RUN',
      refillRate: 5,
      interval: 60,
      capacity: 10,
    }),
  ],
});

const VacancyPayloadSchema = z.object({
  title: z.string().min(1).max(200),
  department: z.string().max(100).optional(),
  full_description: z.string().min(1).max(50000),
});

export async function POST(req: Request) {
  const decision = await aj.protect(req, { requested: 1 });
  if (decision.isDenied()) {
    return NextResponse.json({ error: "Too Many Requests" }, { status: 429 });
  }

  try {
    const apiKey = req.headers.get("x-api-key");
    const tenantId = req.headers.get("x-tenant-id");

    if (!apiKey || !tenantId) {
      return NextResponse.json({ error: "Missing x-api-key or x-tenant-id headers" }, { status: 401 });
    }

    if (!z.string().uuid().safeParse(tenantId).success) {
      return NextResponse.json({ error: "Invalid x-tenant-id header" }, { status: 400 });
    }

    // 1. Verify API Key
    const settings = await withTenant(tenantId, async (tx) => {
      return tx.select().from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId)).limit(1);
    });
    
    if (settings.length === 0 || !settings[0].inboundApiKeyHash) {
      return NextResponse.json({ error: "Tenant not configured for inbound webhooks" }, { status: 403 });
    }

    const providedHash = crypto.createHash('sha256').update(apiKey).digest('hex');
    const providedBuf = Buffer.from(providedHash, 'hex');
    const storedBuf = Buffer.from(settings[0].inboundApiKeyHash, 'hex');

    if (providedBuf.length !== storedBuf.length || !crypto.timingSafeEqual(providedBuf, storedBuf)) {
      return NextResponse.json({ error: "Invalid API Key" }, { status: 401 });
    }

    // 2. Parse & Validate Body
    const parsedBody = VacancyPayloadSchema.safeParse(await req.json());
    if (!parsedBody.success) {
      return NextResponse.json({ error: "Payload must include valid 'title' and 'full_description'" }, { status: 400 });
    }
    const { title, department, full_description } = parsedBody.data;

    // 3. AI Extraction of customRules
    // Use the existing AI gateway to enforce structure
    const aiResult = await executeAIRequest({
      tenantId,
      workflowId: "vacancy-intake-webhook",
      operation: "EXTRACT_VACANCY_RULES",
      dataClassification: "INTERNAL",
      systemPrompt: "Extract strict hiring rules from the provided job description. Mandatory skills are skills explicitly required. Minimum experience is the minimum years explicitly requested (return null if unstated).",
      prompt: `<job_description>${full_description}</job_description>`,
      schema: z.object({
        mandatory_skills: z.array(z.string()).describe("List of explicitly required skills, frameworks, or certifications."),
        minimum_experience_years: z.number().nullable().describe("Minimum years of experience required."),
        location_preference: z.string().describe("e.g. Remote, Hybrid, On-site, or specific city.")
      })
    });

    // 4. Insert Vacancy (with RLS tenant context)
    const [newVacancy] = await withTenant(tenantId, async (tx) => {
      return tx.insert(vacancies).values({
        tenantId,
        title,
        department: department || "General",
        customRules: JSON.stringify(aiResult),
        status: "OPEN"
      }).returning();
    });

    return NextResponse.json({ 
      success: true, 
      message: "Vacancy successfully created and AI rules generated.",
      vacancyId: newVacancy.id,
      extractedRules: aiResult
    }, { status: 201 });

  } catch (error: any) {
    console.error("Webhook processing error:", error);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
