import { webhookHandler, processTabbyPayment } from './tabby.webhook';
import { tabbyRepository } from './tabby.repository';
import { syncPaymentFromTabby } from './tabby.sync';
import { applyTabbyOutcomeToPosRequest } from './tabby.pos-link';

jest.mock('../../config/logger', () => ({ __esModule: true, default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('../ai-credentials/secret-box', () => ({ decryptSecret: (v: string) => v.replace('enc:', '') }));
jest.mock('./tabby.repository', () => ({
  tabbyRepository: { findPaymentByTabbyId: jest.fn(), findConfig: jest.fn(), insertWebhookEvent: jest.fn(), markWebhookEvent: jest.fn() },
}));
jest.mock('./tabby.pos-link', () => ({ applyTabbyOutcomeToPosRequest: jest.fn() }));
jest.mock('./tabby.online', () => ({ applyTabbyOutcomeToHold: jest.fn() }));
jest.mock('./tabby.sync', () => ({
  normalizeStatus: (v: unknown) => (['CREATED', 'AUTHORIZED', 'CLOSED', 'REJECTED', 'EXPIRED'].includes(String(v).toUpperCase()) ? String(v).toUpperCase() : null),
  syncPaymentFromTabby: jest.fn(),
}));

const repo = tabbyRepository as jest.Mocked<typeof tabbyRepository>;
const sync = syncPaymentFromTabby as jest.Mock;
const link = applyTabbyOutcomeToPosRequest as jest.Mock;

const paymentRow = { id: 'row-1', salon_id: 'salon-A', environment: 'TEST', tabby_payment_id: 'pay-1' } as any;
const SECRET = 'salon-a-webhook-secret';

const run = async (body: any, headers: Record<string, string> = { 'x-auth-key': SECRET }) => {
  const res: any = { statusCode: 0, body: undefined, status: jest.fn().mockImplementation(function (this: any, c: number) { this.statusCode = c; return this; }), json: jest.fn().mockImplementation(function (this: any, b: any) { this.body = b; return this; }) };
  const req: any = { body, header: (n: string) => headers[n.toLowerCase()] };
  await webhookHandler(req, res);
  await new Promise((r) => setImmediate(r)); // the real work runs after the 200 is sent
  return res;
};

beforeEach(() => {
  jest.resetAllMocks();
  repo.findPaymentByTabbyId.mockResolvedValue(paymentRow);
  repo.findConfig.mockResolvedValue({ encrypted_webhook_secret: `enc:${SECRET}` } as any);
  repo.insertWebhookEvent.mockResolvedValue({ id: 'evt-1', processing_status: 'RECEIVED', inserted: true });
  repo.markWebhookEvent.mockResolvedValue(undefined);
  sync.mockResolvedValue({ row: paymentRow, live: { status: 'SUCCESS' } });
});

describe('Tabby webhook', () => {
  it('rejects a call with no payment id', async () => {
    expect((await run({})).statusCode).toBe(400);
  });

  it('answers 404 for a payment we do not know yet, so Tabby retries instead of the event being lost', async () => {
    repo.findPaymentByTabbyId.mockResolvedValue(null);
    expect((await run({ id: 'pay-x', status: 'authorized' })).statusCode).toBe(404);
    expect(repo.insertWebhookEvent).not.toHaveBeenCalled();
  });

  it('rejects a wrong or missing auth header, and does nothing', async () => {
    expect((await run({ id: 'pay-1', status: 'authorized' }, { 'x-auth-key': 'nope' })).statusCode).toBe(401);
    expect((await run({ id: 'pay-1', status: 'authorized' }, {})).statusCode).toBe(401);
    expect(repo.insertWebhookEvent).not.toHaveBeenCalled();
    expect(sync).not.toHaveBeenCalled();
  });

  it('rejects when the salon has no webhook secret saved (cannot be verified)', async () => {
    repo.findConfig.mockResolvedValue({ encrypted_webhook_secret: null } as any);
    expect((await run({ id: 'pay-1', status: 'authorized' })).statusCode).toBe(401);
  });

  it("checks the secret of the salon that OWNS the payment, ignoring any salon id in the body", async () => {
    await run({ id: 'pay-1', status: 'authorized', salon_id: 'salon-EVIL' });
    expect(repo.findConfig).toHaveBeenCalledWith('salon-A', 'TEST');
    expect(repo.insertWebhookEvent.mock.calls[0][0]).toBe('salon-A');
  });

  it('refuses a test/live mismatch', async () => {
    expect((await run({ id: 'pay-1', status: 'authorized', is_test: false })).statusCode).toBe(409);
    expect(sync).not.toHaveBeenCalled();
  });

  it('acknowledges, stores the event, re-reads the payment from Tabby and marks it processed', async () => {
    const res = await run({ id: 'pay-1', status: 'authorized' });
    expect(res.statusCode).toBe(200);
    expect(sync).toHaveBeenCalledWith(paymentRow);
    expect(link).toHaveBeenCalled();
    expect(repo.markWebhookEvent).toHaveBeenCalledWith('evt-1', 'PROCESSED');
  });

  it('acknowledges a repeat of a finished event without processing it again (duplicate webhook delivery)', async () => {
    repo.insertWebhookEvent.mockResolvedValue({ id: 'evt-1', processing_status: 'PROCESSED', inserted: false });
    const res = await run({ id: 'pay-1', status: 'authorized' });
    expect(res.statusCode).toBe(200);
    expect(res.body.duplicate).toBe(true);
    expect(sync).not.toHaveBeenCalled();
  });

  it('processes a repeat of an event that was received but never finished', async () => {
    repo.insertWebhookEvent.mockResolvedValue({ id: 'evt-1', processing_status: 'FAILED', inserted: false });
    await run({ id: 'pay-1', status: 'authorized' });
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it('keeps a failed run as FAILED (the scheduler repeats it) instead of losing it', async () => {
    sync.mockRejectedValue(new Error('tabby down'));
    const res = await run({ id: 'pay-1', status: 'authorized' });
    expect(res.statusCode).toBe(200);
    expect(repo.markWebhookEvent).toHaveBeenCalledWith('evt-1', 'FAILED', 'tabby down');
  });

  it('stores but ignores a status it does not model', async () => {
    const res = await run({ id: 'pay-1', status: 'weird' });
    expect(res.statusCode).toBe(200);
    expect(repo.markWebhookEvent).toHaveBeenCalledWith('evt-1', 'IGNORED', 'unrecognised status');
    expect(sync).not.toHaveBeenCalled();
  });

  it('gives different keys to different events but the same key to a redelivery', async () => {
    await run({ id: 'pay-1', status: 'authorized', captures: [] });
    await run({ id: 'pay-1', status: 'authorized', captures: [] });
    await run({ id: 'pay-1', status: 'authorized', captures: [{ id: 'c1' }] });
    const keys = repo.insertWebhookEvent.mock.calls.map((c) => c[4]);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[0]);
  });
});

describe('processTabbyPayment', () => {
  it('feeds the Tabby outcome into the POS payment request (the only way into accounting)', async () => {
    await processTabbyPayment(paymentRow);
    expect(link).toHaveBeenCalledWith(paymentRow, { status: 'SUCCESS' });
  });
});
