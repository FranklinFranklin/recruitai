import { db, withTenant } from '@/lib/db';
import { candidates, auditLogs } from '@/lib/db/schema';
import { lte, eq, and, inArray } from 'drizzle-orm';
import { inngest } from './client';

/**
 * Inngest workflow that runs daily to anonymize old candidate data.
 * Purges PII from candidates exported more than 30 days ago.
 */
export const anonymizeOldCandidates = inngest.createFunction(
  { 
    id: 'anonymize-old-candidates', 
    name: 'GDPR: Anonymize Old Candidates',
    triggers: [{ cron: '0 2 * * *' }] 
  },
  async ({ step }) => {
    
    await step.run('anonymize-db-records', async () => {
      const thirtyDaysAgo = new Date();
      thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

      // Find candidates that were exported/approved > 30 days ago.
      const oldCandidates = await db.select({ id: candidates.id, tenantId: candidates.tenantId })
        .from(candidates)
        .where(
          and(
            inArray(candidates.status, ['EXPORTED', 'APPROVED']),
            lte(candidates.createdAt, thirtyDaysAgo)
          )
        );

      for (const candidate of oldCandidates) {
        await withTenant(candidate.tenantId, async (tx) => {
          // Overwrite PII fields
          await tx.update(candidates)
            .set({
              firstName: 'REDACTED',
              lastName: 'REDACTED',
              email: 'redacted@privacy.local',
              resumeUrl: null, // Remove link to the document
            })
            .where(eq(candidates.id, candidate.id));

          // Create an audit log record
          await tx.insert(auditLogs).values({
            tenantId: candidate.tenantId,
            action: 'CANDIDATE_ANONYMIZED',
            resourceId: candidate.id,
            details: 'Candidate PII purged automatically per 30-day retention policy.',
          });
        });
      }
      
      return { count: oldCandidates.length };
    });
  }
);
