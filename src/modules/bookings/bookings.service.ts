import { findCustomBookingUrl, withBookingParams } from "../link-builder/custom-booking-url";
import crypto from "crypto";
import { AppError } from "../../middleware/error.middleware";
import { isModuleLocked } from "../../middleware/moduleLock.middleware";
import { bookingsRepository } from "./bookings.repository";
import { reviewsRepository } from "../reviews/reviews.repository";
import { getApprovedListing } from "../marketplace/onboarding.listing";
import { onboardingRepository } from "../marketplace/onboarding.repository";
import { applyServiceSettings } from "../marketplace/onboarding.rules";
import { bookingHoldsRepository } from "./booking-holds.repository";
import { tabbyRepository } from "../tabby/tabby.repository";
import { computeAppointmentTotals } from "../appointments/appointment-totals";
import { getActiveTaxes } from "../settings/tax.util";
import { getSalonTimezone } from "../../config/salonTimezone";
import { clientsRepository } from "../clients/clients.repository";
import { generateUniqueReferralCode } from "../clients/clients.service";
import { notificationsService } from "../notifications/notifications.service";
import { whatsappAutomationService } from "../whatsapp-automation/whatsapp-automation.service";
import { waScheduledMessagesService } from "../whatsapp-automation/wa-scheduled-messages.service";
import { appointmentsService } from "../appointments/appointments.service";
import { appointmentsRepository } from "../appointments/appointments.repository";
import { blockedTimesRepository } from "../blocked_times/blocked_times.repository";
import { PublicBookingRequest } from "./bookings.types";
import {
    DEFAULT_TRAVEL_MINUTES, homeLeadMinutes, isAtOrAfter, isHomeBookable, travelWindow, type HomeServiceConfig,
} from "./homeServiceBooking";
import { loadStaffPresence } from "../attendance/attendance.presence";
import logger from "../../config/logger";
import { formatMoney, getSalonDateLocale, getBillRoundingUnit } from "../../config/currency";
import { salonTranslator } from "../../config/i18n";

// Attaches booking policy, brand kit, the marketplace gallery, and (only when
// About Us is enabled) its Facilities/Specialities — everything the public
// page's hero photo and About Us section actually render. A first pass at
// the hero (heavy cream wash over the whole image) looked washed-out/blurry
// rather than polished; this now only fetches what the page shows, and the
// page itself applies a left-side-only scrim instead of a full-image wash.
// Was also fetching marketplace working_hours and a full review summary
// (rating/review_count/rating_breakdown/reviews) on every public page load;
// an audit confirmed neither is read in the frontend (the page's visible
// rating/review count come from a separate per-staff query), so those two
// stay removed.
async function attachPublicExtras(salon: any) {
    const aboutEnabled = salon?.about_enabled !== false;
    const [bookingPolicy, brandKit, themeColor, headline, gallery, features, metaPixel, googleAnalytics] = await Promise.all([
        bookingsRepository.findBookingPolicy(salon.id),
        bookingsRepository.findBrandKit(salon.id),
        bookingsRepository.findThemeColor(salon.id),
        bookingsRepository.findBookingHeadline(salon.id),
        salon?.marketplace_profile_id
            ? bookingsRepository.findGalleryImages(salon.marketplace_profile_id)
            : Promise.resolve([] as string[]),
        salon?.marketplace_profile_id && aboutEnabled
            ? bookingsRepository.findFeatures(salon.marketplace_profile_id)
            : Promise.resolve({ amenities: [] as string[], highlights: [] as string[], values: [] as string[] }),
        bookingsRepository.findMetaPixel(salon.id),
        bookingsRepository.findGoogleAnalytics(salon.id),
    ]);
    const homeService = await bookingsRepository.findHomeServiceConfig(salon.id);
    return {
        ...salon,
        ...bookingPolicy,
        home_service_enabled: homeService.enabled,
        // null for every salon today (the brand-kit editor was removed), in
        // which case the booking page uses its own neutral palette.
        brand_kit: brandKit,
        // The salon's own pick from Online Booking > Theme Colour; the public
        // page prefers this over brand_kit and falls back to its default when null.
        theme_color: themeColor,
        // Custom first-step title/subtitle (null = the page's built-in wording).
        booking_headline: headline.booking_headline,
        booking_subheadline: headline.booking_subheadline,
        // This salon's own Meta Pixel, or null when it has none switched on.
        meta_pixel: metaPixel,
        google_analytics: googleAnalytics,
        gallery,
        amenities: features.amenities,
        highlights: features.highlights,
        values: features.values,
    };
}

// ── Availability ─────────────────────────────────────────────────────────────
// Real slot generation for the public booking page, replacing what used to be
// a pure hash-of-the-date fake list with no relation to actual bookings.

// Only used to step through a day when the salon hasn't chosen an interval —
// never to invent opening hours (see BUG-OB-016).
const DEFAULT_SLOT_INTERVAL_MINUTES = 15;

const toMinutes = (hhmm: string): number => {
    const [h, m] = hhmm.split(":").map(Number);
    return h * 60 + (m || 0);
};

// An appointment's `scheduled_at` is an instant; staff schedules, marketplace
// working hours and blocked times are all local wall clock. Everything below
// compares the two, so every instant gets converted to the salon's local date
// and minutes-from-midnight here first. Doing this with getUTCHours() instead
// (what this used to do) silently shifted every time by the UTC offset.
function salonLocalParts(instant: string | Date, timeZone: string): { dateStr: string; minutes: number } {
    const d = instant instanceof Date ? instant : new Date(instant);
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone,
        year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", hour12: false,
    }).formatToParts(d).reduce<Record<string, string>>((acc, p) => {
        if (p.type !== "literal") acc[p.type] = p.value;
        return acc;
    }, {});
    // Some ICU builds render midnight as hour "24" under hour12:false.
    const hour = Number(parts.hour) % 24;
    return {
        dateStr: `${parts.year}-${parts.month}-${parts.day}`,
        minutes: hour * 60 + Number(parts.minute),
    };
}

// Whole days between two salon-local "YYYY-MM-DD" strings (negative if `to` is
// earlier). Parsed at UTC midnight purely as a calendar subtraction — no clock
// arithmetic, so DST and offsets can't skew it.
const dayDiff = (fromYMD: string, toYMD: string): number =>
    Math.round((Date.parse(`${toYMD}T00:00:00Z`) - Date.parse(`${fromYMD}T00:00:00Z`)) / 86_400_000);

type BookingPolicyInput = {
    min_notice_hours?: number | null;
    max_advance_days?: number | null;
    allow_same_day_booking?: boolean | null;
};

type DateWindow =
    | { bookable: false; reason: "PAST" | "SAME_DAY_OFF" | "TOO_FAR_AHEAD" }
    // Minutes from the requested date's local midnight; anything at or after
    // this is within policy. 0 means the whole day is open.
    | { bookable: true; earliestMinute: number };

// The one place a salon's booking window is decided — how soon is too soon,
// how far ahead is too far — so the offered slot list and the submit-time
// check can never drift apart. Everything here is calendar-day arithmetic in
// the salon's own timezone, never the server's.
function resolveDateWindow(dateStr: string, policy: BookingPolicyInput, timeZone: string): DateWindow {
    const today = salonLocalParts(new Date(), timeZone);
    const daysOut = dayDiff(today.dateStr, dateStr);

    if (daysOut < 0) return { bookable: false, reason: "PAST" };
    if (daysOut === 0 && policy.allow_same_day_booking === false) {
        return { bookable: false, reason: "SAME_DAY_OFF" };
    }

    // Maximum advance booking, counted in whole days from today: a setting of
    // 30 on 5 Sep means 5 Oct is the last bookable date (daysOut === 30) and
    // 6 Oct is not. A missing/0 value means "not configured" rather than "today
    // only" — a zero here would otherwise lock every salon out of tomorrow the
    // moment the column exists but is unset.
    const maxAdvance = Number(policy.max_advance_days) || 0;
    if (maxAdvance > 0 && daysOut > maxAdvance) {
        return { bookable: false, reason: "TOO_FAR_AHEAD" };
    }

    // Minimum notice is measured from now, so on a later date this goes
    // negative and clamps to 0 (the whole day is open); on today it also rules
    // out slots that have already gone by, even when notice is zero.
    const noticeMinutes = Math.max(0, Number(policy.min_notice_hours) || 0) * 60;
    return { bookable: true, earliestMinute: Math.max(0, today.minutes + noticeMinutes - daysOut * 1440) };
}

const pad2 = (n: number) => String(n).padStart(2, "0");
const fmtHHMM = (totalMinutes: number): string =>
    `${pad2(Math.floor(totalMinutes / 60) % 24)}:${pad2(totalMinutes % 60)}`;

