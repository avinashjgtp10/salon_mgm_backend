import { withoutHiddenStaffChoice } from '../bookings/bookings.staffVisibility';
import config from '../../config/env';
import pool from '../../config/database';
import logger from '../../config/logger';
import { AppError } from '../../middleware/error.middleware';
import { appointmentsRepository } from '../appointments/appointments.repository';
import { appointmentsService } from '../appointments/appointments.service';
import { assertHoldToken, bookingsService, generateManageToken, holdToken } from '../bookings/bookings.service';
import { bookingHoldsRepository } from '../bookings/booking-holds.repository';
import type { PublicBookingRequest } from '../bookings/bookings.types';
import { clientsRepository } from '../clients/clients.repository';
import { paymentsRepository } from '../payments/payments.repository';
import { paymentsService } from '../payments/payments.service';
import { TabbyApiError } from './tabby.client';
import { tabbyRepository } from './tabby.repository';
import { tabbyService } from './tabby.service';
import { syncPaymentFromTabby } from './tabby.sync';
import type { TabbyPaymentRow } from './tabby.types';

// Paying for an online booking with Tabby.
//
// The client's slot is held (online_booking_holds), NOT booked: the real appointment is created only
// after Tabby has captured the payment, so nothing unpaid ever shows on the calendar, in reports or in
// reminders. If the slot cannot be kept after all, the payment is refunded in full automatically.

/** Long enough for Tabby's own checkout (its session lives about 20 minutes), short enough not to block a slot for long. */
export const HOLD_MINUTES = 20;

const frontendBase = () => String(process.env.APP_BASE_URL || process.env.FRONTEND_URL || config.frontend.url).replace(/\/$/, '');

/** The salon's active Tabby setup, only if online booking payments are switched on and usable. */
async function activeOnlineConfig(salonId: string) {
  const row = await tabbyRepository.findActiveConfig(salonId);
  const ok = !!row && row.online_enabled && !!row.encrypted_secret_key && !!row.merchant_code && row.currency === 'AED';
  return ok ? row : null;
}

/** What the booking page needs to offer Tabby: flags and the PUBLIC key only. Never the secret key. */
export async function getOnlineTabbyConfig(salonId: string) {
  const row = await activeOnlineConfig(salonId);
  return row
    ? { available: true, currency: row.currency, public_key: row.public_key, merchant_code: row.merchant_code }
    : { available: false, currency: null, public_key: null, merchant_code: null };
}

/**
 * Is this client allowed to use Tabby for this booking? The amount is worked out here, from the real
 * prices, never taken from the browser. A Tabby outage shows Tabby anyway (the real session decides).
 */
export async function checkOnlineEligibility(body: {
  salon_id: string; service_ids: string[]; home_service?: boolean; client_email: string; client_phone: string;
  service_options?: PublicBookingRequest['service_options'];
}) {
  const row = await activeOnlineConfig(body.salon_id);
  if (!row) return { available: false, eligible: false, reason: null, amount: null, currency: null };
  const quote = await bookingsService.quoteBooking(body);
  const creds = await tabbyService.getSalonTabbyConfig(body.salon_id, { environment: row.environment });
  const result = await tabbyService.checkTabbyEligibility(creds, { amount: quote.amount, email: body.client_email, phone: body.client_phone });
  return { available: true, eligible: result.eligible, reason: result.reason, amount: quote.amount, currency: quote.currency };
}

/** Releases the slot of a hold that will never be paid. Safe to repeat. */
async function releaseHold(holdId: string, reason: string) {
  await bookingHoldsRepository.transition(holdId, ['AWAITING_PAYMENT'], 'EXPIRED', { reason });
}

/**
 * Holds the slot and opens a Tabby checkout. Returns the Tabby page to send the client to.
 * Nothing is booked yet. A refusal or failure releases the slot straight away.
 */
