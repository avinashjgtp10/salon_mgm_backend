import axios from 'axios';
import { TabbyApiError, tabbyRequest, toTabbyAmount } from './tabby.client';

jest.mock('axios');
jest.mock('../../config/logger', () => ({ __esModule: true, default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

const request = axios.request as jest.Mock;
const base = { baseUrl: 'https://api.tabby.ai', secretKey: 'sk_test_topsecret', path: '/api/v2/x', label: 'test' } as const;
const reply = (status: number, data: unknown = {}) => ({ status, data });

beforeEach(() => {
  request.mockReset();
  // No real waiting between retries.
  jest.spyOn(global, 'setTimeout').mockImplementation(((fn: () => void) => { fn(); return 0; }) as any);
});
afterEach(() => jest.restoreAllMocks());

describe('toTabbyAmount', () => {
  it('always uses two decimals', () => {
    expect(toTabbyAmount(100)).toBe('100.00');
    expect(toTabbyAmount('12.5')).toBe('12.50');
    expect(toTabbyAmount(0.1 + 0.2)).toBe('0.30');
  });
  it('rejects a non-number', () => {
    expect(() => toTabbyAmount('abc')).toThrow('Invalid amount');
  });
});

describe('tabbyRequest', () => {
  it('sends the secret as a Bearer token and returns the body', async () => {
    request.mockResolvedValue(reply(200, { id: 'p1' }));
    await expect(tabbyRequest({ ...base, method: 'GET' })).resolves.toEqual({ id: 'p1' });
    expect(request.mock.calls[0][0].headers.Authorization).toBe('Bearer sk_test_topsecret');
    expect(request.mock.calls[0][0].timeout).toBe(15000);
  });

  it('repeats a 429 even for a call that is otherwise never repeated (Tabby did nothing)', async () => {
    request.mockResolvedValueOnce(reply(429)).mockResolvedValueOnce(reply(200, { ok: true }));
    await expect(tabbyRequest({ ...base, method: 'POST' })).resolves.toEqual({ ok: true });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('does NOT repeat a 5xx on a non-idempotent call (checkout creation)', async () => {
    request.mockResolvedValue(reply(500, { errorType: 'internal' }));
    await expect(tabbyRequest({ ...base, method: 'POST' })).rejects.toMatchObject({ status: 500 });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('repeats a 5xx on a retry-safe call (capture/refund/retrieve) and then succeeds', async () => {
    request.mockResolvedValueOnce(reply(503)).mockResolvedValueOnce(reply(200, { id: 'p1' }));
    await expect(tabbyRequest({ ...base, method: 'POST', retryable: true })).resolves.toEqual({ id: 'p1' });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('stops after the retry limit', async () => {
    request.mockResolvedValue(reply(500));
    await expect(tabbyRequest({ ...base, method: 'GET', retryable: true })).rejects.toBeInstanceOf(TabbyApiError);
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('a timeout on a non-repeatable call is reported as ambiguous and not repeated', async () => {
    request.mockRejectedValue(Object.assign(new Error('timeout'), { code: 'ECONNABORTED' }));
    const err = await tabbyRequest({ ...base, method: 'POST' }).catch((e) => e);
    expect(err).toBeInstanceOf(TabbyApiError);
    expect(err.ambiguous).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('a request that never left this machine is not ambiguous', async () => {
    request.mockRejectedValue(Object.assign(new Error('dns'), { code: 'ENOTFOUND' }));
    const err = await tabbyRequest({ ...base, method: 'GET', retryable: true }).catch((e) => e);
    expect(err.ambiguous).toBe(false);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('passes the status and errorType through and never echoes the key or request', async () => {
    request.mockResolvedValue(reply(401, { status: 'error', errorType: 'not_authorized', error: 'merchant is null' }));
    const err = await tabbyRequest({ ...base, method: 'GET' }).catch((e) => e);
    expect(err.status).toBe(401);
    expect(err.errorType).toBe('not_authorized');
    expect(err.message).not.toContain('sk_test_topsecret');
  });
});
