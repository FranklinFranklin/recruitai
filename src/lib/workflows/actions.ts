'use server';

import { requireTenantMember } from '@/lib/auth/utils';
import { db, withTenant } from '@/lib/db';
import { candidates } from '@/lib/db/schema';
import { inngest } from './client';
import { eq, desc, inArray, notInArray } from 'drizzle-orm';
import { logAudit } from '@/lib/db/audit';

import { extractPdfText, extractCandidateProfile } from '@/lib/ai/cv-extractor';

export async function uploadCandidateCV(formData: FormData) {
  const { activeTenantId, user } = await requireTenantMember();
  
  const file = formData.get('cv_file') as File;
  
  if (!file) {
    throw new Error('No file uploaded.');
  }

  if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
    throw new Error('Invalid file format. Only PDF is allowed.');
  }

  const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB
  if (file.size > MAX_FILE_SIZE) {
    throw new Error('File exceeds 10MB limit.');
  }

  // Parse PDF in memory
  const arrayBuffer = await file.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);
  if (buffer.length < 5 || buffer.toString('utf8', 0, 5) !== '%PDF-') {
    throw new Error('Invalid PDF file structure.');
  }
  
  const rawText = await extractPdfText(buffer);
  const profile = await extractCandidateProfile(rawText, activeTenantId, file.name);

  // Store real PDF as data URL so the recruiter can preview and download the exact original document
  const base64Doc = buffer.toString('base64');
  const documentUrl = `data:application/pdf;base64,${base64Doc}`;

  // 1. Create the database record with real extracted candidate profile and document preview
  const [newCandidate] = await withTenant(activeTenantId, async (tx) => {
    return await tx.insert(candidates).values({
      tenantId: activeTenantId,
      firstName: profile.firstName,
      lastName: profile.lastName,
      skills: profile.skills,
      yearsOfExperience: profile.yearsOfExperience,
      matchedVacancyId: profile.matchedVacancyId,
      matchScore: profile.matchScore,
      matchReasoning: JSON.stringify({
        reasoning: profile.matchReasoning,
        jobTitle: profile.jobTitle,
        lastJobDuration: profile.lastJobDuration,
      }),
      resumeUrl: documentUrl,
      status: 'PENDING_APPROVAL',
    }).returning();
  });

  // Log audit event
  await logAudit(activeTenantId, user.id, 'CANDIDATE_UPLOADED', newCandidate.id);

  // 2. Trigger the asynchronous Inngest workflow, passing the extracted text and original filename
  try {
    await inngest.send({
      name: 'recruitment/candidate.uploaded',
      data: {
        tenantId: activeTenantId,
        candidateId: newCandidate.id,
        documentUrl: documentUrl,
        rawText: rawText,
        fileName: file.name,
      }
    });
  } catch (inngestErr) {
    console.warn("Inngest event dispatch skipped/offline:", inngestErr);
  }

  // Enforce storage limits
  await cleanupOldCandidates(activeTenantId);

  return { success: true, candidateId: newCandidate.id };
}

export async function submitApproval(candidateId: string, approved: boolean, notes?: string) {
  const { activeTenantId, user } = await requireTenantMember();

  // 1. Update the candidate status in the DB
  await withTenant(activeTenantId, async (tx) => {
    await tx.update(candidates)
      .set({ status: approved ? 'APPROVED' : 'REJECTED' })
      .where(eq(candidates.id, candidateId));
  });

  // Log audit event
  await logAudit(activeTenantId, user.id, approved ? 'CANDIDATE_APPROVED' : 'CANDIDATE_REJECTED', candidateId, { notes });

  // 2. Resume the paused Inngest workflow by emitting the expected event
  try {
    await inngest.send({
      name: 'recruitment/approval.submitted',
      data: {
        tenantId: activeTenantId,
        candidateId: candidateId,
        approved,
        notes,
      }
    });
  } catch (inngestErr) {
    console.warn("Inngest approval event dispatch skipped/offline:", inngestErr);
  }

  // Enforce storage limits (avoid deleting the just-rejected candidate before Inngest handles it)
  if (approved) {
    await cleanupOldCandidates(activeTenantId);
  }

  return { success: true };
}

export async function updateCandidateData(candidateId: string, updates: { 
  firstName: string; 
  lastName: string; 
  jobTitle?: string;
  lastJobDuration?: string;
  skills: string[]; 
  yearsOfExperience: number; 
  matchedVacancyId: string 
}) {
  const { activeTenantId, user } = await requireTenantMember();

  await withTenant(activeTenantId, async (tx) => {
    const existing = await tx.query.candidates.findFirst({
      where: eq(candidates.id, candidateId)
    });

    let currentReasoning = 'Candidate data updated.';
    if (existing?.matchReasoning) {
      try {
        if (existing.matchReasoning.startsWith('{')) {
          const parsed = JSON.parse(existing.matchReasoning);
          currentReasoning = parsed.reasoning || existing.matchReasoning;
        } else {
          currentReasoning = existing.matchReasoning;
        }
      } catch {}
    }

    await tx.update(candidates)
      .set({
        firstName: updates.firstName,
        lastName: updates.lastName,
        skills: updates.skills,
        yearsOfExperience: updates.yearsOfExperience,
        matchedVacancyId: updates.matchedVacancyId,
        matchReasoning: JSON.stringify({
          reasoning: currentReasoning,
          jobTitle: updates.jobTitle,
          lastJobDuration: updates.lastJobDuration,
        }),
      })
      .where(eq(candidates.id, candidateId));
  });

  await logAudit(activeTenantId, user.id, 'CANDIDATE_DATA_EDITED', candidateId);
  return { success: true };
}

/**
 * Enforces strict storage limits (max 20 CVs) and deletes rejected CVs
 * to prevent the database from bloating with base64 encoded PDFs.
 */
async function cleanupOldCandidates(tenantId: string) {
  try {
    await withTenant(tenantId, async (tx) => {
      // 1. Delete all REJECTED candidates immediately
      await tx.delete(candidates).where(
        eq(candidates.status, 'REJECTED')
      );

      // 2. Find how many are left
      const existing = await tx.select({ id: candidates.id })
        .from(candidates)
        .orderBy(desc(candidates.createdAt)); // Newest first

      // 3. If there are more than 20, delete the oldest ones
      if (existing.length > 20) {
        const idsToKeep = existing.slice(0, 20).map((c: any) => c.id);
        
        await tx.delete(candidates).where(
          notInArray(candidates.id, idsToKeep)
        );
        console.log(`[Storage Cleanup] Deleted ${existing.length - 20} old CVs.`);
      }
    });
  } catch (error) {
    console.error("[Storage Cleanup Failed]", error);
  }
}
