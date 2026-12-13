import { DomainError } from '@printy/domain';
import type { Db } from '../db/index.js';
import { get, insert, run, update } from '../db/index.js';
import { AppError, conflict, forbidden, notFound } from '../lib/errors.js';
import { newId } from '../lib/ids.js';
import { nowIso } from '../lib/time.js';
import { readArtwork, scanStatus, storeArtwork, validateUpload } from '../files/storage.js';
import { recordEvent } from './events.js';
import { notify } from './notifications.js';
import { applyOrderAction, loadOrder, type AuthUser } from './orders.js';

const ARTWORK_APPROVED = 'approved';

export function listArtwork(db: Db, orderId: string, user: AuthUser) {
  const order = loadOrder(db, orderId);
  if (!order) throw notFound('Order not found');
  assertArtworkAccess(order, user);
  const rows = db
    .prepare(
      `SELECT id, version, filename, mime, size_bytes, status, scan_status, review_note, reviewed_at, created_at
         FROM artwork_files WHERE order_id = ? ORDER BY version DESC`,
    )
    .all(orderId) as unknown as Array<Record<string, unknown>>;

  return rows
    .filter((row) => (user.role === 'printer' ? row.status === ARTWORK_APPROVED : row.status !== 'superseded'))
    .map((row) => ({
      id: row.id,
      version: row.version,
      filename: row.filename,
      mime: row.mime,
      size_bytes: row.size_bytes,
      status: row.status,
      scan_status: row.scan_status,
      review_note: row.review_note,
      reviewed_at: row.reviewed_at,
      created_at: row.created_at,
    }));
}

function assertArtworkAccess(order: Awaited<ReturnType<typeof loadOrder>>, user: AuthUser): void {
  if (!order) throw notFound('Order not found');
  if (user.role === 'ops') return;
  if (user.role === 'customer' && order.customer_id === user.id) return;
  if (user.role === 'manager' && order.manager_id === user.id) return;
  if (user.role === 'printer' && order.printer_id === user.id) return;
  throw notFound('Order not found');
}

export function uploadArtwork(
  db: Db,
  mediaDir: string,
  input: { orderId: string; user: AuthUser; filename: string; buffer: Buffer },
) {
  const order = loadOrder(db, input.orderId);
  if (!order) throw notFound('Order not found');
  if (input.user.role !== 'customer' || order.customer_id !== input.user.id) {
    throw forbidden('Only the customer can upload artwork for this order');
  }
  if (['completed', 'cancelled'].includes(order.stage)) {
    throw conflict('order_closed', 'This order is closed');
  }

  const { extension } = validateUpload({ filename: input.filename, buffer: input.buffer });
  const stored = storeArtwork(mediaDir, { buffer: input.buffer, extension });
  const latest = get<{ version: number }>(db, 'SELECT MAX(version) AS version FROM artwork_files WHERE order_id = ?', [
    order.id,
  ]);
  const version = (latest?.version ?? 0) + 1;

  insert(db, 'artwork_files', {
    id: newId('af'),
    order_id: order.id,
    uploader_id: input.user.id,
    version,
    filename: input.filename.slice(0, 200),
    storage_key: stored.storageKey,
    mime: extension === 'pdf' ? 'application/pdf' : extension === 'png' ? 'image/png' : 'image/jpeg',
    size_bytes: stored.sizeBytes,
    sha256: stored.sha256,
    status: 'pending_review',
    scan_status: scanStatus(),
    created_at: nowIso(),
  });

  recordEvent(db, {
    entityType: 'artwork',
    entityId: order.id,
    type: 'artwork_uploaded',
    actorId: input.user.id,
    actorRole: 'customer',
    metadata: { version, size_bytes: stored.sizeBytes },
  });

  notify(db, {
    userId: order.manager_id,
    audience: 'manager',
    template: 'artwork_uploaded',
    params: { order_reference: order.reference, version },
  });

  return { id: latestArtworkId(db, order.id), version, status: 'pending_review' };
}

