import { ulid } from '@printy/domain';

export const newId = (prefix: string): string => `${prefix}_${ulid()}`;

export function nextReferencePrefix(prefix: string, date: Date = new Date()): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${prefix}-${y}${m}${d}`;
}
