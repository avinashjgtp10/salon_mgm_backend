import crypto from 'crypto';
import config from '../../config/env';
import logger from '../../config/logger';
import { AppError } from '../../middleware/error.middleware';
import { decryptSecret, encryptSecret, secretBoxConfigured } from '../ai-credentials/secret-box';
import { TABBY_BASE_URLS, TabbyApiError, tabbyRequest, toTabbyAmount } from './tabby.client';
import { tabbyRepository } from './tabby.repository';
import { paymentSettingsRepository } from '../payment-settings/payment-settings.repository';
import {
  SaveTabbyConfigBody, TABBY_PROVIDER, TabbyCheckoutResponse, TabbyConfigRow, TabbyConfigView, TabbyCredentials,
  TabbyEnvironment, TabbyPaymentResponse, TabbyRegion,
} from './tabby.types';

const WEBHOOK_HEADER_TITLE = 'X-Auth-Key';
const REDACTED = /^•+$/;
// Tabby's published sandbox buyer. Only used for the connection probe on TEST keys.
const TEST_BUYER = { email: 'otp.success@tabby.ai', phone: '+971500000001' };

// ── helpers ────────────────────────────────────────────────────────────────

function parseEnvironment(value: unknown): TabbyEnvironment {
  const v = String(value ?? '').trim().toUpperCase();
  if (v !== 'TEST' && v !== 'LIVE') throw new AppError(400, 'environment must be TEST or LIVE', 'VALIDATION_ERROR');
  return v;
}

function parseRegion(value: unknown): TabbyRegion {
  const v = String(value ?? 'UAE').trim().toUpperCase();
  if (v !== 'UAE' && v !== 'KSA') throw new AppError(400, 'region must be UAE or KSA', 'VALIDATION_ERROR');
  return v;
}

/** A test key can only ever be used in TEST, and a live key only in LIVE. */
function assertKeyMatchesEnvironment(secretKey: string, environment: TabbyEnvironment): void {
  const isTestKey = secretKey.startsWith('sk_test_');
  const isLiveKey = secretKey.startsWith('sk_') && !isTestKey;
  if (environment === 'TEST' && !isTestKey) {
    throw new AppError(400, 'This is not a Tabby test key. Test mode needs a key that starts with sk_test_.', 'TABBY_KEY_ENV_MISMATCH');
  }
  if (environment === 'LIVE' && !isLiveKey) {
    throw new AppError(400, 'This is not a Tabby live key. Live mode needs a key that starts with sk_ (not sk_test_).', 'TABBY_KEY_ENV_MISMATCH');
  }
}

function assertPublicKeyMatchesEnvironment(publicKey: string, environment: TabbyEnvironment): void {
  const isTestKey = publicKey.startsWith('pk_test_');
  const isLiveKey = publicKey.startsWith('pk_') && !isTestKey;
  if ((environment === 'TEST' && !isTestKey) || (environment === 'LIVE' && !isLiveKey)) {
    throw new AppError(400, `The public key doesn't match ${environment} mode.`, 'TABBY_KEY_ENV_MISMATCH');
  }
}

function toNumberOrNull(value: unknown, min: number, max: number, label: string): number | null {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) throw new AppError(400, `${label} is not valid`, 'VALIDATION_ERROR');
  return n;
}

export function toConfigView(row: TabbyConfigRow): TabbyConfigView {
  return {
    environment: row.environment,
    region: row.region,
    has_secret_key: !!row.encrypted_secret_key,
    secret_last4: row.secret_last4,
    public_key: row.public_key,
    merchant_code: row.merchant_code,
    currency: row.currency,
    latitude: row.latitude === null ? null : Number(row.latitude),
    longitude: row.longitude === null ? null : Number(row.longitude),
    webhook_registered: !!row.webhook_id,
    online_enabled: row.online_enabled,
    pos_enabled: row.pos_enabled,
    is_active: row.is_active,
    last_tested_at: row.last_tested_at,
    last_test_result: row.last_test_result,
  };
}

