import type { Db } from '../db/index.js';
import { get, insert } from '../db/index.js';
import { newId } from '../lib/ids.js';
import { nowIso } from '../lib/time.js';
import { renderNotification, type NotificationAudience, type NotificationTemplate } from '../notifications/render.js';

/**
 * Structured notifications: the row stores a template key plus params; the human sentence is
 * rendered per audience at read time so one event can be safe for the customer and still be
 * useful to the manager (the legacy system got this right).
 */
export function notify(
  db: Db,
  input: {
    userId: string | null | undefined;
    audience: NotificationAudience;
    template: NotificationTemplate;
    params?: Record<string, unknown>;
    email?: boolean;
  },
): void {
  if (!input.userId) return;
  const params = input.params ?? {};
  insert(db, 'notifications', {
    id: newId('ntf'),
    user_id: input.userId,
    template_key: input.template,
    params_json: JSON.stringify({ audience: input.audience, params }),
    created_at: nowIso(),
  });
  if (input.email !== false) {
    enqueueEmail(db, input.userId, input.audience, input.template, params);
  }
}

export function enqueueOutbox(db: Db, kind: string, payload: Record<string, unknown>): void {
  insert(db, 'outbox', {
    id: newId('obx'),
    kind,
    payload_json: JSON.stringify(payload),
    attempts: 0,
    next_attempt_at: nowIso(),
    created_at: nowIso(),
  });
}

export function enqueueEmail(
  db: Db,
  userId: string,
  audience: NotificationAudience,
  template: NotificationTemplate,
  params: Record<string, unknown>,
): void {
  const user = get<{ email: string; full_name: string }>(db, 'SELECT email, full_name FROM users WHERE id = ?', [userId]);
  if (!user) return;
  const rendered = renderNotification(template, audience, params);
  enqueueOutbox(db, 'email', {
    to: user.email,
    name: user.full_name,
    subject: rendered.title,
    body: rendered.body,
  });
}

export function listNotifications(db: Db, userId: string, limit = 50) {
  const rows = db
    .prepare(
      `SELECT id, template_key, params_json, read_at, created_at FROM notifications
        WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`,
    )
    .all(userId, limit) as unknown as Array<Record<string, string>>;
  return rows.map((row) => {
    const parsed = JSON.parse(row.params_json || '{}') as {
      audience?: NotificationAudience;
      params?: Record<string, unknown>;
    };
    const rendered = renderNotification(
      row.template_key as NotificationTemplate,
      parsed.audience ?? 'customer',
      parsed.params ?? {},
    );
    return {
      id: row.id,
      template: row.template_key,
      title: rendered.title,
      body: rendered.body,
      read_at: row.read_at,
      created_at: row.created_at,
    };
  });
}