function latestArtworkId(db: Db, orderId: string): string | undefined {
  return get<{ id: string }>(db, 'SELECT id FROM artwork_files WHERE order_id = ? ORDER BY version DESC LIMIT 1', [orderId])?.id;
}

export function reviewArtwork(
  db: Db,
  input: { fileId: string; manager: AuthUser; decision: 'approve' | 'changes' | 'reject'; note?: string },
) {
  const file = get<Record<string, string | number>>(db, 'SELECT * FROM artwork_files WHERE id = ?', [input.fileId]);
  if (!file) throw notFound('Artwork not found');
  const order = loadOrder(db, String(file.order_id));
  if (!order) throw notFound('Order not found');
  if (input.manager.role !== 'manager' || order.manager_id !== input.manager.id) {
    throw forbidden('Only the assigned manager can review artwork');
  }
  if (file.status === 'superseded') throw conflict('artwork_superseded', 'A newer version has replaced this file');
  if (input.decision !== 'approve' && !input.note?.trim()) {
    throw new AppError(400, 'note_required', 'Tell the customer what needs to change', { note: 'Add a short note' });
  }

  const status = input.decision === 'approve' ? 'approved' : input.decision === 'changes' ? 'changes_requested' : 'rejected';
  update(db, 'artwork_files', 'id', input.fileId, {
    status,
    review_note: input.note ?? null,
    reviewed_by: input.manager.id,
    reviewed_at: nowIso(),
  });

  if (status === 'approved') {
    run(db, "UPDATE artwork_files SET status = 'superseded' WHERE order_id = ? AND id <> ? AND status = 'approved'", [
      order.id,
      input.fileId,
    ]);
  }

  recordEvent(db, {
    entityType: 'artwork',
    entityId: order.id,
    type: `artwork_${status}`,
    actorId: input.manager.id,
    actorRole: 'manager',
    metadata: { file_id: input.fileId, note: input.note ?? '' },
  });

  if (status === 'approved') {
    if (order.stage === 'awaiting_artwork') {
      applyOrderAction({
        db,
        order,
        user: input.manager,
        action: 'artwork_approved',
        expectedRevision: order.revision,
      });
    }
    notify(db, {
      userId: order.customer_id,
      audience: 'customer',
      template: 'artwork_approved',
      params: { order_reference: order.reference },
    });
  } else {
    notify(db, {
      userId: order.customer_id,
      audience: 'customer',
      template: 'artwork_changes_requested',
      params: { order_reference: order.reference, note: input.note ?? '' },
    });
  }

  return { id: input.fileId, status };
}

export function artworkForDownload(
  db: Db,
  mediaDir: string,
  input: { fileId: string; user: AuthUser },
): { buffer: Buffer; filename: string; mime: string } {
  const file = get<Record<string, string | number>>(db, 'SELECT * FROM artwork_files WHERE id = ?', [input.fileId]);
  if (!file) throw notFound('File not found');
  const order = loadOrder(db, String(file.order_id));
  if (!order) throw notFound('File not found');
  assertArtworkAccess(order, input.user);
  if (input.user.role === 'printer') {
    if (order.printer_id !== input.user.id) throw notFound('File not found');
    if (file.status !== 'approved') throw forbidden('Only approved artwork can be opened by the printer');
  }
  const buffer = readArtwork(mediaDir, String(file.storage_key));
  return { buffer, filename: String(file.filename), mime: String(file.mime) };
}

export function waiverArtworkWorkflow(db: Db, orderId: string): string | null {
  const order = loadOrder(db, orderId);
  if (!order) return null;
  const approved = get<{ n: number }>(
    db,
    "SELECT COUNT(*) AS n FROM artwork_files WHERE order_id = ? AND status = 'approved'",
    [orderId],
  );
  return (approved?.n ?? 0) > 0 ? 'approved' : 'pending';
}
