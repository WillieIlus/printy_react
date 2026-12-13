import type { Db } from '../db/index.js';
import { insert, run } from '../db/index.js';
import { newId } from '../lib/ids.js';
import { nowIso } from '../lib/time.js';

export interface EventInput {
  entityType: 'order' | 'quote' | 'request' | 'payment' | 'assignment' | 'artwork' | 'payout' | 'user';
  entityId: string;
  type: string;
  actorId?: string | null;
  actorRole: string;
  fromState?: string | null;
  toState?: string | null;
  metadata?: Record<string, unknown>;
}

/** Append-only audit trail for domain state changes. Written in the caller's transaction. */
export function recordEvent(db: Db, event: EventInput): void {
  insert(db, 'events', {
    id: newId('evt'),
    entity_type: event.entityType,
    entity_id: event.entityId,
    type: event.type,
    actor_id: event.actorId ?? null,
    actor_role: event.actorRole,
    from_state: event.fromState ?? null,
    to_state: event.toState ?? null,
    metadata_json: JSON.stringify(event.metadata ?? {}),
    created_at: nowIso(),
  });
}

export function recordAudit(
  db: Db,
  input: {
    actorId: string | null;
    action: string;
    entityType: string;
    entityId?: string | null;
    reason?: string | null;
    metadata?: Record<string, unknown>;
  },
): void {
  insert(db, 'audit_log', {
    id: newId('aud'),
    actor_id: input.actorId,
    action: input.action,
    entity_type: input.entityType,
    entity_id: input.entityId ?? null,
    reason: input.reason ?? null,
    metadata_json: JSON.stringify(input.metadata ?? {}),
    created_at: nowIso(),
  });
}

export function listEvents(db: Db, entityType: string, entityId: string, audience: 'customer' | 'manager' | 'printer' | 'ops') {
  const rows = db
    .prepare(
      `SELECT id, type, actor_role, from_state, to_state, metadata_json, created_at
         FROM events WHERE entity_type = ? AND entity_id = ? ORDER BY created_at ASC, id ASC`,
    )
    .all(entityType, entityId) as unknown as Array<Record<string, string>>;

  return rows.map((row) => ({
    id: row.id,
    type: row.type ?? '',
    actor_role: audience === 'customer' || audience === 'printer' ? undefined : row.actor_role,
    from_state: row.from_state ?? null,
    to_state: row.to_state ?? null,
    metadata: JSON.parse(row.metadata_json || '{}') as Record<string, unknown>,
    created_at: row.created_at,
  }));
}

export function unreadCount(db: Db, userId: string): number {
  const row = db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL').get(userId) as
    | { n: number }
    | undefined;
  return row?.n ?? 0;
}

export function markNotificationsRead(db: Db, userId: string): void {
  run(db, 'UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', [nowIso(), userId]);
}