function fmt12h(totalMinutes: number): string {
    const h24 = Math.floor(totalMinutes / 60);
    const m = totalMinutes % 60;
    const ampm = h24 >= 12 ? "PM" : "AM";
    const h12 = h24 % 12 || 12;
    return `${h12}:${String(m).padStart(2, "0")} ${ampm}`;
}

// A staff member's declared breaks for a date (Staff Schedule → Add Working
// Hours → breaks), stored as jsonb like [{"start_time":"13:00:00","end_time":
// "13:30:00"}]. These are unavailable time inside an otherwise-working day, so
// they have to come out of the offered slots the same way a booked appointment
// does — previously the column was written by the Web UI and read by nobody,
// which meant a stylist on a lunch break was still bookable through it.
type BreakRange = { start: number; end: number };

function parseBreaks(raw: unknown): BreakRange[] {
    let list: any = raw;
    if (typeof list === "string") {
        try { list = JSON.parse(list); } catch { return []; }
    }
    if (!Array.isArray(list)) return [];
    return list.reduce<BreakRange[]>((acc, b) => {
        const s = b?.start_time, e = b?.end_time;
        if (typeof s !== "string" || typeof e !== "string") return acc;
        const start = toMinutes(s.slice(0, 5));
        const end = toMinutes(e.slice(0, 5));
        if (Number.isFinite(start) && Number.isFinite(end) && end > start) acc.push({ start, end });
        return acc;
    }, []);
}

const overlapsBreak = (breaks: BreakRange[], start: number, end: number): boolean =>
    breaks.some((b) => start < b.end && end > b.start);

// One line of a multi-service, per-service-staff booking: the service's own
// duration and, when the customer picked a specific stylist for it, exactly
// that id — absent means "any stylist eligible for this service" for that
// line only, resolved independently of every other line's pick.
type ServiceStaffLine = { serviceId: string; durationMinutes: number; staffId?: string | null };

// ── Changing an existing booking (customer link and WhatsApp chat) ────────────
type ChangeableAppointment = {
    id: string; salon_id: string; status: string; staff_id?: string | null; scheduled_at: string | Date;
    duration_minutes?: number | null; services?: any; package_items?: any; source?: string | null;
    is_home_service?: boolean; home_service_travel_minutes?: number | null;
};

// The stylists who must be free at the new time. Throws when the appointment can't safely be moved by changing its
// start time alone — those stay with the salon.
export function staffToMove(appointment: ChangeableAppointment): string[] {
    const refuse = () => new AppError(409, "This booking can't be rescheduled online. Please contact the salon.", "NOT_RESCHEDULABLE");
    if (appointment.status !== "booked") throw refuse();
    const lines: any[] = Array.isArray(appointment.services) ? appointment.services : [];
    if ((appointment.package_items?.length ?? 0) > 0 || lines.some((l) => l?.is_package_service || l?.client_package_id)) throw refuse();
    // A row with its own start time would stay behind on the calendar.
    if (lines.some((l) => l?.time || l?.start_time)) throw refuse();
    // Several services start together only in an online booking; on the salon's calendar they may follow one another.
    if (lines.length > 1 && appointment.source !== "online_booking") throw refuse();
    const staff = Array.from(new Set(
        [appointment.staff_id, ...lines.flatMap((l) => [l?.staff_id, ...(l?.co_staff_ids ?? [])])].filter(Boolean).map(String),
    ));
    if (staff.length === 0) throw refuse();
    return staff;
}

// The salon's notice period, measured against the appointment as it stands now.
export function assertWithinNotice(appointment: ChangeableAppointment, noticeHoursSetting: unknown, verb: "cancel" | "reschedule"): void {
    const noticeHours = Math.max(0, Number(noticeHoursSetting) || 0);
    if (noticeHours <= 0) return;
    if (Date.now() > new Date(appointment.scheduled_at).getTime() - noticeHours * 60 * 60 * 1000) {
        throw new AppError(
            409,
            `This salon asks for at least ${noticeHours} hour${noticeHours === 1 ? "" : "s"} notice to ${verb} online. Please contact the salon directly.`,
            verb === "cancel" ? "CANCELLATION_TOO_LATE" : "RESCHEDULE_TOO_LATE"
        );
    }
}

const durationOf = (appointment: ChangeableAppointment) => Math.max(15, Number(appointment.duration_minutes) || 30);

/** The home visit rules for moving an appointment; null for a salon one, or one billed on the spot. */
async function homeVisitOf(appointment: ChangeableAppointment): Promise<HomeVisit | null> {
    const travel = Number(appointment.home_service_travel_minutes) || 0;
    if (!appointment.is_home_service || !travel) return null;
    const config = await bookingsRepository.findHomeServiceConfig(appointment.salon_id);
    return homeVisit(appointment.salon_id, config, travel, durationOf(appointment));
}

// Shared by computeAvailableSlots (what the UI is offered) and createBooking's
// server-side re-check (what a submitted time is validated against) — both
// must agree on what "working that day" means, per staff, per date.
async function getStaffWindowsForDate(
    salonId: string,
    staffIds: string[],
    dateStr: string
): Promise<{ windowByStaff: Map<string, { open: number; close: number; breaks: BreakRange[] }>; stepMin: number }> {
    const dayOfWeek = new Date(`${dateStr}T00:00:00Z`).getUTCDay();

    const [scheduleRows, marketplaceDayHours] = await Promise.all([
        bookingsRepository.findStaffScheduleForDate(staffIds, dateStr, dayOfWeek),
        bookingsRepository.findMarketplaceDayHours(salonId, dayOfWeek),
    ]);
    const scheduleByStaff = new Map(scheduleRows.map((r) => [r.staff_id as string, r]));

    // Resolution order per staff, per date (findStaffScheduleForDate already
    // picks the first of these two in SQL, date match winning):
    //   1. a row for this exact date          — a one-off override
    //   2. the recurring weekly row for this day_of_week (date IS NULL)
    //                                          — the staff member's baseline
    //   3. the salon's general working hours   — staff with no baseline at all
    //
    // Step 3 used to be withheld from anyone holding any schedule row at all,
    // on the reasoning that a configured staff member with no row for a date
    // isn't working that date. That only holds if a baseline exists to be
    // absent from — and nothing ever wrote one, so a stylist configured for a
    // single date went dark on every other date, i.e. touching Staff Schedule
    // made someone less bookable than ignoring it. A declared day off is an
    // is_available=false row, which is matched at step 1 or 2 and correctly
    // yields no window; "no row anywhere" now means unconfigured, not closed.
    //
    // BUG-OB-016: there is no hardcoded 9–6 any more. A salon that has
    // configured neither staff schedules nor marketplace working hours offers
    // NO slots, rather than inviting customers to book 9 AM on a day it may
    // well be shut. `marketplaceDayHours === null` (no row for this weekday)
    // and `is_open === false` (explicitly closed) both mean no fallback window.
    const salonOpen =
        marketplaceDayHours === null || marketplaceDayHours.is_open === false
            ? null
            : marketplaceDayHours;
    const stepMin = salonOpen?.slot_interval_minutes ?? DEFAULT_SLOT_INTERVAL_MINUTES;

    // The salon's day-wise Open/End Time from Settings is a hard ceiling: a
    // staff member's personal schedule can only narrow it, never exceed it.
    // If the salon is closed this day, nobody is bookable regardless of any
    // individual staff schedule row.
    const salonOpenMin = salonOpen ? toMinutes(salonOpen.open_time) : null;
    const salonCloseMin = salonOpen ? toMinutes(salonOpen.close_time) : null;

    // Each staff member's own [open, close) window in minutes-from-midnight
    // for this exact date, or absent if they're not working at all that day.
    const windowByStaff = new Map<string, { open: number; close: number; breaks: BreakRange[] }>();
    if (!salonOpen) return { windowByStaff, stepMin }; // salon closed this day — no one is bookable
    for (const id of staffIds) {
        const row = scheduleByStaff.get(id);
        if (row) {
            if (!row.is_available || !row.start_time || !row.end_time) continue; // explicit day off
            const open = Math.max(toMinutes(String(row.start_time).slice(0, 5)), salonOpenMin!);
            const close = Math.min(toMinutes(String(row.end_time).slice(0, 5)), salonCloseMin!);
            if (close <= open) continue; // staff's own hours don't overlap salon hours at all
            windowByStaff.set(id, { open, close, breaks: parseBreaks(row.breaks) });
        } else {
            // No exact-date row and no weekly baseline for this day — fall back
            // to the salon's general hours, which carry no per-staff breaks.
            windowByStaff.set(id, { open: salonOpenMin!, close: salonCloseMin!, breaks: [] });
        }
    }

    // Attendance "show only checked-in staff": when the salon has it on, TODAY's
    // slots are offered only for staff who are checked in and not yet checked
    // out. Check-in only exists for today, so any other date keeps using the
    // schedule alone — otherwise every future date would offer nobody. Living
    // here means the slot list and createBooking's submit-time re-check (both
    // call this) can't disagree. Fails open: an attendance lookup error must
    // not take public booking down.
    if (dateStr === salonLocalParts(new Date(), await getSalonTimezone(salonId)).dateStr && windowByStaff.size > 0) {
        try {
            const presence = await loadStaffPresence(salonId, dateStr);
            if (presence) {
                for (const id of Array.from(windowByStaff.keys())) {
                    if (presence.get(id) !== "checked_in") windowByStaff.delete(id);
                }
            }
        } catch (err: any) {
            logger.error("bookings.presenceFilterFailed", { salonId, message: err?.message });
        }
    }
    return { windowByStaff, stepMin };
}

