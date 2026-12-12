import './config/assert-secrets' // must stay first
import './modules/marketing/whatsapp/queue/campaign.processor'
import http from 'http'
import app from './app'
import config from './config/env'
import logger from './config/logger'
import db from './config/database'
import redis from './config/redis'
import { initSocket } from './config/socket'
import { startCampaignScheduler, stopCampaignScheduler } from './modules/marketing/whatsapp/queue/campaign.scheduler'
import { startAutomationScheduler, stopAutomationScheduler } from './modules/whatsapp-automation/whatsapp-automation.scheduler'
import { startWaLimitSyncScheduler, stopWaLimitSyncScheduler } from './modules/marketing/whatsapp/config/wa-limit-sync.scheduler'
import { startWaPricingSyncScheduler, stopWaPricingSyncScheduler } from './modules/marketing/whatsapp/pricing/wa-pricing-sync.scheduler'
import { startUpkeepReminderScheduler } from './modules/upkeep/upkeep.reminders'
import { startAttendanceReminderScheduler, stopAttendanceReminderScheduler } from './modules/attendance/staffAttendance.scheduler'
import { startAutoAbsentScheduler, stopAutoAbsentScheduler } from './modules/attendance/staffAttendance.autoAbsent'
import { startRequestReminderScheduler, stopRequestReminderScheduler } from './modules/staff-requests/staffRequests.scheduler'
import { startFestivalReminderScheduler, stopFestivalReminderScheduler } from './modules/festivals/festival-reminder.scheduler'
import { startReceptionistFollowUpScheduler, stopReceptionistFollowUpScheduler } from './modules/wa-receptionist/receptionist.followup'
import { startCallbackDeadlineScheduler, stopCallbackDeadlineScheduler } from './modules/support/support.callbackScheduler'
import { startNoShowScheduler, stopNoShowScheduler } from './modules/appointments/appointments.scheduler'
import { startPushReceiptScheduler, stopPushReceiptScheduler } from './modules/notifications/pushNotification.service'
import { startBotQuestionsCleanupScheduler, stopBotQuestionsCleanupScheduler } from './modules/bot/bot-questions-cleanup.scheduler'
import { startExpiryWriteOffScheduler, stopExpiryWriteOffScheduler } from './modules/inventory/expiry-write-off.scheduler'
import { startInventoryAlertsScheduler, stopInventoryAlertsScheduler } from './modules/inventory/inventory-alerts.scheduler'
import { startPosPaymentsScheduler, stopPosPaymentsScheduler } from './modules/pos-payments/pos-payments.scheduler'
import { startTabbyScheduler, stopTabbyScheduler } from './modules/tabby/tabby.scheduler'
import { startSalonDeactivationReminderScheduler, stopSalonDeactivationReminderScheduler } from './modules/super-admin/salon-deactivation-reminder.scheduler'
import { startSubscriptionExpiryReminderScheduler, stopSubscriptionExpiryReminderScheduler } from './modules/subscriptions/subscription-expiry-reminder.service'
import { startGlossaryRefresh } from './config/glossary'

const PORT = config.port

// Test database connection
db.query('SELECT NOW()')
  .then(() => { logger.info('✅ Database connection successful') })
  .catch((err) => {
    logger.error('❌ Database connection failed:', err)
    process.exit(1)
  })

// Test Redis connection
redis.ping().then(() => { logger.info('✅ Redis connection successful') })

// Create HTTP server and attach Socket.io
const httpServer = http.createServer(app)
initSocket(httpServer)
logger.info('🔌 Socket.io initialized')

// Start server
httpServer.listen(PORT, () => {
  logger.info(`🚀 Server running on port ${PORT}`)
  logger.info(`📍 Environment: ${config.env}`)
  logger.info(`🌐 API: http://localhost:${PORT}/api/${config.apiVersion}`)

  // The saved "Do Not Translate" word list (receipts, e-mails and messages follow it)
  startGlossaryRefresh()

  // Start campaign scheduler after server is ready
  startCampaignScheduler()

  // Start WhatsApp automation scheduler (separate from campaigns)
  startAutomationScheduler()

  // Keep daily_limit / quality_rating in sync with Meta's tier upgrades
  startWaLimitSyncScheduler()

  // Keep the stored copy of Meta's WhatsApp price list current (Marketing > Policy, campaign cost estimate)
  startWaPricingSyncScheduler()

  // Auto-flip overdue unpaid appointments to no-show
  startNoShowScheduler()
  startAttendanceReminderScheduler()
  // Marks a rostered no-show as Absent once their shift has ended (hourly, safe to repeat)
  startAutoAbsentScheduler()
  startRequestReminderScheduler()
  startUpkeepReminderScheduler()
  // Upcoming-festival reminders to each salon owner (in-app bell, once per festival)
  startFestivalReminderScheduler()
  startReceptionistFollowUpScheduler()
  // Support callbacks: due-soon / overdue notifications for the Super Admin
  startCallbackDeadlineScheduler()

  // Retry Expo push receipt processing after restarts.
  startPushReceiptScheduler()

  // Purge bot_questions rows older than 30 days (Super Admin retention policy)
  startBotQuestionsCleanupScheduler()

  // Write off retail products whose entire stock has expired
  startExpiryWriteOffScheduler()

  // Notify on products approaching/past their expiry date
  startInventoryAlertsScheduler()

  // Confirm/expire in-flight Payment Machine requests — the only durable
  // confirmation path for providers with no webhook (Paytm today).
  startPosPaymentsScheduler()

  // Tabby safety net: re-run unfinished webhook events, capture AUTHORIZED
  // payments nobody captured, and cancel unfinished in-store QR sessions.
  startTabbyScheduler()

  // Daily 8am IST reminder email for every currently-deactivated salon
  startSalonDeactivationReminderScheduler()

  // Daily 8am IST reminder (5, 4, 3, 2, 1 days before and on the day) to owners whose subscription is about to end
  startSubscriptionExpiryReminderScheduler()
})

// Crash logging. Node already exits on these; the handlers only make sure the
// cause (with stack) is logged before the process goes down, then exit as before.
const logFatalAndExit = (message: string, reason: unknown) => {
  const err = reason instanceof Error ? reason : new Error(String(reason))
  logger.error(message, { error: err.message, stack: err.stack })
  // Give the log transports a moment to flush before exiting.
  setTimeout(() => process.exit(1), 2000)
}
process.on('uncaughtException', (err) => logFatalAndExit('Uncaught exception', err))
process.on('unhandledRejection', (reason) => logFatalAndExit('Unhandled promise rejection', reason))

// Graceful shutdown
process.on('SIGTERM', () => {
  logger.info('SIGTERM signal received: closing HTTP server')
  stopCampaignScheduler()
  stopAutomationScheduler()
  stopWaLimitSyncScheduler()
  stopWaPricingSyncScheduler()
  stopNoShowScheduler()
  stopAttendanceReminderScheduler()
  stopAutoAbsentScheduler()
  stopRequestReminderScheduler()
  stopFestivalReminderScheduler()
  stopReceptionistFollowUpScheduler()
  stopCallbackDeadlineScheduler()
  stopPushReceiptScheduler()
  stopBotQuestionsCleanupScheduler()
  stopExpiryWriteOffScheduler()
  stopInventoryAlertsScheduler()
  stopPosPaymentsScheduler()
  stopTabbyScheduler()
  stopSalonDeactivationReminderScheduler()
  stopSubscriptionExpiryReminderScheduler()
  httpServer.close(() => {
    logger.info('HTTP server closed')
    db.end()
    redis.quit()
    process.exit(0)
  })
})