export async function startOnlineCheckout(request: PublicBookingRequest, lang: 'en' | 'ar' = 'en') {
  const body = await withoutHiddenStaffChoice(request);
  const row = await activeOnlineConfig(body.salon_id);
  if (!row) throw new AppError(400, 'Paying with Tabby is not available for this salon.', 'TABBY_NOT_AVAILABLE');

  // A blocked client can't book online. Better to say so now than after they have paid.
  const phoneDigits = String(body.client_phone || '').replace(/\D/g, '');
  const existing = await clientsRepository.findActiveByPhone(phoneDigits, body.salon_id);
  if (existing?.is_blocked) {
    throw new AppError(403, 'This client is blocked from booking online. Please contact the salon directly.', 'CLIENT_BLOCKED');
  }

  const quote = await bookingsService.quoteBooking(body);
  if (quote.currency !== row.currency) throw new AppError(400, 'Tabby is available for AED only.', 'TABBY_CURRENCY_UNSUPPORTED');
  const creds = await tabbyService.getSalonTabbyConfig(body.salon_id, { environment: row.environment });

  // Checks everything a normal booking checks (hours, breaks, overlaps, notice) and holds the slot.
  const hold = await bookingsService.createBooking(body, { holdMode: { amount: quote.amount, holdMinutes: HOLD_MINUTES } });

  const token = holdToken(hold.id);
  const slug = quote.salon.slug;
  const back = (result: string) => `${frontendBase()}/book/${slug}/tabby-return?hold=${hold.id}&token=${token}&result=${result}`;
  const salon = quote.salon;

  let session;
  try {
    session = await tabbyService.createTabbyOnlineSession(creds, {
      amount: quote.amount,
      subtotal: quote.subtotal,
      orderReference: hold.id,
      lang,
      buyer: { name: body.client_name, email: body.client_email, phone: body.client_phone },
      items: quote.items,
      shipping: { city: String(salon.city || 'Dubai'), address: String(salon.address || salon.name || 'Salon'), zip: String(salon.zip_code || salon.pincode || '00000') },
      registeredSince: new Date(existing?.created_at ?? Date.now()).toISOString(),
      urls: { success: back('success'), cancel: back('cancel'), failure: back('failure') },
    });
  } catch (err) {
    // Never retried: the session may exist, but the client was never sent to it, so nobody can pay it.
    await releaseHold(hold.id, 'Tabby could not start the checkout');
    if (err instanceof TabbyApiError && err.ambiguous) {
      throw new AppError(503, 'Could not reach Tabby. Please try again or choose to pay at the salon.', 'TABBY_UNAVAILABLE');
    }
    throw new AppError(502, 'Tabby could not start this payment. Please choose another way to pay.', 'TABBY_FAILED');
  }

  if (session.rejected || !session.paymentId || !session.webUrl) {
    await releaseHold(hold.id, 'Tabby did not approve the purchase');
    return { rejected: true as const, reason: session.rejectionReason ?? 'not_available' };
  }

  try {
    await tabbyRepository.insertPayment({
      salon_id: body.salon_id, bill_id: null, channel: 'ONLINE', environment: row.environment,
      order_reference: hold.id, pos_payment_request_id: null,
      tabby_session_id: session.sessionId, tabby_payment_id: session.paymentId,
      amount: quote.amount, currency: creds.currency, checkout_url: session.webUrl, qr_code_url: null, hold_id: hold.id,
    });
  } catch (err) {
    await releaseHold(hold.id, 'Could not save the payment record');
    throw err;
  }
  return { rejected: false as const, web_url: session.webUrl, hold_id: hold.id, token };
}

/** The user the checkout and receipt are attributed to: the salon's owner (nobody is logged in online). */
async function salonOwnerId(salonId: string): Promise<string> {
  const { rows } = await pool.query(`SELECT owner_id FROM salons WHERE id = $1`, [salonId]);
  return String(rows[0]?.owner_id ?? '');
}

/** The slot could not be kept: give the client every dirham back. Same reference, so a repeat never refunds twice. */
async function refundLostSlot(holdId: string, row: TabbyPaymentRow, reason: string) {
  const captured = Number(row.captured_amount);
  const creds = await tabbyService.getSalonTabbyConfig(row.salon_id, { environment: row.environment, followUp: true });
  await tabbyService.refundTabbyPayment(creds, row.tabby_payment_id as string, captured, `hold-refund-${holdId}`, reason);
  await syncPaymentFromTabby(row).catch(() => undefined);
  await bookingHoldsRepository.transition(holdId, ['PROCESSING'], 'REFUNDED', { reason });
  logger.info('[tabby-online] slot lost, payment refunded', { holdId });
}

