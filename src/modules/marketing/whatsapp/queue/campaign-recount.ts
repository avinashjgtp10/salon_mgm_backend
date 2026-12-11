import { webhooksRepository } from '../webhooks/webhooks.repository'
import logger from '../../../../config/logger'

// Meta reports 2-3 statuses per message, and each recount reads every contact of the campaign. At campaign speed that is far too
// many, so a campaign is recounted at most once per interval. The last report is always followed by a recount.
const EVERY_MS = 3_000

const lastRun = new Map<string, number>()
const waiting = new Set<string>()

async function recount(campaignId: string): Promise<void> {
  lastRun.set(campaignId, Date.now())
  try {
    await webhooksRepository.refreshCampaignCounts(campaignId)
  } catch (err: any) {
    logger.warn('[WA-CAMPAIGN] recount failed', { campaignId, message: err?.message })
  }
}

export async function refreshCampaignCountsSoon(campaignId: string): Promise<void> {
  if (waiting.has(campaignId)) return
  const wait = (lastRun.get(campaignId) ?? 0) + EVERY_MS - Date.now()
  if (wait <= 0) return recount(campaignId)

  waiting.add(campaignId)
  setTimeout(() => {
    waiting.delete(campaignId)
    void recount(campaignId)
  }, wait).unref()
}
