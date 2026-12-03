import pool from '../../config/database';
import { AppError } from '../../middleware/error.middleware';
import { appointmentsService } from '../appointments/appointments.service';
import { bookingsService } from '../bookings/bookings.service';
import { bookingHoldsRepository } from '../bookings/booking-holds.repository';
import { clientsRepository } from '../clients/clients.repository';
import { paymentsRepository } from '../payments/payments.repository';
import { paymentsService } from '../payments/payments.service';
import { TabbyApiError } from './tabby.client';
import { applyTabbyOutcomeToHold, finalizeHold, startOnlineCheckout } from './tabby.online';
import { tabbyRepository } from './tabby.repository';
import { tabbyService } from './tabby.service';
import { syncPaymentFromTabby } from './tabby.sync';

jest.mock('../../config/logger', () => ({ __esModule: true, default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('../../config/database', () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock('../appointments/appointments.service', () => ({ appointmentsService: { checkout: jest.fn() } }));
jest.mock('../appointments/appointments.repository', () => ({ appointmentsRepository: { findById: jest.fn() } }));
jest.mock('../bookings/bookings.service', () => ({
  bookingsService: { createBooking: jest.fn(), quoteBooking: jest.fn() },
  assertHoldToken: jest.fn(), generateManageToken: () => 'manage-token', holdToken: () => 'hold-token',
}));
jest.mock('../bookings/booking-holds.repository', () => ({
  bookingHoldsRepository: { transition: jest.fn(), findById: jest.fn(), attachAppointment: jest.fn(), expireStale: jest.fn(), listStuckProcessing: jest.fn() },
}));
jest.mock('../clients/clients.repository', () => ({ clientsRepository: { findActiveByPhone: jest.fn() } }));
jest.mock('../payments/payments.repository', () => ({ paymentsRepository: { getTotalPaidForAppointment: jest.fn() } }));
jest.mock('../payments/payments.service', () => ({ paymentsService: { create: jest.fn() } }));
jest.mock('./tabby.repository', () => ({
  tabbyRepository: { findActiveConfig: jest.fn(), findPaymentByHold: jest.fn(), attachBill: jest.fn(), insertPayment: jest.fn(), findPaymentById: jest.fn() },
}));
jest.mock('./tabby.service', () => ({
  tabbyService: { getSalonTabbyConfig: jest.fn(), createTabbyOnlineSession: jest.fn(), refundTabbyPayment: jest.fn() },
}));
jest.mock('./tabby.sync', () => ({ syncPaymentFromTabby: jest.fn().mockResolvedValue({}) }));

const holds = bookingHoldsRepository as jest.Mocked<typeof bookingHoldsRepository>;
const bookings = bookingsService as jest.Mocked<typeof bookingsService>;
const tabbyRepo = tabbyRepository as jest.Mocked<typeof tabbyRepository>;
const tabby = tabbyService as jest.Mocked<typeof tabbyService>;
const pay = paymentsService as jest.Mocked<typeof paymentsService>;
const query = pool.query as jest.Mock;

const hold = (over: Record<string, unknown> = {}) => ({
  id: 'hold-1', salon_id: 'salon-1', status: 'PROCESSING', request: { salon_id: 'salon-1', client_name: 'A', client_phone: '500000001' },
  appointment_id: null, amount: '105.00', ...over,
}) as any;
const paidRow = (over: Record<string, unknown> = {}) => ({
  id: 'tp-1', salon_id: 'salon-1', environment: 'TEST', tabby_payment_id: 'pay-1', status: 'CLOSED', captured_amount: '105.00', ...over,
}) as any;

beforeEach(() => {
  jest.resetAllMocks();
  (syncPaymentFromTabby as jest.Mock).mockResolvedValue({});
  query.mockResolvedValue({ rows: [{ owner_id: 'owner-1' }] });
  holds.transition.mockResolvedValue(hold());
  holds.findById.mockResolvedValue(hold());
  tabbyRepo.findPaymentByHold.mockResolvedValue(paidRow());
  bookings.createBooking.mockResolvedValue({ id: 'appt-1' });
  (paymentsRepository.getTotalPaidForAppointment as jest.Mock).mockResolvedValue(0);
  (appointmentsService.checkout as jest.Mock).mockResolvedValue({});
  tabby.getSalonTabbyConfig.mockResolvedValue({ salonId: 'salon-1' } as any);
  tabby.refundTabbyPayment.mockResolvedValue({} as any);
});

describe('finalizeHold (the client has paid on Tabby)', () => {
  it('creates the appointment, records the whole captured amount as a Tabby payment, completes the bill and marks it paid', async () => {
    await finalizeHold('hold-1');

    expect(bookings.createBooking).toHaveBeenCalledWith(expect.anything(), { fromHoldId: 'hold-1', paidAmount: 105 });
    expect(pay.create).toHaveBeenCalledTimes(1);
    expect(pay.create.mock.calls[0][0]).toMatchObject({ appointment_id: 'appt-1', payment_method: 'Tabby', paid_amount: 105, split_details: { Tabby: 105 } });
    expect(appointmentsService.checkout).toHaveBeenCalledWith(expect.objectContaining({ appointmentId: 'appt-1' }));
    expect(holds.transition).toHaveBeenLastCalledWith('hold-1', ['PROCESSING'], 'PAID');
    expect(tabbyRepo.attachBill).toHaveBeenCalledWith('tp-1', 'appt-1');
  });

  it('does nothing when another path already took the hold (duplicate webhook / return page / scheduler)', async () => {
    holds.transition.mockResolvedValue(null);
    await finalizeHold('hold-1');
    expect(bookings.createBooking).not.toHaveBeenCalled();
    expect(pay.create).not.toHaveBeenCalled();
  });

  it('never records a second payment when money is already collected on the appointment', async () => {
    holds.transition.mockResolvedValue(hold({ appointment_id: 'appt-1' }));
    (paymentsRepository.getTotalPaidForAppointment as jest.Mock).mockResolvedValue(105);
    await finalizeHold('hold-1');
    expect(bookings.createBooking).not.toHaveBeenCalled(); // the appointment already exists
    expect(pay.create).not.toHaveBeenCalled();
  });

  it('refunds the full payment when the slot cannot be kept, and records no payment', async () => {
    bookings.createBooking.mockRejectedValue(new AppError(409, 'This time has just been booked.', 'SLOT_TAKEN'));
    await finalizeHold('hold-1');

    expect(tabby.refundTabbyPayment).toHaveBeenCalledWith(expect.anything(), 'pay-1', 105, 'hold-refund-hold-1', expect.any(String));
    expect(holds.transition).toHaveBeenLastCalledWith('hold-1', ['PROCESSING'], 'REFUNDED', expect.anything());
    expect(pay.create).not.toHaveBeenCalled();
  });

  it('does not refund on an unexpected failure (it is retried instead)', async () => {
    bookings.createBooking.mockRejectedValue(new Error('database down'));
    await finalizeHold('hold-1');
    expect(tabby.refundTabbyPayment).not.toHaveBeenCalled();
    expect(holds.transition).not.toHaveBeenCalledWith('hold-1', ['PROCESSING'], 'PAID');
  });

  it('keeps the booking pending (and refunds nothing) when the refund itself cannot be sent yet', async () => {
    bookings.createBooking.mockRejectedValue(new AppError(409, 'taken', 'SLOT_TAKEN'));
    tabby.refundTabbyPayment.mockRejectedValue(new TabbyApiError('x', { ambiguous: true }));
    await finalizeHold('hold-1');
    expect(holds.transition).not.toHaveBeenCalledWith('hold-1', ['PROCESSING'], 'REFUNDED', expect.anything());
  });

  it('puts the hold back and creates nothing when Tabby has not actually captured the payment', async () => {
    tabbyRepo.findPaymentByHold.mockResolvedValue(paidRow({ status: 'AUTHORIZED', captured_amount: '0' }));
    await finalizeHold('hold-1');
    expect(bookings.createBooking).not.toHaveBeenCalled();
    expect(holds.transition).toHaveBeenLastCalledWith('hold-1', ['PROCESSING'], 'AWAITING_PAYMENT');
  });
});

describe('applyTabbyOutcomeToHold', () => {
  it('ignores a payment that is not for an online booking', async () => {
    await applyTabbyOutcomeToHold(paidRow({ hold_id: null }), { status: 'SUCCESS' });
    expect(holds.transition).not.toHaveBeenCalled();
  });

  it('finishes the booking on success', async () => {
    await applyTabbyOutcomeToHold(paidRow({ hold_id: 'hold-1' }), { status: 'SUCCESS' });
    expect(bookings.createBooking).toHaveBeenCalled();
  });

  it('frees the slot when the client declined, cancelled or let it expire', async () => {
    for (const status of ['FAILED', 'CANCELLED', 'EXPIRED']) {
      holds.transition.mockClear();
      await applyTabbyOutcomeToHold(paidRow({ hold_id: 'hold-1' }), { status });
      expect(holds.transition).toHaveBeenCalledWith('hold-1', ['AWAITING_PAYMENT'], 'EXPIRED', expect.anything());
    }
  });

  it('keeps waiting while the payment is still open', async () => {
    await applyTabbyOutcomeToHold(paidRow({ hold_id: 'hold-1' }), { status: 'PROCESSING' });
    expect(holds.transition).not.toHaveBeenCalled();
  });
});

describe('startOnlineCheckout', () => {
  const body = { salon_id: 'salon-1', service_ids: ['s1'], scheduled_at: '2030-01-01T10:00:00Z', client_name: 'A', client_email: 'a@b.c', client_phone: '500000001' } as any;
  const quote = { amount: 105, subtotal: 100, currency: 'AED', items: [{ title: 'Cut', unit_price: 100 }], salon: { slug: 'x', name: 'X', address: 'Street' } };

  beforeEach(() => {
    tabbyRepo.findActiveConfig.mockResolvedValue({ online_enabled: true, encrypted_secret_key: 'k', merchant_code: 'm', currency: 'AED', environment: 'TEST' } as any);
    (clientsRepository.findActiveByPhone as jest.Mock).mockResolvedValue(null);
    bookings.quoteBooking.mockResolvedValue(quote as any);
    bookings.createBooking.mockResolvedValue({ id: 'hold-1' });
  });

  it('refuses when Tabby is not switched on for online booking', async () => {
    tabbyRepo.findActiveConfig.mockResolvedValue({ online_enabled: false } as any);
    await expect(startOnlineCheckout(body)).rejects.toMatchObject({ code: 'TABBY_NOT_AVAILABLE' });
    expect(bookings.createBooking).not.toHaveBeenCalled();
  });

  it('refuses a blocked client before holding anything or charging anything', async () => {
    (clientsRepository.findActiveByPhone as jest.Mock).mockResolvedValue({ is_blocked: true });
    await expect(startOnlineCheckout(body)).rejects.toMatchObject({ code: 'CLIENT_BLOCKED' });
    expect(bookings.createBooking).not.toHaveBeenCalled();
  });

  it('holds the slot for the server-worked amount and returns the Tabby page', async () => {
    tabby.createTabbyOnlineSession.mockResolvedValue({ rejected: false, rejectionReason: null, sessionId: 's', paymentId: 'pay-1', webUrl: 'https://checkout.tabby.ai/x' });
    const out: any = await startOnlineCheckout(body);
    expect(bookings.createBooking).toHaveBeenCalledWith(body, { holdMode: { amount: 105, holdMinutes: 20 } });
    expect(tabby.createTabbyOnlineSession.mock.calls[0][1]).toMatchObject({ amount: 105, subtotal: 100 });
    expect(out.web_url).toBe('https://checkout.tabby.ai/x');
    expect(tabbyRepo.insertPayment).toHaveBeenCalledWith(expect.objectContaining({ channel: 'ONLINE', hold_id: 'hold-1', amount: 105 }));
  });

  it('frees the slot at once when Tabby does not approve the purchase', async () => {
    tabby.createTabbyOnlineSession.mockResolvedValue({ rejected: true, rejectionReason: 'not_available', sessionId: null, paymentId: null, webUrl: null });
    const out: any = await startOnlineCheckout(body);
    expect(out.rejected).toBe(true);
    expect(holds.transition).toHaveBeenCalledWith('hold-1', ['AWAITING_PAYMENT'], 'EXPIRED', expect.anything());
    expect(tabbyRepo.insertPayment).not.toHaveBeenCalled();
  });

  it('frees the slot and does not retry when Tabby times out creating the session', async () => {
    tabby.createTabbyOnlineSession.mockRejectedValue(new TabbyApiError('x', { ambiguous: true }));
    await expect(startOnlineCheckout(body)).rejects.toMatchObject({ code: 'TABBY_UNAVAILABLE' });
    expect(tabby.createTabbyOnlineSession).toHaveBeenCalledTimes(1);
    expect(holds.transition).toHaveBeenCalledWith('hold-1', ['AWAITING_PAYMENT'], 'EXPIRED', expect.anything());
  });
});
