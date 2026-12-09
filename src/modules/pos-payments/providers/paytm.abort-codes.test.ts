import axios from 'axios';
import { PaytmProvider } from './paytm.provider';

jest.mock('axios');
jest.mock('../../../config/logger', () => ({ warn: jest.fn(), error: jest.fn(), info: jest.fn() }));

const provider = new PaytmProvider({ mid: 'TESTMID', merchantKey: '1234567890123456' }, 'production');
const ctx: any = {
  reference: 'PAY12345678', providerTransactionId: null,
  terminalProviderId: '27375530', requestedAt: new Date('2026-12-09T06:34:05Z'),
};

function paytmAnswers(resultCodeId: string, resultMsg = '', resultStatus = 'SUCCESS') {
  (axios.post as jest.Mock).mockResolvedValue({
    data: { body: { merchantTransactionId: 'PAY12345678', resultInfo: { resultCodeId, resultMsg, resultStatus } } },
  });
}

beforeEach(() => jest.clearAllMocks());

// Regression: 1852 was unmapped, so a successful abort was read as UNKNOWN.
// The POS modal then sat on "Cancellation Not Yet Confirmed" forever and the
// request was flagged needs_review, even though Paytm had accepted the abort.
it('reads 1852 as the abort having been requested', async () => {
  paytmAnswers('1852', 'Transaction Abort requested, please check final status on edc machine.');
  const res = await provider.cancelPayment(ctx);
  expect(res.outcome).toBe('ABORT_REQUESTED');
});

it('still reads 1845 the same way', async () => {
  paytmAnswers('1845', 'Abort requested');
  expect((await provider.cancelPayment(ctx)).outcome).toBe('ABORT_REQUESTED');
});

it.each([
  ['1843', 'NOT_ABORTABLE'],
  ['1844', 'NOT_FOUND'],
  ['1851', 'NOT_FOUND'],
])('maps %s to %s', async (code, outcome) => {
  paytmAnswers(code, '', 'FAIL');
  expect((await provider.cancelPayment(ctx)).outcome).toBe(outcome);
});

it('leaves a genuinely unknown code as UNKNOWN', async () => {
  paytmAnswers('9999', 'Something new from Paytm', 'FAIL');
  expect((await provider.cancelPayment(ctx)).outcome).toBe('UNKNOWN');
});
