// ============================================================
// SalonOx — Expired Stock Write-Off Scheduler
// ============================================================
// Nightly sweep: for any retail product with a passed expiry date, writes off
// ONLY the stock that has expired, batch by batch (see expiry-batches.ts).
// Newer deliveries, stock without an expiry date and manual additions are kept.
// Each write-off is a stock_ledger 'expired' row. Idempotent: what was already
// written off is counted from the ledger, so re-running never removes it twice.

import logger from '../../config/logger'
import { stockLedgerRepository } from './stock-ledger.repository'

let schedulerInterval: NodeJS.Timeout | null = null

export async function runExpiryWriteOffSweep(): Promise<void> {
  const candidates = await stockLedgerRepository.findProductsWithExpiredBatches()
  if (!candidates.length) return

  let written = 0
  for (const product of candidates) {
    try {
      const result = await stockLedgerRepository.writeOffExpiredStock({ salonId: product.salon_id, productId: product.id })
      if (result.written > 0) written++
      if (result.unverified.length) {
        // Nothing is removed on a guess: these need a person to check the shelf.
        logger.warn('[EXPIRY-WRITE-OFF] expired purchases with no Stock Ledger receipt, not written off automatically', {
          productId: product.id, salonId: product.salon_id, purchases: result.unverified,
        })
      }
    } catch (err: any) {
      logger.error('[EXPIRY-WRITE-OFF] failed to write off product', { productId: product.id, message: err?.message })
    }
  }

  if (written > 0) {
    logger.info(`[EXPIRY-WRITE-OFF] Wrote off expired stock of ${written} product(s)`)
  }
}

export function startExpiryWriteOffScheduler(): void {
  if (schedulerInterval) return

  logger.info('[EXPIRY-WRITE-OFF] ⏰ Started — running every 24 hours')

  // Run once on start (idempotent — see module header), then daily.
  runExpiryWriteOffSweep().catch(err =>
    logger.error('[EXPIRY-WRITE-OFF] Initial run error:', err?.message)
  )

  schedulerInterval = setInterval(() => {
    runExpiryWriteOffSweep().catch(err =>
      logger.error('[EXPIRY-WRITE-OFF] Job error:', err?.message)
    )
  }, 24 * 60 * 60 * 1000)
}

export function stopExpiryWriteOffScheduler(): void {
  if (schedulerInterval) {
    clearInterval(schedulerInterval)
    schedulerInterval = null
    logger.info('[EXPIRY-WRITE-OFF] ⏰ Stopped')
  }
}