// Everything computeAvailableSlots and computeAvailableSlotsMultiStaff both
// need before they can start walking the day's start times: which staff are
// in play, the salon's booking-policy window for the date, each staff
// member's own open/close/breaks, and every staff member's already-busy
// ranges. Pulled out so a multi-service, multi-staff booking checks against
// the exact same window/overlap rules a single-staff booking always has,
// rather than a second, easily-drifting copy of the same logic.
async function loadDayAvailabilityContext(salonId: string, dateStr: string, staffIds: string[], excludeAppointmentId?: string) {
    const [appointments, blockedTimes, policy] = await Promise.all([
        bookingsRepository.findAppointmentsForDate(salonId, dateStr),
        blockedTimesRepository.list({ salon_id: salonId, date: dateStr }),
        bookingsRepository.findBookingPolicy(salonId),
    ]);

    const window = resolveDateWindow(dateStr, policy, await getSalonTimezone(salonId));
    const { windowByStaff, stepMin } = await getStaffWindowsForDate(salonId, staffIds, dateStr);

    // Per-staff busy [start, end) ranges in minutes from salon-local midnight —
    // the same frame the schedule windows and blocked times below are in.
    // `start_minute` is converted from the appointment's instant in SQL
    // (findAppointmentsForDate), so an appointment at 1:00 PM local really does
    // occupy minute 780 here and removes the 1:00 PM slot.
    const busyByStaff = new Map<string, Array<{ start: number; end: number }>>();
    const addBusy = (id: string | null | undefined, start: number, end: number) => {
        if (!id) return;
        if (!busyByStaff.has(id)) busyByStaff.set(id, []);
        busyByStaff.get(id)!.push({ start, end });
    };
    for (const appt of appointments) {
        // The appointment being moved doesn't block its own new time.
        if (excludeAppointmentId && appt.id === excludeAppointmentId) continue;
        const start = Number(appt.start_minute);
        if (!Number.isFinite(start)) continue;
        // A Home Service also keeps them busy for the trip there and the same time back.
        const travel = Number(appt.travel_minutes) || 0;
        const end = start + (Number(appt.duration_minutes) || 30) + travel;
        // The main staff member, plus anyone sharing one of its services.
        new Set<string>([appt.staff_id, ...(appt.co_staff_ids ?? [])])
            .forEach((id) => addBusy(id, start - travel, end));
    }
    for (const b of blockedTimes) {
        addBusy(b.staff_id, toMinutes(String(b.start_time).slice(0, 5)), toMinutes(String(b.end_time).slice(0, 5)));
    }

    const isStaffFreeAt = (id: string, start: number, end: number): boolean => {
        const win = windowByStaff.get(id);
        if (!win || start < win.open || end > win.close) return false;
        if (overlapsBreak(win.breaks, start, end)) return false;
        return !(busyByStaff.get(id) ?? []).some((r) => start < r.end && end > r.start);
    };

    const isStaffClear = (id: string, start: number, end: number): boolean =>
        !(busyByStaff.get(id) ?? []).some((r) => start < r.end && end > r.start);

    return { window, windowByStaff, stepMin, isStaffFreeAt, isStaffClear };
}

async function computeAvailableSlots(params: {
    salonId: string;
    dateStr: string;
    staffId?: string;
    durationMinutes: number;
    // When no specific stylist is chosen, only staff who can perform these
    // services count towards "is anyone free" (BUG-OB-014).
    serviceIds?: string[] | null;
    excludeAppointmentId?: string;
    home?: HomeVisit | null;
}): Promise<string[]> {
    const { salonId, dateStr, staffId, durationMinutes, home } = params;

    const staffList = staffId
        ? [{ id: staffId }]
        : await bookingsRepository.findActiveStaff(salonId, params.serviceIds);
    if (staffList.length === 0) return [];
    const staffIds = staffList.map((s) => s.id);

    const { window, windowByStaff, stepMin, isStaffFreeAt, isStaffClear } =
        await loadDayAvailabilityContext(salonId, dateStr, staffIds, params.excludeAppointmentId);
    // Outside the salon's booking window (past, same-day off, or beyond the
    // maximum advance) — offer nothing rather than a list nobody can submit.
    if (!window.bookable) return [];
    if (windowByStaff.size === 0) return [];
    const earliestMinute = window.earliestMinute;

    const overallOpen  = Math.min(...Array.from(windowByStaff.values()).map((w) => w.open));
    const overallClose = Math.max(...Array.from(windowByStaff.values()).map((w) => w.close));

    const slots: string[] = [];
    for (let start = overallOpen; start + durationMinutes <= overallClose; start += stepMin) {
        if (start < earliestMinute) continue;
        const end = start + durationMinutes;
        if (home && !isAtOrAfter({ dateStr, minutes: start }, home.earliest)) continue;
        const trip = home ? travelWindow(start, home.visitMinutes, home.travelMinutes) : null;
        const anyStaffFree = staffIds.some((id) => isStaffFreeAt(id, start, end) && (!trip || isStaffClear(id, trip.start, trip.end)));
        if (anyStaffFree) slots.push(fmt12h(start));
    }
    return slots;
}

// Multi-service, per-service-staff booking: every line's service runs at the
// SAME start time (parallel — e.g. one stylist does a haircut while another
// does a manicure), each for its own duration. A start time is offered only
// when every line can be satisfied simultaneously: a line with a specific
// staff_id needs exactly that person free for its duration; a line with no
// staff_id needs at least one of the service's eligible staff free for it —
// and, since two "any" lines must not silently double-book the same person
// for overlapping time, each candidate start time picks a distinct eligible
// staff member per "any" line (first-fit is enough here; salons run at most a
// handful of services per booking, never a scheduling puzzle at scale).
async function computeAvailableSlotsMultiStaff(params: {
    salonId: string;
    dateStr: string;
    lines: ServiceStaffLine[];
    home?: HomeVisit | null;
}): Promise<string[]> {
    const { salonId, dateStr, lines, home } = params;
    if (lines.length === 0) return [];

    // Eligible staff per "any" line — who can perform that specific service —
    // resolved once per line rather than once for the whole cart, so a line
    // asking for a service only two stylists offer isn't matched against
    // someone who can't actually perform it.
    const eligibleByLine = await Promise.all(
        lines.map((line) =>
            line.staffId
                ? Promise.resolve([line.staffId])
                : bookingsRepository.findActiveStaff(salonId, [line.serviceId]).then((rows) => rows.map((s: any) => String(s.id)))
        )
    );

    const allStaffIds = Array.from(new Set(([] as string[]).concat(...eligibleByLine, lines.map((l) => l.staffId).filter(Boolean) as string[])));
    if (allStaffIds.length === 0) return [];

    const { window, windowByStaff, stepMin, isStaffFreeAt, isStaffClear } =
        await loadDayAvailabilityContext(salonId, dateStr, allStaffIds);
    const isFree = (id: string, start: number, end: number): boolean => {
        if (!isStaffFreeAt(id, start, end)) return false;
        if (!home) return true;
        const trip = travelWindow(start, home.visitMinutes, home.travelMinutes);
        return isStaffClear(id, trip.start, trip.end);
    };
    if (!window.bookable) return [];
    if (windowByStaff.size === 0) return [];
    const earliestMinute = window.earliestMinute;

    const overallOpen  = Math.min(...Array.from(windowByStaff.values()).map((w) => w.open));
    const overallClose = Math.max(...Array.from(windowByStaff.values()).map((w) => w.close));
    const maxLineDuration = Math.max(...lines.map((l) => l.durationMinutes));

    // Can every line be assigned a distinct staff member, simultaneously free
    // for its own duration, starting at `start`? Fixed lines (an explicit
    // staff_id) are checked first — they have exactly one candidate and no
    // room to try another — then "any" lines greedily claim the first free
    // eligible staff member not already claimed by an earlier line at this
    // same start time.
    function canSatisfyAllAt(start: number): boolean {
        const claimed = new Set<string>();
        const fixed = lines.map((l, i) => ({ l, i })).filter((x) => x.l.staffId);
        const flexible = lines.map((l, i) => ({ l, i })).filter((x) => !x.l.staffId);

        for (const { l } of fixed) {
            const end = start + l.durationMinutes;
            if (!isFree(l.staffId!, start, end)) return false;
            if (claimed.has(l.staffId!)) return false; // two lines pinned to the same person, same slot
            claimed.add(l.staffId!);
        }
        for (const { l, i } of flexible) {
            const end = start + l.durationMinutes;
            const candidate = eligibleByLine[i].find((id) => !claimed.has(id) && isFree(id, start, end));
            if (!candidate) return false;
            claimed.add(candidate);
        }
        return true;
    }

    const slots: string[] = [];
    for (let start = overallOpen; start + maxLineDuration <= overallClose; start += stepMin) {
        if (start < earliestMinute) continue;
        if (home && !isAtOrAfter({ dateStr, minutes: start }, home.earliest)) continue;
        if (canSatisfyAllAt(start)) slots.push(fmt12h(start));
    }
    return slots;
}

