import { encryptToken, decryptToken } from '@/lib/security/encryption';

export function decrypt(text: string): string {
  return decryptToken(text);
}

export function encrypt(text: string): string {
  return encryptToken(text);
}