/**
 * The payment is captured: create the appointment, record the payment and complete the bill. Safe to call
 * any number of times (webhook, return page, scheduler): only one caller can move the hold to PROCESSING,
 * and the appointment and payment are each created once.
 */
export async function finalizeHold(holdId: string, opts: { resume?: boolean } = {}) {
  const claimed = await bookingHoldsRepository.transition(
    holdId, opts.resume ? ['PROCESSING'] : ['AWAITING_PAYMENT', 'EXPIRED'], 'PROCESSING',
  );
  if (!claimed) return bookingHoldsRepository.findById(holdId);

  const row = await tabbyRepository.findPaymentByHold(holdId);
  if (!row || row.status !== 'CLOSED' || Number(row.captured_amount) <= 0) {
    // Not actually paid after all: put it back so it is judged again by the next check.
    await bookingHoldsRepository.transition(holdId, ['PROCESSING'], claimed.appointment_id ? 'PROCESSING' : 'AWAITING_PAYMENT');
    return bookingHoldsRepository.findById(holdId);
  }

  const amount = Number(row.captured_amount);
  let appointmentId = claimed.appointment_id;

  if (!appointmentId) {
    try {
      const appointment = await bookingsService.createBooking(claimed.request as PublicBookingRequest, { fromHoldId: holdId, paidAmount: amount });
      appointmentId = String(appointment.id);
      await bookingHoldsRepository.attachAppointment(holdId, appointmentId);
    } catch (err: any) {
      const knownRefusal = err instanceof AppError && err.statusCode >= 400 && err.statusCode < 500;
      if (!knownRefusal) {
        // Unknown failure: leave it PROCESSING with a reason; the scheduler tries again.
        await pool.query(`UPDATE online_booking_holds SET failure_reason = $2, updated_at = NOW() WHERE id = $1`, [holdId, String(err?.message ?? 'booking failed').slice(0, 300)]);
        logger.error('[tabby-online] creating the appointment failed, will retry', { holdId, message: err?.message });
        return bookingHoldsRepository.findById(holdId);
      }
      try {
        await refundLostSlot(holdId, row, String(err?.message ?? 'The booking could not be completed'));
      } catch (refundErr: any) {
        logger.error('[tabby-online] refund after a lost slot failed, will retry', { holdId, message: refundErr?.message });
        await pool.query(`UPDATE online_booking_holds SET failure_reason = $2, updated_at = NOW() WHERE id = $1`, [holdId, 'Slot lost; refund pending']);
      }
      return bookingHoldsRepository.findById(holdId);
    }
  }

  try {
    await tabbyRepository.attachBill(row.id, appointmentId);
    const appt: any = await appointmentsRepository.findById(appointmentId);
    const ownerId = await salonOwnerId(row.salon_id);
    // Recorded once: a repeat finds money already collected against this appointment and skips.
    if (Number(await paymentsRepository.getTotalPaidForAppointment(appointmentId)) <= 0) {
      await paymentsService.create({
        salon_id: row.salon_id, appointment_id: appointmentId, client_id: appt?.client_id ?? undefined,
        gross_amount: amount, net_amount: amount, paid_amount: amount, due_amount: 0,
        payment_method: 'Tabby', split_details: { Tabby: amount }, status: 'completed',
      } as any, ownerId || undefined);
    }
    // Same as an in-store payment: invoice, commission, stock and receipt are done now.
    await appointmentsService.checkout({ appointmentId, requesterUserId: ownerId, saleItems: [] })
      .catch((err: any) => logger.warn('[tabby-online] checkout after payment failed', { holdId, message: err?.message }));
    await bookingHoldsRepository.transition(holdId, ['PROCESSING'], 'PAID');
  } catch (err: any) {
    // The appointment exists and the money is captured; only recording it failed. Retried by the scheduler.
    await pool.query(`UPDATE online_booking_holds SET failure_reason = $2, updated_at = NOW() WHERE id = $1`, [holdId, String(err?.message ?? 'recording failed').slice(0, 300)]);
    logger.error('[tabby-online] recording the payment failed, will retry', { holdId, message: err?.message });
  }
  return bookingHoldsRepository.findById(holdId);
}

