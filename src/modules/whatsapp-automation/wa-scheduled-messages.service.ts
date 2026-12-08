// ============================================================
// SalonOx — Scheduled Templates (wa_scheduled_messages) Service
// ============================================================

import logger from '../../config/logger'
import { whatsappAutomationRepository } from './whatsapp-automation.repository'
import { waScheduledMessagesRepository } from './wa-scheduled-messages.repository'
import { getSalonTimezone, DEFAULT_SALON_TIMEZONE } from '../../config/salonTimezone'
import { zonedInstant } from '../attendance/staffAttendance.rules'
import { whatsappAutomationService } from './whatsapp-automation.service'
import {
  AutomationEventType,
  ScheduledMessage,
  ListScheduledMessagesFilters,
} from './whatsapp-automation.types'
import { dateLocale, getSalonDateLocale } from "../../config/currency";

// ── IST date helpers ─────────────────────────────────────────────────────────

function formatDateIST(date: Date | string, timeZone: string = DEFAULT_SALON_TIMEZONE, locale: string = dateLocale()): string {
  return new Date(date).toLocaleDateString(locale, { timeZone, day: '2-digit', month: 'short', year: 'numeric' })
}

// Real UTC Date for a salon-local calendar date + hour.
function buildUtcForSalon(year: number, month: number, day: number, hour: number, timeZone: string): Date {
  const pad = (n: number) => String(n).padStart(2, '0')
  return zonedInstant(`${year}-${pad(month)}-${pad(day)}`, `${pad(hour)}:00`, timeZone)
}

// Next future occurrence (in the salon's timezone) of a "MM-DD" day/month, at hour:00 — used for
// birthday_wishes (recurs yearly).
function nextOccurrence(dayMonth: string, timeZone: string, hour = 9): Date {
  const [mm, dd] = dayMonth.split('-').map(Number)
  const todayLocal = new Date().toLocaleDateString('en-CA', { timeZone }) // YYYY-MM-DD
  const thisYear = Number(todayLocal.split('-')[0])
  let candidate = buildUtcForSalon(thisYear, mm, dd, hour, timeZone)
  if (candidate.getTime() <= Date.now()) candidate = buildUtcForSalon(thisYear + 1, mm, dd, hour, timeZone)
  return candidate
}

// How long before the visit the plain service reminder goes out. The package-linked
// reminder keeps its own 24h lead. Salon-local time doesn't matter here: it is an offset
// from the appointment instant.
export const SERVICE_REMINDER_LEAD_HOURS = 5
const PACKAGE_REMINDER_LEAD_HOURS = 24

