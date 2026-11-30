// Moving and cancelling in chat. Only upcoming bookings of the one client this WhatsApp number belongs to; the salon's
// notice period applies; nothing changes without a YES; anything unclear goes to staff.
import logger from "../../config/logger";
import { appointmentsRepository } from "../appointments/appointments.repository";
import { assertWithinNotice, bookingsService, staffToMove } from "../bookings/bookings.service";
import { bookingsRepository } from "../bookings/bookings.repository";
import { receptionistRepository as repo, type BookingDraft } from "./receptionist.repository";
import {
    DATE_GONE, TIME_GONE, senderClients, isRealDate, niceDate, pickSlots, salonInstant, slotMinutes, toSlot, todayIn,
    type BookingContext, type Extraction, type Turn,
} from "./receptionist.booking";

export type ChangeKind = "cancel" | "reschedule";

type Upcoming = Awaited<ReturnType<typeof repo.upcomingAppointments>>[number];

/** An instant as the salon's calendar date and clock time, in the form the free-time lists use. */
export function salonDayAndTime(instant: string | Date, tz: string): { date: string; time: string } {
    const when = new Date(instant);
    const hhmm = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(when);
    return { date: todayIn(tz, when), time: toSlot(hhmm)! };
}

const describe = (ctx: BookingContext, appt: { title?: string | null; scheduled_at: string | Date }, staffName?: string | null) => {
    const { date, time } = salonDayAndTime(appt.scheduled_at, ctx.tz);
    return `${appt.title || "appointment"}${staffName ? ` with ${staffName}` : ""} on ${niceDate(date)} at ${time}`;
};

const toStaff = (why: string, text?: string): Turn => ({ kind: "handoff", why, ...(text ? { text } : {}) });

/** The single client record this number belongs to. */
async function ownClient(ctx: BookingContext): Promise<{ id: string } | { why: string }> {
    const { matches, otherCountry } = await senderClients(ctx);
    if (otherCountry) return { why: "the same number is saved under another country code" };
    if (matches.length === 0) return { why: "no client with this number" };
    if (matches.length > 1) return { why: "several clients share this number" };
    if (matches[0].is_blocked) return { why: "client is blocked" };
    return { id: matches[0].id };
}

/** The full appointment, only if it really is this client's, at this salon, and still booked and ahead. */
async function ownAppointment(ctx: BookingContext, clientId: string, appointmentId: string): Promise<any | null> {
    const appt: any = await appointmentsRepository.findById(appointmentId);
    if (!appt || appt.salon_id !== ctx.salonId || appt.client_id !== clientId) return null;
    if (appt.status !== "booked" || appt.deleted_at || new Date(appt.scheduled_at).getTime() <= Date.now()) return null;
    return appt;
}

// Too late under the salon's notice period: say why, and leave it to the team.
async function tooLate(ctx: BookingContext, appt: any, kind: ChangeKind): Promise<Turn | null> {
    const policy = await bookingsRepository.findBookingPolicy(ctx.salonId);
    try {
        assertWithinNotice(appt, policy.cancellation_notice_hours, kind);
        return null;
    } catch {
        const hours = Number(policy.cancellation_notice_hours) || 0;
        return toStaff("inside the notice period", `Changes need at least ${hours} hour${hours === 1 ? "" : "s"} notice, so I can't do this here. Our team will reply to you.`);
    }
}

