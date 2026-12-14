import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../app.js';
import { all, get, insert, run, update } from '../db/index.js';
import { AppError, conflict, notFound } from '../lib/errors.js';
import { newId } from '../lib/ids.js';
import { nowIso } from '../lib/time.js';
import { requireRole } from './helpers.js';
import { applyOrderAction, loadOrder, orderDetail } from '../services/orders.js';
import { loadRateCard } from '../services/quotes.js';
import { listOffersForPrinter, respondToOffer } from '../services/assignments.js';
import { listArtwork } from '../services/artwork.js';
import { listPayoutsForParty } from '../services/payouts.js';

const rateCardEntry = z.object({
  productCode: z.string().min(1),
  paperCode: z.string().min(1),
  gsm: z.coerce.number().int().min(60).max(600),
  sides: z.union([z.literal(1), z.literal(2)]),
  unitCostCents: z.coerce.number().int().min(0),
  minimumCents: z.coerce.number().int().min(0).default(0),
  setupCents: z.coerce.number().int().min(0).default(0),
  leadDays: z.coerce.number().int().min(0).max(60).default(3),
});

export async function registerPrinterRoutes(app: FastifyInstance, context: AppContext): Promise<void> {
  const { db } = context;

  app.get('/api/printer/profile', async (request) => {
    const user = requireRole(request, 'printer');
    const profile = get<Record<string, string | number>>(db, 'SELECT * FROM printer_profiles WHERE user_id = ?', [user.id]);
    const rateCard = loadRateCard(db, user.id);
    const draft = get<Record<string, string | number>>(
      db,
      "SELECT id, version, status FROM rate_cards WHERE printer_id = ? ORDER BY version DESC LIMIT 1",
      [user.id],
    );
    return { profile, published_rate_card: rateCard, rate_card_meta: draft ?? null };
  });

  app.post('/api/printer/profile', async (request) => {
    const user = requireRole(request, 'printer');
    const body = z
      .object({
        shopName: z.string().trim().min(2).max(160),
        contactPhone: z.string().trim().max(30).optional(),
        maxSheetWidthMm: z.coerce.number().int().min(0).max(2000).optional(),
        maxSheetHeightMm: z.coerce.number().int().min(0).max(3000).optional(),
        minGsm: z.coerce.number().int().min(0).max(600).optional(),
        maxGsm: z.coerce.number().int().min(0).max(600).optional(),
        finishingCodes: z.array(z.string().max(40)).max(20).optional(),
      })
      .parse(request.body ?? {});
    update(db, 'printer_profiles', 'user_id', user.id, {
      shop_name: body.shopName,
      contact_phone: body.contactPhone ?? '',
      max_sheet_width_mm: body.maxSheetWidthMm ?? 0,
      max_sheet_height_mm: body.maxSheetHeightMm ?? 0,
      min_gsm: body.minGsm ?? 0,
      max_gsm: body.maxGsm ?? 0,
      finishing_codes: JSON.stringify(body.finishingCodes ?? []),
      updated_at: nowIso(),
    });
    return { saved: true };
  });

  app.get('/api/printer/rate-card', async (request) => {
    const user = requireRole(request, 'printer');
    const published = loadRateCard(db, user.id);
    const entries = all<Record<string, string | number>>(
      db,
      `SELECT e.* FROM rate_card_entries e
         JOIN rate_cards c ON c.id = e.rate_card_id
        WHERE c.printer_id = ? AND c.status = 'published'`,
      [user.id],
    );
    return { rate_card: published, entries };
  });

  app.put('/api/printer/rate-card', async (request, reply) => {
    const user = requireRole(request, 'printer');
    const body = z
      .object({
        entries: z.array(rateCardEntry).min(1, 'Add at least one rate').max(50),
        finishing: z
          .array(
            z.object({
              code: z.string().min(1).max(40),
              label: z.string().min(1).max(80),
              basis: z.enum(['per_unit', 'flat']),
              unitPriceCents: z.coerce.number().int().min(0),
              minimumCents: z.coerce.number().int().min(0).default(0),
            }),
          )
          .max(20)
          .default([]),
        speeds: z
          .array(z.object({ code: z.enum(['standard', 'faster', 'fastest']), multiplier: z.coerce.number().min(1).max(5) }))
          .default([{ code: 'standard', multiplier: 1 }]),
        publish: z.boolean().default(false),
      })
      .parse(request.body ?? {});

    // Kenyan retail prices are whole shillings and M-Pesa cannot carry cents, so a rate that
    // is not a multiple of 100 would fail later at quote time. Reject it at the boundary.
    const fractional = body.entries.find(
      (entry) =>
        entry.unitCostCents % 100 !== 0 || entry.minimumCents % 100 !== 0 || entry.setupCents % 100 !== 0,
    );
    if (fractional) {
      throw new AppError(400, 'rate_not_whole_shillings', 'Rate card prices must be whole shillings', {
        entries: `${fractional.productCode} / ${fractional.paperCode} has a price with cents`,
      });
    }

    const latest = get<{ version: number }>(db, 'SELECT MAX(version) AS version FROM rate_cards WHERE printer_id = ?', [user.id]);
    const version = (latest?.version ?? 0) + 1;
    const cardId = newId('rc');
    insert(db, 'rate_cards', {
      id: cardId,
      printer_id: user.id,
      version,
      status: body.publish ? 'published' : 'draft',
      created_at: nowIso(),
      published_at: body.publish ? nowIso() : null,
    });
    for (const entry of body.entries) {
      insert(db, 'rate_card_entries', {
        id: newId('rce'),
        rate_card_id: cardId,
        product_code: entry.productCode,
        paper_code: entry.paperCode,
        gsm: entry.gsm,
        sides: entry.sides,
        unit_cost_cents: entry.unitCostCents,
        minimum_cents: entry.minimumCents,
        setup_cents: entry.setupCents,
        lead_days: entry.leadDays,
      });
    }
    for (const finishing of body.finishing) {
      insert(db, 'finishing_rates', {
        id: newId('fin'),
        rate_card_id: cardId,
        code: finishing.code,
        label: finishing.label,
        basis: finishing.basis,
        unit_price_cents: finishing.unitPriceCents,
        minimum_cents: finishing.minimumCents,
      });
    }
    for (const speed of body.speeds) {
      insert(db, 'speed_offers', {
        rate_card_id: cardId,
        code: speed.code,
        multiplier_per_mille: Math.round(speed.multiplier * 1000),
      });
    }
    if (body.publish) {
      run(db, "UPDATE rate_cards SET status = 'superseded' WHERE printer_id = ? AND id <> ? AND status = 'published'", [
        user.id,
        cardId,
      ]);
    }
    return reply.status(201).send({ id: cardId, version, status: body.publish ? 'published' : 'draft' });
  });

  app.post('/api/printer/go-live', async (request) => {
    const user = requireRole(request, 'printer');
    const profile = get<{ verification_status: string }>(db, 'SELECT verification_status FROM printer_profiles WHERE user_id = ?', [user.id]);
    if (!profile) throw notFound('Printer profile not found');
    if (profile.verification_status !== 'verified') {
      throw conflict('not_verified', 'Printy must verify your shop before you can go live');
    }
    const card = get<{ id: string }>(db, "SELECT id FROM rate_cards WHERE printer_id = ? AND status = 'published'", [user.id]);
    if (!card) throw conflict('rate_card_missing', 'Publish a rate card before going live');
    update(db, 'printer_profiles', 'user_id', user.id, { live_status: 'live', updated_at: nowIso() });
    return { live: true };
  });

  app.post('/api/printer/pause', async (request) => {
    const user = requireRole(request, 'printer');
    update(db, 'printer_profiles', 'user_id', user.id, { live_status: 'paused', updated_at: nowIso() });
    return { live: false };
  });

  app.get('/api/printer/offers', async (request) => {
    const user = requireRole(request, 'printer');
    return listOffersForPrinter(db, user.id);
  });

  app.post('/api/printer/offers/:id/respond', async (request) => {
    const user = requireRole(request, 'printer');
    const { id } = request.params as { id: string };
    const body = z
      .object({ decision: z.enum(['accept', 'decline']), reason: z.string().max(500).optional() })
      .parse(request.body ?? {});
    return respondToOffer(db, { assignmentId: id, printer: user, decision: body.decision, reason: body.reason });
  });

  app.get('/api/printer/assignments', async (request) => {
    const user = requireRole(request, 'printer');
    const rows = all<{ id: string }>(
      db,
      `SELECT DISTINCT o.id FROM orders o JOIN assignments a ON a.order_id = o.id
        WHERE a.printer_id = ? AND a.status IN ('accepted','in_progress','completed')
        ORDER BY o.created_at DESC LIMIT 50`,
      [user.id],
    );
    return rows
      .map((row) => loadOrder(db, row.id))
      .filter((row): row is NonNullable<typeof row> => Boolean(row))
      .map((row) => orderDetail(db, row, { user }));
  });

  app.get('/api/printer/assignments/:id', async (request) => {
    const user = requireRole(request, 'printer');
    const { id } = request.params as { id: string };
    const order = loadOrder(db, id);
    if (!order) throw notFound('Job not found');
    const assignment = get<{ printer_id: string; payout_cents: number; status: string }>(
      db,
      "SELECT printer_id, payout_cents, status FROM assignments WHERE order_id = ? AND status IN ('offered','accepted','in_progress','completed')",
      [id],
    );
    if (!assignment || assignment.printer_id !== user.id) throw notFound('Job not found');
    return orderDetail(db, order, { user });
  });

  app.post('/api/printer/orders/:id/actions', async (request, reply) => {
    const user = requireRole(request, 'printer');
    const { id } = request.params as { id: string };
    const body = z
      .object({
        action: z.enum([
          'start_production',
          'finish_printing',
          'finish_finishing',
          'quality_passed',
          'quality_failed',
          'dispatch',
          'raise_dispute',
        ]),
        expectedRevision: z.coerce.number().int().min(0),
        reason: z.string().max(1000).optional(),
        idempotencyKey: z.string().max(120).optional(),
      })
      .parse(request.body ?? {});

    const order = loadOrder(db, id);
    if (!order) throw notFound('Job not found');
    const assignment = get<{ printer_id: string; status: string }>(
      db,
      "SELECT printer_id, status FROM assignments WHERE order_id = ? AND status IN ('accepted','in_progress','completed')",
      [id],
    );
    if (!assignment || assignment.printer_id !== user.id) throw notFound('Job not found');

    // Idempotent by (order, action, revision): a double click returns the same result.
    const replay = body.idempotencyKey
      ? get<{ response_json: string }>(db, 'SELECT response_json FROM idempotency_keys WHERE key = ?', [body.idempotencyKey])
      : undefined;
    if (replay) return reply.send(JSON.parse(replay.response_json));

    const result = applyOrderAction({
      db,
      order,
      user,
      action: body.action,
      expectedRevision: body.expectedRevision,
      reason: body.reason,
    });

    if (body.action === 'quality_passed' || body.action === 'dispatch' || body.action === 'start_production') {
      run(
        db,
        "UPDATE assignments SET status = CASE WHEN ? = 'start_production' THEN 'in_progress' WHEN ? = 'dispatch' THEN 'completed' ELSE status END, updated_at = ? WHERE order_id = ? AND printer_id = ? AND status IN ('accepted','in_progress')",
        [body.action, body.action, nowIso(), id, user.id],
      );
    }

    const payload = {
      stage: result.stage,
      revision: result.revision,
      message: result.message,
      handover_code: result.handoverCode ?? null,
      order: orderDetail(db, result.order, { user }),
    };
    if (body.idempotencyKey) {
      insert(db, 'idempotency_keys', {
        key: body.idempotencyKey,
        user_id: user.id,
        endpoint: `POST /api/printer/orders/${id}/actions`,
        request_hash: JSON.stringify(body).slice(0, 500),
        response_json: JSON.stringify(payload),
        status_code: 200,
        created_at: nowIso(),
      });
    }
    return reply.send(payload);
  });

  app.get('/api/printer/orders/:id/artwork', async (request) => {
    const user = requireRole(request, 'printer');
    const { id } = request.params as { id: string };
    const order = loadOrder(db, id);
    if (!order || order.printer_id !== user.id) throw notFound('Job not found');
    return listArtwork(db, id, user);
  });

  app.get('/api/printer/payouts', async (request) => {
    const user = requireRole(request, 'printer');
    const payouts = listPayoutsForParty(db, user.id);
    const totalPaid = payouts.filter((p) => p.status === 'paid').reduce((sum, p) => sum + p.amount_cents, 0);
    const totalDue = payouts.filter((p) => p.status === 'due').reduce((sum, p) => sum + p.amount_cents, 0);
    return { payouts, total_paid_cents: totalPaid, total_due_cents: totalDue };
  });
}
