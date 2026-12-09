import axios from 'axios';
import { PaytmProvider } from './paytm.provider';
import { providerFactory } from './provider.factory';
import { paymentSettingsRepository } from '../../payment-settings/payment-settings.repository';

jest.mock('axios');
jest.mock('../../../config/logger', () => ({ warn: jest.fn(), error: jest.fn(), info: jest.fn() }));
jest.mock('../../payment-settings/payment-settings.repository', () => ({
  paymentSettingsRepository: { findProviderConfig: jest.fn() },
}));

const credentials = { mid: 'TESTMID', merchantKey: '1234567890123456' };
const ctx = {
  reference: 'PAY12345678', providerTransactionId: null,
  terminalProviderId: '12345678', requestedAt: new Date('2026-11-12T06:00:00Z'),
};

const SANDBOX_URLS = [
  'https://securegw-stage.paytm.in/ecr/payment/request',
  'https://securegw-stage.paytm.in/ecr/V2/payment/status',
  'https://securegw-stage.paytm.in/ecr/abort/txn',
  'https://securegw-stage.paytm.in/ecr/V2/payment/status',
];
const PRODUCTION_URLS = [
  'https://securegw-edc.paytmpayments.in/ecr/payment/request',
  'https://securegw-edc.paytmpayments.in/ecr/V2/payment/status',
  'https://securegw-edc.paytm.com/ecr/abort/txn',
  'https://securegw-edc.paytmpayments.in/ecr/V2/payment/status',
];

/** Sale, Status, Abort, connection probe — in that order. */
async function callEveryEndpoint(followUp?: { environment?: string | null }) {
  const provider = await providerFactory.getProvider('salon', 'paytm', followUp);
  await provider.createPayment({ ...ctx, amount: 1, currency: 'INR' });
  await provider.getPaymentStatus(ctx);
  await provider.cancelPayment(ctx);
  await provider.testConnection({ terminalProviderIds: [ctx.terminalProviderId] });
  return (axios.post as jest.Mock).mock.calls.map(([url]) => url);
}

function configuredWith(environment: unknown) {
  (paymentSettingsRepository.findProviderConfig as jest.Mock).mockResolvedValue({
    credentials, environment, is_enabled: true,
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  (axios.post as jest.Mock).mockResolvedValue({ data: { body: { resultInfo: { resultCode: '0404' } } } });
  configuredWith('sandbox');
});

it('sends a sandbox salon to the staging hosts', async () => {
  expect(await callEveryEndpoint()).toEqual(SANDBOX_URLS);
});

it('sends a production salon to the production hosts', async () => {
  configuredWith('production');
  expect(await callEveryEndpoint()).toEqual(PRODUCTION_URLS);
});

it('never redirects, in either environment', async () => {
  configuredWith('production');
  await callEveryEndpoint();
  for (const [, , options] of (axios.post as jest.Mock).mock.calls) {
    expect(options.maxRedirects).toBe(0);
  }
});

// A payment is resolved on the gateway it was created on. If a salon switches
// mode mid-flight, sending its status/abort to the other gateway would ask a
// server that has never heard of the transaction, and it would look lost.
it('resolves a production follow-up on production even when the salon is now sandbox', async () => {
  configuredWith('sandbox');
  expect(await callEveryEndpoint({ environment: 'production' })).toEqual(PRODUCTION_URLS);
});

it('resolves a sandbox follow-up on staging even when the salon is now production', async () => {
  configuredWith('production');
  expect(await callEveryEndpoint({ environment: 'sandbox' })).toEqual(SANDBOX_URLS);
});

// Only an explicit 'production' may move real money.
it.each([null, undefined, '', 'PRODUCTION', 'live', 'prod'])(
  'falls back to sandbox for the stored environment %p',
  async (environment) => {
    configuredWith(environment);
    expect(await callEveryEndpoint()).toEqual(SANDBOX_URLS);
  },
);

it('labels connection diagnostics by the environment it actually used', async () => {
  const sandbox = await new PaytmProvider(credentials, 'sandbox').testConnection({ terminalProviderIds: ['12345678'] });
  expect(sandbox.message).toContain('Test (sandbox)');

  const production = await new PaytmProvider(credentials, 'production').testConnection({ terminalProviderIds: ['12345678'] });
  expect(production.message).toContain('Live (production)');
});

it('defaults to sandbox when no environment is passed at all', async () => {
  const result = await new PaytmProvider(credentials).testConnection({ terminalProviderIds: ['12345678'] });
  expect(result.message).toContain('Test (sandbox)');
});
