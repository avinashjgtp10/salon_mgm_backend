import { Worker, Job } from 'bullmq'
import pool from '../../../../config/database'
import { redisConnection, CampaignJobData, CAMPAIGN_QUEUE_PREFIX } from './campaign.queue'
import { pacedSend, runInParallel, BATCH_PARALLEL } from './send-pace'
import { whatsappMetaApi } from '../shared/whatsapp.api'
import { buildTemplateSendComponents } from '../shared/template-components'
import { ensureTemplateMediaFresh, MediaRefreshError } from '../shared/template-media-refresh'
import { campaignsRepository } from '../campaigns/campaigns.repository'
import { TEMPLATE_COOLDOWN_HOURS, phoneDigits as digitsOf } from '../campaigns/campaign-cooldown'
import { inboxRepository } from '../inbox/inbox.repository'
import { webhooksRepository } from '../webhooks/webhooks.repository'
import { maskPhone } from '../../../utils/mask.util'
import logger from '../../../../config/logger'

// ── Normalize phone to E.164 ──────────────────────────────────────────────────
function normalizePhone(phone: string): string {
  const digits = phone.replace(/[^0-9]/g, '')
  if (phone.startsWith('+'))                           return '+' + digits
  if (digits.length === 10)                            return '+91' + digits
  if (digits.length === 12 && digits.startsWith('91')) return '+' + digits
  return '+' + digits
}

