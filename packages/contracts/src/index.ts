/**
 * Shared request/response contracts.
 *
 * The API validates with these same schemas, so a form and an endpoint cannot drift into
 * disagreeing about what a valid print spec is. They describe the wire format only; money
 * rules stay in @printy/domain.
 */
import { z } from 'zod';

export const printSpecSchema = z.object({
  productCode: z.string().min(1, 'Choose a product'),
  paperCode: z.string().min(1, 'Choose a paper'),
  gsm: z.coerce.number().int().min(60, 'Paper weight must be at least 60gm').max(600),
  sides: z.coerce.number().int().refine((value) => value === 1 || value === 2, 'Choose one or two sides'),
  quantity: z.coerce.number().int().min(1, 'Enter a quantity').max(1_000_000),
  finishing: z.array(z.string()).max(10).default([]),
  speed: z.enum(['standard', 'faster', 'fastest']).default('standard'),
});
export type PrintSpecInput = z.infer<typeof printSpecSchema>;

export const createRequestSchema = z.object({
  spec: printSpecSchema,
  deliveryLocation: z.string().trim().min(3, 'Tell us where to deliver').max(240),
  notes: z.string().trim().max(2000).optional(),
  managerId: z.string().optional(),
});
export type CreateRequestInput = z.infer<typeof createRequestSchema>;

export const sendQuoteSchema = z.object({
  printerId: z.string().min(1, 'Choose a printer'),
  markupCents: z.coerce.number().int().min(0),
  expiresInHours: z.coerce.number().int().min(1).max(168).optional(),
});
export type SendQuoteInput = z.infer<typeof sendQuoteSchema>;

export const signInSchema = z.object({
  email: z.string().trim().email('Enter a valid email'),
  password: z.string().min(1, 'Enter your password'),
});

export const registerSchema = z.object({
  email: z.string().trim().email('Enter a valid email'),
  password: z.string().min(10, 'Use at least 10 characters'),
  fullName: z.string().trim().min(2, 'Enter your name'),
  role: z.enum(['customer', 'manager', 'printer']),
  businessName: z.string().trim().max(160).optional(),
});

export const rateCardEntrySchema = z.object({
  productCode: z.string().min(1),
  paperCode: z.string().min(1),
  gsm: z.coerce.number().int().min(60).max(600),
  sides: z.coerce.number().int().refine((value) => value === 1 || value === 2, 'Choose one or two sides'),
  unitCostCents: z.coerce.number().int().min(0),
  minimumCents: z.coerce.number().int().min(0),
  setupCents: z.coerce.number().int().min(0),
  leadDays: z.coerce.number().int().min(0).max(60),
});
export type RateCardEntryInput = z.infer<typeof rateCardEntrySchema>;

/** Client-side helpers. Money is integer cents end to end; labels are presentation only. */
export function formatKes(cents: number): string {
  return new Intl.NumberFormat('en-KE', {
    style: 'currency',
    currency: 'KES',
    maximumFractionDigits: cents % 100 === 0 ? 0 : 2,
  }).format(cents / 100);
}

export function parseKesToCents(input: string): number | null {
  const cleaned = input.replace(/[^0-9.]/g, '');
  if (!cleaned) return null;
  const value = Number(cleaned);
  if (!Number.isFinite(value)) return null;
  return Math.round(value * 100);
}

export function firstError(error: z.ZodError): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.join('.') || 'form';
    if (!fields[key]) fields[key] = issue.message;
  }
  return fields;
}
