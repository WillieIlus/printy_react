import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Opaque, signed quote links. The token carries only a quote id, never a price or a name,
 * and is signed so a guessed id cannot be swapped in.
 */
export function sealPublicToken(quoteId: string, secret: string): string {
  const payload = Buffer.from(JSON.stringify({ q: quoteId, v: 1 })).toString('base64url');
  const signature = createHmac('sha256', secret).update(payload).digest('base64url').slice(0, 32);
  return `${payload}.${signature}`;
}

export function openPublicToken(token: string, secret: string): { quoteId: string } | null {
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return null;
  const expected = createHmac('sha256', secret).update(payload).digest('base64url').slice(0, 32);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { q?: string };
    return parsed.q ? { quoteId: parsed.q } : null;
  } catch {
    return null;
  }
}
