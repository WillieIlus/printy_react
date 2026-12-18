/** Sortable ids and human references. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function ulid(now: number = Date.now(), random: () => number = Math.random): string {
  let timePart = '';
  let remaining = now;
  for (let i = 0; i < 10; i += 1) {
    timePart = ALPHABET[remaining % 32] + timePart;
    remaining = Math.floor(remaining / 32);
  }
  let randomPart = '';
  for (let i = 0; i < 16; i += 1) {
    randomPart += ALPHABET[Math.floor(random() * 32)];
  }
  return timePart + randomPart;
}

export function humanReference(prefix: string, date: Date, sequence: number): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${prefix}-${y}${m}${d}-${String(sequence).padStart(4, '0')}`;
}

export function customerFacingReference(reference: string): string {
  return reference.replace(/-/g, ' ').toUpperCase();
}
