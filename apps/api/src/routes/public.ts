import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { SAMPLE_RATE_CARD, estimateRange, type PrintSpec } from '@printy/domain';
import type { AppContext } from '../app.js';
import { clientIp } from '../app.js';
import { get } from '../db/index.js';
import { notFound } from '../lib/errors.js';
import { loadRateCard } from '../services/quotes.js';
import { sealPublicToken, openPublicToken } from '../services/public-tokens.js';

const specSchema = z.object({
  productCode: z.string().min(1),
  paperCode: z.string().min(1),
  gsm: z.coerce.number().int().min(60).max(600),
  sides: z.union([z.literal(1), z.literal(2)]),
  quantity: z.coerce.number().int().min(1).max(1_000_000),
  finishing: z.array(z.string()).max(10).default([]),
  speed: z.enum(['standard', 'faster', 'fastest']).default('standard'),
});

export const CATALOGUE = {
  products: [
    { code: 'business-cards', label: 'Business cards', detail: '90 × 55 mm' },
    { code: 'flyers-a5', label: 'Flyers A5', detail: '148 × 210 mm' },
    { code: 'flyers-a4', label: 'Flyers A4', detail: '210 × 297 mm' },
    { code: 'posters-a3', label: 'Posters A3', detail: '297 × 420 mm' },
    { code: 'brochures-a4', label: 'Brochures A4', detail: 'Folded, 4 pages' },
  ],
  papers: [
    { code: 'gloss', label: 'Gloss art paper' },
    { code: 'silk', label: 'Silk art paper' },
    { code: 'bond', label: 'Bond paper' },
  ],
  gsm: [100, 130, 150, 170, 250, 300, 350],
  finishing: [
    { code: 'lamination-matt', label: 'Matt lamination' },
    { code: 'lamination-gloss', label: 'Gloss lamination' },
    { code: 'crease-fold', label: 'Crease and fold' },
    { code: 'cutting', label: 'Cutting' },
  ],
  speeds: [
    { code: 'standard', label: 'Standard' },
    { code: 'faster', label: 'Faster' },
    { code: 'fastest', label: 'Fastest' },
  ],
} as const;

export async function registerPublicRoutes(app: FastifyInstance, context: AppContext): Promise<void> {
  const { db, config, limiter } = context;

  app.get('/api/public/catalogue', async () => CATALOGUE);

  /**
   * Indicative range from the published sample card. Deliberately a range: a rate card
   * cannot price a bespoke spec, and the legacy "exact" price produced KES 0.00 for
   * jobs that had no matching rate.
   */
  app.post('/api/public/estimate', async (request, reply) => {
    const ip = clientIp(request, config.trustedProxies);
    limiter.hit(`estimate:${ip}`, 120, 60_000);
    const spec = specSchema.parse(request.body ?? {}) as PrintSpec;
    const range = estimateRange(spec, SAMPLE_RATE_CARD);
    if (!range.matched) {
      return reply.send({
        matched: false,
        message: 'This combination is not on our published card. Request a quote and a manager will price it.',
      });
    }
    return reply.send({
      matched: true,
      low_cents: range.lowCents,
      high_cents: range.highCents,
      currency: 'KES',
      note: 'Indicative range from published rates. Your manager confirms the final price.',
    });
  });

  /** Public quote page. Read-only: accepting requires a signed-in customer. */
  app.get('/api/public/quotes/:token', async (request, reply) => {
    const ip = clientIp(request, config.trustedProxies);
    limiter.hit(`public-quote:${ip}`, 60, 60_000);
    const { token } = request.params as { token: string };
    const payload = openPublicToken(token, config.callbackSecret);
    if (!payload) throw notFound('This quote link is not valid');

    const quote = get<Record<string, string | number>>(
      db,
      `SELECT q.id, q.version, q.status, q.client_total_cents, q.ready_by, q.expires_at,
              f.policy_version, r.reference AS request_reference, r.quantity, r.product_code,
              r.spec_json, u.full_name AS manager_name, mp.verification_status,
              (SELECT COUNT(*) FROM quotes q2 WHERE q2.request_id = q.request_id AND q2.version > q.version) AS newer_versions
         FROM quotes q
         JOIN requests r ON r.id = q.request_id
         JOIN quote_financials f ON f.quote_id = q.id
         JOIN users u ON u.id = q.manager_id
         LEFT JOIN manager_profiles mp ON mp.user_id = q.manager_id
        WHERE q.id = ?`,
      [payload.quoteId],
    );
    if (!quote) throw notFound('This quote link is not valid');

    const lines = db
      .prepare('SELECT label, amount_cents FROM quote_lines WHERE quote_id = ? ORDER BY position')
      .all(String(quote.id)) as unknown as Array<{ label: string; amount_cents: number }>;

    return reply.send({
      quote_id: quote.id,
      version: quote.version,
      status: Number(quote.newer_versions) > 0 ? 'superseded' : quote.status,
      total_cents: quote.client_total_cents,
      currency: 'KES',
      ready_by: quote.ready_by,
      expires_at: quote.expires_at,
      manager: { name: quote.manager_name, verified: quote.verification_status === 'verified' },
      request: {
        reference: quote.request_reference,
        product_code: quote.product_code,
        quantity: quote.quantity,
        spec: JSON.parse(String(quote.spec_json)) as Record<string, unknown>,
      },
      lines,
      can_accept: quote.status === 'sent' && Number(quote.newer_versions) === 0,
    });
  });

  app.get('/api/public/quotes/:token/link', async (request, reply) => {
    const { token } = request.params as { token: string };
    const payload = openPublicToken(token, config.callbackSecret);
    if (!payload) throw notFound('This quote link is not valid');
    return reply.send({ token: sealPublicToken(payload.quoteId, config.callbackSecret) });
  });

  /** Public tracking by order reference. Shows stage and dates only — no people, no money. */
  app.get('/api/public/track/:reference', async (request, reply) => {
    const ip = clientIp(request, config.trustedProxies);
    limiter.hit(`track:${ip}`, 200, 3600_000);
    const { reference } = request.params as { reference: string };
    limiter.hit(`track-ref:${ip}:${reference}`, 20, 60_000);

    const order = get<Record<string, string | number>>(
      db,
      `SELECT o.reference, o.stage, o.created_at, o.ready_by, o.dispatched_at, o.delivered_at, o.completed_at,
              r.product_code, r.quantity
         FROM orders o JOIN requests r ON r.id = o.request_id
        WHERE o.reference = ?`,
      [reference.trim().toUpperCase()],
    );
    if (!order) throw notFound('We could not find an order with that reference');

    return reply.send({
      reference: order.reference,
      stage: order.stage,
      product: order.product_code,
      quantity: order.quantity,
      ready_by: order.ready_by,
      created_at: order.created_at,
      dispatched_at: order.dispatched_at,
      delivered_at: order.delivered_at,
      completed_at: order.completed_at,
    });
  });
}
