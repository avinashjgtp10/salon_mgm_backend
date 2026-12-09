import { posPaymentsRepository } from './pos-payments.repository';
import { posPaymentsService } from './pos-payments.service';

jest.mock('../../config/logger', () => ({ warn: jest.fn(), error: jest.fn(), info: jest.fn() }));
jest.mock('./pos-payments.repository', () => ({
  posPaymentsRepository: {
    addEvent: jest.fn(),
    hasEventSince: jest.fn(),
    transitionStatus: jest.fn(),
  },
}));

const request: any = {
  id: 'req-1', salon_id: 'salon-1', provider: 'paytm',
  status: 'PROCESSING', amount: 1, payment_reference: 'PAY-00002',
};

// Paytm answers its in-progress codes (0010/0030/0404) forever on a request
// the terminal never completed. interpretStatusResponse marks those
// retryable, so before the throttle every single poll wrote an event row.
const retryablePoll = {
  status: 'PROCESSING' as const, providerTransactionId: null,
  raw: { retryable: true, resultCodeId: '0404' },
};

beforeEach(() => jest.clearAllMocks());

it('writes the pending trace when none was written recently', async () => {
  (posPaymentsRepository.hasEventSince as jest.Mock).mockResolvedValue(false);
  await posPaymentsService.applyProviderStatus(request, retryablePoll);
  expect(posPaymentsRepository.addEvent).toHaveBeenCalledTimes(1);
  expect((posPaymentsRepository.addEvent as jest.Mock).mock.calls[0][1]).toBe('STATUS_PENDING_RETRYABLE');
});

// The regression: a stuck request polled every 45s wrote a row every time.
it('does NOT write a second trace while one is still recent', async () => {
  (posPaymentsRepository.hasEventSince as jest.Mock).mockResolvedValue(true);
  await posPaymentsService.applyProviderStatus(request, retryablePoll);
  expect(posPaymentsRepository.addEvent).not.toHaveBeenCalled();
});

it('throttles per event type, within the configured window', async () => {
  (posPaymentsRepository.hasEventSince as jest.Mock).mockResolvedValue(false);
  await posPaymentsService.applyProviderStatus(request, {
    ...retryablePoll, raw: { outcomeUnknown: true },
  });
  const [, type, , , ] = (posPaymentsRepository.addEvent as jest.Mock).mock.calls[0];
  expect(type).toBe('STATUS_OUTCOME_UNKNOWN');
  const [reqId, checkedType, minutes] = (posPaymentsRepository.hasEventSince as jest.Mock).mock.calls[0];
  expect(reqId).toBe('req-1');
  expect(checkedType).toBe('STATUS_OUTCOME_UNKNOWN');
  expect(minutes).toBe(60);
});

// A failing throttle check must never swallow the poll itself.
it('still returns the request when the event write fails', async () => {
  (posPaymentsRepository.hasEventSince as jest.Mock).mockRejectedValue(new Error('db down'));
  await expect(posPaymentsService.applyProviderStatus(request, retryablePoll)).resolves.toBeTruthy();
});
