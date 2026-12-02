import { posPaymentsRepository } from '../pos-payments/pos-payments.repository';
import { posPaymentsService } from '../pos-payments/pos-payments.service';
import type { ProviderStatusResult } from '../pos-payments/providers/provider.types';
import type { TabbyPaymentRow } from './tabby.types';

/**
 * Feeds a Tabby outcome into the POS payment request that started it. This is the
 * ONLY way a Tabby payment reaches SalonOx accounting: applyProviderStatus ->
 * finalizeSuccess -> payments.service.create (unique per pos_payment_request_id),
 * so a duplicate webhook, a poll and the scheduler can never record it twice.
 *
 * Kept apart from tabby.sync.ts so the POS provider (which pos-payments loads) can
 * use the sync logic without importing the POS service back (no import cycle).
 */
export async function applyTabbyOutcomeToPosRequest(row: TabbyPaymentRow, live: ProviderStatusResult) {
  if (!row.pos_payment_request_id) return null; // online orders have no POS request
  const request = await posPaymentsRepository.findById(row.pos_payment_request_id, row.salon_id);
  if (!request) return null;
  return posPaymentsService.applyProviderStatus(request, live);
}
