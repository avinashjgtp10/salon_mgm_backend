export type TabbyEnvironment = 'TEST' | 'LIVE';
export type TabbyRegion = 'UAE' | 'KSA';

/** Tabby's own payment lifecycle (API returns upper-case, webhooks lower-case). */
export type TabbyPaymentStatus = 'CREATED' | 'AUTHORIZED' | 'CLOSED' | 'REJECTED' | 'EXPIRED';

export const TABBY_PROVIDER = 'tabby';

/** Row of payment_gateway_configs. The encrypted columns never leave the server. */
export type TabbyConfigRow = {
  id: string;
  salon_id: string;
  provider: string;
  environment: TabbyEnvironment;
  region: TabbyRegion;
  encrypted_secret_key: string | null;
  secret_last4: string | null;
  public_key: string | null;
  merchant_code: string | null;
  currency: string;
  latitude: string | number | null;
  longitude: string | number | null;
  webhook_id: string | null;
  encrypted_webhook_secret: string | null;
  online_enabled: boolean;
  pos_enabled: boolean;
  is_active: boolean;
  last_tested_at: string | null;
  last_test_result: string | null;
  created_at: string;
  updated_at: string;
};

/** What the settings page may see. No secret, only whether one is saved + last 4. */
export type TabbyConfigView = {
  environment: TabbyEnvironment;
  region: TabbyRegion;
  has_secret_key: boolean;
  secret_last4: string | null;
  public_key: string | null;
  merchant_code: string | null;
  currency: string;
  latitude: number | null;
  longitude: number | null;
  webhook_registered: boolean;
  online_enabled: boolean;
  pos_enabled: boolean;
  is_active: boolean;
  last_tested_at: string | null;
  last_test_result: string | null;
};

export type SaveTabbyConfigBody = {
  environment?: string;
  region?: string;
  // Blank / the redacted placeholder keeps the stored key.
  secret_key?: string;
  public_key?: string;
  merchant_code?: string;
  latitude?: number | string | null;
  longitude?: number | string | null;
  online_enabled?: boolean;
  pos_enabled?: boolean;
};

/** Decrypted credentials, server-side only. Never log or return this. */
export type TabbyCredentials = {
  salonId: string;
  environment: TabbyEnvironment;
  region: TabbyRegion;
  secretKey: string;
  publicKey: string | null;
  merchantCode: string;
  currency: string;
  latitude: number | null;
  longitude: number | null;
  baseUrl: string;
};

export type TabbyCheckoutResponse = {
  id?: string;
  status?: string; // 'created' | 'rejected' | 'expired'
  payment?: { id?: string; status?: string; amount?: string; currency?: string };
  configuration?: {
    available_products?: {
      installments?: Array<{ web_url?: string; qr_code?: string }>;
    };
    products?: { installments?: { rejection_reason?: string | null } };
  };
};

export type TabbyPaymentResponse = {
  id: string;
  status: string; // upper-case
  amount?: string;
  currency?: string;
  is_test?: boolean;
  order?: { reference_id?: string };
  captures?: Array<{ id?: string; amount?: string; reference_id?: string; created_at?: string }>;
  refunds?: Array<{ id?: string; amount?: string; reference_id?: string; created_at?: string; reason?: string }>;
};

export type TabbyPaymentRow = {
  id: string;
  salon_id: string;
  bill_id: string | null;
  order_type: string;
  channel: 'ONLINE' | 'POS';
  environment: TabbyEnvironment;
  order_reference: string;
  pos_payment_request_id: string | null;
  tabby_session_id: string | null;
  tabby_payment_id: string | null;
  amount: string | number;
  captured_amount: string | number;
  refunded_amount: string | number;
  currency: string;
  status: TabbyPaymentStatus;
  checkout_url: string | null;
  qr_code_url: string | null;
  rejection_reason: string | null;
  capture_claimed_at: string | null;
  capture_reference_id: string | null;
  created_at: string;
  updated_at: string;
};
