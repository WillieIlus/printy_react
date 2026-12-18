/**
 * Delivery handover codes.
 *
 * A code travels with the parcel. Only the customer — or ops, audited — can complete an
 * order by presenting it. Codes are stored hashed, compared in constant time by the API,
 * and lock after a fixed number of wrong attempts.
 *
 * Alphabet excludes 0/O/1/I/L to survive being read off a parcel label.
 */
import { DomainError } from './money.js';

export const HANDOVER_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const HANDOVER_LENGTH = 6;
export const HANDOVER_MAX_ATTEMPTS = 5;

export function normalizeHandoverCode(raw: string | null | undefined): string {
  return String(raw ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

export function isValidHandoverFormat(raw: string): boolean {
  const normalized = normalizeHandoverCode(raw);
  return normalized.length >= 4 && normalized.length <= 12 && /^[A-Z0-9]+$/.test(normalized);
}

export function generateHandoverCode(random: (max: number) => number): string {
  let code = '';
  for (let i = 0; i < HANDOVER_LENGTH; i += 1) {
    code += HANDOVER_ALPHABET[random(HANDOVER_ALPHABET.length)];
  }
  return code;
}

export function displayHandoverCode(code: string): string {
  const normalized = normalizeHandoverCode(code);
  return `${normalized.slice(0, 3)}-${normalized.slice(3)}`;
}

export function assertHandoverOpen(attempts: number): void {
  if (attempts >= HANDOVER_MAX_ATTEMPTS) {
    throw new DomainError(
      'handover_locked',
      'Too many incorrect delivery codes. Contact Printy support to finish this order.',
    );
  }
}
