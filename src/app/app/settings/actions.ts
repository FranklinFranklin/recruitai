'use server';

import { requireTenantMember } from '@/lib/auth/utils';
import { withTenant } from '@/lib/db';
import { integrationAccounts } from '@/lib/db/schema';
import { encrypt } from '@/lib/integrations/ats/crypto';
import { and, eq } from 'drizzle-orm';

export async function connectAtsIntegration(provider: string, token: string) {
  const { activeTenantId, role } = await requireTenantMember();

  if (role !== 'TENANT_ADMIN') {
    throw new Error('Unauthorized');
  }

  if (!provider || !token) {
    throw new Error('Provider and token are required');
  }

  const encryptedToken = encrypt(token);

  await withTenant(activeTenantId, async (tx) => {
    const existing = await tx
      .select()
      .from(integrationAccounts)
      .where(eq(integrationAccounts.tenantId, activeTenantId))
      .limit(1);

    if (existing.length > 0) {
      await tx
        .update(integrationAccounts)
        .set({
          provider: provider,
          accessToken: encryptedToken,
        })
        .where(
          and(
            eq(integrationAccounts.id, existing[0].id),
            eq(integrationAccounts.tenantId, activeTenantId)
          )
        );
    } else {
      await tx.insert(integrationAccounts).values({
        tenantId: activeTenantId,
        provider: provider,
        accessToken: encryptedToken,
      });
    }
  });

  return { success: true };
}