export const waScheduledMessagesService = {

  // ── List / read ──────────────────────────────────────────────────────────
  async list(filters: ListScheduledMessagesFilters): Promise<{ data: ScheduledMessage[]; total: number }> {
    return waScheduledMessagesRepository.list(filters)
  },

  // ── History (what was actually sent to clients) ───────────────────────────
  async historySummary(params: { salonId: string; dateFrom?: string; dateTo?: string }) {
    return waScheduledMessagesRepository.historySummary(params)
  },
  async historyList(params: Parameters<typeof waScheduledMessagesRepository.historyList>[0]) {
    return waScheduledMessagesRepository.historyList(params)
  },

  // ── Group A — schedule a real row at source-entity-creation time ───────────

  async schedulePackageExpiry(params: {
    salonId: string; clientId: string | null; phone: string; countryCode?: string | null
    packageId: string; packageName: string; clientName: string; expiryDate: string | Date
    remainingSessions: number
  }): Promise<void> {
    const expiry = new Date(params.expiryDate)
    if (isNaN(expiry.getTime())) return
    const plans: Array<{ eventType: AutomationEventType; offsetMs: number; label: string }> = [
      { eventType: 'package_expiring_7d',  offsetMs: 7 * 24 * 3600_000, label: 'expires in 7 days' },
      { eventType: 'package_expiring_24h', offsetMs: 24 * 3600_000,     label: 'expires tomorrow' },
    ]
    for (const p of plans) {
      const scheduledAt = new Date(expiry.getTime() - p.offsetMs)
      if (scheduledAt.getTime() <= Date.now()) continue // already past — skip silently
      await waScheduledMessagesRepository.upsertScheduled({
        salonId: params.salonId, clientId: params.clientId, phone: params.phone, countryCode: params.countryCode,
        eventType: p.eventType, referenceId: params.packageId, referenceType: 'package',
        scheduledAt,
        // Same 4-slot shape the approved templates expect (see the removed
        // runPackageExpiringReminders) — every slot must carry a real value,
        // never '', or Meta rejects the send with 131008 "Required parameter
        // is missing".
        variables: p.eventType === 'package_expiring_7d'
          ? { '1': params.clientName, '2': params.packageName, '3': formatDateIST(expiry, await getSalonTimezone(params.salonId), await getSalonDateLocale(params.salonId)), '4': String(params.remainingSessions ?? 0) }
          : { '1': params.clientName, '2': params.packageName, '3': String(params.remainingSessions ?? 0), '4': formatDateIST(expiry, await getSalonTimezone(params.salonId), await getSalonDateLocale(params.salonId)) },
        messagePreview: `${params.packageName} ${p.label}`,
        isPreview: false,
      })
    }
  },

  async scheduleMembershipExpiry(params: {
    salonId: string; clientId: string | null; phone: string; countryCode?: string | null
    membershipId: string; membershipName: string; clientName: string; expiryDate: string | Date
    remainingBalance: number
  }): Promise<void> {
    const expiry = new Date(params.expiryDate)
    if (isNaN(expiry.getTime())) return
    const plans: Array<{ eventType: AutomationEventType; offsetMs: number; label: string }> = [
      { eventType: 'membership_expiring_7d',  offsetMs: 7 * 24 * 3600_000, label: 'expires in 7 days' },
      { eventType: 'membership_expiring_24h', offsetMs: 24 * 3600_000,     label: 'expires tomorrow' },
    ]
    for (const p of plans) {
      const scheduledAt = new Date(expiry.getTime() - p.offsetMs)
      if (scheduledAt.getTime() <= Date.now()) continue
      await waScheduledMessagesRepository.upsertScheduled({
        salonId: params.salonId, clientId: params.clientId, phone: params.phone, countryCode: params.countryCode,
        eventType: p.eventType, referenceId: params.membershipId, referenceType: 'membership',
        scheduledAt,
        // Same 4-slot shape the approved templates expect (see the removed
        // runMembershipExpiringReminders) — every slot must carry a real
        // value, never '', or Meta rejects the send with 131008.
        variables: p.eventType === 'membership_expiring_7d'
          ? { '1': params.clientName, '2': params.membershipName, '3': formatDateIST(expiry, await getSalonTimezone(params.salonId), await getSalonDateLocale(params.salonId)), '4': String(params.remainingBalance ?? 0) }
          : { '1': params.clientName, '2': params.membershipName, '3': String(params.remainingBalance ?? 0), '4': formatDateIST(expiry, await getSalonTimezone(params.salonId), await getSalonDateLocale(params.salonId)) },
        messagePreview: `${params.membershipName} ${p.label}`,
        isPreview: false,
      })
    }
  },

  async scheduleAppointmentReminder(params: {
    salonId: string; clientId: string | null; phone: string; countryCode?: string | null
    appointmentId: string; scheduledAt: string | Date
    clientName: string; salonName: string; serviceName: string
    // Package-linked reminder gets its own event + package name; plain appointment gets staff name instead.
    packageLinked?: { packageName: string } | null
    staffName?: string | null
  }): Promise<void> {
    const apptTime = new Date(params.scheduledAt)
    if (isNaN(apptTime.getTime())) return
    const leadHours = params.packageLinked ? PACKAGE_REMINDER_LEAD_HOURS : SERVICE_REMINDER_LEAD_HOURS
    const reminderAt = new Date(apptTime.getTime() - leadHours * 3600_000)
    const eventType: AutomationEventType = params.packageLinked ? 'package_appointment_reminder_24h' : 'service_reminder_24h'
    // Booked or moved closer to the visit than the lead time: the reminder moment has already passed, so there is nothing
    // useful to remind about - and a reminder left over from the old time must not still go out.
    if (reminderAt.getTime() <= Date.now()) {
      await waScheduledMessagesRepository.cancelByReference('appointment', params.appointmentId, eventType)
      return
    }
    const dateStr = formatDateIST(apptTime, await getSalonTimezone(params.salonId), await getSalonDateLocale(params.salonId))
    const timeStr = new Date(apptTime).toLocaleTimeString(await getSalonDateLocale(params.salonId), { timeZone: await getSalonTimezone(params.salonId), hour: '2-digit', minute: '2-digit', hour12: true })

    await waScheduledMessagesRepository.upsertScheduled({
      salonId: params.salonId, clientId: params.clientId, phone: params.phone, countryCode: params.countryCode,
      eventType, referenceId: params.appointmentId, referenceType: 'appointment',
      scheduledAt: reminderAt,
      variables: params.packageLinked
        ? { '1': params.clientName, '2': params.salonName, '3': dateStr, '4': timeStr, '5': params.serviceName, '6': params.packageLinked.packageName }
        : { '1': params.clientName, '2': params.salonName, '3': dateStr, '4': timeStr, '5': params.serviceName, '6': params.staffName ?? 'our team' },
      messagePreview: `Appointment reminder — ${params.serviceName} on ${dateStr} ${timeStr}`,
      isPreview: false,
    })
  },

  // A moved package appointment: the waiting reminder gets the new send time AND the new date / time in its text.
  async movePackageReminder(appointmentId: string, newScheduledAt: Date | string): Promise<void> {
    const apptTime = new Date(newScheduledAt)
    if (isNaN(apptTime.getTime())) return
    const eventType: AutomationEventType = 'package_appointment_reminder_24h'
    const reminderAt = new Date(apptTime.getTime() - PACKAGE_REMINDER_LEAD_HOURS * 3600_000)
    for (const row of await waScheduledMessagesRepository.findByReference('appointment', appointmentId, eventType)) {
      if (reminderAt.getTime() <= Date.now()) {
        await waScheduledMessagesRepository.cancelByReference('appointment', appointmentId, eventType)
        return
      }
      const tz = await getSalonTimezone(row.salon_id)
      const locale = await getSalonDateLocale(row.salon_id)
      const dateStr = formatDateIST(apptTime, tz, locale)
      const timeStr = apptTime.toLocaleTimeString(locale, { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: true })
      const variables: Record<string, string> = { ...row.variables, '3': dateStr, '4': timeStr }
      await waScheduledMessagesRepository.moveWithContent(row.id, reminderAt, variables, `Appointment reminder — ${variables['5'] ?? 'your service'} on ${dateStr} ${timeStr}`)
    }
  },

  // ── Service "time to redo" reminders ────────────────────────────────────────
  // services.reminder_after_days used to be saved and never read, so no reminder
  // ever went out. This sweep (run hourly by the automation scheduler) finds
  // service lines of recently PAID appointments whose service has a reminder
  // configured and schedules the message N days after the day it was paid, at
  // 10:00 in the salon's timezone. Looking at paid appointments (rather than
  // hooking each checkout path) covers Calendar checkout, a payment on an
  // appointment and Quick Sale alike. A reminder whose date is already past is
  // skipped, never sent late.
  async seedServiceRedoReminders(): Promise<number> {
    const lines = await waScheduledMessagesRepository.findPaidServiceLinesForRedo()
    let scheduled = 0
    for (const l of lines) {
      try {
        const tz = await getSalonTimezone(l.salon_id)
        const [y, m, d] = new Date(l.paid_at).toLocaleDateString('en-CA', { timeZone: tz }).split('-').map(Number)
        const due = new Date(Date.UTC(y, m - 1, d + Number(l.reminder_after_days)))
        const sendAt = buildUtcForSalon(due.getUTCFullYear(), due.getUTCMonth() + 1, due.getUTCDate(), 10, tz)
        const preview = `Redo ${l.service_name} reminder`
        const base = {
          salonId: l.salon_id, clientId: l.client_id, phone: l.phone, countryCode: l.country_code,
          eventType: 'service_redo_reminder' as AutomationEventType, referenceId: l.row_id, referenceType: 'appointment_service',
          scheduledAt: sendAt, isPreview: false,
        }
        if (sendAt.getTime() <= Date.now()) {
          // Record it as skipped so a past-dated reminder is not re-evaluated every hour for two days.
          const row = await waScheduledMessagesRepository.upsertScheduled({ ...base, variables: {}, messagePreview: preview })
          await waScheduledMessagesRepository.markSkipped(row.id, 'The reminder date had already passed when the visit was paid')
          continue
        }
        await waScheduledMessagesRepository.cancelPendingRedoForClientService(l.salon_id, l.client_id, preview, l.row_id)
        await waScheduledMessagesRepository.upsertScheduled({
          ...base,
          variables: {
            '1': l.client_name ?? 'Valued Customer',
            '2': l.salon_name ?? 'our salon',
            '3': l.service_name,
            '4': formatDateIST(l.paid_at, tz, await getSalonDateLocale(l.salon_id)),
          },
          messagePreview: preview,
        })
        scheduled++
      } catch (err: any) {
        logger.error('[WA-SCHED] service_redo_reminder schedule failed', { appointmentId: l.appointment_id, rowId: l.row_id, error: err?.message })
      }
    }
    if (scheduled > 0) logger.info(`[WA-SCHED] Scheduled ${scheduled} service redo reminder(s)`)
    return scheduled
  },

  async scheduleBirthday(params: {
    salonId: string; clientId: string; phone: string; countryCode?: string | null
    fullName: string; salonName: string; birthdayDayMonth: string
  }): Promise<void> {
    const scheduledAt = nextOccurrence(params.birthdayDayMonth, await getSalonTimezone(params.salonId), 9)
    await waScheduledMessagesRepository.upsertScheduled({
      salonId: params.salonId, clientId: params.clientId, phone: params.phone, countryCode: params.countryCode,
      eventType: 'birthday_wishes', referenceId: params.clientId, referenceType: 'client',
      scheduledAt,
      variables: { '1': params.fullName, '2': params.salonName },
      messagePreview: `Happy Birthday, ${params.fullName}!`,
      isPreview: false,
    })
  },

  // Same shape as scheduleBirthday — anniversaryDayMonth is "MM-DD" sliced
  // from the client's full `anniversary` date column (unlike birthday, which
  // is already stored split as birthday_day_month/birthday_year).
  async scheduleAnniversary(params: {
    salonId: string; clientId: string; phone: string; countryCode?: string | null
    fullName: string; salonName: string; anniversaryDayMonth: string
  }): Promise<void> {
    const scheduledAt = nextOccurrence(params.anniversaryDayMonth, await getSalonTimezone(params.salonId), 9)
    await waScheduledMessagesRepository.upsertScheduled({
      salonId: params.salonId, clientId: params.clientId, phone: params.phone, countryCode: params.countryCode,
      eventType: 'anniversary_wishes', referenceId: params.clientId, referenceType: 'client',
      scheduledAt,
      variables: { '1': params.fullName, '2': params.salonName },
      messagePreview: `Happy Anniversary, ${params.fullName}!`,
      isPreview: false,
    })
  },

  // ── Reschedule / cancel in lockstep with the source entity ─────────────────

  async rescheduleForReference(referenceType: string, referenceId: string, eventType: AutomationEventType, newScheduledAt: Date | string): Promise<void> {
    await waScheduledMessagesRepository.rescheduleByReference(referenceType, referenceId, eventType, newScheduledAt)
  },

  async cancelForReference(referenceType: string, referenceId: string, eventType?: AutomationEventType): Promise<void> {
    await waScheduledMessagesRepository.cancelByReference(referenceType, referenceId, eventType)
  },

  async updateClientPhone(salonId: string, clientId: string, phone: string, countryCode: string | null): Promise<void> {
    await waScheduledMessagesRepository.updatePendingPhone(salonId, clientId, phone, countryCode)
  },

  // ── Row actions (API-driven) ────────────────────────────────────────────────

  // Claims synchronously (so the row leaves SCHEDULED before the response is
  // sent) but does NOT await the send itself — trigger()'s own retry loop can
  // sleep up to ~21 minutes across its 4 attempts (see sendWithRetry), which
  // blows past the frontend's 35s axios timeout. Awaiting it here would make
  // the request appear to "fail" while the backend keeps retrying in the
  // background, leaving the row stuck in SENDING with no way to re-trigger it
  // (claimById only accepts SCHEDULED/FAILED as a starting state).
  async sendNow(id: string, salonId: string): Promise<{ ok: boolean; reason?: string }> {
    const row = await waScheduledMessagesRepository.claimById(id, salonId, ['SCHEDULED'])
    if (!row) return { ok: false, reason: 'Row is not in a Scheduled state' }
    this.executeScheduledRow(row).catch(err =>
      logger.error('[WA-SCHED] sendNow executeScheduledRow failed', { id: row.id, error: err?.message }))
    return { ok: true }
  },

  async retryNow(id: string, salonId: string): Promise<{ ok: boolean; reason?: string }> {
    const row = await waScheduledMessagesRepository.claimById(id, salonId, ['FAILED'])
    if (!row) return { ok: false, reason: 'Row is not in a Failed state' }
    this.executeScheduledRow(row, { whatsappOnly: true }).catch(err =>
      logger.error('[WA-SCHED] retryNow executeScheduledRow failed', { id: row.id, error: err?.message }))
    return { ok: true }
  },

  async reschedule(id: string, salonId: string, scheduledAt: string): Promise<{ ok: boolean; reason?: string }> {
    const next = new Date(scheduledAt)
    if (isNaN(next.getTime()) || next.getTime() <= Date.now()) return { ok: false, reason: 'Scheduled time must be in the future' }
    const updated = await waScheduledMessagesRepository.rescheduleById(id, salonId, next)
    if (!updated) return { ok: false, reason: 'Row cannot be rescheduled from its current state' }
    return { ok: true }
  },

  async skip(id: string, salonId: string): Promise<{ ok: boolean; reason?: string }> {
    const row = await waScheduledMessagesRepository.findById(id, salonId)
    if (!row || row.status !== 'SCHEDULED') return { ok: false, reason: 'Only a Scheduled row can be skipped' }
    if (!(await waScheduledMessagesRepository.stopIfPending(id, 'SKIPPED', ['SCHEDULED'], 'Skipped by staff'))) {
      return { ok: false, reason: 'This message is already being sent' }
    }
    // Skipping a birthday or anniversary skips this year only.
    await this.scheduleNextYear(row)
    return { ok: true }
  },

  async cancel(id: string, salonId: string): Promise<{ ok: boolean; reason?: string }> {
    const row = await waScheduledMessagesRepository.findById(id, salonId)
    if (!row || !['SCHEDULED', 'FAILED'].includes(row.status)) return { ok: false, reason: 'Row cannot be cancelled from its current state' }
    if (!(await waScheduledMessagesRepository.stopIfPending(id, 'CANCELLED', ['SCHEDULED', 'FAILED'], null))) {
      return { ok: false, reason: 'This message is already being sent' }
    }
    return { ok: true }
  },

  // Clones a fresh row rather than mutating the SENT one, so history stays intact.
  async resend(id: string, salonId: string): Promise<{ ok: boolean; reason?: string }> {
    const row = await waScheduledMessagesRepository.findById(id, salonId)
    if (!row || row.status !== 'SENT') return { ok: false, reason: 'Only a Sent row can be resent' }
    const clone = await waScheduledMessagesRepository.upsertScheduled({
      salonId: row.salon_id, clientId: row.client_id, phone: row.phone_number, countryCode: row.phone_country_code,
      eventType: row.event_type,
      // Unique reference so this doesn't collide with (and silently no-op
      // against) the original row's own reference+event unique index.
      referenceId: `${row.id}-resend-${Date.now()}`, referenceType: 'resend',
      scheduledAt: new Date(), variables: row.variables, messagePreview: row.message_preview ?? '', isPreview: false,
    })
    const claimed = await waScheduledMessagesRepository.claimById(clone.id, salonId, ['SCHEDULED'])
    if (claimed) {
      this.executeScheduledRow(claimed, { whatsappOnly: true }).catch(err =>
        logger.error('[WA-SCHED] resend executeScheduledRow failed', { id: claimed.id, error: err?.message }))
    }
    return { ok: true }
  },

  // ── Shared executor ──────────────────────────────────────────────────────
  // row is already claimed (status='SENDING') by claimDue()/claimById() before this runs.
  async executeScheduledRow(row: ScheduledMessage, opts: { whatsappOnly?: boolean } = {}): Promise<void> {
    // No dedupeByReference here, deliberately: that guard is a one-time-ever
    // key on (eventType, referenceId), but referenceId is this row's own id,
    // which never changes across Send Now / Retry Now / poller attempts on
    // the same row. Turning it on would let the FIRST real trigger() call
    // "use up" the guard forever, silently no-opping every later retry (it'd
    // read back the same stale old log instead of actually sending again).
    // Exactly-once is already guaranteed here by the atomic claim
    // (claimDue/claimById's UPDATE ... WHERE status = ... RETURNING) that
    // ran before this — only one caller can ever move a given row off
    // SCHEDULED/FAILED at a time.
    const outcome = await whatsappAutomationService.trigger({
      salonId: row.salon_id, eventType: row.event_type, clientId: row.client_id,
      phone: row.phone_number, countryCode: row.phone_country_code,
      variables: row.variables, referenceId: row.id, referenceType: 'scheduled_message',
      // A repeat attempt retries WhatsApp only: any email / SMS copy already went out the first time.
      whatsappOnly: opts.whatsappOnly || row.attempt_count > 0,
    })

    // trigger() never throws or reports outcome — read back the log it just
    // wrote (keyed by the same referenceId/referenceType just passed in).
    const log = await whatsappAutomationRepository.findLatestByReference(row.id, 'scheduled_message')
    if (log?.status === 'SENT' || log?.status === 'DELIVERED' || log?.status === 'READ') {
      await waScheduledMessagesRepository.markSent(row.id, log.id)
    } else if (log) {
      await waScheduledMessagesRepository.markFailed(row.id, log.failure_reason ?? 'Send failed')
    } else {
      await waScheduledMessagesRepository.markSkipped(row.id, outcome.skippedReason ?? 'Nothing was sent (no send attempt was recorded)')
    }

    // Birthday / anniversary come round every year, whatever happened to this one (a failed or skipped send must not
    // end them for good).
    await this.scheduleNextYear(row)
  },

  async scheduleNextYear(row: ScheduledMessage): Promise<void> {
    if (row.event_type !== 'birthday_wishes' && row.event_type !== 'anniversary_wishes') return
    // A manual resend is a copy of an old send, not the yearly row.
    if (row.reference_type !== 'client' || !row.client_id) return
    if (!(await waScheduledMessagesRepository.isClientActive(row.client_id))) return
    // The day / month isn't carried on the row (variables hold rendered values); this row's own scheduled_at has it.
    const nextYear = new Date(row.scheduled_at)
    do { nextYear.setFullYear(nextYear.getFullYear() + 1) } while (nextYear.getTime() <= Date.now())
    await waScheduledMessagesRepository.upsertScheduled({
      salonId: row.salon_id, clientId: row.client_id, phone: row.phone_number, countryCode: row.phone_country_code,
      eventType: row.event_type, referenceId: row.client_id, referenceType: 'client',
      scheduledAt: nextYear, variables: row.variables, messagePreview: row.message_preview ?? '', isPreview: false,
    })
  },

  // ── Poller entry point ──────────────────────────────────────────────────
  async runDueTick(limit = 200): Promise<void> {
    const reaped = await waScheduledMessagesRepository.reapStaleSending()
    if (reaped > 0) logger.warn(`[WA-SCHED] Reaped ${reaped} stale SENDING row(s) back to FAILED`)

    const due = await waScheduledMessagesRepository.claimDue(limit)
    if (due.length === 0) return
    // Concurrent, not sequential — trigger()'s own retry loop can block for
    // up to ~21 minutes on a failing send (see sendWithRetry's backoff
    // schedule), so awaiting these one at a time in a for-loop could stall
    // an entire tick for a very long time on just a few bad sends.
    await Promise.allSettled(
      due.map(row => this.executeScheduledRow(row).catch(err =>
        logger.error('[WA-SCHED] executeScheduledRow failed', { id: row.id, error: err?.message })
      ))
    )
  },
}