/** Applies what the client just said and returns the next question, or the summary awaiting YES. */
export async function manageStep(ctx: BookingContext, previous: BookingDraft | null, kind: ChangeKind, said: Extraction, note = ""): Promise<Turn> {
    const client = await ownClient(ctx);
    if ("why" in client) return toStaff(client.why);
    const upcoming = await repo.upcomingAppointments(ctx.salonId, client.id);
    if (upcoming.length === 0) return toStaff("no upcoming booking for this number");

    // Which booking? The day the client names wins over the one picked earlier.
    const named = said.currentDate && isRealDate(said.currentDate)
        ? upcoming.filter((a) => salonDayAndTime(a.scheduled_at, ctx.tz).date === said.currentDate)
        : null;
    let target: Upcoming | undefined;
    if (named) target = named.length === 1 ? named[0] : undefined;
    else target = upcoming.find((a) => a.id === previous?.appointmentId) ?? (upcoming.length === 1 ? upcoming[0] : undefined);

    if (!target) {
        const verb = kind === "cancel" ? "cancel" : "move";
        return {
            kind: "say",
            draft: { step: "collect", kind, choices: upcoming.map((a) => a.id), date: previous?.date, time: previous?.time },
            text: `${note}Which booking would you like to ${verb}? Reply with the number.\n${upcoming.map((a, i) => `${i + 1}. ${describe(ctx, a, a.staff_name)}`).join("\n")}`,
        };
    }

    const appt = await ownAppointment(ctx, client.id, target.id);
    if (!appt) return toStaff("booking can no longer be changed");
    const late = await tooLate(ctx, appt, kind);
    if (late) return late;

    const currentAt = new Date(appt.scheduled_at).toISOString();
    const label = describe(ctx, appt, target.staff_name);
    if (kind === "cancel") {
        return {
            kind: "say",
            draft: { step: "confirm", kind, appointmentId: appt.id, currentAt },
            text: `${note}Cancel your ${label}?\nReply YES to cancel it, or NO to keep it.`,
        };
    }

    try {
        staffToMove(appt);
    } catch {
        return toStaff("booking can't be moved automatically");
    }
    // Moving keeps the same stylist; asking for someone else is the team's call.
    const askedFor = said.stylist?.trim().toLowerCase();
    if (askedFor && askedFor !== "any") {
        const current = String(target.staff_name ?? "").toLowerCase();
        if (askedFor !== current && askedFor !== current.split(/\s+/)[0]) return toStaff("wants a different stylist");
    }

    // A new day or time chosen for another booking doesn't carry over.
    const sameBooking = !previous?.appointmentId || previous.appointmentId === appt.id;
    const draft: BookingDraft = { step: "collect", kind, appointmentId: appt.id, currentAt, date: sameBooking ? previous?.date : undefined, time: sameBooking ? previous?.time : undefined };
    const ask = (text: string): Turn => ({ kind: "say", draft, text: note + text });
    if (said.date && isRealDate(said.date)) {
        if (said.date !== draft.date) draft.time = undefined;
        draft.date = said.date;
    }
    if (said.time && toSlot(said.time)) draft.time = toSlot(said.time)!;

    const now = salonDayAndTime(appt.scheduled_at, ctx.tz);
    // Only a new time was given ("make it 5pm"): same day.
    if (!draft.date && draft.time) draft.date = now.date;
    if (!draft.date) return ask(`What day and time would you like to move your ${label} to?`);
    if (draft.date < todayIn(ctx.tz)) {
        draft.date = undefined;
        return ask("That date has passed. Which day would you like?");
    }

    const slots = (await bookingsService.getRescheduleSlots(appt, draft.date)).filter((s) => !(draft.date === now.date && s === now.time));
    if (slots.length === 0) {
        const day = niceDate(draft.date);
        draft.date = undefined;
        draft.time = undefined;
        return ask(`There's no free time on ${day}. Which other day would suit you?`);
    }
    if (!draft.time || !slots.includes(draft.time)) {
        const wanted = draft.time;
        draft.time = undefined;
        return ask(`${wanted ? `${wanted} isn't free. ` : ""}On ${niceDate(draft.date)} I have: ${pickSlots(slots, wanted).join(", ")}. Which time works?`);
    }

    draft.step = "confirm";
    return ask(`Move your ${label} to ${niceDate(draft.date)} at ${draft.time}?\nReply YES to move it, or NO to keep it as it is.`);
}

/** The client said YES to cancelling or moving (the draft is already removed from storage, so this runs once). */
export async function confirmChange(ctx: BookingContext, draft: BookingDraft): Promise<Turn> {
    const kind = draft.kind as ChangeKind;
    const client = await ownClient(ctx);
    if ("why" in client) return toStaff(client.why);
    const appt = draft.appointmentId ? await ownAppointment(ctx, client.id, draft.appointmentId) : null;
    // If the booking changed after the client saw it, their YES no longer means what they read.
    if (!appt || new Date(appt.scheduled_at).toISOString() !== draft.currentAt) return toStaff("booking changed since it was shown");

    try {
        if (kind === "cancel") {
            await bookingsService.cancelWithNotice(appt, "Cancelled by the client in WhatsApp chat", "public-client");
            return { kind: "say", draft: null, done: "changed", text: `Your ${describe(ctx, appt)} is cancelled.` };
        }
        if (!draft.date || !draft.time) return toStaff("incomplete change");
        await bookingsService.rescheduleWithChecks(appt, salonInstant(draft.date, slotMinutes(draft.time), ctx.tz), "public-client");
        return { kind: "say", draft: null, done: "changed", text: `Done! Your ${appt.title || "appointment"} is now on ${niceDate(draft.date)} at ${draft.time}.` };
    } catch (err: any) {
        const code = String(err?.code ?? "");
        logger.warn("[receptionist] booking not changed", { salonId: ctx.salonId, kind, code, message: err?.message });
        const same: Extraction = { intent: "reschedule", service: null, date: null, time: null, stylist: null, name: null };
        if (kind === "reschedule" && TIME_GONE.has(code)) return manageStep(ctx, { ...draft, step: "collect", time: undefined }, kind, same, "Sorry, that time is no longer available. ");
        if (kind === "reschedule" && DATE_GONE.has(code)) {
            return { kind: "say", draft: { ...draft, step: "collect", date: undefined, time: undefined }, text: "Sorry, the salon isn't taking bookings for that day. Which other day would suit you?" };
        }
        return toStaff(code || "change failed");
    }
}
