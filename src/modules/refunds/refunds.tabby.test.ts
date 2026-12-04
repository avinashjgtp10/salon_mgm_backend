import pool from '../../config/database';
import { TabbyApiError } from '../tabby/tabby.client';
import { tabbyService } from '../tabby/tabby.service';
import { syncPaymentFromTabby } from '../tabby/tabby.sync';
import { assertTabbyRefundAllowed, refundReference, runTabbyRefund, tabbyLegAmount } from './refunds.tabby';

jest.mock('../../config/logger', () => ({ __esModule: true, default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('../../config/database', () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock('../tabby/tabby.sync', () => ({ syncPaymentFromTabby: jest.fn().mockResolvedValue({}) }));
jest.mock('../tabby/tabby.service', () => ({
  tabbyService: { getSalonTabbyConfig: jest.fn(), retrieveTabbyPayment: jest.fn(), refundTabbyPayment: jest.fn() },
}));

const query = pool.query as jest.Mock;
const svc = tabbyService as jest.Mocked<typeof tabbyService>;

const payRow = (over: Record<string, unknown> = {}) => ({
  id: 'row-1', tabby_payment_id: 'pay-1', environment: 'TEST', captured_amount: '100.00', refunded_amount: '0', within_window: true, ...over,
});
const remote = (captured: number, refunded: number, status = 'CLOSED') => ({
  status,
  captures: [{ amount: captured.toFixed(2) }],
  refunds: refunded > 0 ? [{ amount: refunded.toFixed(2), reference_id: 'old' }] : [],
}) as any;

/** Answers the module's SQL by what it asks for; records the updates. */
function fakeDb(opts: { paid?: any; pending?: number; refund?: any }) {
  const updates: Array<{ sql: string; params: any[] }> = [];
  query.mockImplementation(async (sql: string, params: any[] = []) => {
    if (/FROM tabby_payments/.test(sql)) return { rows: opts.paid ? [opts.paid] : [] };
    if (/SUM\(\(leg/.test(sql)) return { rows: [{ pending: String(opts.pending ?? 0) }] };
    if (/FROM refunds WHERE id/.test(sql)) return { rows: opts.refund ? [opts.refund] : [] };
    updates.push({ sql, params });
    return { rows: [] };
  });
  return updates;
}

beforeEach(() => {
  jest.resetAllMocks();
  (syncPaymentFromTabby as jest.Mock).mockResolvedValue({});
  svc.getSalonTabbyConfig.mockResolvedValue({} as any);
});

describe('helpers', () => {
  it('adds up only the Tabby legs', () => {
    expect(tabbyLegAmount([{ method: 'Cash', amount: 10 }, { method: 'tabby', amount: 20.5 }, { method: 'Tabby', amount: 4.5 }])).toBe(25);
  });
  it('gives one stable reference per refund', () => {
    expect(refundReference('abc')).toBe('refund-abc');
    expect(refundReference('abc')).toBe(refundReference('abc'));
  });
});

describe('assertTabbyRefundAllowed (checked before anything is saved)', () => {
  const legs = (amount: number) => [{ method: 'Tabby', amount }];

  it('does nothing and asks nothing when there is no Tabby leg', async () => {
    await assertTabbyRefundAllowed('s', 'a', [{ method: 'Cash', amount: 50 }]);
    expect(query).not.toHaveBeenCalled();
  });

  it('refuses two Tabby legs', async () => {
    await expect(assertTabbyRefundAllowed('s', 'a', [...legs(10), ...legs(10)])).rejects.toMatchObject({ statusCode: 400 });
  });

  it('refuses a bill that was not paid with Tabby', async () => {
    fakeDb({ paid: null });
    await expect(assertTabbyRefundAllowed('s', 'a', legs(10))).rejects.toMatchObject({ code: 'TABBY_NOT_PAID' });
  });

  it('refuses a payment older than 180 days', async () => {
    fakeDb({ paid: payRow({ within_window: false }) });
    await expect(assertTabbyRefundAllowed('s', 'a', legs(10))).rejects.toMatchObject({ code: 'TABBY_REFUND_WINDOW' });
  });

  it('refuses a payment Tabby has not captured', async () => {
    fakeDb({ paid: payRow() });
    svc.retrieveTabbyPayment.mockResolvedValue({ status: 'AUTHORIZED', captures: [], refunds: [] } as any);
    await expect(assertTabbyRefundAllowed('s', 'a', legs(10))).rejects.toMatchObject({ code: 'TABBY_NOT_CAPTURED' });
  });

  it('never lets total refunds pass what Tabby captured (full, then more)', async () => {
    fakeDb({ paid: payRow() });
    svc.retrieveTabbyPayment.mockResolvedValue(remote(100, 0));
    await expect(assertTabbyRefundAllowed('s', 'a', legs(100.01))).rejects.toMatchObject({ code: 'TABBY_REFUND_EXCEEDS' });
    await expect(assertTabbyRefundAllowed('s', 'a', legs(100))).resolves.toBeUndefined();
  });

  it('allows several partial refunds up to the captured amount, using Tabby\'s own refunded total', async () => {
    fakeDb({ paid: payRow() });
    svc.retrieveTabbyPayment.mockResolvedValue(remote(100, 70)); // 30 left
    await expect(assertTabbyRefundAllowed('s', 'a', legs(30))).resolves.toBeUndefined();
    await expect(assertTabbyRefundAllowed('s', 'a', legs(30.01))).rejects.toMatchObject({ code: 'TABBY_REFUND_EXCEEDS' });
  });

  it('counts refunds saved but not yet confirmed by Tabby against what is left', async () => {
    fakeDb({ paid: payRow(), pending: 40 });
    svc.retrieveTabbyPayment.mockResolvedValue(remote(100, 0)); // 100 - 40 pending = 60 left
    await expect(assertTabbyRefundAllowed('s', 'a', legs(60))).resolves.toBeUndefined();
    await expect(assertTabbyRefundAllowed('s', 'a', legs(61))).rejects.toMatchObject({ code: 'TABBY_REFUND_EXCEEDS' });
  });

  it('says so clearly when Tabby cannot be reached, and saves nothing', async () => {
    fakeDb({ paid: payRow() });
    svc.retrieveTabbyPayment.mockRejectedValue(new TabbyApiError('x', { ambiguous: true }));
    await expect(assertTabbyRefundAllowed('s', 'a', legs(10))).rejects.toMatchObject({ code: 'TABBY_UNAVAILABLE' });
  });
});

describe('runTabbyRefund (after the refund is saved)', () => {
  const refund = (over: Record<string, unknown> = {}) => ({
    id: 'ref-1', salon_id: 's', appointment_id: 'a', reason: 'damaged', gateway_status: 'PENDING', gateway_reference: 'refund-ref-1',
    payment_methods: [{ method: 'Tabby', amount: 40 }], ...over,
  });

  it('sends the amount with the refund\'s own fixed reference and marks it refunded once Tabby answers', async () => {
    const updates = fakeDb({ paid: payRow(), refund: refund() });
    svc.refundTabbyPayment.mockResolvedValue({ refunds: [{ id: 'tabby-ref-9', reference_id: 'refund-ref-1', amount: '40.00' }] } as any);

    const out = await runTabbyRefund('ref-1');

    expect(out.status).toBe('REFUNDED');
    expect(svc.refundTabbyPayment).toHaveBeenCalledWith(expect.anything(), 'pay-1', 40, 'refund-ref-1', 'damaged');
    expect(updates.some((u) => /gateway_status = 'REFUNDED'/.test(u.sql) && u.params[1] === 'tabby-ref-9')).toBe(true);
  });

  it('does not call Tabby again for a refund already confirmed (duplicate refund prevention)', async () => {
    fakeDb({ paid: payRow(), refund: refund({ gateway_status: 'REFUNDED' }) });
    expect((await runTabbyRefund('ref-1')).status).toBe('REFUNDED');
    expect(svc.refundTabbyPayment).not.toHaveBeenCalled();
  });

  it('keeps it PENDING (to be repeated with the same reference) when Tabby is unreachable or busy', async () => {
    const updates = fakeDb({ paid: payRow(), refund: refund() });
    svc.refundTabbyPayment.mockRejectedValue(new TabbyApiError('x', { ambiguous: true }));
    expect((await runTabbyRefund('ref-1')).status).toBe('PENDING');

    svc.refundTabbyPayment.mockRejectedValue(new TabbyApiError('payment is disputed', { status: 409 }));
    expect((await runTabbyRefund('ref-1')).status).toBe('PENDING');
    expect(updates.every((u) => u.params[1] !== 'FAILED')).toBe(true);
  });

  it('marks it FAILED when Tabby clearly refuses (it will never succeed by repeating)', async () => {
    fakeDb({ paid: payRow(), refund: refund() });
    svc.refundTabbyPayment.mockRejectedValue(new TabbyApiError('refund amount should be less or equal than billed amount', { status: 400 }));
    const out = await runTabbyRefund('ref-1');
    expect(out.status).toBe('FAILED');
    expect(out.message).toBeTruthy();
  });
});
