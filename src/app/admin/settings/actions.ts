'use server';

import { requireSystemAdmin } from '@/lib/auth/utils';
import { db } from '@/lib/db';
import { systemSettings } from '@/lib/db/schema';
import { encryptToken } from '@/lib/security/encryption';
import { eq } from 'drizzle-orm';

export async function saveIntegrationKeys(keys: {
  openAiKey?: string;
  atsProvider?: string;
  atsKey?: string;
  slackKey?: string;
  teamsKey?: string;
}) {
  // Only System Admins can save global integrations
  await requireSystemAdmin({ requireWriteAccess: true });

  if (keys.openAiKey) {
    const encryptedKey = encryptToken(keys.openAiKey);
    const existing = await db.query.systemSettings.findFirst();

    if (existing) {
      await db
        .update(systemSettings)
        .set({ encryptedOpenAiKey: encryptedKey, updatedAt: new Date() })
        .where(eq(systemSettings.id, existing.id));
    } else {
      await db.insert(systemSettings).values({
        llmProvider: 'openai',
        encryptedOpenAiKey: encryptedKey,
      });
    }
  }

  return { success: true };
}
