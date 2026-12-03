import { describe, it, expect } from 'vitest';
import { evaluateAIPolicy } from '@/lib/ai/policy';
import { encrypt, decrypt } from '@/lib/integrations/ats/crypto';
import { encryptToken, decryptToken } from '@/lib/security/encryption';
import { isValidWebhookUrl } from '@/lib/integrations/notifications';
import { deleteDocumentFromSupabase } from '@/lib/storage/supabase';
import { POST as vacancyWebhookPost } from '@/app/api/webhooks/vacancies/route';

describe('Security & Functional Fix Verification', () => {
  describe('AI Policy Engine', () => {
    it('allows EXTRACT_VACANCY_RULES operation', async () => {
      const decision = await evaluateAIPolicy({
        tenantId: '11111111-1111-1111-1111-111111111111',
        workflowId: 'vacancy-intake-webhook',
        operation: 'EXTRACT_VACANCY_RULES',
        dataClassification: 'INTERNAL',
      });
      expect(decision.allowed).toBe(true);
    });
  });

  describe('ATS & Token Encryption (AES-256-GCM)', () => {
    it('round-trips secrets via ats/crypto and security/encryption', () => {
      const secret = 'ats_live_token_987654321';
      const encryptedAts = encrypt(secret);
      expect(encryptedAts).not.toBe(secret);
      expect(decrypt(encryptedAts)).toBe(secret);

      const encryptedToken = encryptToken(secret);
      expect(decryptToken(encryptedToken)).toBe(secret);
    });

    it('rejects tampered ciphertext', () => {
      const encrypted = encrypt('sensitive-key');
      const parts = encrypted.split(':');
      parts[3] = 'AAAA' + parts[3].slice(4);
      expect(() => decrypt(parts.join(':'))).toThrow();
    });
  });

  describe('Webhook SSRF Allowlist', () => {
    it('accepts valid Slack and Teams HTTPS webhook URLs', () => {
      expect(isValidWebhookUrl('https://hooks.slack.com/services/T00/B00/XXX')).toBe(true);
      expect(isValidWebhookUrl('https://outlook.webhook.office.com/webhookb2/abc')).toBe(true);
    });

    it('blocks lookalike domains, non-HTTPS protocols, and localhost', () => {
      expect(isValidWebhookUrl('https://evil-hooks.slack.com/services/T00/B00/XXX')).toBe(false);
      expect(isValidWebhookUrl('https://hooks.slack.com.attacker.com/hook')).toBe(false);
      expect(isValidWebhookUrl('http://hooks.slack.com/services/T00/B00/XXX')).toBe(false);
      expect(isValidWebhookUrl('https://127.0.0.1/admin')).toBe(false);
      expect(isValidWebhookUrl('not-a-url')).toBe(false);
    });
  });

  describe('Supabase Storage Cleanup Guard', () => {
    it('safely skips inline data URLs and base64 keys without throwing', async () => {
      await expect(deleteDocumentFromSupabase('data:application/pdf;base64,JVBERi0=')).resolves.toBe(true);
      await expect(deleteDocumentFromSupabase('pdf;base64,JVBERi0=')).resolves.toBe(true);
    });
  });

  describe('Vacancy Webhook Input Validation', () => {
    it('returns 401 when auth headers are missing', async () => {
      const req = new Request('http://localhost:3000/api/webhooks/vacancies', {
        method: 'POST',
        headers: {
          'x-forwarded-for': '127.0.0.1',
        },
        body: JSON.stringify({ title: 'Dev', full_description: 'React' }),
      });
      const res = await vacancyWebhookPost(req);
      expect(res.status).toBe(401);
    });

    it('returns 400 when x-tenant-id is not a valid UUID', async () => {
      const req = new Request('http://localhost:3000/api/webhooks/vacancies', {
        method: 'POST',
        headers: {
          'x-forwarded-for': '127.0.0.1',
          'x-api-key': 'test-key',
          'x-tenant-id': 'not-a-uuid',
        },
        body: JSON.stringify({ title: 'Dev', full_description: 'React' }),
      });
      const res = await vacancyWebhookPost(req);
      expect(res.status).toBe(400);
    });
  });
});
