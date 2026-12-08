import axios from 'axios';
import { paymentSettingsService } from './payment-settings.service';
import { paymentSettingsRepository } from './payment-settings.repository';

jest.mock('axios');
jest.mock('../../config/logger', () => ({ warn: jest.fn(), error: jest.fn(), info: jest.fn() }));
jest.mock('./payment-settings.repository', () => ({
  paymentSettingsRepository: {
    findProviderConfig: jest.fn(),
    listTerminals: jest.fn(),
    recordTestResult: jest.fn(),
  },
}));
jest.mock('../pos-payments/pos-payments.repository', () => ({
  posPaymentsRepository: { countUnsettledForProvider: jest.fn().mockResolvedValue(0) },
}));

const credentials = { mid: 'TESTMID', merchantKey: '1234567890123456' };

function savedWith(environment: string) {
  (paymentSettingsRepository.findProviderConfig as jest.Mock).mockResolvedValue({
    provider: 'paytm', credentials, environment, is_enabled: true,
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  (axios.post as jest.Mock).mockResolvedValue({ data: { body: { resultInfo: { resultCode: '0404' } } } });
  (paymentSettingsRepository.listTerminals as jest.Mock).mockResolvedValue([
    { provider: 'paytm', is_active: true, provider_terminal_id: '70002569' },
  ]);
});

// Regression: "Test connection" built the provider directly instead of through
// providerFactory, so it ignored the saved environment and always probed
// staging. A salon saved as production got 0330 "invalid checksum" — staging
// has never heard of a production merchant — which reads as a bad key.
it('tests a production salon against the production host', async () => {
  savedWith('production');
  const result = await paymentSettingsService.testConnection('salon', 'paytm');
  expect((axios.post as jest.Mock).mock.calls[0][0])
    .toBe('https://securegw-edc.paytmpayments.in/ecr/V2/payment/status');
  expect(result.message).toContain('Live (production)');
});

it('tests a sandbox salon against the staging host', async () => {
  savedWith('sandbox');
  const result = await paymentSettingsService.testConnection('salon', 'paytm');
  expect((axios.post as jest.Mock).mock.calls[0][0])
    .toBe('https://securegw-stage.paytm.in/ecr/V2/payment/status');
  expect(result.message).toContain('Test (sandbox)');
});

it('records the result under the environment it actually used', async () => {
  savedWith('production');
  await paymentSettingsService.testConnection('salon', 'paytm');
  const [, , ok, message] = (paymentSettingsRepository.recordTestResult as jest.Mock).mock.calls[0];
  expect(ok).toBe(true);
  expect(message).toContain('Live (production)');
});
