import type { Db } from '../db/index.js';
import { all, get, run } from '../db/index.js';
import { nowIso } from '../lib/time.js';

const MAX_ATTEMPTS = 5;

/**
 * Durable email dispatch. In this build the transport is a log-backed file so the demo can
 * show what would be sent; a real SMTP provider is a single adapter away and is a production
 * gate (G3-adjacent). Failures back off and are retried, and never block the business write
 * that queued them.
 */
export function processOutbox(db: Db, limit = 20): number {
  const rows = all<{ id: string; kind: string; payload_json: string; attempts: number }>(
    db,
    `SELECT id, kind, payload_json, attempts FROM outbox
      WHERE processed_at IS NULL AND next_attempt_at <= ? ORDER BY created_at LIMIT ?`,
    [nowIso(), limit],
  );

  for (const row of rows) {
    try {
      const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
      if (row.kind === 'email') {
        deliverEmail(payload);
      }
      run(db, 'UPDATE outbox SET processed_at = ?, attempts = ?, last_error = NULL WHERE id = ?', [
        nowIso(),
        row.attempts + 1,
        row.id,
      ]);
    } catch (error) {
      const attempts = row.attempts + 1;
      const backoffMs = Math.min(60 * 60_000, 30_000 * 2 ** attempts);
      run(db, 'UPDATE outbox SET attempts = ?, last_error = ?, next_attempt_at = ? WHERE id = ?', [
        attempts,
        (error as Error).message.slice(0, 500),
        new Date(Date.now() + backoffMs).toISOString(),
        row.id,
      ]);
    }
  }
  return rows.length;
}

function deliverEmail(payload: Record<string, unknown>): void {
  const to = String(payload.to ?? '');
  if (!to.includes('@')) throw new Error('invalid recipient');
  if (process.env.PRINTY_EMAIL_TRANSPORT === 'console') {
    // eslint-disable-next-line no-console
    console.log(`[email] to=${to} subject=${String(payload.subject ?? '')}`);
  }
  // Default transport: nothing external is contacted. The row is marked processed so the
  // demo does not accumulate a queue, and the payload remains inspectable in the table.
}

export function outboxStats(db: Db): { pending: number; processed: number; failed: number } {
  const pending = get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM outbox WHERE processed_at IS NULL');
  const processed = get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM outbox WHERE processed_at IS NOT NULL');
  const failed = get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM outbox WHERE attempts >= 5 AND processed_at IS NULL');
  return { pending: pending?.n ?? 0, processed: processed?.n ?? 0, failed: failed?.n ?? 0 };
}
