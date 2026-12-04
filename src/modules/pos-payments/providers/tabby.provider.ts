import { Request } from 'express';
import logger from '../../../config/logger';
import { TabbyApiError } from '../../tabby/tabby.client';
import { tabbyRepository } from '../../tabby/tabby.repository';
import { tabbyService } from '../../tabby/tabby.service';
import { syncPaymentFromTabby } from '../../tabby/tabby.sync';
import { TabbyEnvironment } from '../../tabby/tabby.types';
import {
  CreateProviderPaymentParams,
  NormalizedWebhookEvent,
  PaymentProvider,
  ProviderCancelResult,
  ProviderCreateResult,
  ProviderStatusResult,
  ProviderTxnContext,
} from './provider.types';

/**
 * Tabby QR payments behind the same interface the card machine uses, so the whole
 * Payment Machine flow (pending request, polling, record-on-confirm, the guard that
 * blocks a second payment) works for Tabby unchanged. The credentials, Tabby calls
 * and state handling all live in the tabby module; this class only adapts them.
 */
export class TabbyProvider implements PaymentProvider {
  constructor(private readonly salonId: string, private readonly environment: TabbyEnvironment) {}

  /** The payment row belonging to THIS salon: a request can never reach another salon's payment. */
  private async findRow(ctx: ProviderTxnContext) {
    if (!ctx.providerTransactionId) return null;
    const row = await tabbyRepository.findPaymentByTabbyId(ctx.providerTransactionId);
    return row && row.salon_id === this.salonId ? row : null;
  }

  async createPayment(params: CreateProviderPaymentParams): Promise<ProviderCreateResult> {
    // Must be the salon's active setup: a switched-off Tabby takes no new payments.
    const creds = await tabbyService.getSalonTabbyConfig(this.salonId, { environment: this.environment });
    if (params.currency !== creds.currency) {
      throw new Error(`Tabby only takes ${creds.currency}, but this bill is in ${params.currency}`);
    }

    let session;
    try {
      session = await tabbyService.createTabbyPosSession(creds, {
        amount: params.amount,
        orderReference: params.reference,
        terminalId: params.terminalProviderId ?? params.reference,
      });
    } catch (err) {
      // Never retried here. If Tabby may have made a session we never heard about, the
      // QR was never shown to anyone, so nobody can pay it and it simply expires.
      if (err instanceof TabbyApiError) {
        if (err.ambiguous) throw new Error('Could not confirm the QR with Tabby. Nothing was shown to the customer, please try again.');
        if (err.status === 401 || err.status === 403) throw new Error('Tabby did not accept the saved keys. Check the Tabby settings in Add-ons.');
        if (err.status === 400) throw new Error('Tabby did not accept this payment. Check the merchant code and terminal id.');
      }
      throw new Error('Tabby could not start this payment.');
    }

    if (session.rejected || !session.paymentId) {
      return {
        providerTransactionId: null,
        status: 'FAILED',
        failureReason: 'Tabby could not approve this purchase. Please use another payment method.',
        raw: { rejection_reason: session.rejectionReason },
      };
    }
    if (!session.qrCodeUrl) {
      // A created session without a QR cannot be paid in store. It expires on its own.
      logger.warn('[tabby-pos] session created without a QR code', { salonId: this.salonId });
      return {
        providerTransactionId: null,
        status: 'FAILED',
        failureReason: 'Tabby did not return a QR code for this payment. Please try again.',
        raw: {},
      };
    }

    await tabbyRepository.insertPayment({
      salon_id: this.salonId,
      bill_id: params.appointmentId ?? null,
      channel: 'POS',
      environment: this.environment,
      order_reference: params.reference,
      pos_payment_request_id: params.requestId ?? null,
      tabby_session_id: session.sessionId,
      tabby_payment_id: session.paymentId,
      amount: params.amount,
      currency: creds.currency,
      checkout_url: session.webUrl,
      qr_code_url: session.qrCodeUrl,
    });

    return {
      providerTransactionId: session.paymentId,
      status: 'PROCESSING',
      // Only what the POS screen needs: no keys, no raw Tabby response.
      raw: { qr_code_url: session.qrCodeUrl, payment_id: session.paymentId },
    };
  }

  async getPaymentStatus(ctx: ProviderTxnContext): Promise<ProviderStatusResult> {
    const row = await this.findRow(ctx);
    if (!row) {
      // No Tabby payment on record yet: keep waiting, never decide anything from silence.
      return { status: 'PROCESSING', providerTransactionId: ctx.providerTransactionId, raw: { outcomeUnknown: true, reason: 'no Tabby payment on record' } };
    }
    // Reads Tabby, captures when authorized, saves, and says what the POS flow should do.
    return (await syncPaymentFromTabby(row)).live;
  }

  async cancelPayment(ctx: ProviderTxnContext): Promise<ProviderCancelResult> {
    const row = await this.findRow(ctx);
    if (!row || !row.tabby_session_id) return { outcome: 'NOT_FOUND', raw: {} };
    try {
      const creds = await tabbyService.getSalonTabbyConfig(this.salonId, { environment: row.environment, followUp: true });
      // Tabby only cancels a session that is still waiting; an authorized payment is a paid one.
      const outcome = await tabbyService.cancelTabbySession(creds, row.tabby_session_id);
      if (outcome === 'FINALIZED') return { outcome: 'NOT_ABORTABLE', raw: { reason: 'session already finished' } };
      await tabbyRepository.updatePaymentStatus(row.id, { status: 'EXPIRED' });
      return { outcome: 'ABORT_REQUESTED', raw: { cancelled: true } };
    } catch (err) {
      const retryable = err instanceof TabbyApiError && (err.ambiguous || (err.status ?? 0) >= 500);
      return { outcome: 'UNKNOWN', retryable, raw: { error: err instanceof Error ? err.message : 'unknown error' } };
    }
  }

  // Tabby posts to its own endpoint (/api/v1/payments/tabby/webhook), not the generic POS one.
  verifyWebhook(_req: Request): boolean {
    return false;
  }

  parseWebhook(_req: Request): NormalizedWebhookEvent {
    throw new Error('Tabby webhooks are received at /api/v1/payments/tabby/webhook');
  }

  async testConnection(): Promise<{ ok: boolean; message: string }> {
    return tabbyService.testConnection(this.salonId, this.environment);
  }
}
