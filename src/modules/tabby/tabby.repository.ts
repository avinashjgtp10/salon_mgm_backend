import pool from '../../config/database';
import { TABBY_PROVIDER, TabbyConfigRow, TabbyEnvironment, TabbyPaymentRow, TabbyPaymentStatus } from './tabby.types';

// Every query is scoped by salon_id except the ones that look a row up by Tabby's
// own payment id (webhook / scheduler), which then derive the salon FROM the row.

export type SaveConfigFields = {
  region: string;
  encrypted_secret_key?: string | null; // undefined = keep stored
  secret_last4?: string | null;
  public_key: string | null;
  merchant_code: string | null;
  latitude: number | null;
  longitude: number | null;
  online_enabled: boolean;
  pos_enabled: boolean;
};

export const tabbyRepository = {

  // ── Config ──────────────────────────────────────────────────────────────
  async listConfigs(salonId: string): Promise<TabbyConfigRow[]> {
    const { rows } = await pool.query(
      `SELECT * FROM payment_gateway_configs WHERE salon_id = $1 AND provider = $2 ORDER BY environment`,
      [salonId, TABBY_PROVIDER],
    );
    return rows;
  },

  async findConfig(salonId: string, environment: TabbyEnvironment): Promise<TabbyConfigRow | null> {
    const { rows } = await pool.query(
      `SELECT * FROM payment_gateway_configs WHERE salon_id = $1 AND provider = $2 AND environment = $3`,
      [salonId, TABBY_PROVIDER, environment],
    );
    return rows[0] ?? null;
  },

  /** The one row currently switched on for the salon (at most one by service rule). */
  async findActiveConfig(salonId: string): Promise<TabbyConfigRow | null> {
    const { rows } = await pool.query(
      `SELECT * FROM payment_gateway_configs
        WHERE salon_id = $1 AND provider = $2 AND is_active = TRUE
        ORDER BY updated_at DESC LIMIT 1`,
      [salonId, TABBY_PROVIDER],
    );
    return rows[0] ?? null;
  },

  async upsertConfig(salonId: string, environment: TabbyEnvironment, f: SaveConfigFields): Promise<TabbyConfigRow> {
    const { rows } = await pool.query(
      `INSERT INTO payment_gateway_configs
         (salon_id, provider, environment, region, encrypted_secret_key, secret_last4, public_key,
          merchant_code, latitude, longitude, online_enabled, pos_enabled)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT (salon_id, provider, environment) DO UPDATE SET
         region               = EXCLUDED.region,
         encrypted_secret_key = COALESCE($5, payment_gateway_configs.encrypted_secret_key),
         secret_last4         = COALESCE($6, payment_gateway_configs.secret_last4),
         public_key           = EXCLUDED.public_key,
         merchant_code        = EXCLUDED.merchant_code,
         latitude             = EXCLUDED.latitude,
         longitude            = EXCLUDED.longitude,
         online_enabled       = EXCLUDED.online_enabled,
         pos_enabled          = EXCLUDED.pos_enabled,
         updated_at           = NOW()
       RETURNING *`,
      [
        salonId, TABBY_PROVIDER, environment, f.region,
        f.encrypted_secret_key ?? null, f.secret_last4 ?? null, f.public_key,
        f.merchant_code, f.latitude, f.longitude, f.online_enabled, f.pos_enabled,
      ],
    );
    return rows[0];
  },

  async saveTestResult(salonId: string, environment: TabbyEnvironment, result: string): Promise<void> {
    await pool.query(
      `UPDATE payment_gateway_configs
          SET last_tested_at = NOW(), last_test_result = $4, updated_at = NOW()
        WHERE salon_id = $1 AND provider = $2 AND environment = $3`,
      [salonId, TABBY_PROVIDER, environment, result.slice(0, 250)],
    );
  },

  async saveWebhook(salonId: string, environment: TabbyEnvironment, webhookId: string | null, encryptedSecret: string | null): Promise<void> {
    await pool.query(
      `UPDATE payment_gateway_configs
          SET webhook_id = $4, encrypted_webhook_secret = $5, updated_at = NOW()
        WHERE salon_id = $1 AND provider = $2 AND environment = $3`,
      [salonId, TABBY_PROVIDER, environment, webhookId, encryptedSecret],
    );
  },

  /**
   * Switch Tabby on for ONE environment; the salon's other Tabby row is switched
   * off in the same statement so test and live are never active together.
   */
  async setActive(salonId: string, environment: TabbyEnvironment, active: boolean): Promise<TabbyConfigRow | null> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if (active) {
        await client.query(
          `UPDATE payment_gateway_configs SET is_active = FALSE, updated_at = NOW()
            WHERE salon_id = $1 AND provider = $2 AND environment <> $3`,
          [salonId, TABBY_PROVIDER, environment],
        );
      }
      const { rows } = await client.query(
        `UPDATE payment_gateway_configs SET is_active = $4, updated_at = NOW()
          WHERE salon_id = $1 AND provider = $2 AND environment = $3 RETURNING *`,
        [salonId, TABBY_PROVIDER, environment, active],
      );
      await client.query('COMMIT');
      return rows[0] ?? null;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  },

  // ── Payments ────────────────────────────────────────────────────────────
  /** Newest first, for the reconciliation list. Only ever this salon's own payments. */
  async listPayments(salonId: string, limit: number, offset: number) {
    const { rows } = await pool.query(
      `SELECT tp.id, tp.channel, tp.environment, tp.order_reference, tp.tabby_payment_id, tp.amount, tp.captured_amount,
              tp.refunded_amount, tp.currency, tp.status, tp.created_at, tp.bill_id,
              c.full_name AS client_name
         FROM tabby_payments tp
         LEFT JOIN appointments a ON a.id = tp.bill_id
         LEFT JOIN clients c ON c.id = a.client_id
        WHERE tp.salon_id = $1
        ORDER BY tp.created_at DESC
        LIMIT $2 OFFSET $3`,
      [salonId, limit, offset],
    );
    return rows;
  },

  async insertPayment(p: {
    salon_id: string; bill_id: string | null; channel: 'ONLINE' | 'POS'; environment: TabbyEnvironment;
    order_reference: string; pos_payment_request_id: string | null;
    tabby_session_id: string | null; tabby_payment_id: string;
    amount: number; currency: string; checkout_url: string | null; qr_code_url: string | null;
    /** Online booking: the slot hold this payment is for. */
    hold_id?: string | null;
  }): Promise<TabbyPaymentRow> {
    const { rows } = await pool.query(
      `INSERT INTO tabby_payments
         (salon_id, bill_id, order_type, channel, environment, order_reference, pos_payment_request_id,
          tabby_session_id, tabby_payment_id, amount, currency, status, checkout_url, qr_code_url, hold_id)
       VALUES ($1,$2,'APPOINTMENT',$3,$4,$5,$6,$7,$8,$9,$10,'CREATED',$11,$12,$13)
       RETURNING *`,
      [
        p.salon_id, p.bill_id, p.channel, p.environment, p.order_reference, p.pos_payment_request_id,
        p.tabby_session_id, p.tabby_payment_id, p.amount, p.currency, p.checkout_url, p.qr_code_url, p.hold_id ?? null,
      ],
    );
    return rows[0];
  },

  async findPaymentByHold(holdId: string): Promise<(TabbyPaymentRow & { hold_id: string }) | null> {
    const { rows } = await pool.query(`SELECT * FROM tabby_payments WHERE hold_id = $1`, [holdId]);
    return rows[0] ?? null;
  },

  /** The captured online payment that paid an appointment, if any (for a refund on cancellation). */
  async findCapturedOnlineForBill(salonId: string, billId: string): Promise<TabbyPaymentRow | null> {
    const { rows } = await pool.query(
      `SELECT * FROM tabby_payments
        WHERE salon_id = $1 AND bill_id = $2 AND channel = 'ONLINE' AND status = 'CLOSED' AND captured_amount > 0
        ORDER BY created_at DESC LIMIT 1`,
      [salonId, billId],
    );
    return rows[0] ?? null;
  },

  async attachBill(id: string, billId: string): Promise<void> {
    await pool.query(`UPDATE tabby_payments SET bill_id = $2, updated_at = NOW() WHERE id = $1`, [id, billId]);
  },

  async findPaymentByTabbyId(tabbyPaymentId: string): Promise<TabbyPaymentRow | null> {
    const { rows } = await pool.query(`SELECT * FROM tabby_payments WHERE tabby_payment_id = $1`, [tabbyPaymentId]);
    return rows[0] ?? null;
  },

  async findPaymentById(id: string, salonId: string): Promise<TabbyPaymentRow | null> {
    const { rows } = await pool.query(`SELECT * FROM tabby_payments WHERE id = $1 AND salon_id = $2`, [id, salonId]);
    return rows[0] ?? null;
  },

  async updatePaymentStatus(
    id: string,
    patch: { status: TabbyPaymentStatus; captured_amount?: number; refunded_amount?: number; rejection_reason?: string | null },
  ): Promise<TabbyPaymentRow | null> {
    // Statuses only move forward: CREATED -> AUTHORIZED -> CLOSED, with REJECTED /
    // EXPIRED as dead ends. A late "authorized" never overwrites "closed".
    const { rows } = await pool.query(
      `UPDATE tabby_payments SET
          status           = $2,
          captured_amount  = COALESCE($3, captured_amount),
          refunded_amount  = COALESCE($4, refunded_amount),
          rejection_reason = COALESCE($5, rejection_reason),
          updated_at       = NOW()
        WHERE id = $1
          AND (
            status = $2
            OR (status = 'CREATED'    AND $2 IN ('AUTHORIZED','CLOSED','REJECTED','EXPIRED'))
            OR (status = 'AUTHORIZED' AND $2 IN ('CLOSED','EXPIRED'))
          )
        RETURNING *`,
      [id, patch.status, patch.captured_amount ?? null, patch.refunded_amount ?? null, patch.rejection_reason ?? null],
    );
    return rows[0] ?? null;
  },

  /**
   * Atomic claim: exactly one caller wins the right to capture this payment.
   * A claim older than 2 minutes is treated as abandoned (the process died between
   * claiming and capturing) and can be taken again; that is safe because the capture
   * reference_id is the same, so Tabby de-duplicates a repeat.
   */
  async claimCapture(id: string, referenceId: string): Promise<boolean> {
    const { rowCount } = await pool.query(
      `UPDATE tabby_payments
          SET capture_claimed_at = NOW(), capture_reference_id = $2, updated_at = NOW()
        WHERE id = $1 AND status = 'AUTHORIZED'
          AND (capture_claimed_at IS NULL OR capture_claimed_at < NOW() - INTERVAL '2 minutes')`,
      [id, referenceId],
    );
    return (rowCount ?? 0) > 0;
  },

  // ── Webhook events ──────────────────────────────────────────────────────
  /**
   * Stores an incoming event once. A redelivery has the same dedupe_key and gets the
   * existing row back (`inserted: false`) with its processing status.
   */
  async insertWebhookEvent(
    salonId: string, tabbyPaymentId: string, eventType: string, payload: unknown, dedupeKey: string,
  ): Promise<{ id: string; processing_status: string; inserted: boolean }> {
    const ins = await pool.query(
      `INSERT INTO tabby_webhook_events (salon_id, tabby_payment_id, event_type, payload, dedupe_key)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (dedupe_key) DO NOTHING
       RETURNING id, processing_status`,
      [salonId, tabbyPaymentId, eventType, JSON.stringify(payload ?? {}), dedupeKey],
    );
    if (ins.rows[0]) return { ...ins.rows[0], inserted: true };
    const { rows } = await pool.query(
      `SELECT id, processing_status FROM tabby_webhook_events WHERE dedupe_key = $1`, [dedupeKey],
    );
    return { ...rows[0], inserted: false };
  },

  async markWebhookEvent(id: string, status: 'PROCESSED' | 'IGNORED' | 'FAILED', error?: string): Promise<void> {
    await pool.query(
      `UPDATE tabby_webhook_events
          SET processing_status = $2, error_message = $3, processed_at = NOW()
        WHERE id = $1`,
      [id, status, error ? error.slice(0, 500) : null],
    );
  },

  /** Events we stored but never finished (process died, or processing failed). */
  async listUnfinishedWebhookEvents(olderThanSeconds: number): Promise<Array<{ id: string; tabby_payment_id: string }>> {
    const { rows } = await pool.query(
      `SELECT id, tabby_payment_id FROM tabby_webhook_events
        WHERE processing_status IN ('RECEIVED','FAILED')
          AND received_at < NOW() - ($1 || ' seconds')::interval
          AND received_at > NOW() - INTERVAL '2 days'
        ORDER BY received_at LIMIT 100`,
      [String(olderThanSeconds)],
    );
    return rows;
  },

  // ── Sweeps ──────────────────────────────────────────────────────────────
  /** AUTHORIZED but not captured yet: webhook missed, or capture failed earlier. */
  async listAuthorizedOlderThan(minutes: number): Promise<TabbyPaymentRow[]> {
    const { rows } = await pool.query(
      `SELECT * FROM tabby_payments
        WHERE status = 'AUTHORIZED' AND tabby_payment_id IS NOT NULL
          AND updated_at < NOW() - ($1 || ' minutes')::interval
        ORDER BY updated_at LIMIT 100`,
      [String(minutes)],
    );
    return rows;
  },

  /** Still CREATED well past Tabby's own ~30 minute expiry: ask Tabby what happened. */
  async listCreatedOlderThan(minutes: number): Promise<TabbyPaymentRow[]> {
    const { rows } = await pool.query(
      `SELECT * FROM tabby_payments
        WHERE status = 'CREATED' AND tabby_payment_id IS NOT NULL
          AND created_at < NOW() - ($1 || ' minutes')::interval
          AND created_at > NOW() - INTERVAL '2 days'
        ORDER BY created_at LIMIT 100`,
      [String(minutes)],
    );
    return rows;
  },

  /** POS sessions the customer never completed within the cancellation timeout. */
  async listStalePosSessions(seconds: number): Promise<TabbyPaymentRow[]> {
    const { rows } = await pool.query(
      `SELECT tp.* FROM tabby_payments tp
         JOIN pos_payment_requests r ON r.id = tp.pos_payment_request_id
        WHERE tp.channel = 'POS' AND tp.status = 'CREATED' AND tp.tabby_session_id IS NOT NULL
          AND r.status IN ('PENDING','PROCESSING')
          AND tp.created_at < NOW() - ($1 || ' seconds')::interval
        ORDER BY tp.created_at LIMIT 100`,
      [String(seconds)],
    );
    return rows;
  },

  async releaseCaptureClaim(id: string): Promise<void> {
    await pool.query(
      `UPDATE tabby_payments SET capture_claimed_at = NULL, updated_at = NOW()
        WHERE id = $1 AND status = 'AUTHORIZED'`,
      [id],
    );
  },
};
