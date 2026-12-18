/**
 * One event, several audiences. Every string here is written so that it is true for the
 * audience receiving it: the customer never learns a shop's name, the printer never learns
 * the customer's price.
 */
export type NotificationAudience = 'customer' | 'manager' | 'printer' | 'ops';

export type NotificationTemplate =
  | 'request_received'
  | 'quote_sent'
  | 'quote_revised'
  | 'quote_change_requested'
  | 'quote_accepted'
  | 'quote_declined'
  | 'payment_awaiting'
  | 'payment_verified'
  | 'payment_needs_review'
  | 'artwork_uploaded'
  | 'artwork_approved'
  | 'artwork_changes_requested'
  | 'offer_received'
  | 'offer_accepted'
  | 'offer_declined'
  | 'production_update'
  | 'dispatched'
  | 'delivered'
  | 'completed'
  | 'payout_released'
  | 'dispute_opened'
  | 'dispute_resolved';

export interface Rendered {
  title: string;
  body: string;
}

const money = (cents: unknown): string => {
  const value = Number(cents ?? 0);
  const shillings = Math.floor(Math.abs(value) / 100);
  return `KES ${String(shillings).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
};

const ref = (value: unknown): string => String(value ?? '');

export function renderNotification(
  template: NotificationTemplate,
  audience: NotificationAudience,
  params: Record<string, unknown>,
): Rendered {
  const order = ref(params.order_reference);
  const stage = ref(params.stage_label);
  switch (template) {
    case 'request_received':
      return {
        title: 'We have your request',
        body: `Your request ${ref(params.request_reference)} was received. Your manager will send one clear price with a ready-by date.`,
      };
    case 'quote_sent':
      return audience === 'customer'
        ? {
            title: 'Your quote is ready',
            body: `${ref(params.manager_name)} quoted ${money(params.total_cents)} for ${ref(params.summary)}. The price is valid until ${ref(params.expires_label)} and will not change after you accept.`,
          }
        : {
            title: 'Quote sent',
            body: `The quote for ${ref(params.request_reference)} was sent to your customer.`,
          };
    case 'quote_revised':
      return {
        title: 'Your quote was updated',
        body: `A new version of your quote (version ${ref(params.version)}) is ready: ${money(params.total_cents)}. Accept the latest version to continue.`,
      };
    case 'quote_change_requested':
      return {
        title: 'Your customer asked for a change',
        body: `A change was requested on ${ref(params.request_reference)}: ${ref(params.note)}`,
      };
    case 'quote_accepted':
      return {
        title: 'Quote accepted',
        body: `Your customer accepted ${money(params.total_cents)} for ${ref(params.order_reference)}.`,
      };
    case 'quote_declined':
      return { title: 'Quote declined', body: 'The customer declined this quote.' };
    case 'payment_awaiting':
      return {
        title: 'Confirm your payment',
        body: `Check your phone for the M-Pesa prompt for ${money(params.total_cents)}. We will only start work once the payment is verified.`,
      };
    case 'payment_verified':
      return audience === 'customer'
        ? {
            title: 'Payment verified',
            body: `We verified ${money(params.amount_cents)} for ${order}. Receipt ${ref(params.receipt)}. Your order is confirmed.`,
          }
        : {
            title: 'Payment verified',
            body: `Payment for ${order} was verified by the provider.`,
          };
    case 'payment_needs_review':
      return {
        title: 'Payment needs a check',
        body: `A payment for ${order} did not match the expected amount. Printy is reviewing it; no work has started.`,
      };
    case 'artwork_uploaded':
      return {
        title: 'Artwork received',
        body: `Artwork version ${ref(params.version)} was uploaded for ${order}. Your manager will review it before printing.`,
      };
    case 'artwork_approved':
      return { title: 'Artwork approved', body: `Artwork for ${order} is approved and print-ready.` };
    case 'artwork_changes_requested':
      return {
        title: 'Artwork needs a change',
        body: `Your manager asked for a change: ${ref(params.note)}. Upload a new version to keep the order moving.`,
      };
    case 'offer_received':
      return {
        title: 'A job is available',
        body: `A ${ref(params.summary)} job is offered to you for ${money(params.payout_cents)}, due ${ref(params.ready_by_label)}. Accept or decline before the offer expires.`,
      };
    case 'offer_accepted':
      return { title: 'Printer confirmed', body: `A printer accepted ${order}. Production will start shortly.` };
    case 'offer_declined':
      return { title: 'Printer declined', body: `The printer declined ${order}. Choose another printer to continue.` };
    case 'production_update':
      return { title: stage || 'Order update', body: `${order} is now: ${stage}.` };
    case 'dispatched':
      return audience === 'customer'
        ? {
            title: 'Your order is on the way',
            body: `${order} has been dispatched. When it arrives, enter the delivery code from the parcel to confirm you received it.`,
          }
        : { title: 'Dispatched', body: `${order} was marked dispatched.` };
    case 'delivered':
      return { title: 'Delivery confirmed', body: `${order} was confirmed as received.` };
    case 'completed':
      return { title: 'Order complete', body: `${order} is complete. Thank you for using Printy.` };
    case 'payout_released':
      return {
        title: 'Payout released',
        body: `${money(params.amount_cents)} for ${order} has been released to you.`,
      };
    case 'dispute_opened':
      return { title: 'A problem was reported', body: `A problem was reported on ${order}. Printy is reviewing it.` };
    case 'dispute_resolved':
      return { title: 'Review finished', body: `Printy finished reviewing ${order}: ${ref(params.outcome)}.` };
    default:
      return { title: 'Printy update', body: `${order} was updated.` };
  }
}
