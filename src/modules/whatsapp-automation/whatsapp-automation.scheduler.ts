// ============================================================
// SalonOx — WhatsApp Automation Scheduler
// All times in IST (UTC+5:30)
// ============================================================

import logger from '../../config/logger'
import { waScheduledMessagesService } from './wa-scheduled-messages.service'
import { dateLocale } from "../../config/currency";
import { runServiceChainTick } from '../service-chains/service-chains.runner'
import { platformScheduledMessagesService } from '../platform-scheduled-messages/platform-scheduled-messages.service'

let schedulerInterval: NodeJS.Timeout | null = null
let dueTickInterval: NodeJS.Timeout | null = null

// Get current hour in IST — safe with NaN fallback
function getISTHour(): number {
  try {
    const parts = new Intl.DateTimeFormat(dateLocale(), {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      hour12: false,
    }).formatToParts(new Date())
    const h = parseInt(parts.find(p => p.type === 'hour')?.value ?? '')
    if (!Number.isFinite(h)) throw new Error('NaN hour')
    return h
  } catch (err) {
    logger.error('[WA-AUTO-SCHEDULER] getISTHour failed, defaulting to -1', err)
    return -1
  }
}

// Package/membership expiry, appointment reminders, and birthday wishes are
// no longer computed here at all — they're scheduled as real
// wa_scheduled_messages rows ahead of time, right when their source entity
// (a package, a membership, an appointment, a client) is created — see
// wa-scheduled-messages.service.ts's scheduleXxx() methods, called from
// client-packages/client-memberships/appointments/clients .service.ts. This
// hourly tick's only job is seeding the "time to redo this service" reminders.
async function runScheduledJobs(): Promise<void> {
  const hour   = getISTHour()

  // Hourly: schedule the "time to redo this service" reminder for newly paid visits.
  await waScheduledMessagesService.seedServiceRedoReminders().catch(err =>
    logger.error('[WA-AUTO-SCHEDULER] service redo seed failed:', err?.message))

  logger.info(`[WA-AUTO-SCHEDULER] Tick — IST hour ${String(hour).padStart(2,'0')}`)
}

export function startAutomationScheduler(): void {
  if (schedulerInterval) return

  logger.info('[WA-AUTO-SCHEDULER] ⏰ Started — 60min redo-reminder poll + 5min due-message poll')

  // Run immediately on start — idempotent, dedup guard prevents duplicates
  runScheduledJobs().catch(err =>
    logger.error('[WA-AUTO-SCHEDULER] Initial run error:', err?.message)
  )
  waScheduledMessagesService.runDueTick().catch(err =>
    logger.error('[WA-AUTO-SCHEDULER] Initial due-tick error:', err?.message)
  )
  runServiceChainTick().catch(err =>
    logger.error('[WA-AUTO-SCHEDULER] Initial service chain tick error:', err?.message)
  )
  platformScheduledMessagesService.runRescheduledTick().catch(err =>
    logger.error('[WA-AUTO-SCHEDULER] Initial rescheduled-reminder tick error:', err?.message)
  )

  // Hourly poll — only the redo-reminder seed is left in it.
  schedulerInterval = setInterval(() => {
    runScheduledJobs().catch(err =>
      logger.error('[WA-AUTO-SCHEDULER] Job error:', err?.message)
    )
  }, 60 * 60 * 1000)

  // Due-message poll — tighter cadence (mirrors the campaign scheduler's own
  // 60s poll for a different piece of state), so a row scheduled for e.g.
  // 10:00 AM actually sends close to 10:00, not up to an hour late.
  dueTickInterval = setInterval(() => {
    waScheduledMessagesService.runDueTick().catch(err =>
      logger.error('[WA-AUTO-SCHEDULER] Due-tick error:', err?.message)
    )
    // Service Chains: enrol new purchases, then send whatever is due.
    runServiceChainTick().catch(err =>
      logger.error('[WA-AUTO-SCHEDULER] Service chain tick error:', err?.message)
    )
    // Super Meta > Scheduled Messages: subscription reminders an admin rescheduled, whose time has come.
    platformScheduledMessagesService.runRescheduledTick().catch(err =>
      logger.error('[WA-AUTO-SCHEDULER] Rescheduled-reminder tick error:', err?.message)
    )
  }, 5 * 60 * 1000)
}

export function stopAutomationScheduler(): void {
  if (schedulerInterval) {
    clearInterval(schedulerInterval)
    schedulerInterval = null
  }
  if (dueTickInterval) {
    clearInterval(dueTickInterval)
    dueTickInterval = null
  }
  logger.info('[WA-AUTO-SCHEDULER] ⏰ Stopped')
}