export const campaignWorker = new Worker<CampaignJobData>(
  'wa-campaign-messages',
  async (job: Job<CampaignJobData>) => {
    const { campaignId, salonId, contactIds } = job.data

    const { rows: [salonRow] } = await pool.query(`SELECT business_name FROM salons WHERE id = $1`, [salonId])
    const salonName = salonRow?.business_name ?? 'unknown'
    const logCtx = { campaignId, salonId, salonName }

    logger.info(`[WA-CAMPAIGN] batch START — salon "${salonName}"`, { ...logCtx, batchSize: contactIds.length, jobId: job.id })

    const { rows: [camp] } = await pool.query(
      `SELECT status FROM wa_campaigns WHERE id = $1`,
      [campaignId]
    )
    if (!camp || camp.status === 'PAUSED') {
      logger.info(`[WA-CAMPAIGN] batch SKIPPED — campaign ${!camp ? 'not found' : 'paused'}`, { ...logCtx, jobId: job.id })
      return
    }

    const { rows: [waConfig] } = await pool.query(
      `SELECT * FROM whatsapp_configs WHERE salon_id = $1`,
      [salonId]
    )
    if (!waConfig) throw new Error(`WhatsApp not configured for salon ${salonId} (${salonName})`)

    const { rows: [campaign] } = await pool.query(`
      SELECT c.*, t.name AS template_name, t.body_text,
             t.language, t.header_type, t.header_media_id, t.meta_template_id,
             t.buttons, to_jsonb(t)->>'lto_text' AS lto_text, to_jsonb(t)->'carousel' AS carousel
      FROM wa_campaigns c
      LEFT JOIN wa_templates t ON t.id = c.template_id
      WHERE c.id = $1
    `, [campaignId])

    // ── Pre-flight: catch missing media ID ────────────────────────────────────
    const hasMediaHeader = (
      campaign.header_type &&
      campaign.header_type !== 'none' &&
      campaign.header_type !== 'text'
    )
    if (hasMediaHeader && !campaign.header_media_id) {
      await pool.query(`
        UPDATE wa_campaign_contacts
        SET status        = 'FAILED',
            error_code    = 'MISSING_MEDIA_ID',
            error_message = 'Template has a media header but no media ID stored. Re-create the template with a file upload.',
            updated_at    = NOW()
        WHERE id = ANY($1::uuid[])
      `, [contactIds])

      await pool.query(`
        UPDATE wa_campaigns
        SET status       = 'FAILED',
            failed_count = failed_count + $1,
            updated_at   = NOW()
        WHERE id = $2
      `, [contactIds.length, campaignId])

      logger.error(`[WA-CAMPAIGN] ❌ aborted: template "${campaign.template_name}" has ${campaign.header_type} header but no header_media_id in DB.`, logCtx)
      return
    }

    // Meta forgets uploaded media after ~30 days: renew an expired header / carousel image before sending.
    try {
      const fresh = await ensureTemplateMediaFresh(
        {
          id: campaign.template_id, salon_id: salonId, meta_template_id: campaign.meta_template_id,
          header_type: campaign.header_type, header_media_id: campaign.header_media_id, carousel: campaign.carousel,
        },
        waConfig,
      )
      campaign.header_media_id = fresh.header_media_id
      campaign.carousel        = fresh.carousel
    } catch (err: any) {
      if (err instanceof MediaRefreshError) {
        await pool.query(
          `UPDATE wa_campaign_contacts SET status='FAILED', error_code='MEDIA_EXPIRED', error_message=$1, updated_at=NOW()
           WHERE id = ANY($2::uuid[]) AND status = 'PENDING'`,
          [err.message, contactIds]
        )
        logger.error(`[WA-CAMPAIGN] ❌ batch failed: ${err.message}`, logCtx)
        await webhooksRepository.refreshCampaignCounts(campaignId)
        return
      }
      // The check itself failed (network): send with the stored ids; Meta reports a genuinely dead one per contact.
      logger.warn('[WA-CAMPAIGN] media freshness check failed', { ...logCtx, message: err?.message })
    }

    // Only PENDING — if this job is a BullMQ retry after a partial failure
    // (e.g. the job threw after some contacts were already marked SENT/FAILED/
    // BLOCKED but before finishing), this must not re-fetch and re-send to
    // contacts already handled in the previous attempt.
    const { rows: contacts } = await pool.query(
      `SELECT * FROM wa_campaign_contacts WHERE id = ANY($1::uuid[]) AND status = 'PENDING'`,
      [contactIds]
    )

    // ── 24-hour cooldown: the same template is never sent to the same number twice inside TEMPLATE_COOLDOWN_HOURS.
    const recentlySent = await campaignsRepository.findRecentlySentDigits(
      salonId, campaign.template_id, contacts.map((c: any) => digitsOf(c.phone)).filter(Boolean), TEMPLATE_COOLDOWN_HOURS,
    )

    let sent = 0, failed = 0, blocked = 0

    // A few contacts at a time; how fast the messages actually go out is limited by pacedSend (see send-pace.ts).
    await runInParallel(contacts, BATCH_PARALLEL, async (contact: any) => {
      // Pause must stop sending NOW, not after the rest of this batch: re-check
      // before every contact. The remaining contacts stay PENDING (this check
      // runs before the claim below, so nothing is claimed and lost) and are
      // picked up again by Resume.
      const { rows: [live] } = await pool.query(`SELECT status FROM wa_campaigns WHERE id = $1`, [campaignId])
      if (!live || live.status === 'PAUSED') return false

      // ← normalize phone before sending — prevents duplicate conversations
      const normalizedPhone = normalizePhone(contact.phone)

      // Stalled-campaign recovery (and a manual Resume) re-queues contacts that are
      // still PENDING. If the original batch turns out to still be queued, both copies
      // would read the contact as PENDING and message the customer twice. Claim each
      // contact first: only one job gets it. The key includes updated_at, so a later
      // deliberate resend of the same contact (which touches updated_at) gets a fresh
      // claim. If Redis hiccups we send anyway - better a rare duplicate than a stall.
      try {
        const claimKey = `wa-claim:${contact.id}:${new Date(contact.updated_at).getTime()}`
        // Short-lived, so a worker that crashed after claiming doesn't leave the contact stuck for hours.
        const claimed = await redisConnection.set(claimKey, '1', 'EX', 10 * 60, 'NX')
        if (!claimed) return
      } catch { /* fail open */ }

      // This batch read the contact a while ago; another copy of it may have handled the contact since.
      if (await campaignsRepository.getContactStatus(contact.id) !== 'PENDING') return

      if (recentlySent.has(digitsOf(contact.phone))) {
        await pool.query(
          `UPDATE wa_campaign_contacts
           SET status='SKIPPED', error_code='RECENTLY_SENT', error_message=$1, updated_at=NOW()
           WHERE id=$2`,
          [`This template was already sent to this number in the last ${TEMPLATE_COOLDOWN_HOURS} hours`, contact.id]
        )
        return
      }

      try {
        // Header media + body variables + offer parts: shared with the Service Chain sender.
        const components = buildTemplateSendComponents(
          {
            body_text:       campaign.body_text,
            header_type:     campaign.header_type,
            header_media_id: campaign.header_media_id,
            buttons:         campaign.buttons,
            lto_text:        campaign.lto_text,
            carousel:        campaign.carousel,
          },
          { variables: contact.variables, fallbackName: contact.name, flowToken: `${salonId}:${campaignId}` }
        )

        const result = await pacedSend(() => whatsappMetaApi.sendTemplateMessage({
          phoneNumberId: waConfig.phone_number_id,
          accessToken:   waConfig.access_token,
          to:            normalizedPhone,   // ← use normalized
          templateName:  campaign.template_name,
          language:      campaign.language,
          components,
        }))

        const wamid = result?.messages?.[0]?.id

        // Meta has accepted the message: a database hiccup from here on must not mark it FAILED (a resend would duplicate it).
        for (let attempt = 1; attempt <= 3; attempt++) {
          try {
            await pool.query(
              `UPDATE wa_campaign_contacts
               SET status='SENT', wamid=$1, sent_at=NOW(), updated_at=NOW()
               WHERE id=$2`,
              [wamid, contact.id]
            )
            break
          } catch (dbErr: any) {
            logger.error(`[WA-CAMPAIGN] sent but could not be recorded (attempt ${attempt})`, { ...logCtx, contactId: contact.id, wamid, message: dbErr?.message })
            await new Promise(r => setTimeout(r, 500 * attempt))
          }
        }

        logger.info(`[WA-CAMPAIGN] ✅ SENT to ${maskPhone(normalizedPhone)} (wamid: ${wamid ?? 'none'})`, { ...logCtx, contactId: contact.id })

        // ── Save to inbox ────────────────────────────────────────────────────
        try {
          const messageBody = campaign.body_text ?? ''

          const mediaLabel =
            campaign.header_type === 'image'    ? '🖼 [Image]'    :
            campaign.header_type === 'video'    ? '🎬 [Video]'    :
            campaign.header_type === 'document' ? '📄 [Document]' : ''

          const lastMessagePreview = mediaLabel
            ? mediaLabel + (messageBody ? ' ' + messageBody.slice(0, 60) : '')
            : messageBody

          const conversationId = await inboxRepository.upsertConversation(
            salonId,
            normalizedPhone,        // ← use normalized — prevents duplicate conversations
            contact.name ?? null,
            lastMessagePreview,
            false                   // outbound — don't increment unread
          )

          await inboxRepository.insertMessage({
            conversationId,
            salonId,
            direction: 'OUTBOUND',
            body:      messageBody,
            wamid:     wamid ?? null,
            status:    'SENT',
            mediaType: hasMediaHeader ? campaign.header_type : null,
            mediaUrl:  hasMediaHeader ? campaign.header_media_id : null,
          })
        } catch (inboxErr: any) {
          logger.warn(`[WA-CAMPAIGN] Inbox write failed for ${maskPhone(normalizedPhone)}`, { ...logCtx, message: inboxErr?.message })
        }

        sent++

      } catch (err: any) {
        const errObj      = err?.response?.data?.error ?? {}
        const code        = errObj.code?.toString()    ?? 'unknown'
        const msg         = errObj.message             ?? err.message ?? 'Unknown error'
        const isBlocked   = [131047, 131026, 131051, 131049].includes(parseInt(code))
        // 131042 = "Business eligibility payment issue" — Meta account-level
        // billing/eligibility block, not a per-recipient problem. Tagged
        // separately so it's unmistakable in logs/DB if it recurs (previously
        // diagnosed as the root cause of the "GoodHairDayOffer" mass-failure).
        const isBilling   = parseInt(code) === 131042

        await pool.query(
          `UPDATE wa_campaign_contacts
           SET status=$1, error_code=$2, error_message=$3, updated_at=NOW()
           WHERE id=$4`,
          [(isBlocked || isBilling) ? 'BLOCKED' : 'FAILED', code, msg, contact.id]
        );
        logger.warn(`[WA-CAMPAIGN] ❌ ${(isBlocked || isBilling) ? 'BLOCKED' : 'FAILED'} to ${maskPhone(normalizedPhone)} — Meta [${code}] ${msg}`, { ...logCtx, contactId: contact.id })
        if (isBlocked || isBilling) { blocked++ } else { failed++ }
      }
      return undefined
    })

    // Recompute the campaign's counts ABSOLUTELY from the contacts table (the
    // single source of truth), not by incrementing. The old `sent_count = sent_count + $1`
    // raced with the webhook handler's full-recompute (delivery/read receipts
    // arrive continuously mid-send), and a safeQuery auto-retry on a dropped ack
    // could double-apply an increment — together these caused sent_count to
    // fluctuate up/down and even exceed total_contacts in production. Using the
    // same idempotent recompute on both paths removes the race entirely. This
    // also flips the campaign to COMPLETED when everything is terminal.
    logger.info(`[WA-CAMPAIGN] batch COMPLETE — salon "${salonName}" sent=${sent} failed=${failed} blocked=${blocked}`, { ...logCtx, jobId: job.id })
    await webhooksRepository.refreshCampaignCounts(campaignId)
  },
  // concurrency was 100 against a Postgres pool capped at 20 (config/database.ts) —
  // with 20+ batch jobs hitting the DB nearly simultaneously, pool contention/
  // timeouts on the unprotected top-of-job queries was the main driver of
  // batches failing outright at scale. 10 leaves real headroom for the rest
  // of the app sharing the same pool.
  { connection: redisConnection, prefix: CAMPAIGN_QUEUE_PREFIX, concurrency: 10 }
)

campaignWorker.on('failed', (j, e) => logger.error(
  `[WA-CAMPAIGN] ❌ Job ${j?.id} (campaign ${j?.data?.campaignId}, salon ${j?.data?.salonId}, batch ${j?.data?.batchIndex}, attempt ${j?.attemptsMade}/${j?.opts?.attempts}) failed`,
  { campaignId: j?.data?.campaignId, salonId: j?.data?.salonId, message: e.message }
))