// ── Home Service ──────────────────────────────────────────────────────────────

/** What a Home Service adds to the usual checks. */
interface HomeVisit {
    travelMinutes: number;
    /** The whole visit's length, as it is saved and later blocked. */
    visitMinutes: number;
    /** Salon-local: nothing before this may be booked. */
    earliest: { dateStr: string; minutes: number };
}

async function homeVisit(salonId: string, config: HomeServiceConfig, travelMinutes: number, visitMinutes: number): Promise<HomeVisit> {
    const lead = homeLeadMinutes(config, travelMinutes);
    // Rounded up to the next whole minute, so a slot is never offered after its leave-by time.
    const earliestInstant = new Date(Math.ceil((Date.now() + lead * 60000) / 60000) * 60000);
    return { travelMinutes, visitMinutes, earliest: salonLocalParts(earliestInstant, await getSalonTimezone(salonId)) };
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function formatDate(dateStr: string, timeZone: string, locale: string): string {
    return new Date(dateStr).toLocaleDateString(locale, {
        timeZone,
        day: "2-digit", month: "short", year: "numeric",
    });
}

function formatTime(dateStr: string, timeZone: string, locale: string): string {
    return new Date(dateStr).toLocaleTimeString(locale, {
        timeZone,
        hour: "2-digit", minute: "2-digit", hour12: true,
    });
}

// Signs a per-appointment management token so a client can cancel/reschedule
// their own booking from the confirmation link/email without an account —
// no extra column needed, the token is just an HMAC of the appointment id.
// Where the customer-facing booking pages live — same resolution the Link
// Builder uses, so a manage link in an email matches the one on the site.
const publicBaseUrl = () =>
    process.env.APP_BASE_URL || process.env.FRONTEND_URL || "http://localhost:5173";

const MANAGE_TOKEN_SECRET =
    process.env.BOOKING_MANAGE_SECRET || process.env.JWT_ACCESS_SECRET || "dev-booking-manage-secret";

export function generateManageToken(appointmentId: string): string {
    return crypto.createHmac("sha256", MANAGE_TOKEN_SECRET).update(appointmentId).digest("hex");
}

/** The signed token the Tabby return page uses to read one held booking: tied to the hold, not usable on an appointment. */
export const holdToken = (holdId: string): string => generateManageToken(`hold:${holdId}`);
export function assertHoldToken(holdId: string, token: string | undefined | null): void {
    assertManageToken(`hold:${holdId}`, token);
}

export function assertManageToken(appointmentId: string, token: string | undefined | null) {
    const expected = generateManageToken(appointmentId);
    const provided = Buffer.from(String(token || ""));
    const expectedBuf = Buffer.from(expected);
    const valid =
        provided.length === expectedBuf.length && crypto.timingSafeEqual(provided, expectedBuf);
    if (!valid) throw new AppError(403, "Invalid or expired management link", "FORBIDDEN");
}

// Salon Customization: the admin Marketplace screens are gated by requireModule
// (marketplace.routes.ts), but the public endpoints are unauthenticated and
// never pass through it — so a salon with Online Booking locked could still
// take bookings through its link. Same lock source, reached without a session.
// Deliberately the same message an unpublished salon gets: a customer
// shouldn't be told about the salon's plan.
async function assertSalonBookable(salonId: string): Promise<void> {
    if (await isModuleLocked(salonId, "online_booking")) {
        throw new AppError(
            404,
            "This salon isn't accepting online bookings right now. Please contact the salon directly.",
            "BOOKING_UNAVAILABLE"
        );
    }
}

const notListed = () => new AppError(404, "This salon isn't listed on the SalonOx Marketplace.", "NOT_LISTED");

// Opening hours, the map pin and visible reviews (reviewer's first name only).
async function salonExtras(salon: any) {
    const [workingHours, pin, breakdown, reviews] = await Promise.all([
        salon.marketplace_profile_id
            ? bookingsRepository.findWeekHours(salon.marketplace_profile_id)
            : Promise.resolve([]),
        salon.marketplace_profile_id
            ? bookingsRepository.findMapPin(salon.marketplace_profile_id)
            : Promise.resolve(null),
        reviewsRepository.getRatingBreakdown(salon.id),
        reviewsRepository.listPublic(salon.id, 10),
    ]);
    // Average and count come from the same visible rows as the breakdown,
    // so the three numbers on screen always agree.
    const reviewCount = Object.values(breakdown).reduce((n, c) => n + c, 0);
    const starSum = Object.entries(breakdown).reduce((n, [star, c]) => n + Number(star) * c, 0);
    return {
        working_hours: workingHours,
        location: pin,
        rating: reviewCount ? Math.round((starSum / reviewCount) * 10) / 10 : null,
        review_count: reviewCount,
        rating_breakdown: breakdown,
        reviews,
    };
}

export const bookingsService = {
    // Marketplace salon list. A salon whose Online Booking module is locked is
    // left out, the same rule its own booking link follows.
    async getDirectory() {
        const salons = await bookingsRepository.findDirectory();
        const locked = await Promise.all(salons.map((s) => isModuleLocked(s.id, "online_booking")));
        const listed = salons.filter((_, i) => !locked[i]);
        const features = await bookingsRepository.findDirectoryFeatures(listed.map((s) => String(s.id)));
        return { salons: listed.map((s) => ({ ...s, amenities: features.filter((f) => String(f.salon_id) === String(s.id)).map((f) => f.feature_key) })) };
    },

    // Homepage "Client Reviews": real reviews only, from salons that are really listed.
    async getDirectoryReviews() {
        const rows = await bookingsRepository.findDirectoryReviews();
        const locked = await Promise.all(rows.map((r) => isModuleLocked(r.salon_id, "online_booking")));
        return {
            reviews: rows.filter((_, i) => !locked[i]).slice(0, 9).map(({ salon_id: _internal, ...review }) => review),
        };
    },

    // What the Marketplace salon page shows on top of getSalonBySlug.
    async getMarketplaceExtras(slug: string) {
        const salon = await bookingsRepository.findSalonBySlug(slug);
        if (!salon) throw new AppError(404, "Salon not found", "NOT_FOUND");
        await assertSalonBookable(salon.id);
        if (!(await getApprovedListing(salon.id))) throw notListed();
        return salonExtras(salon);
    },

    // The same data for the owner's preview; the caller has already checked who is asking.
    async buildMarketplacePreview(salon: any) {
        const [services, staff, fullSalon, extras] = await Promise.all([
            bookingsRepository.findActiveServices(salon.id),
            bookingsRepository.findActiveStaff(salon.id),
            attachPublicExtras(salon),
            salonExtras(salon),
        ]);
        return { page: { salon: fullSalon, services, staff }, extras };
    },

    async getSalonBySlug(slug: string, fromMarketplace = false) {
        const salon = await bookingsRepository.findSalonBySlug(slug);
        if (salon) await assertSalonBookable(salon.id);
        if (!salon) {
            // "Salon not found" is wrong — and actively misleading — when the
            // link is correct and the salon has simply turned online booking
            // off. That reads as a broken URL and sends people hunting for a
            // typo instead of phoning the salon.
            const state = await bookingsRepository.findSalonStateBySlug(slug);
            if (state) {
                throw new AppError(
                    404,
                    "This salon isn't accepting online bookings right now. Please contact the salon directly.",
                    "BOOKING_UNAVAILABLE"
                );
            }
            throw new AppError(404, "Salon not found", "NOT_FOUND");
        }

        const [services, staff, fullSalon] = await Promise.all([
            bookingsRepository.findActiveServices(salon.id),
            bookingsRepository.findActiveStaff(salon.id),
            attachPublicExtras(salon),
        ]);

        if (!fromMarketplace) return { salon: fullSalon, services, staff };

        // The Marketplace shows only what the owner published there, at the Marketplace price.
        const listing = await getApprovedListing(salon.id);
        if (!listing) throw notListed();
        return {
            salon: { ...fullSalon, marketplace_bookings_enabled: listing.bookingsEnabled },
            services: applyServiceSettings(services, listing.serviceSettings),
            staff: staff.filter((m) => !listing.hiddenStaff.has(m.id)),
        };
    },

    async getSalonDetails(salon_id: string) {
        const salon = await bookingsRepository.findSalonById(salon_id);
        if (!salon) throw new AppError(404, "Salon not found", "NOT_FOUND");

        const [services, staff, fullSalon] = await Promise.all([
            bookingsRepository.findActiveServices(salon_id),
            bookingsRepository.findActiveStaff(salon_id),
            attachPublicExtras(salon),
        ]);

        return { salon: fullSalon, services, staff };
    },

    async getAvailability(params: {
        salon_id: string; date: string; staffId?: string;
        durationMinutes?: number; serviceIds?: string[] | null;
        // Present only for a multi-service booking with per-service staff
        // assignment — each service_id's own staff_id (or none, for "any").
        // Durations aren't trusted from the client: looked up fresh here, the
        // same way createBooking looks them up before ever using a duration.
        serviceStaff?: { service_id: string; staff_id?: string }[] | null;
        homeService?: boolean;
    }) {
        const salon = await bookingsRepository.findSalonById(params.salon_id);
        if (!salon) throw new AppError(404, "Salon not found", "NOT_FOUND");
        await assertSalonBookable(params.salon_id);
        // A Home Service is only ever listed through the per-service form below, which knows the services.
        if (params.homeService && !params.serviceStaff?.length) return { slots: [] };

        if (params.serviceStaff && params.serviceStaff.length > 0) {
            const services = await Promise.all(
                params.serviceStaff.map((row) => bookingsRepository.findServiceById(row.service_id, params.salon_id))
            );
            if (services.some((s) => !s)) {
                throw new AppError(404, "Service not found for this salon", "NOT_FOUND");
            }
            const lines: ServiceStaffLine[] = params.serviceStaff.map((row, i) => ({
                serviceId: row.service_id,
                durationMinutes: Math.max(15, Number(services[i]!.duration) || 30),
                staffId: row.staff_id || null,
            }));
            let home: HomeVisit | null = null;
            if (params.homeService) {
                const config = await bookingsRepository.findHomeServiceConfig(params.salon_id);
                if (!config.enabled || !services.every((s) => isHomeBookable(s!))) return { slots: [] };
                // The first service's travel time, as in the Calendar.
                home = await homeVisit(
                    params.salon_id, config,
                    Number(services[0]!.home_service_travel_minutes) || DEFAULT_TRAVEL_MINUTES,
                    services.reduce((sum, s) => sum + (Number(s!.duration) || 30), 0),
                );
            }
            const slots = await computeAvailableSlotsMultiStaff({
                salonId: params.salon_id,
                dateStr: params.date,
                lines,
                home,
            });
            return { slots };
        }

        const slots = await computeAvailableSlots({
            salonId: params.salon_id,
            dateStr: params.date,
            staffId: params.staffId,
            durationMinutes: Math.max(15, Number(params.durationMinutes) || 30),
            serviceIds: params.serviceIds ?? null,
        });
        return { slots };
    },

    /**
     * What this booking will cost, worked out on the server only: the services' real prices (the Home Service
     * price when it is one) through the same bill calculator the appointment bill uses, so the amount charged
     * on Tabby is exactly the bill total, GST included. Nothing the browser sends is trusted for money.
     */
    async quoteBooking(body: { salon_id: string; service_ids: string[]; home_service?: boolean }) {
        const salon = await bookingsRepository.findSalonById(body.salon_id);
        if (!salon) throw new AppError(404, "This salon is not accepting online bookings", "NOT_FOUND");
        await assertSalonBookable(body.salon_id);
        const found = await Promise.all(body.service_ids.map((id) => bookingsRepository.findServiceById(id, body.salon_id)));
        if (found.length === 0 || found.some((s) => !s)) throw new AppError(404, "Service not found for this salon", "NOT_FOUND");
        const homeConfig = body.home_service ? await bookingsRepository.findHomeServiceConfig(body.salon_id) : null;
        if (homeConfig && (!homeConfig.enabled || !found.every((s) => isHomeBookable(s!)))) {
            throw new AppError(409, "Home service isn't available for the selected services.", "HOME_SERVICE_UNAVAILABLE");
        }
        const priced = found.map((s) => ({ ...s!, price: homeConfig ? s!.home_service_price : s!.price }));
        const totals = computeAppointmentTotals(
            { services: priced.map((s) => ({ price: Number(s.price) || 0, quantity: 1 })), include_gst: true },
            await getActiveTaxes(body.salon_id),
            await getBillRoundingUnit(body.salon_id),
        );
        return {
            amount: Math.round(Number(totals.grandTotal) * 100) / 100,
            subtotal: Math.round(priced.reduce((sum, s) => sum + (Number(s.price) || 0), 0) * 100) / 100,
            currency: String((salon as any).currency || "AED"),
            salon: salon as any,
            items: priced.map((s) => ({ title: String(s.name), unit_price: Number(s.price) || 0 })),
        };
    },

    /**
     * `options` is for callers inside the app only; it is never read from the public request. `clientDialCode` ("+91")
     * is saved on a client created here, when the caller knows it for certain, as from a WhatsApp sender number.
     */
    async createBooking(body: PublicBookingRequest, options: {
        clientDialCode?: string;
        /** Hold the slot for a client paying on Tabby instead of creating the appointment; returns the hold. */
        holdMode?: { amount: number; holdMinutes: number };
        /** Create the appointment for a hold that has been paid: its own hold must not block it. */
        fromHoldId?: string;
        /** Money already collected (Tabby), shown in the confirmation message instead of "nothing paid". */
        paidAmount?: number;
    } = {}): Promise<any> {
        // findSalonById already excludes inactive/unpublished salons — reject
        // up front instead of letting an unpublished salon still take bookings
        // via a direct link (the marketplace Unpublish toggle must actually work).
        const salon = await bookingsRepository.findSalonById(body.salon_id);
        if (!salon) throw new AppError(404, "This salon is not accepting online bookings", "NOT_FOUND");
        await assertSalonBookable(body.salon_id);

        // Same-day switch / minimum notice / past-date, checked before anything
        // is written. The offered slot list already excludes these, but a tab
        // left open across midnight or a direct API call would sail past it.
        const salonTz = await getSalonTimezone(body.salon_id);
        const salonLocale = await getSalonDateLocale(body.salon_id);
        const requested = salonLocalParts(body.scheduled_at, salonTz);
        const policy = await bookingsRepository.findBookingPolicy(body.salon_id);
        const window = resolveDateWindow(requested.dateStr, policy, salonTz);
        if (!window.bookable) {
            const days = Number(policy.max_advance_days) || 0;
            const message =
                window.reason === "SAME_DAY_OFF"
                    ? "This salon isn't accepting bookings for today. Please choose a later date."
                : window.reason === "TOO_FAR_AHEAD"
                    ? `This salon takes bookings up to ${days} day${days === 1 ? "" : "s"} ahead. Please choose an earlier date.`
                    : "That date has already passed. Please choose another date.";
            throw new AppError(409, message, window.reason === "TOO_FAR_AHEAD" ? "TOO_FAR_AHEAD" : "DATE_NOT_BOOKABLE");
        }
        const earliestMinute = window.earliestMinute;
        if (requested.minutes < earliestMinute) {
            const hrs = Math.max(0, Number(policy.min_notice_hours) || 0);
            throw new AppError(
                409,
                hrs > 0
                    ? `This salon needs at least ${hrs} hour${hrs === 1 ? "" : "s"} notice. Please choose a later time.`
                    : "That time has already passed. Please choose a later time.",
                "TOO_SOON"
            );
        }

        const found = await Promise.all(
            body.service_ids.map((id) => bookingsRepository.findServiceById(id, body.salon_id))
        );
        if (found.some((s) => !s)) {
            throw new AppError(404, "Service not found for this salon", "NOT_FOUND");
        }
        let offered = found.map((s) => s!);
        const fromMarketplace = body.source === "marketplace";
        if (fromMarketplace) {
            const listing = await getApprovedListing(body.salon_id);
            if (!listing || !listing.bookingsEnabled) {
                throw new AppError(409, "This salon isn't taking Marketplace bookings right now.", "BOOKING_UNAVAILABLE");
            }
            // Looked up here, never taken from the browser. Everything below charges and reports this price.
            offered = applyServiceSettings(offered, listing.serviceSettings);
            if (offered.length !== found.length) throw new AppError(404, "Service not found for this salon", "NOT_FOUND");
        }
        const homeConfig = body.home_service ? await bookingsRepository.findHomeServiceConfig(body.salon_id) : null;
        if (homeConfig && (!homeConfig.enabled || !offered.every((s) => isHomeBookable(s)))) {
            throw new AppError(409, "Home service isn't available for the selected services.", "HOME_SERVICE_UNAVAILABLE");
        }
        // From here a Home Service is priced at its home price: saved, totalled and quoted.
        const services = homeConfig ? offered.map((s) => ({ ...s, price: s.home_service_price })) : offered;
        const serviceById = new Map(body.service_ids.map((id, i) => [id, services[i]!]));

        const durationMinutes = services.reduce((sum, s) => sum + (Number(s!.duration) || 30), 0);

        // Salon-local date and wall clock (resolved above) — blocked times and
        // staff schedules are stored as local TIME values, so the requested
        // instant has to be expressed in the same frame to be comparable.
        const { dateStr, minutes: startMin } = requested;

        const home = homeConfig
            ? await homeVisit(body.salon_id, homeConfig, Number(services[0]!.home_service_travel_minutes) || DEFAULT_TRAVEL_MINUTES, durationMinutes)
            : null;
        const homeAddress = home ? String(body.home_service_address ?? "").trim() : "";
        if (home && !homeAddress) throw new AppError(400, "Please enter your full address for a home service", "VALIDATION_ERROR");
        if (home && !isAtOrAfter(requested, home.earliest)) {
            throw new AppError(409, "That time is too soon for a home service. Please choose a later time.", "TOO_SOON");
        }

        // Per-service staff assignment: each service_id may carry its own
        // staff_id (or none, for "any available" on that line only). Falls
        // back to a single uniform line per service using the legacy
        // whole-booking staff_id, so an older client that only ever sent
        // staff_id keeps behaving exactly as before.
        const serviceStaffMap = new Map(
            (body.service_staff ?? []).map((row) => [row.service_id, row.staff_id || null])
        );
        const hasPerServiceStaff = (body.service_staff?.length ?? 0) > 0;
        const lines: ServiceStaffLine[] = body.service_ids.map((id) => ({
            serviceId: id,
            durationMinutes: Math.max(15, Number(serviceById.get(id)!.duration) || 30),
            staffId: hasPerServiceStaff ? serviceStaffMap.get(id) ?? null : body.staff_id || null,
        }));

        // Which stylists could take this booking at all: active, allowed to take
        // calendar bookings, and able to perform every selected service
        // (BUG-OB-013 / BUG-OB-014). Checked per line so a stylist pinned to
        // one service only needs to be eligible for THAT service, not every
        // service in the cart.
        const eligibleByLine = await Promise.all(
            lines.map((line) => bookingsRepository.findActiveStaff(body.salon_id, [line.serviceId]))
        );
        for (let i = 0; i < lines.length; i++) {
            if (eligibleByLine[i].length === 0) {
                throw new AppError(409, "No stylist at this salon can perform the selected services online.", "NO_ELIGIBLE_STAFF");
            }
            const pinned = lines[i].staffId;
            if (pinned && !eligibleByLine[i].some((s: any) => s.id === pinned)) {
                // Either the stylist isn't at this salon, isn't bookable online, or
                // doesn't perform this service. All the same to the customer, and
                // none of them worth leaking individually.
                throw new AppError(409, "That stylist isn't available for the selected services.", "STAFF_NOT_ELIGIBLE");
            }
        }

        // BUG-OB-002 + BUG-OB-003: serialise concurrent attempts for this salon
        // and date, then choose/verify every line's stylist inside that lock.
        // Two requests could otherwise both pass the overlap check before
        // either inserts — a read-then-write can't close that window and
        // there's no exclusion constraint underneath. All lines run at the
        // same start time (parallel scheduling), so every assigned staff
        // member must be distinct and simultaneously free.
        // Finds or creates the client and writes the appointment. Only ever called from inside the booking lock.
        const saveBooking = async (assignedByLine: string[], dbClient: import("pg").PoolClient) => {
            // Every booking created here now carries a real stylist per service —
            // "Any Stylist" no longer leaves an unassigned row for someone to
            // notice later.
            const assignedStaffByService = new Map(body.service_ids.map((id, i) => [id, assignedByLine[i]]));
            // The appointment-level staff_id/is_any_staff stay meaningful for a
            // single-staff booking (still the common case) and become a
            // best-effort summary for a mixed one: the first assigned line, with
            // is_any_staff true unless every line was a specific pick — the
            // per-service `services` JSONB array below is the real source of
            // truth either way (see bookingMapper.ts's anyServiceHasOwnStaff).
            const assignedStaffId: string = assignedByLine[0];
            const isAnyStaff = hasPerServiceStaff
                ? lines.some((l) => !l.staffId)
                : !body.staff_id;

            // Find or create the client for this salon. Phone is the unique
            // identifier here, not email: findExistingByEmailOrPhone (used
            // elsewhere) checks email FIRST, which would silently attach this
            // booking to an unrelated client that merely shares an email (a
            // family/shared address) while never even looking at the phone number
            // typed on this exact form. A phone number is entered fresh on every
            // booking and, unlike email, may contain spaces/dashes the user typed
            // — normalise to digits before matching or storing so "9876543210"
            // and "987-654-3210" are recognised as the same client.
            const phoneDigits = String(body.client_phone || "").replace(/\D/g, "");
            let client = await clientsRepository.findActiveByPhone(phoneDigits, body.salon_id);

            if (!client) {
                const nameParts = body.client_name.trim().split(/\s+/);
                const referralCode = await generateUniqueReferralCode(nameParts[0], body.salon_id);
                client = await clientsRepository.create(
                    {
                        first_name: nameParts[0],
                        last_name: nameParts.slice(1).join(" ") || null,
                        email: body.client_email || null,
                        phone_number: phoneDigits,
                        ...(options.clientDialCode ? { phone_country_code: options.clientDialCode } : {}),
                        // Only a client created here is stamped; an existing client matched
                        // by phone keeps whatever source they already have.
                        client_source: "online_booking",
                    },
                    body.salon_id,
                    { code: referralCode, rewardStatus: null }
                );
            } else if (client.is_blocked) {
                // The actual point of "Block" (Clients page) — a blocked client can
                // still be booked in-person by staff (that flow doesn't go through
                // here), just not through public online booking.
                throw new AppError(403, "This client is blocked from booking online. Please contact the salon directly.", "CLIENT_BLOCKED");
            }

            // durationMinutes is computed once above, before the availability checks.
            const title = services.map((s) => s!.name).join(", ");

            const appointment = await bookingsRepository.createAppointment({
                salonId: body.salon_id,
                clientId: client.id,
                staffId: assignedStaffId,
                isAnyStaff,
                serviceId: body.service_ids[0],
                title,
                scheduledAt: body.scheduled_at,
                durationMinutes,
                notes: body.notes || null,
                homeService: home ? { address: homeAddress, travelMinutes: home.travelMinutes, location: body.home_location } : null,
                services: services.map((s, i) => ({
                    service_id: body.service_ids[i],
                    name: s!.name,
                    price: Number(s!.price) || 0,
                    quantity: 1,
                    staff_id: assignedStaffByService.get(body.service_ids[i]),
                })),
            }, dbClient);
            if (fromMarketplace) await onboardingRepository.markViaMarketplace(appointment.id, dbClient);

            return { appointment, isAnyStaff };
        };

        const assignment = await bookingsRepository.withBookingLock(
            body.salon_id,
            dateStr,
            async (dbClient) => {
                const allCandidateIds = Array.from(new Set(
                    ([] as string[]).concat(...eligibleByLine.map((rows) => rows.map((s: any) => String(s.id))))
                ));
                const { windowByStaff } = await getStaffWindowsForDate(body.salon_id, allCandidateIds, dateStr);

                const checkStaffFree = async (staffId: string, lineEnd: number): Promise<{ message: string; code: string } | null> => {
                    const win = windowByStaff.get(staffId);
                    if (!win || startMin < win.open || lineEnd > win.close) {
                        return { message: "This stylist isn't working at the selected time.", code: "OUTSIDE_WORKING_HOURS" };
                    }
                    if (overlapsBreak(win.breaks, startMin, lineEnd)) {
                        return { message: "This stylist is on a break at the selected time.", code: "STAFF_ON_BREAK" };
                    }
                    // A Home Service also needs the trip each way clear.
                    const need = home ? travelWindow(startMin, home.visitMinutes, home.travelMinutes) : { start: startMin, end: lineEnd };
                    const blocked = await blockedTimesRepository.hasOverlap({
                        staffId, date: dateStr, startTime: fmtHHMM(need.start), endTime: fmtHHMM(need.end),
                    });
                    if (blocked) return { message: "This time is no longer available for the selected stylist.", code: "BLOCKED_TIME" };
                    const taken = await bookingsRepository.hasAppointmentOverlap(
                        { salonId: body.salon_id, staffId, dateStr, startMinute: need.start, endMinute: need.end },
                        dbClient
                    );
                    if (taken) return { message: "This time has just been booked. Please pick another slot.", code: "SLOT_TAKEN" };
                    // Someone else may be paying for this slot right now (their own hold never blocks them).
                    const held = await bookingHoldsRepository.hasOverlap(
                        { salonId: body.salon_id, staffId, dateStr, startMinute: need.start, endMinute: need.end, excludeId: options.fromHoldId ?? null },
                        dbClient
                    );
                    if (held) return { message: "This time has just been booked. Please pick another slot.", code: "SLOT_TAKEN" };
                    return null;
                };

                const claimed = new Set<string>();
                const assignedByLine: (string | null)[] = new Array(lines.length).fill(null);
                let lastReason: { message: string; code: string } | null = null;

                // Fixed (customer-pinned) lines first — they have exactly one
                // candidate and no fallback — then "any" lines, each claiming
                // the first free eligible staff member not already claimed by
                // an earlier line at this same start time.
                const order = lines.map((_, i) => i).sort((a, b) => (lines[a].staffId ? -1 : 1) - (lines[b].staffId ? -1 : 1));

                for (const i of order) {
                    const line = lines[i];
                    const lineEnd = startMin + line.durationMinutes;
                    const candidates = line.staffId ? [line.staffId] : eligibleByLine[i].map((s: any) => String(s.id));

                    let assigned: string | null = null;
                    for (const staffId of candidates) {
                        if (claimed.has(staffId)) continue;
                        const reason = await checkStaffFree(staffId, lineEnd);
                        if (reason) { lastReason = reason; continue; }
                        assigned = staffId;
                        break;
                    }
                    if (!assigned) return { saved: null, lastReason };
                    claimed.add(assigned);
                    assignedByLine[i] = assigned;
                }

                // Saved before the lock is released: the next booking for this day must see this one.
                // A client paying on Tabby gets a hold on the same slots instead of an appointment.
                if (options.holdMode) {
                    const hold = await bookingHoldsRepository.create(dbClient, {
                        salonId: body.salon_id,
                        request: body,
                        scheduledAt: body.scheduled_at,
                        lines: lines.map((l, i) => ({ staff_id: assignedByLine[i] as string, duration_minutes: l.durationMinutes })),
                        travelMinutes: home?.travelMinutes ?? 0,
                        amount: options.holdMode.amount,
                        currency: (salon as any).currency || "AED",
                        holdMinutes: options.holdMode.holdMinutes,
                    });
                    return { saved: { hold } as any, lastReason: null as { message: string; code: string } | null };
                }
                const saved = await saveBooking(assignedByLine as string[], dbClient);
                return { saved, lastReason: null as { message: string; code: string } | null };
            }
        );

        if (!assignment.saved) {
            const reason = assignment.lastReason ?? {
                message: "This time is no longer available. Please pick another slot.",
                code: "SLOT_TAKEN",
            };
            throw new AppError(409, reason.message, reason.code);
        }

        if (options.holdMode) return (assignment.saved as any).hold;

        const { appointment, isAnyStaff } = assignment.saved as Awaited<ReturnType<typeof saveBooking>>;

        // After the booking is committed; a failure here must never fail it.
        if (home && appointment.client_id) {
            await clientsRepository.addHomeAddressIfNew(appointment.client_id, homeAddress).catch((err: any) =>
                logger.warn("Saving home service address to the client profile failed", { clientId: appointment.client_id, message: err?.message }));
        }

        // Live calendar update — the dashboard calendar refreshes on this same
        // socket event used for staff-created appointments (appointments.service.ts).
        // `event_key` makes this obey the owner's own notification preferences,
        // the way every staff-created appointment already does; without it this
        // one push ignored a preference the owner had explicitly set.
        const nt = await salonTranslator(body.salon_id);
        notificationsService.create({
            salon_id: body.salon_id,
            type: "appointment",
            reference_id: appointment.id,
            title: nt("notify.newAppointment.title"),
            body: nt("notify.appointmentLine", { client: body.client_name, date: formatDate(body.scheduled_at, salonTz, salonLocale), time: formatTime(body.scheduled_at, salonTz, salonLocale) }),
            event_key: "newAppointment",
            scheduled_at: body.scheduled_at,
        }).catch((err: any) => {
            logger.error("Public booking notification failed", {
                appointmentId: appointment.id,
                salonId: body.salon_id,
                message: err?.message,
                stack: err?.stack,
                error: err,
            });
        });

        // ── Client-facing WhatsApp ────────────────────────────────────────────
        // A booking made here writes the appointment row directly rather than
        // going through appointmentsService.create(), so it never reached any of
        // that path's client messaging — an online customer got a confirmation
        // screen and nothing else. These are the same two sends a staff-created
        // calendar appointment fires, using the same events, templates and
        // dedupe guard, so the two paths now behave identically.
        //
        // Everything that decides whether a message actually goes out lives
        // inside trigger(): the salon's per-event enable switch, the client's
        // notification opt-out, an approved template, the salon's own WhatsApp
        // credentials, phone validation, delivery logging and retry. Nothing is
        // re-implemented here, and a failure never affects the booking.
        void (async () => {
            try {
                const full = await appointmentsRepository.findById(appointment.id);
                const clientPhone = (full as any)?.client_phone;
                if (!full || !clientPhone) return;

                // Richer detail for the Email/SMS templates. These travel in
                // extraVariables rather than `variables` because a Meta
                // template is approved with a fixed parameter count — adding
                // them to `variables` would break the WhatsApp send for every
                // salon whose template is already approved with six.
                const totalAmount = services.reduce((sum, s) => sum + (Number(s!.price) || 0), 0);
                // Public booking takes no payment, so nothing is collected up
                // front and the whole amount is still due at the salon. Written
                // out rather than assumed, so it stays correct if a deposit
                // step is ever added here.
                const paidAmount = Number(options.paidAmount) || 0;
                const address = (salon as any).address ?? "";
                const cancellationHours = Number(policy.cancellation_notice_hours) || 0;
                // A failed lookup must not stop the confirmation; it falls back to the SalonOx link.
                const ownBookingUrl = await findCustomBookingUrl(body.salon_id).catch(() => null);
                const manageUrl = !(salon as any).slug
                    ? ""
                    : ownBookingUrl
                        ? withBookingParams(ownBookingUrl, { manage: appointment.id, token: generateManageToken(appointment.id) })
                        : `${publicBaseUrl()}/book/${(salon as any).slug}/manage/${appointment.id}?token=${generateManageToken(appointment.id)}`;
                // An "Any Available" booking's real staff_name is only the
                // auto-assignment's pick, not a confirmed stylist — naming
                // them here would tell the customer someone specific before
                // the salon has actually reviewed/assigned it (see the
                // Calendar's "Any" column, which requires exactly that review
                // before is_any_staff clears). Every downstream message
                // (WhatsApp confirmation, its 24h reminder, and the email
                // template's {{staff_name}} token, which is fed from this
                // same "6" positional variable) uses this instead.
                const staffNameForMessages = isAnyStaff
                    ? "our team"
                    : (full.staff_name ?? "our team");

                const extraVariables: Record<string, string> = {
                    // The customer-facing Booking ID is the salon's own running number (1, 2, 3 ...);
                    // older appointments created before booking numbers existed fall back to the id.
                    booking_id:        String((appointment as any).booking_number ?? appointment.id),
                    appointment_id:    appointment.id,
                    appointment_amount: formatMoney(totalAmount, (salon as any).currency),
                    paid_amount:       formatMoney(paidAmount, (salon as any).currency),
                    deposit_amount:    formatMoney(paidAmount, (salon as any).currency),
                    remaining_amount:  formatMoney(totalAmount - paidAmount, (salon as any).currency),
                    salon_address:     address,
                    google_maps_link:  address
                        ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`
                        : "",
                    cancellation_policy: cancellationHours > 0
                        ? `Free cancellation up to ${cancellationHours} hour${cancellationHours === 1 ? "" : "s"} before your appointment.`
                        : "You can cancel or reschedule any time before your appointment.",
                    manage_booking_link: manageUrl,
                };

                whatsappAutomationService.trigger({
                    salonId:       full.salon_id,
                    eventType:     "appointment_confirmation",
                    clientId:      full.client_id,
                    phone:         clientPhone,
                    countryCode:   (full as any).client_phone_code ?? null,
                    email:         (full as any).client_email ?? body.client_email ?? null,
                    extraVariables,
                    variables: {
                        "1": full.client_name                 ?? "Valued Customer",
                        "2": (full as any).salon_name         ?? "our salon",
                        "3": formatDate(full.scheduled_at, salonTz, salonLocale),
                        // A Home Service adds when staff leave, inside the same template slot.
                        "4": home
                            ? nt("notify.homeServiceClientTime", {
                                time: formatTime(full.scheduled_at, salonTz, salonLocale),
                                leaveBy: formatTime(new Date(new Date(full.scheduled_at).getTime() - home.travelMinutes * 60000).toISOString(), salonTz, salonLocale),
                            })
                            : formatTime(full.scheduled_at, salonTz, salonLocale),
                        "5": full.services?.[0]?.name ?? full.title ?? "your service",
                        "6": staffNameForMessages,
                    },
                    // Keyed on the appointment, so a retried submit or a double
                    // click can never produce a second confirmation.
                    referenceId:       full.id,
                    referenceType:     "appointment",
                    dedupeByReference: true,
                }).catch(() => {});

                // 24h reminder. Package-linked bookings get their own reminder
                // event elsewhere and would otherwise be messaged twice — public
                // booking can't create one today, but mirror the guard so this
                // doesn't silently become wrong if it ever can.
                const isPackageLinked = (full.services ?? []).some((s: any) => s.is_package_service);
                if (!isPackageLinked) {
                    waScheduledMessagesService.scheduleAppointmentReminder({
                        salonId:       full.salon_id,
                        clientId:      full.client_id,
                        phone:         clientPhone,
                        countryCode:   (full as any).client_phone_code ?? null,
                        appointmentId: full.id,
                        scheduledAt:   full.scheduled_at,
                        clientName:    full.client_name         ?? "Valued Customer",
                        salonName:     (full as any).salon_name ?? "our salon",
                        serviceName:   full.services?.[0]?.name ?? full.title ?? "your service",
                        staffName:     staffNameForMessages,
                    }).catch((err: any) =>
                        logger.error("[wa-scheduled] public booking reminder schedule failed:", err?.message ?? err)
                    );
                }
            } catch (err: any) {
                // Never affects the booking the customer just made — but log it,
                // so a real fault here doesn't disappear.
                logger.error("[WA-AUTO] public booking client messaging failed", {
                    appointmentId: appointment.id,
                    salonId: body.salon_id,
                    message: err?.message,
                });
            }
        })();

        return { ...appointment, manage_token: generateManageToken(appointment.id) };
    },

    // ── Client self-service: manage a booking via its signed link ─────────────

    async getManagedAppointment(appointmentId: string, token: string | undefined | null) {
        assertManageToken(appointmentId, token);
        const appointment = await appointmentsRepository.findById(appointmentId);
        if (!appointment) throw new AppError(404, "Booking not found", "NOT_FOUND");
        // The customer's manage/cancel page is part of the salon's public booking
        // experience, so it carries the same Theme Colour (null = default).
        const theme_color = await bookingsRepository.findThemeColor(appointment.salon_id);
        return { ...appointment, theme_color };
    },

    async cancelManagedAppointment(appointmentId: string, token: string | undefined | null, reason?: string | null) {
        assertManageToken(appointmentId, token);

        // BUG-OB-007: the cancellation notice period was shown to the customer
        // on the booking page as a promise and then enforced nowhere — cancel
        // went through no matter how close to the appointment it was. The
        // public policy text and the actual behaviour now agree.
        const appointment = await appointmentsRepository.findById(appointmentId);
        if (!appointment) throw new AppError(404, "Booking not found", "NOT_FOUND");

        // A booking paid online with Tabby already has a settled bill, and the app deliberately won't cancel a
        // paid bill on its own (the salon refunds it from the refund screen). Say so plainly instead of failing.
        const prepaid = await tabbyRepository.findCapturedOnlineForBill(appointment.salon_id, appointment.id).catch(() => null);
        if (prepaid) {
            throw new AppError(
                409,
                "This booking was paid online with Tabby. Please contact the salon to cancel it and refund your payment.",
                "PREPAID_CONTACT_SALON"
            );
        }

        return this.cancelWithNotice(appointment, reason, "public-client");
    },

    /** Cancels an appointment the caller has already shown to be the client's own, within the salon's notice period. */
    async cancelWithNotice(appointment: ChangeableAppointment, reason: string | null | undefined, requesterUserId: string) {
        const policy = await bookingsRepository.findBookingPolicy(appointment.salon_id);
        assertWithinNotice(appointment, policy.cancellation_notice_hours, "cancel");

        // The reason the customer picked is stored against the appointment, so
        // the salon can see why a slot freed up rather than only that it did.
        return appointmentsService.cancel({
            appointmentId: appointment.id,
            requesterUserId,
            body: { reason: reason?.trim() || undefined },
        });
    },

    /** Free start times ("2:30 PM") for moving an appointment to `dateStr`, keeping its stylist(s). */
    async getRescheduleSlots(appointment: ChangeableAppointment, dateStr: string): Promise<string[]> {
        const home = await homeVisitOf(appointment);
        const lists = await Promise.all(
            staffToMove(appointment).map((staffId) =>
                computeAvailableSlots({ salonId: appointment.salon_id, dateStr, staffId, durationMinutes: durationOf(appointment), excludeAppointmentId: appointment.id, home })
            )
        );
        return lists.reduce((common, list) => common.filter((slot) => list.includes(slot)));
    },

    /**
     * Moves an appointment to a new time with the checks a new online booking gets: notice period, booking window,
     * working hours, breaks, blocked times and clashes. appointmentsService.update() itself checks none of these.
     */
    async rescheduleWithChecks(appointment: ChangeableAppointment, scheduled_at: string, requesterUserId: string) {
        const when = new Date(scheduled_at);
        if (!scheduled_at || Number.isNaN(when.getTime())) throw new AppError(400, "A valid new date and time is required.", "VALIDATION_ERROR");
        const staffIds = staffToMove(appointment);
        const policy = await bookingsRepository.findBookingPolicy(appointment.salon_id);
        assertWithinNotice(appointment, policy.cancellation_notice_hours, "reschedule");

        const timeZone = await getSalonTimezone(appointment.salon_id);
        const { dateStr, minutes: start } = salonLocalParts(when, timeZone);
        const window = resolveDateWindow(dateStr, policy, timeZone);
        if (!window.bookable) throw new AppError(409, "The salon isn't taking bookings for that date. Please choose another date.", "DATE_NOT_BOOKABLE");
        if (start < window.earliestMinute) throw new AppError(409, "That time is too soon or has already passed. Please choose a later time.", "TOO_SOON");
        const end = start + durationOf(appointment);
        const home = await homeVisitOf(appointment);
        if (home && !isAtOrAfter({ dateStr, minutes: start }, home.earliest)) {
            throw new AppError(409, "That time is too soon for a home service. Please choose a later time.", "TOO_SOON");
        }
        const need = home ? travelWindow(start, home.visitMinutes, home.travelMinutes) : { start, end };

        // The same per-day lock new bookings take, held until the move is saved.
        return bookingsRepository.withBookingLock(appointment.salon_id, dateStr, async (dbClient) => {
            const { windowByStaff } = await getStaffWindowsForDate(appointment.salon_id, staffIds, dateStr);
            for (const staffId of staffIds) {
                const win = windowByStaff.get(staffId);
                if (!win || start < win.open || end > win.close) throw new AppError(409, "This stylist isn't working at the selected time.", "OUTSIDE_WORKING_HOURS");
                if (overlapsBreak(win.breaks, start, end)) throw new AppError(409, "This stylist is on a break at the selected time.", "STAFF_ON_BREAK");
                if (await blockedTimesRepository.hasOverlap({ staffId, date: dateStr, startTime: fmtHHMM(need.start), endTime: fmtHHMM(need.end) })) {
                    throw new AppError(409, "This time is no longer available for the selected stylist.", "BLOCKED_TIME");
                }
                const taken = await bookingsRepository.hasAppointmentOverlap(
                    { salonId: appointment.salon_id, staffId, dateStr, startMinute: need.start, endMinute: need.end, excludeId: appointment.id },
                    dbClient
                );
                if (taken) throw new AppError(409, "This time has just been booked. Please pick another slot.", "SLOT_TAKEN");
            }
            return appointmentsService.update({ appointmentId: appointment.id, requesterUserId, patch: { scheduled_at: when.toISOString() } });
        });
    },

    async rescheduleManagedAppointment(
        appointmentId: string,
        token: string | undefined | null,
        scheduled_at: string
    ) {
        assertManageToken(appointmentId, token);
        const appointment = await appointmentsRepository.findById(appointmentId);
        if (!appointment) throw new AppError(404, "Booking not found", "NOT_FOUND");
        return this.rescheduleWithChecks(appointment, scheduled_at, "public-client");
    },
};