function webhookUrl(): string | null {
  return config.publicBaseUrl ? `${config.publicBaseUrl}/api/v1/payments/tabby/webhook` : null;
}

function credentialsFromRow(row: TabbyConfigRow): TabbyCredentials {
  if (!row.encrypted_secret_key || !row.merchant_code) {
    throw new AppError(400, 'Tabby is not fully set up: add the secret key and merchant code.', 'TABBY_NOT_CONFIGURED');
  }
  let secretKey: string;
  try {
    secretKey = decryptSecret(row.encrypted_secret_key);
  } catch {
    throw new AppError(500, 'The saved Tabby key could not be read. Save the key again in settings.', 'TABBY_KEY_UNREADABLE');
  }
  // Re-checked on every load, so a mismatched row can never reach Tabby.
  assertKeyMatchesEnvironment(secretKey, row.environment);
  return {
    salonId: row.salon_id,
    environment: row.environment,
    region: row.region,
    secretKey,
    publicKey: row.public_key,
    merchantCode: row.merchant_code,
    currency: row.currency,
    latitude: row.latitude === null ? null : Number(row.latitude),
    longitude: row.longitude === null ? null : Number(row.longitude),
    baseUrl: TABBY_BASE_URLS[row.region],
  };
}

// ── service ────────────────────────────────────────────────────────────────

