const query = jest.fn().mockResolvedValue({ rows: [] });
jest.mock('../../config/database', () => ({ __esModule: true, default: { query } }));
jest.mock('../../config/logger', () => ({ warn: jest.fn(), error: jest.fn(), info: jest.fn() }));

import { posPaymentsRepository } from './pos-payments.repository';

beforeEach(() => query.mockClear());

// Regression: the poll query had no upper age bound, so a request the
// provider never resolves was re-polled every 45s forever.
it('bounds the confirmation poll at the old end when given a max age', async () => {
  await posPaymentsRepository.listNonTerminalOlderThan(0.5, 7);
  const [sql, params] = query.mock.calls[0];
  expect(sql).toContain("created_at > NOW() - ($3 || ' days')::interval");
  expect(params[1]).toBe(0.5);
  expect(params[2]).toBe(7);
});

it('keeps polling everything open when no max age is given', async () => {
  await posPaymentsRepository.listNonTerminalOlderThan(0.5);
  const [, params] = query.mock.calls[0];
  expect(params[2]).toBeNull();
});

it('asks for recent events of one type within a window', async () => {
  await posPaymentsRepository.hasEventSince('req-1', 'STATUS_PENDING_RETRYABLE', 60);
  const [sql, params] = query.mock.calls[0];
  expect(sql).toContain('FROM pos_payment_events');
  expect(params).toEqual(['req-1', 'STATUS_PENDING_RETRYABLE', 60]);
});