/** Feeds a Tabby outcome into the booking hold it was made for (the online counterpart of the POS link). */
export async function applyTabbyOutcomeToHold(row: TabbyPaymentRow, live: { status: string }) {
  const holdId = (row as TabbyPaymentRow & { hold_id?: string | null }).hold_id;
  if (!holdId) return null;
  if (live.status === 'SUCCESS') return finalizeHold(holdId);
  if (['FAILED', 'CANCELLED', 'EXPIRED'].includes(live.status)) {
    await releaseHold(holdId, 'The client did not complete the payment');
  }
  return bookingHoldsRepository.findById(holdId);
}

export type OnlineHoldView = {
  status: 'PENDING' | 'PAID' | 'DECLINED' | 'CANCELLED' | 'REFUNDED' | 'FAILED';
  appointment?: { id: string; scheduled_at: string; booking_number: number | string | null; manage_token: string; salon_slug: string | null };
};

/**
 * What the return page shows. Reads the real state from Tabby (never trusts the redirect), finishes the booking
 * if it is paid, and reports one plain outcome. Safe to call repeatedly while the client waits.
 */
export async function getOnlineHoldStatus(holdId: string, token: string | undefined | null): Promise<OnlineHoldView> {
  assertHoldToken(holdId, token);
  let hold = await bookingHoldsRepository.findById(holdId);
  if (!hold) throw new AppError(404, 'Booking not found', 'NOT_FOUND');

  const row = await tabbyRepository.findPaymentByHold(holdId);
  if (row?.tabby_payment_id && ['AWAITING_PAYMENT', 'PROCESSING', 'EXPIRED'].includes(hold.status)) {
    try {
      const { row: synced, live } = await syncPaymentFromTabby(row);
      await applyTabbyOutcomeToHold(synced, live);
      hold = (await bookingHoldsRepository.findById(holdId)) ?? hold;
    } catch (err: any) {
      logger.warn('[tabby-online] status check failed', { holdId, message: err?.message });
    }
  }

  const latest = row ? await tabbyRepository.findPaymentById(row.id, row.salon_id) : null;
  if (hold.status === 'PAID' && hold.appointment_id) {
    const { rows } = await pool.query(
      `SELECT a.id, a.scheduled_at, a.booking_number, s.slug FROM appointments a JOIN salons s ON s.id = a.salon_id WHERE a.id = $1`,
      [hold.appointment_id],
    );
    const a = rows[0];
    return { status: 'PAID', appointment: { id: a.id, scheduled_at: a.scheduled_at, booking_number: a.booking_number, manage_token: generateManageToken(a.id), salon_slug: a.slug } };
  }
  if (hold.status === 'REFUNDED') return { status: 'REFUNDED' };
  if (hold.status === 'FAILED') return { status: 'FAILED' };
  if (latest?.status === 'REJECTED') return { status: 'DECLINED' };
  if (hold.status === 'EXPIRED' && latest?.status !== 'AUTHORIZED' && latest?.status !== 'CLOSED') return { status: 'CANCELLED' };
  return { status: 'PENDING' };
}

/** Scheduler: free unpaid slots, and finish paid bookings that stopped halfway. */
export async function runOnlineHoldSweep() {
  const freed = await bookingHoldsRepository.expireStale();
  if (freed > 0) logger.info('[tabby-online] released unpaid slot holds', { freed });
  for (const hold of await bookingHoldsRepository.listStuckProcessing(3)) {
    try { await finalizeHold(hold.id, { resume: true }); }
    catch (err: any) { logger.warn('[tabby-online] resume failed', { holdId: hold.id, message: err?.message }); }
  }
}
