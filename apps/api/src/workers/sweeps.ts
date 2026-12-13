import type { Db } from '../db/index.js';
import { expireQuotes } from '../services/quotes.js';
import { expireOffers } from '../services/assignments.js';
import { expireStaleAttempts } from '../payments/service.js';
import { processOutbox } from './outbox.js';

/**
 * Idempotent maintenance. Every function is safe to run twice: it moves rows to a terminal
 * state, never increments counters. A crash mid-sweep therefore loses nothing.
 */
export function runSweeps(db: Db, now: Date = new Date()): { quotes: number; offers: number; attempts: number; outbox: number } {
  const quotes = expireQuotes(db, now);
  const offers = expireOffers(db, now);
  const attempts = expireStaleAttempts(db, now);
  const outbox = processOutbox(db);
  return { quotes, offers, attempts, outbox };
}
