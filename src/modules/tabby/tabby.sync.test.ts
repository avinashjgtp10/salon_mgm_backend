import { TabbyApiError } from './tabby.client';
import { normalizeStatus, syncPaymentFromTabby, toPosStatus } from './tabby.sync';
import { tabbyRepository } from './tabby.repository';
import { tabbyService } from './tabby.service';

jest.mock('../../config/logger', () => ({ __esModule: true, default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('./tabby.repository', () => ({
  tabbyRepository: { claimCapture: jest.fn(), releaseCaptureClaim: jest.fn(), updatePaymentStatus: jest.fn(), findPaymentById: jest.fn() },
}));
jest.mock('./tabby.service', () => ({
  captureReference: (id: string) => `capture-${id}`,
  tabbyService: { getSalonTabbyConfig: jest.fn(), retrieveTabbyPayment: jest.fn(), captureTabbyPayment: jest.fn() },
}));

const repo = tabbyRepository as jest.Mocked<typeof tabbyRepository>;
const svc = tabbyService as jest.Mocked<typeof tabbyService>;

const row = (over: Record<string, unknown> = {}) => ({
  id: 'row-1', salon_id: 'salon-1', environment: 'TEST', tabby_payment_id: 'pay-1', amount: '100.00',
  captured_amount: '0', refunded_amount: '0', status: 'CREATED', qr_code_url: 'https://qr/1', ...over,
}) as any;
const remote = (status: string, captures: number[] = [], refunds: number[] = []) => ({
  id: 'pay-1', status, amount: '100.00',
  captures: captures.map((a, i) => ({ id: `c${i}`, amount: a.toFixed(2) })),
  refunds: refunds.map((a, i) => ({ id: `r${i}`, amount: a.toFixed(2) })),
}) as any;

beforeEach(() => {
  jest.resetAllMocks();
  repo.releaseCaptureClaim.mockResolvedValue(undefined);
  svc.getSalonTabbyConfig.mockResolvedValue({ salonId: 'salon-1' } as any);
  // The save just echoes what it was given back as the new row.
  repo.updatePaymentStatus.mockImplementation(async (_id, p) => row({ status: p.status, captured_amount: String(p.captured_amount ?? 0), refunded_amount: String(p.refunded_amount ?? 0) }));
});

describe('status helpers', () => {
  it('reads upper-case API and lower-case webhook statuses the same way', () => {
    expect(normalizeStatus('authorized')).toBe('AUTHORIZED');
    expect(normalizeStatus('CLOSED')).toBe('CLOSED');
    expect(normalizeStatus('whatever')).toBeNull();
  });
  it('maps Tabby states to the POS flow', () => {
    expect(toPosStatus('CREATED', 0)).toBe('PROCESSING');
    expect(toPosStatus('AUTHORIZED', 0)).toBe('PROCESSING'); // paid but NOT captured is not success yet
    expect(toPosStatus('CLOSED', 100)).toBe('SUCCESS');
    expect(toPosStatus('CLOSED', 0)).toBe('CANCELLED'); // closed without a capture: nothing was paid
    expect(toPosStatus('REJECTED', 0)).toBe('FAILED');
    expect(toPosStatus('EXPIRED', 0)).toBe('EXPIRED');
  });
});

describe('syncPaymentFromTabby', () => {
  it('captures the full amount of an AUTHORIZED payment once and reports success only after the capture', async () => {
    svc.retrieveTabbyPayment.mockResolvedValue(remote('AUTHORIZED'));
    repo.claimCapture.mockResolvedValue(true);
    svc.captureTabbyPayment.mockResolvedValue(remote('CLOSED', [100]));

    const { live } = await syncPaymentFromTabby(row());

    expect(repo.claimCapture).toHaveBeenCalledWith('row-1', 'capture-pay-1');
    expect(svc.captureTabbyPayment).toHaveBeenCalledTimes(1);
    expect(svc.captureTabbyPayment.mock.calls[0][2]).toBe(100);
    expect(live.status).toBe('SUCCESS');
    expect(live.amount).toBe(100);
  });

  it('does not capture when another path already holds the claim (duplicate capture request)', async () => {
    svc.retrieveTabbyPayment.mockResolvedValue(remote('AUTHORIZED'));
    repo.claimCapture.mockResolvedValue(false);

    const { live } = await syncPaymentFromTabby(row());

    expect(svc.captureTabbyPayment).not.toHaveBeenCalled();
    expect(live.status).toBe('PROCESSING');
  });

  it('does not capture a payment that already has a capture (a webhook confirming our own capture)', async () => {
    svc.retrieveTabbyPayment.mockResolvedValue(remote('AUTHORIZED', [100]));
    await syncPaymentFromTabby(row());
    expect(repo.claimCapture).not.toHaveBeenCalled();
    expect(svc.captureTabbyPayment).not.toHaveBeenCalled();
  });

  it('never captures a CLOSED, REJECTED or EXPIRED payment', async () => {
    for (const status of ['CLOSED', 'REJECTED', 'EXPIRED']) {
      svc.retrieveTabbyPayment.mockResolvedValue(remote(status, status === 'CLOSED' ? [100] : []));
      await syncPaymentFromTabby(row());
    }
    expect(repo.claimCapture).not.toHaveBeenCalled();
  });

  it('releases the claim and keeps waiting when the capture call fails, so it is retried', async () => {
    svc.retrieveTabbyPayment.mockResolvedValue(remote('AUTHORIZED'));
    repo.claimCapture.mockResolvedValue(true);
    svc.captureTabbyPayment.mockRejectedValue(new TabbyApiError('boom', { status: 500 }));

    const { live } = await syncPaymentFromTabby(row());

    expect(repo.releaseCaptureClaim).toHaveBeenCalledWith('row-1');
    expect(live.status).toBe('PROCESSING');
  });

  it('re-reads the payment when Tabby says it is already closed (someone else captured)', async () => {
    svc.retrieveTabbyPayment.mockResolvedValueOnce(remote('AUTHORIZED')).mockResolvedValueOnce(remote('CLOSED', [100]));
    repo.claimCapture.mockResolvedValue(true);
    svc.captureTabbyPayment.mockRejectedValue(new TabbyApiError('already closed', { status: 400 }));

    const { live } = await syncPaymentFromTabby(row());

    expect(live.status).toBe('SUCCESS');
    expect(svc.retrieveTabbyPayment).toHaveBeenCalledTimes(2);
  });

  it('a rejected payment is a failure and a closed-without-capture one is a cancellation', async () => {
    svc.retrieveTabbyPayment.mockResolvedValue(remote('REJECTED'));
    expect((await syncPaymentFromTabby(row())).live.status).toBe('FAILED');
    svc.retrieveTabbyPayment.mockResolvedValue(remote('CLOSED', []));
    expect((await syncPaymentFromTabby(row())).live.status).toBe('CANCELLED');
  });

  it('keeps the saved state when a backwards update is refused (late webhook)', async () => {
    svc.retrieveTabbyPayment.mockResolvedValue(remote('AUTHORIZED', [100]));
    repo.updatePaymentStatus.mockResolvedValue(null);
    repo.findPaymentById.mockResolvedValue(row({ status: 'CLOSED', captured_amount: '100.00' }));

    const { live } = await syncPaymentFromTabby(row());

    expect(live.status).toBe('SUCCESS'); // the saved CLOSED wins over the stale AUTHORIZED
  });

  it('carries the QR link along so the POS screen keeps showing it while polling', async () => {
    svc.retrieveTabbyPayment.mockResolvedValue(remote('CREATED'));
    repo.updatePaymentStatus.mockResolvedValue(row());
    const { live } = await syncPaymentFromTabby(row());
    expect((live.raw as any).qr_code_url).toBe('https://qr/1');
  });

  it('uses the environment the payment was created in, even if that setup was since switched off', async () => {
    svc.retrieveTabbyPayment.mockResolvedValue(remote('CREATED'));
    await syncPaymentFromTabby(row({ environment: 'LIVE' }));
    expect(svc.getSalonTabbyConfig).toHaveBeenCalledWith('salon-1', { environment: 'LIVE', followUp: true });
  });
});
