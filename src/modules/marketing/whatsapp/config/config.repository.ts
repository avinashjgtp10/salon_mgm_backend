import pool from '../../../../config/database'
import { WhatsAppConfig, SaveConfigBody } from './config.types'
export const configRepository = {

  // Display name of a salon (for the credentials download's file name / header).
  async findSalonName(salonId: string): Promise<string | null> {
    const { rows } = await pool.query(
      `SELECT COALESCE(business_name, slug) AS name FROM salons WHERE id = $1`,
      [salonId]
    )
    return rows[0]?.name ?? null
  },

  async findBySalonId(salonId: string): Promise<WhatsAppConfig | null> {
    const { rows } = await pool.query(
      `SELECT * FROM whatsapp_configs WHERE salon_id = $1`,
      [salonId]
    )
    return rows[0] || null
  },

  // ── All configured connections — used by the background limit-sync job ────
  // Deliberately NOT gated on is_verified: that flag only ever gets set by a
  // one-time "Test Connection" click in Settings > Integrations, unrelated to
  // whether the connection is actually live — a salon can be sending real
  // messages for months without anyone ever clicking it again. Gating the
  // sync on it meant daily_limit silently froze at whatever it was initially
  // set to (the generic default) for any salon that never happened to
  // (re)click Test Connection, even though the connection itself works fine.
  async findAllConfigured(): Promise<WhatsAppConfig[]> {
    const { rows } = await pool.query(
      `SELECT * FROM whatsapp_configs WHERE access_token IS NOT NULL`
    )
    return rows
  },

  // ── Check if verify token is taken by another salon ───────────────────────
  async isVerifyTokenTaken(token: string, salonId: string): Promise<boolean> {
    const { rows } = await pool.query(
      `SELECT 1 FROM whatsapp_configs
       WHERE TRIM(webhook_verify_token) = TRIM($1)
         AND salon_id != $2
       LIMIT 1`,
      [token, salonId]
    )
    return rows.length > 0
  },

  async upsert(salonId: string, body: SaveConfigBody): Promise<WhatsAppConfig> {
    const { rows } = await pool.query(`
      INSERT INTO whatsapp_configs
        (salon_id, phone_number_id, waba_id, app_id, app_secret,
         access_token, webhook_verify_token, display_phone)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      ON CONFLICT (salon_id) DO UPDATE SET
        phone_number_id      = EXCLUDED.phone_number_id,
        waba_id              = EXCLUDED.waba_id,
        app_id               = COALESCE(NULLIF(EXCLUDED.app_id,     ''), whatsapp_configs.app_id),
        app_secret           = COALESCE(NULLIF(EXCLUDED.app_secret, ''), whatsapp_configs.app_secret),
        access_token         = CASE
                                 WHEN EXCLUDED.access_token IS NULL OR EXCLUDED.access_token = ''
                                 THEN whatsapp_configs.access_token
                                 ELSE EXCLUDED.access_token
                               END,
        webhook_verify_token = EXCLUDED.webhook_verify_token,
        -- A save that does not carry the number keeps the saved one, unless the phone number itself changed.
        display_phone        = CASE
                                 WHEN EXCLUDED.display_phone IS NOT NULL AND EXCLUDED.display_phone <> '' THEN EXCLUDED.display_phone
                                 WHEN EXCLUDED.phone_number_id = whatsapp_configs.phone_number_id THEN whatsapp_configs.display_phone
                                 ELSE NULL
                               END,
        updated_at           = NOW()
      RETURNING *
    `, [
      salonId,
      body.phone_number_id,
      body.waba_id,
      body.app_id              ?? null,
      body.app_secret          ?? null,
      body.access_token        ?? null,
      body.webhook_verify_token,
      body.display_phone       ?? null,
    ])
    return rows[0]
  },

  // The connection now points at a different phone number / WABA: the old "verified" tick and limits no longer apply.
  async markUnverified(salonId: string): Promise<void> {
    await pool.query(`UPDATE whatsapp_configs SET is_verified = false, display_phone = NULL, updated_at = NOW() WHERE salon_id = $1`, [salonId])
  },

  async delete(salonId: string): Promise<void> {
    await pool.query(`DELETE FROM whatsapp_configs WHERE salon_id = $1`, [salonId])
  },

  // Only the shown phone number - used to fill in a connection that was saved without one.
  async setDisplayPhone(salonId: string, displayPhone: string): Promise<WhatsAppConfig | null> {
    const { rows } = await pool.query(
      `UPDATE whatsapp_configs SET display_phone = $2, updated_at = NOW() WHERE salon_id = $1 RETURNING *`,
      [salonId, displayPhone],
    )
    return rows[0] || null
  },

  async setVerified(
    salonId:      string,
    displayPhone: string,
    qualityRating: string,
    dailyLimit:   number
  ): Promise<WhatsAppConfig> {
    const { rows } = await pool.query(`
      UPDATE whatsapp_configs SET
        is_verified    = true,
        display_phone  = $2,
        quality_rating = $3,
        daily_limit    = $4,
        updated_at     = NOW()
      WHERE salon_id = $1
      RETURNING *
    `, [salonId, displayPhone, qualityRating, dailyLimit])
    return rows[0]
  },
}