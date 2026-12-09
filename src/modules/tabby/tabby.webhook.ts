import crypto from 'crypto';
import { Request, Response, Router } from 'express';
import logger from '../../config/logger';
import { decryptSecret } from '../ai-credentials/secret-box';
import { tabbyRepository } from './tabby.repository';
import { applyTabbyOutcomeToPosRequest } from './tabby.pos-link';
import { applyTabbyOutcomeToHold } from './tabby.online';
import { normalizeStatus, syncPaymentFromTabby } from './tabby.sync';
import { TabbyPaymentRow } from './tabby.types';

// Must match the header title we register with Tabby in tabby.service.ts.
const AUTH_HEADER = 'x-auth-key';

/** Constant-time compare that also hides length differences. */
function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/** A readable label for logs and the audit table. Never used for accounting. */
function eventType(body: any): string {
  const status = String(body?.status ?? '').toLowerCase();
  const captures = Array.isArray(body?.captures) ? body.captures.length : 0;
  const refunds = Array.isArray(body?.refunds) ? body.refunds.length : 0;
  if (status === 'closed') return refunds > 0 ? 'refunded' : 'closed';
  if (status === 'authorized') return captures > 0 ? 'captured' : 'authorized';
  return status || 'updated';
}

/** Same id + same status + same capture/refund counts = the same event delivered again. */
function dedupeKey(body: any): string {
  const captures = Array.isArray(body?.captures) ? body.captures.length : 0;
  const refunds = Array.isArray(body?.refunds) ? body.refunds.length : 0;
  return `${body?.id}:${String(body?.status ?? '').toLowerCase()}:${captures}:${refunds}:${body?.closed_at ?? ''}`;
}

/**
 * Brings our records in line with Tabby for one payment, then feeds the outcome to
 * the POS request. Safe to call any number of times (webhook redelivery, scheduler).
 */
export async function processTabbyPayment(row: TabbyPaymentRow): Promise<void> {
  // Tabby is asked directly: the webhook body only says "something changed for this id".
  const { row: synced, live } = await syncPaymentFromTabby(row);
  await applyTabbyOutcomeToPosRequest(synced, live);
  // An online booking waits on a slot hold instead of a POS request; at most one of these applies.
  await applyTabbyOutcomeToHold(synced, live);
}

async function handleEvent(eventId: string, row: TabbyPaymentRow): Promise<void> {
  try {
    await processTabbyPayment(row);
    await tabbyRepository.markWebhookEvent(eventId, 'PROCESSED');
  } catch (err: any) {
    // Left FAILED, not lost: the scheduler re-runs unfinished events.
    logger.warn('[tabby-webhook] processing failed', { eventId, tabbyPaymentId: row.tabby_payment_id, message: err?.message });
    await tabbyRepository.markWebhookEvent(eventId, 'FAILED', err?.message).catch(() => undefined);
  }
}

/** Re-run an event the first attempt did not finish. Used by the scheduler. */
export async function retryWebhookEvent(eventId: string, tabbyPaymentId: string): Promise<void> {
  const row = await tabbyRepository.findPaymentByTabbyId(tabbyPaymentId);
  if (!row) {
    await tabbyRepository.markWebhookEvent(eventId, 'IGNORED', 'no matching payment');
    return;
  }
  await handleEvent(eventId, row);
}

/** Exported for tests; mounted as POST /webhook below. */
export async function webhookHandler(req: Request, res: Response): Promise<Response | void> {
  const body = req.body as any;
  const paymentId = typeof body?.id === 'string' ? body.id.trim() : '';
  if (!paymentId) return res.status(400).json({ success: false, message: 'Missing payment id' });

  // The salon is NEVER read from the payload: it comes from our own record of this
  // payment, so a forged body cannot point at someone else's salon.
  const row = await tabbyRepository.findPaymentByTabbyId(paymentId);
  if (!row) {
    // The webhook can beat our own save of the session response. A non-200 makes
    // Tabby retry later, by which time the row exists. (Unknown ids stay 404 forever,
    // which is harmless: Tabby gives up after its retries.)
    return res.status(404).json({ success: false, message: 'Unknown payment' });
  }

  // Authenticate against THIS salon's secret, for the environment the payment was made in.
  const cfg = await tabbyRepository.findConfig(row.salon_id, row.environment);
  let expected: string | null = null;
  try {
    expected = cfg?.encrypted_webhook_secret ? decryptSecret(cfg.encrypted_webhook_secret) : null;
  } catch { expected = null; }
  const supplied = req.header(AUTH_HEADER) ?? '';
  if (!expected || !supplied || !safeEqual(supplied, expected)) {
    logger.warn('[tabby-webhook] rejected: bad or missing auth header', { salonId: row.salon_id });
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }

  // `is_test` must agree with the environment we created the payment in.
  if (typeof body?.is_test === 'boolean' && body.is_test !== (row.environment === 'TEST')) {
    logger.warn('[tabby-webhook] environment mismatch', { salonId: row.salon_id });
    return res.status(409).json({ success: false, message: 'Environment mismatch' });
  }

  const stored = await tabbyRepository.insertWebhookEvent(
    row.salon_id, paymentId, eventType(body), body, dedupeKey(body),
  );

  // Duplicate of something already finished: acknowledge and do nothing.
  if (!stored.inserted && (stored.processing_status === 'PROCESSED' || stored.processing_status === 'IGNORED')) {
    return res.status(200).json({ success: true, duplicate: true });
  }
  // Not a status we model: keep the audit row, nothing to do.
  if (!normalizeStatus(body?.status)) {
    await tabbyRepository.markWebhookEvent(stored.id, 'IGNORED', 'unrecognised status');
    return res.status(200).json({ success: true });
  }

  // Acknowledge first (Tabby wants a fast 200), then do the real work.
  res.status(200).json({ success: true });
  void handleEvent(stored.id, row);
}

const router = Router();
router.post('/webhook', (req, res) => {
  webhookHandler(req, res).catch((err) => {
    logger.error('[tabby-webhook] unexpected error', { message: err?.message });
    if (!res.headersSent) res.status(500).json({ success: false, message: 'Internal error' });
  });
});

export default router;
