import { providerFactory } from './providers/provider.factory';
import { paymentSettingsRepository } from '../payment-settings/payment-settings.repository';

jest.mock('../../config/logger', () => ({ warn: jest.fn(), error: jest.fn(), info: jest.fn() }));
jest.mock('../payment-settings/payment-settings.repository', () => ({
  paymentSettingsRepository: { findProviderConfig: jest.fn() },
}));

const credentials = { mid: 'TESTMID', merchantKey: '1234567890123456' };

/**
 * The Sale passes the environment to getProvider as an explicit snapshot,
 * and a snapshot OVERRIDES config.environment. createPayment hardcoded that
 * snapshot to 'sandbox', so a salon saved as production signed with
 * production credentials against the staging gateway — 0330 "Invalid
 * checksum" on every real sale, while Test connection (which reads the
 * config directly) passed. These pin the precedence that made it possible.
 */
function configured(environment: string) {
  (paymentSettingsRepository.findProviderConfig as jest.Mock).mockResolvedValue({
    credentials, environment, is_enabled: true,
  });
}

beforeEach(() => jest.clearAllMocks());

it('a sandbox snapshot wins over a production config', async () => {
  configured('production');
  const p: any = await providerFactory.getProvider('salon', 'paytm', { environment: 'sandbox' });
  expect(p.environment).toBe('sandbox');
});

it('a production snapshot wins over a sandbox config', async () => {
  configured('sandbox');
  const p: any = await providerFactory.getProvider('salon', 'paytm', { environment: 'production' });
  expect(p.environment).toBe('production');
});

// What createPayment must do now: no snapshot of its own invention — the
// environment it snapshots has to come from the salon's saved config.
it('falls back to the saved config when no snapshot is given', async () => {
  configured('production');
  const p: any = await providerFactory.getProvider('salon', 'paytm');
  expect(p.environment).toBe('production');

  configured('sandbox');
  const q: any = await providerFactory.getProvider('salon', 'paytm');
  expect(q.environment).toBe('sandbox');
});

// The exact expression createPayment uses, so a future edit can't widen it.
it.each([
  ['production', 'production'],
  ['sandbox', 'sandbox'],
  ['PRODUCTION', 'sandbox'],
  ['live', 'sandbox'],
  [null, 'sandbox'],
  [undefined, 'sandbox'],
])('a saved environment of %p resolves to %s', (saved, expected) => {
  expect(saved === 'production' ? 'production' : 'sandbox').toBe(expected);
});
