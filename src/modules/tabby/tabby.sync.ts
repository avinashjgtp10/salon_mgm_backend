import logger from '../../config/logger';
import type { ProviderStatusResult } from '../pos-payments/providers/provider.types';
import type { PosPaymentStatus } from '../pos-payments/pos-payments.types';
import { TabbyApiError } from './tabby.client';
import { tabbyRepository } from './tabby.repository';
import { captureReference, tabbyService } from './tabby.service';
import { TabbyCredentials, TabbyPaymentResponse, TabbyPaymentRow, TabbyPaymentStatus } from './tabby.types';

// The single place Tabby's real state is read and written into tabby_payments.
// The webhook, the redirect/poll path, the POS provider and the scheduler ALL go
// through syncPaymentFromTabby, so they share one capture claim and one
// reference_id, and a webhook payload is never used as the source of truth for
// accounting: Tabby is asked directly every time.

const KNOWN: TabbyPaymentStatus[] = ['CREATED', 'AUTHORIZED', 'CLOSED', 'REJECTED', 'EXPIRED'];

const money = (n: number) => Math.round(n * 100) / 100;
const sumAmounts = (items?: Array<{ amount?: string }>): number =>
  money((items ?? []).reduce((total, item) => total + (Number(item?.amount) || 0), 0));

/** API statuses are upper-case, webhook statuses lower-case; compare case-insensitively. */
export function normalizeStatus(value: unknown): TabbyPaymentStatus | null {
  const upper = String(value ?? '').toUpperCase() as TabbyPaymentStatus;
  return KNOWN.includes(upper) ? upper : null;
}

/** Tabby state -> the status vocabulary the POS payment flow already understands. */
export function toPosStatus(status: TabbyPaymentStatus, capturedAmount: number): PosPaymentStatus {
  switch (status) {
    case 'CLOSED':     return capturedAmount > 0 ? 'SUCCESS' : 'CANCELLED'; // closed with no capture = nothing was paid
    case 'REJECTED':   return 'FAILED';
    case 'EXPIRED':    return 'EXPIRED';
    case 'AUTHORIZED': // paid but not captured yet: only SUCCESS once the capture is confirmed
    case 'CREATED':
    default:           return 'PROCESSING';
  }
}

export type TabbySyncResult = {
  row: TabbyPaymentRow;
  remote: TabbyPaymentResponse;
  /** Same shape the POS flow's applyProviderStatus() takes. */
  live: ProviderStatusResult;
};

async function captureIfNeeded(
  creds: TabbyCredentials, row: TabbyPaymentRow, remote: TabbyPaymentResponse,
): Promise<TabbyPaymentResponse> {
  if (normalizeStatus(remote.status) !== 'AUTHORIZED') return remote;
  // A capture is already recorded (e.g. our own, confirmed by webhook): nothing to trigger.
  if ((remote.captures ?? []).length > 0) return remote;

  const reference = captureReference(row.tabby_payment_id as string);
  // Exactly one caller wins; the others just report the current state.
  if (!(await tabbyRepository.claimCapture(row.id, reference))) return remote;

  try {
    // Always the full amount Tabby holds for this payment.
    const amount = Number(remote.amount ?? row.amount);
    const captured = await tabbyService.captureTabbyPayment(creds, row.tabby_payment_id as string, amount);
    logger.info('[tabby] payment captured', { salonId: row.salon_id, tabbyPaymentId: row.tabby_payment_id });
    return captured;
  } catch (err) {
    // The claim is released so the next webhook/sweep can retry (same reference_id).
    await tabbyRepository.releaseCaptureClaim(row.id).catch(() => undefined);
    if (err instanceof TabbyApiError && err.status === 400) {
      // "already closed": another path (or Tabby auto-capture) got there first. Re-read.
      return tabbyService.retrieveTabbyPayment(creds, row.tabby_payment_id as string);
    }
    logger.warn('[tabby] capture failed, will retry', {
      salonId: row.salon_id, tabbyPaymentId: row.tabby_payment_id,
      status: err instanceof TabbyApiError ? err.status : null,
    });
    return remote;
  }
}

/**
 * Reads the payment from Tabby, captures it when it is AUTHORIZED, saves the result
 * (statuses only move forward), and returns the outcome in POS vocabulary.
 */
export async function syncPaymentFromTabby(input: TabbyPaymentRow): Promise<TabbySyncResult> {
  if (!input.tabby_payment_id) throw new Error('Tabby payment has no Tabby id yet');
  // The credentials the payment was CREATED with (its own environment), even if
  // that environment has since been switched off.
  const creds = await tabbyService.getSalonTabbyConfig(input.salon_id, { environment: input.environment, followUp: true });

  let remote = await tabbyService.retrieveTabbyPayment(creds, input.tabby_payment_id);
  remote = await captureIfNeeded(creds, input, remote);

  const status = normalizeStatus(remote.status);
  const captured = sumAmounts(remote.captures);
  const refunded = sumAmounts(remote.refunds);

  let row = input;
  if (status) {
    const updated = await tabbyRepository.updatePaymentStatus(input.id, {
      status, captured_amount: captured, refunded_amount: refunded,
      rejection_reason: status === 'REJECTED' ? 'rejected_by_tabby' : null,
    });
    // null = a stale/backwards update was refused; keep what we already have.
    row = updated ?? (await tabbyRepository.findPaymentById(input.id, input.salon_id)) ?? input;
  }

  const posStatus = toPosStatus(row.status, Number(row.captured_amount));
  return {
    row,
    remote,
    live: {
      status: posStatus,
      providerTransactionId: input.tabby_payment_id,
      amount: posStatus === 'SUCCESS' ? Number(row.captured_amount) : null,
      failureReason: posStatus === 'FAILED' ? 'Tabby could not approve this purchase.' : null,
      // The POS request's provider_response is replaced by this on every poll, and the
      // POS screen reads the QR from it, so the QR link has to be carried along here.
      raw: { tabbyStatus: row.status, captured, refunded, qr_code_url: row.qr_code_url, payment_id: row.tabby_payment_id },
    },
  };
}