export const tabbyService = {

  /** Settings page: both environments, redacted. */
  async getConfigViews(salonId: string): Promise<{ TEST: TabbyConfigView | null; LIVE: TabbyConfigView | null; webhook_url: string | null }> {
    const rows = await tabbyRepository.listConfigs(salonId);
    const byEnv = (env: TabbyEnvironment) => {
      const row = rows.find((r) => r.environment === env);
      return row ? toConfigView(row) : null;
    };
    return { TEST: byEnv('TEST'), LIVE: byEnv('LIVE'), webhook_url: webhookUrl() };
  },

  /**
   * Decrypted credentials for server-side calls.
   * - no `environment`: the salon's ACTIVE row (new payments);
   * - `environment` + `followUp`: that exact row even if since switched off
   *   (status checks / capture / refund on a payment created earlier must keep working).
   */
  async getSalonTabbyConfig(
    salonId: string,
    opts: { environment?: TabbyEnvironment; followUp?: boolean } = {},
  ): Promise<TabbyCredentials> {
    const row = opts.environment
      ? await tabbyRepository.findConfig(salonId, opts.environment)
      : await tabbyRepository.findActiveConfig(salonId);
    if (!row || (!opts.followUp && !row.is_active)) {
      throw new AppError(400, 'Tabby is not enabled for this salon.', 'TABBY_NOT_ENABLED');
    }
    return credentialsFromRow(row);
  },

  async saveConfig(salonId: string, body: SaveTabbyConfigBody): Promise<TabbyConfigView> {
    if (!secretBoxConfigured()) {
      throw new AppError(500, 'Server encryption is not configured, so keys cannot be stored safely.', 'ENCRYPTION_NOT_CONFIGURED');
    }
    const environment = parseEnvironment(body.environment);
    const region = parseRegion(body.region);
    const existing = await tabbyRepository.findConfig(salonId, environment);

    const rawSecret = String(body.secret_key ?? '').trim();
    const newSecret = rawSecret && !REDACTED.test(rawSecret) ? rawSecret : '';
    if (!newSecret && !existing?.encrypted_secret_key) {
      throw new AppError(400, 'The secret key is required.', 'VALIDATION_ERROR');
    }
    if (newSecret) assertKeyMatchesEnvironment(newSecret, environment);

    const merchantCode = String(body.merchant_code ?? '').trim();
    if (!merchantCode || merchantCode.length > 100) {
      throw new AppError(400, 'The merchant code is required.', 'VALIDATION_ERROR');
    }
    const publicKey = String(body.public_key ?? '').trim() || null;
    if (publicKey) assertPublicKeyMatchesEnvironment(publicKey, environment);

    const row = await tabbyRepository.upsertConfig(salonId, environment, {
      region,
      encrypted_secret_key: newSecret ? encryptSecret(newSecret) : undefined,
      secret_last4: newSecret ? newSecret.slice(-4) : undefined,
      public_key: publicKey,
      merchant_code: merchantCode,
      latitude: toNumberOrNull(body.latitude, -90, 90, 'Latitude'),
      longitude: toNumberOrNull(body.longitude, -180, 180, 'Longitude'),
      online_enabled: body.online_enabled === true,
      pos_enabled: body.pos_enabled === true,
    });

    // A new key (or code/region) means the webhook registered under the old pair is
    // stale: drop it and register again. Best effort: saving never fails on this.
    const pairChanged = !!newSecret || existing?.merchant_code !== merchantCode || existing?.region !== region;
    if (pairChanged || !row.webhook_id) {
      await tabbyService.ensureWebhook(salonId, environment).catch((err) =>
        logger.warn('[tabby] webhook registration failed', { salonId, environment, message: err?.message }));
    }
    const fresh = await tabbyRepository.findConfig(salonId, environment);
    return toConfigView(fresh ?? row);
  },

  /**
   * Registers (or re-points) this salon's webhook with a fresh random secret. The
   * secret is what identifies the salon on incoming calls, so it's per salon + env.
   */
  async ensureWebhook(salonId: string, environment: TabbyEnvironment): Promise<{ registered: boolean; reason?: string }> {
    const url = webhookUrl();
    if (!url) return { registered: false, reason: 'PUBLIC_BASE_URL is not set on the server' };
    const creds = await tabbyService.getSalonTabbyConfig(salonId, { environment, followUp: true });
    const secret = crypto.randomBytes(24).toString('hex');
    const body = { url, header: { title: WEBHOOK_HEADER_TITLE, value: secret } };
    const headers = { 'X-Merchant-Code': creds.merchantCode };
    const base = { baseUrl: creds.baseUrl, secretKey: creds.secretKey, headers };

    // Reuse our own webhook if it is already registered (max 4 per key pair).
    const listed = await tabbyRequest<any>({ ...base, method: 'GET', path: '/api/v1/webhooks', retryable: true, label: 'webhooks.list' });
    const items: any[] = Array.isArray(listed) ? listed : (listed?.webhooks ?? listed?.items ?? []);
    const mine = items.find((w) => String(w?.url ?? '').replace(/\/$/, '') === url);

    let webhookId: string | null;
    if (mine?.id) {
      await tabbyRequest({ ...base, method: 'PUT', path: `/api/v1/webhooks/${mine.id}`, body, retryable: true, label: 'webhooks.update' });
      webhookId = String(mine.id);
    } else {
      const created = await tabbyRequest<any>({ ...base, method: 'POST', path: '/api/v1/webhooks', body, label: 'webhooks.register' });
      webhookId = created?.id ? String(created.id) : null;
    }
    await tabbyRepository.saveWebhook(salonId, environment, webhookId, encryptSecret(secret));
    return { registered: true };
  },

  /** Settings "Test connection": a minimal eligibility call proves key + merchant code + region. */
  async testConnection(salonId: string, environmentInput: unknown): Promise<{ ok: boolean; message: string }> {
    const environment = parseEnvironment(environmentInput);
    const creds = await tabbyService.getSalonTabbyConfig(salonId, { environment, followUp: true });
    let result: { ok: boolean; message: string };
    try {
      const buyer = environment === 'TEST' ? TEST_BUYER : { email: 'connection.test@example.com', phone: '+971500000001' };
      await tabbyRequest<TabbyCheckoutResponse>({
        baseUrl: creds.baseUrl, secretKey: creds.secretKey, method: 'POST', path: '/api/v2/checkout', label: 'checkout.test',
        body: { payment: { amount: '100.00', currency: creds.currency, buyer }, merchant_code: creds.merchantCode },
      });
      // 200 with created OR rejected both prove the credentials work.
      result = { ok: true, message: 'Connected to Tabby successfully.' };
    } catch (err) {
      result = { ok: false, message: connectionMessage(err) };
    }
    await tabbyRepository.saveTestResult(salonId, environment, result.message);
    return result;
  },

  async setActive(salonId: string, environmentInput: unknown, active: boolean): Promise<TabbyConfigView> {
    const environment = parseEnvironment(environmentInput);
    const row = await tabbyRepository.findConfig(salonId, environment);
    if (!row) throw new AppError(404, 'Save the Tabby settings first.', 'NOT_FOUND');
    if (active) {
      if (!row.encrypted_secret_key || !row.merchant_code) {
        throw new AppError(400, 'Add the secret key and merchant code before enabling Tabby.', 'TABBY_NOT_CONFIGURED');
      }
      if (row.currency !== 'AED') {
        throw new AppError(400, 'Tabby is available for AED only right now.', 'TABBY_CURRENCY_UNSUPPORTED');
      }
    }
    const updated = await tabbyRepository.setActive(salonId, environment, active);
    return toConfigView(updated ?? row);
  },

  /**
   * In-store (POS) payments need the salon's ACTIVE Tabby setup with POS switched on.
   * Returns the environment so the payment request can remember which one it used.
   */
  async getPosEnvironment(salonId: string): Promise<TabbyEnvironment> {
    const row = await tabbyRepository.findActiveConfig(salonId);
    if (!row || !row.pos_enabled || !row.encrypted_secret_key || !row.merchant_code) {
      throw new AppError(400, 'Tabby is not turned on for in-store payments. Turn it on in Add-ons, or choose another method.', 'PROVIDER_NOT_CONFIGURED');
    }
    if (row.currency !== 'AED') {
      throw new AppError(400, 'Tabby is available for AED only right now.', 'TABBY_CURRENCY_UNSUPPORTED');
    }
    return row.environment;
  },

  /**
   * The salon's one Tabby QR "terminal" (a payment_terminals row, so the existing request
   * records and branch matching work unchanged). Created on first use: salons have no
   * hardware to register, so there is nothing for them to set up.
   */
  async ensureQrTerminal(salonId: string): Promise<string> {
    const terminals = await paymentSettingsRepository.listTerminals(salonId);
    const existing = terminals.find((t) => t.provider === TABBY_PROVIDER && t.is_active);
    if (existing) return existing.id;
    const created = await paymentSettingsRepository.createTerminal({
      salon_id: salonId, provider: TABBY_PROVIDER, terminal_label: 'Tabby QR', provider_terminal_id: null, serial_number: null,
    } as any);
    return created.id;
  },

  // ── Tabby API operations (server-side only) ──────────────────────────────

  /**
   * Eligibility = a minimal /checkout call. Fail-open: if Tabby can't be reached,
   * Tabby still shows (the real session call then decides). Only an explicit
   * `rejected` hides it.
   */
  async checkTabbyEligibility(
    creds: TabbyCredentials,
    input: { amount: number; email: string; phone: string },
  ): Promise<{ eligible: boolean; checked: boolean; reason: string | null }> {
    try {
      const res = await tabbyRequest<TabbyCheckoutResponse>({
        baseUrl: creds.baseUrl, secretKey: creds.secretKey, method: 'POST', path: '/api/v2/checkout', label: 'checkout.eligibility',
        body: {
          payment: { amount: toTabbyAmount(input.amount), currency: creds.currency, buyer: { email: input.email, phone: input.phone } },
          merchant_code: creds.merchantCode,
        },
      });
      if (String(res.status).toLowerCase() === 'rejected') {
        return { eligible: false, checked: true, reason: res.configuration?.products?.installments?.rejection_reason ?? 'not_available' };
      }
      return { eligible: true, checked: true, reason: null };
    } catch (err) {
      if (err instanceof TabbyApiError && err.status !== null && err.status < 500 && err.status !== 429) throw err;
      logger.warn('[tabby] eligibility check unavailable, showing Tabby anyway', { salonId: creds.salonId });
      return { eligible: true, checked: false, reason: null };
    }
  },

  /**
   * Creates the in-store (POS) session. NEVER retried: after a timeout the session
   * may exist on Tabby's side, so the caller gets an `ambiguous` error and the
   * request is left for status checks / reconciliation instead of a second session.
   */
  async createTabbyPosSession(
    creds: TabbyCredentials,
    input: { amount: number; orderReference: string; terminalId: string },
  ): Promise<{
    rejected: boolean; rejectionReason: string | null;
    sessionId: string | null; paymentId: string | null; qrCodeUrl: string | null; webUrl: string | null; raw: unknown;
  }> {
    const res = await tabbyRequest<TabbyCheckoutResponse>({
      baseUrl: creds.baseUrl, secretKey: creds.secretKey, method: 'POST', path: '/api/v2/checkout', label: 'checkout.pos',
      body: {
        payment: {
          amount: toTabbyAmount(input.amount),
          currency: creds.currency,
          description: input.terminalId, // Tabby reads the unique terminal id from here
          order: { reference_id: input.orderReference },
          attachment: {
            body: JSON.stringify({
              latitude: creds.latitude ?? 0,
              longitude: creds.longitude ?? 0,
              timestamp: new Date().toISOString(),
            }),
            content_type: 'application/vnd.tabby.v1+json',
          },
        },
        merchant_code: creds.merchantCode,
      },
    });
    const product = res.configuration?.available_products?.installments?.[0];
    if (String(res.status).toLowerCase() !== 'created' || !res.payment?.id) {
      return {
        rejected: true, rejectionReason: res.configuration?.products?.installments?.rejection_reason ?? 'not_available',
        sessionId: res.id ?? null, paymentId: res.payment?.id ?? null, qrCodeUrl: null, webUrl: null, raw: res,
      };
    }
    return {
      rejected: false, rejectionReason: null,
      sessionId: res.id ?? null, paymentId: res.payment.id,
      qrCodeUrl: product?.qr_code ?? null, webUrl: product?.web_url ?? null, raw: res,
    };
  },

  /**
   * Hosted-page checkout for an online booking: the full session Tabby asks for (buyer, order, items,
   * address, history, return URLs), not the small eligibility payload. Never retried: after a timeout a
   * session may exist, and the caller releases the slot hold instead of guessing.
   */
  async createTabbyOnlineSession(
    creds: TabbyCredentials,
    input: {
      amount: number; subtotal: number; orderReference: string; lang: 'en' | 'ar';
      buyer: { name: string; email: string; phone: string };
      items: Array<{ title: string; unit_price: number }>;
      shipping: { city: string; address: string; zip: string };
      registeredSince: string;
      urls: { success: string; cancel: string; failure: string };
    },
  ): Promise<{ rejected: boolean; rejectionReason: string | null; sessionId: string | null; paymentId: string | null; webUrl: string | null }> {
    // Tabby checks that items + tax add up to the amount, so the tax is exactly the difference.
    const tax = Math.round((input.amount - input.subtotal) * 100) / 100;
    const res = await tabbyRequest<TabbyCheckoutResponse>({
      baseUrl: creds.baseUrl, secretKey: creds.secretKey, method: 'POST', path: '/api/v2/checkout', label: 'checkout.online',
      body: {
        payment: {
          amount: toTabbyAmount(input.amount),
          currency: creds.currency,
          buyer: input.buyer,
          buyer_history: { registered_since: input.registeredSince, loyalty_level: 0 },
          order_history: [],
          shipping_address: input.shipping,
          order: {
            reference_id: input.orderReference,
            tax_amount: toTabbyAmount(Math.max(0, tax)),
            discount_amount: toTabbyAmount(Math.max(0, -tax)),
            items: input.items.map((i) => ({ title: i.title, quantity: 1, unit_price: toTabbyAmount(i.unit_price), category: 'Beauty services' })),
          },
        },
        lang: input.lang,
        merchant_code: creds.merchantCode,
        merchant_urls: input.urls,
      },
    });
    const product = res.configuration?.available_products?.installments?.[0];
    if (String(res.status).toLowerCase() !== 'created' || !res.payment?.id || !product?.web_url) {
      return {
        rejected: true, rejectionReason: res.configuration?.products?.installments?.rejection_reason ?? 'not_available',
        sessionId: res.id ?? null, paymentId: res.payment?.id ?? null, webUrl: null,
      };
    }
    return { rejected: false, rejectionReason: null, sessionId: res.id ?? null, paymentId: res.payment.id, webUrl: product.web_url };
  },

  retrieveTabbyPayment(creds: TabbyCredentials, paymentId: string): Promise<TabbyPaymentResponse> {
    return tabbyRequest<TabbyPaymentResponse>({
      baseUrl: creds.baseUrl, secretKey: creds.secretKey, method: 'GET',
      path: `/api/v2/payments/${encodeURIComponent(paymentId)}`, retryable: true, label: 'payments.retrieve',
    });
  },

  /** Full-amount capture. Retry-safe because the reference_id is stable per payment. */
  captureTabbyPayment(creds: TabbyCredentials, paymentId: string, amount: number): Promise<TabbyPaymentResponse> {
    return tabbyRequest<TabbyPaymentResponse>({
      baseUrl: creds.baseUrl, secretKey: creds.secretKey, method: 'POST',
      path: `/api/v2/payments/${encodeURIComponent(paymentId)}/captures`,
      body: { amount: toTabbyAmount(amount), reference_id: captureReference(paymentId) },
      retryable: true, label: 'payments.capture',
    });
  },

  /** `referenceId` must be stable for one refund (e.g. `refund-<refundId>`), never time-based. */
  refundTabbyPayment(creds: TabbyCredentials, paymentId: string, amount: number, referenceId: string, reason?: string): Promise<TabbyPaymentResponse> {
    return tabbyRequest<TabbyPaymentResponse>({
      baseUrl: creds.baseUrl, secretKey: creds.secretKey, method: 'POST',
      path: `/api/v2/payments/${encodeURIComponent(paymentId)}/refunds`,
      body: { amount: toTabbyAmount(amount), reference_id: referenceId, ...(reason ? { reason: reason.slice(0, 250) } : {}) },
      retryable: true, label: 'payments.refund',
    });
  },

  /**
   * POS "Cancel payment". Allowed only while Tabby still has the payment as CREATED;
   * 'FINALIZED' means the customer already finished (re-check the payment, it may be paid).
   */
  async cancelTabbySession(creds: TabbyCredentials, sessionId: string): Promise<'CANCELLED' | 'FINALIZED'> {
    try {
      await tabbyRequest({
        baseUrl: creds.baseUrl, secretKey: creds.secretKey, method: 'POST',
        path: `/api/v2/checkout/${encodeURIComponent(sessionId)}/cancel`, retryable: true, label: 'checkout.cancel',
      });
      return 'CANCELLED';
    } catch (err) {
      if (err instanceof TabbyApiError && err.status === 400) return 'FINALIZED';
      throw err;
    }
  },

  /** Cancels an AUTHORIZED payment that was never captured. */
  closeTabbyPayment(creds: TabbyCredentials, paymentId: string): Promise<TabbyPaymentResponse> {
    return tabbyRequest<TabbyPaymentResponse>({
      baseUrl: creds.baseUrl, secretKey: creds.secretKey, method: 'POST',
      path: `/api/v2/payments/${encodeURIComponent(paymentId)}/close`, retryable: true, label: 'payments.close',
    });
  },
};

/** One stable idempotency key per payment: redirect, webhook and scheduler all send this. */
export function captureReference(tabbyPaymentId: string): string {
  return `capture-${tabbyPaymentId}`;
}

function connectionMessage(err: unknown): string {
  if (err instanceof TabbyApiError) {
    if (err.status === 401) return 'Tabby rejected the secret key, or the merchant code does not belong to it.';
    if (err.status === 403) return 'Tabby refused the request. Check the region (UAE or KSA) matches your merchant account.';
    if (err.status === 400) return 'Tabby did not accept the merchant code or currency. Check the merchant code.';
    if (err.status === null) return 'Could not reach Tabby. Try again in a moment.';
    return `Tabby returned an error (${err.status}).`;
  }
  return 'Connection test failed.';
}
