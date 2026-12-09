import { AppError } from '../../../middleware/error.middleware';
import { paymentSettingsRepository } from '../../payment-settings/payment-settings.repository';
import { PosProviderId } from '../pos-payments.types';
import { PaymentProvider } from './provider.types';
import { ManualProvider } from './manual.provider';
import { PaytmProvider } from './paytm.provider';
import { TabbyProvider } from './tabby.provider';
import { tabbyService } from '../../tabby/tabby.service';

export const providerFactory = {
  /**
   * A provider client for the salon.
   *
   * New payments need the provider enabled. A follow-up is always resolved
   * against the environment the payment was CREATED in, never the salon's
   * current one: re-pointing a salon from sandbox to production (or back)
   * must not send an in-flight payment's status/abort to a gateway that has
   * never heard of it. Follow-ups keep working after disabling the provider.
   */
  async getProvider(
    salonId: string,
    provider: PosProviderId,
    followUp?: { environment?: string | null },
  ): Promise<PaymentProvider> {
    if (provider === 'manual') return new ManualProvider();

    if (provider === 'tabby') {
      // Tabby keeps its own encrypted credentials (payment_gateway_configs), not
      // payment_provider_configs. A follow-up on an existing payment uses the
      // environment it was created in; a new payment uses the salon's active one.
      const snapshot = followUp?.environment;
      const environment = snapshot === 'TEST' || snapshot === 'LIVE' ? snapshot : await tabbyService.getPosEnvironment(salonId);
      return new TabbyProvider(salonId, environment);
    }

    const config = await paymentSettingsRepository.findProviderConfig(salonId, provider);
    if (!config || (!followUp && !config.is_enabled)) {
      throw new AppError(400, `${provider} is not configured/enabled for this salon`, 'PROVIDER_NOT_CONFIGURED');
    }
    const credentials = (config.credentials ?? {}) as Record<string, string>;

    switch (provider) {
      case 'paytm': {
        // Follow-up: the environment the payment was created in. New payment:
        // the salon's configured one. Only an explicit 'production' counts.
        const snapshot = followUp?.environment ?? config.environment;
        return new PaytmProvider(credentials, snapshot === 'production' ? 'production' : 'sandbox');
      }
      default:
        throw new AppError(400, `Unknown provider: ${provider}`, 'UNKNOWN_PROVIDER');
    }
  },
};
