import pool from '../../../../config/database'
import type { WebhookAccount } from './webhooks.signature'

export const webhooksRepository = {

  // Every saved WhatsApp account a delivery could be about, with the secret needed to check its signature.
  // salon_id is compared as text so a malformed id in the URL simply matches nothing.
  async findSignatureAccounts(salonId: string | null, phoneNumberIds: string[], wabaIds: string[]): Promise<WebhookAccount[]> {
    const { rows } = await pool.query(
      `SELECT salon_id::text AS salon_id, app_secret, phone_number_id, waba_id FROM whatsapp_configs
       WHERE salon_id::text = $1 OR TRIM(phone_number_id) = ANY($2::text[]) OR TRIM(waba_id) = ANY($3::text[])`,
      [salonId, phoneNumberIds, wabaIds]
    )
    return rows
  },

  async hasInboundMessage(salonId: string, wamid: string): Promise<boolean> {
    const { rows } = await pool.query(
      `SELECT 1 FROM wa_messages WHERE wamid = $1 AND salon_id = $2 AND direction = 'INBOUND' LIMIT 1`,
      [wamid, salonId]
    )
    return rows.length > 0
  },

  async findVerifyToken(salonId: string): Promise<string | null> {
    const { rows } = await pool.query(
      `SELECT webhook_verify_token FROM whatsapp_configs WHERE salon_id = $1`,
      [salonId]
    )
    return rows[0]?.webhook_verify_token ?? null
  },

  async findSalonByPhoneNumberId(phoneNumberId: string): Promise<string | null> {
    // TRIM both sides — a phone_number_id saved with stray whitespace would
    // otherwise never match Meta's inbound payload, silently dropping every
    // incoming message for that salon (the `if (salonId)` guard swallows it).
    const { rows } = await pool.query(
      `SELECT salon_id FROM whatsapp_configs WHERE TRIM(phone_number_id) = TRIM($1) LIMIT 1`,
      [phoneNumberId]
    )
    return rows[0]?.salon_id ?? null
  },

  async findContactByWamid(wamid: string) {
    const { rows } = await pool.query(
      `SELECT id, campaign_id FROM wa_campaign_contacts WHERE wamid = $1`,
      [wamid]
    )
    return rows[0] || null
  },

  async markDelivered(wamid: string, timestamp: Date): Promise<void> {
    await pool.query(
      `UPDATE wa_campaign_contacts
       SET status       = CASE WHEN status = 'READ' THEN status ELSE 'DELIVERED' END,
           delivered_at = COALESCE(delivered_at, $1),
           updated_at   = NOW()
       WHERE wamid = $2`,
      [timestamp, wamid]
    )
  },

  async markRead(wamid: string, timestamp: Date): Promise<void> {
    await pool.query(
      `UPDATE wa_campaign_contacts
       SET status       = 'READ',
           read_at      = COALESCE(read_at, $1),
           delivered_at = COALESCE(delivered_at, $1),
           updated_at   = NOW()
       WHERE wamid = $2`,
      [timestamp, wamid]
    )
  },

  async markFailed(
    wamid:        string,
    status:       string,
    errorCode:    string | null,
    errorMessage: string | null
  ): Promise<void> {
    await pool.query(
      `UPDATE wa_campaign_contacts
       SET status        = $1,
           error_code    = $2,
           error_message = $3,
           updated_at    = NOW()
       WHERE wamid = $4`,
      [status, errorCode, errorMessage, wamid]
    )
  },

  async refreshCampaignCounts(campaignId: string): Promise<void> {
    const { rows: [c] } = await pool.query(`
      SELECT
        COUNT(*) FILTER (WHERE status IN ('SENT','DELIVERED','READ')) AS sent_count,
        COUNT(*) FILTER (WHERE status IN ('DELIVERED','READ'))        AS delivered_count,
        COUNT(*) FILTER (WHERE status = 'READ')                       AS read_count,
        COUNT(*) FILTER (WHERE status = 'FAILED')                     AS failed_count,
        COUNT(*) FILTER (WHERE status = 'BLOCKED')                    AS blocked_count,
        COUNT(*) FILTER (WHERE status = 'SKIPPED')                    AS skipped_count,
        COUNT(*) FILTER (WHERE status = 'PENDING')                    AS pending_count,
        COUNT(*)                                                       AS total
      FROM wa_campaign_contacts WHERE campaign_id = $1
    `, [campaignId])

    const done    = parseInt(c.sent_count) + parseInt(c.failed_count) + parseInt(c.blocked_count) + parseInt(c.skipped_count)
    // COMPLETED requires that no contact is still PENDING (every contact had a
    // send attempt), not just that the other counts add up. The status guard
    // below also keeps a PAUSED / SCHEDULED / FAILED campaign from being flipped
    // to COMPLETED by a delivery receipt arriving mid-way.
    const allDone = parseInt(c.pending_count) === 0 && done >= parseInt(c.total)

    await pool.query(`
      UPDATE wa_campaigns SET
        sent_count      = $1,
        delivered_count = $2,
        read_count      = $3,
        failed_count    = $4,
        blocked_count   = $5,
        ${allDone ? "status = CASE WHEN status IN ('SENDING', 'RUNNING') THEN 'COMPLETED' ELSE status END, completed_at = CASE WHEN status IN ('SENDING', 'RUNNING') THEN NOW() ELSE completed_at END," : ''}
        updated_at      = NOW()
      WHERE id = $6
    `, [c.sent_count, c.delivered_count, c.read_count, c.failed_count, c.blocked_count, campaignId])
  },
}