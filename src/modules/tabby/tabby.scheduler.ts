// ============================================================
// SalonOx — Tabby reconciliation scheduler
// ============================================================
// The webhook is the fast path, but it can be missed (server restart, Tabby
// retries exhausted, customer closed the browser). This sweep is the safety net:
//   1. re-runs webhook events that were stored but never finished;
//   2. finds AUTHORIZED payments nobody captured and captures them (Tabby only
//      pays out CLOSED payments, and may auto-capture after 21 days);
//   3. asks Tabby about sessions still CREATED long after Tabby's own expiry;
//   4. cancels in-store (POS) QR sessions the customer never completed, after
//      the 300 second timeout. Only a CREATED session is ever cancelled: Tabby
//      refuses to cancel anything else, and an AUTHORIZED payment is a paid one.
//
// Per-process, like the other schedulers here. Duplicate work across processes is
// harmless: the capture claim, Tabby's reference_id and the unique
// payments.pos_payment_request_id all make every step idempotent.

import logger from '../../config/logger';
import { TabbyApiError } from './tabby.client';
import { applyTabbyOutcomeToPosRequest } from './tabby.pos-link';
import { tabbyRepository } from './tabby.repository';
import { tabbyService } from './tabby.service';
import { processTabbyPayment, retryWebhookEvent } from './tabby.webhook';
import { retryPendingTabbyRefunds } from '../refunds/refunds.tabby';
import { runOnlineHoldSweep } from './tabby.online';
import { TabbyPaymentRow } from './tabby.types';

const SWEEP_INTERVAL_MS = 60 * 1000;
// Tabby's POS guidance: 300s recommended, never below 180s.
const POS_SESSION_TIMEOUT_SECONDS = Math.max(180, 300);
// Tabby expires a checkout ~30 minutes after creation; ask after that.
const CREATED_CHECK_AFTER_MINUTES = 35;
const AUTHORIZED_CAPTURE_AFTER_MINUTES = 1;
const UNFINISHED_EVENT_AFTER_SECONDS = 60;

let sweepInterval: NodeJS.Timeout | null = null;
let sweepInFlight = false;

async function runEventRetrySweep(): Promise<void> {
  const events = await tabbyRepository.listUnfinishedWebhookEvents(UNFINISHED_EVENT_AFTER_SECONDS);
  for (const event of events) {
    try {
      await retryWebhookEvent(event.id, event.tabby_payment_id);
    } catch (err: any) {
      logger.warn('[TABBY-SCHEDULER] retrying a webhook event failed', { eventId: event.id, message: err?.message });
    }
  }
}

async function processEach(rows: TabbyPaymentRow[], label: string): Promise<void> {
  for (const row of rows) {
    try {
      await processTabbyPayment(row);
    } catch (err: any) {
      logger.warn(`[TABBY-SCHEDULER] ${label} failed`, { tabbyPaymentId: row.tabby_payment_id, message: err?.message });
    }
  }
}

async function runAuthorizedSweep(): Promise<void> {
  await processEach(await tabbyRepository.listAuthorizedOlderThan(AUTHORIZED_CAPTURE_AFTER_MINUTES), 'capture sweep');
}

async function runStaleCreatedSweep(): Promise<void> {
  await processEach(await tabbyRepository.listCreatedOlderThan(CREATED_CHECK_AFTER_MINUTES), 'stale session check');
}

async function runPosTimeoutSweep(): Promise<void> {
  const stale = await tabbyRepository.listStalePosSessions(POS_SESSION_TIMEOUT_SECONDS);
  for (const row of stale) {
    try {
      const creds = await tabbyService.getSalonTabbyConfig(row.salon_id, { environment: row.environment, followUp: true });
      const outcome = await tabbyService.cancelTabbySession(creds, row.tabby_session_id as string);

      if (outcome === 'FINALIZED') {
        // Tabby says the session is already finished: the customer may well have paid.
        // Never treat that as "cancelled": read the real state and let it decide.
        await processTabbyPayment(row);
        continue;
      }

      const expired = await tabbyRepository.updatePaymentStatus(row.id, { status: 'EXPIRED' });
      await applyTabbyOutcomeToPosRequest(expired ?? row, {
        status: 'EXPIRED',
        providerTransactionId: row.tabby_payment_id,
        raw: { reason: `not completed within ${POS_SESSION_TIMEOUT_SECONDS}s, session cancelled` },
      });
      logger.info('[TABBY-SCHEDULER] cancelled an unfinished POS session', { tabbyPaymentId: row.tabby_payment_id });
    } catch (err: any) {
      // Unknown outcome (network, 5xx): leave it exactly as it is for the next sweep.
      const ambiguous = err instanceof TabbyApiError && err.ambiguous;
      logger.warn('[TABBY-SCHEDULER] POS timeout handling left unchanged', { tabbyPaymentId: row.tabby_payment_id, ambiguous, message: err?.message });
    }
  }
}

/** One full sweep (exported for tests). False = skipped because one is already running. */
export async function runTabbySweep(): Promise<boolean> {
  if (sweepInFlight) {
    logger.warn('[TABBY-SCHEDULER] previous sweep still running, skipping this tick');
    return false;
  }
  sweepInFlight = true;
  try {
    const stages: [string, () => Promise<void>][] = [
      ['webhook events', runEventRetrySweep],
      ['authorized', runAuthorizedSweep],
      ['pos timeout', runPosTimeoutSweep],
      ['stale created', runStaleCreatedSweep],
      // Refunds saved in SalonOx that Tabby never confirmed: same reference, so never a second refund.
      ['pending refunds', retryPendingTabbyRefunds],
      // Online bookings: free unpaid slot holds, finish paid bookings that stopped halfway.
      ['online holds', runOnlineHoldSweep],
    ];
    // Each stage is isolated, so e.g. a missing table never stops the others.
    for (const [name, stage] of stages) {
      try {
        await stage();
      } catch (err: any) {
        logger.error(`[TABBY-SCHEDULER] ${name} sweep failed`, { message: err?.message });
      }
    }
    return true;
  } finally {
    sweepInFlight = false;
  }
}

export function startTabbyScheduler(): void {
  if (sweepInterval) return;
  logger.info('[TABBY-SCHEDULER] Started, running every 60 seconds');
  runTabbySweep().catch((err) => logger.error('[TABBY-SCHEDULER] Initial run error', { message: err?.message }));
  sweepInterval = setInterval(() => {
    runTabbySweep().catch((err) => logger.error('[TABBY-SCHEDULER] Job error', { message: err?.message }));
  }, SWEEP_INTERVAL_MS);
}

export function stopTabbyScheduler(): void {
  if (sweepInterval) {
    clearInterval(sweepInterval);
    sweepInterval = null;
    logger.info('[TABBY-SCHEDULER] Stopped');
  }
}
