// One follow-up about a booking the client started and didn't finish. The only message the assistant sends unasked, so
// every doubt means not sending. The text is fixed and written by code; no AI is involved.
import logger from "../../config/logger";
import { isLunoxEnabled } from "../ai-credentials/ai-credentials.service";
import { chatPhone } from "../marketing/whatsapp/inbox/inbox.repository";
import { salonsRepository } from "../salons/salons.repository";
import { loadBookingContext } from "./receptionist.booking";
import { followUpRepository, type FollowUpCandidate } from "./receptionist.followup.repository";
import { receptionistRepository as repo } from "./receptionist.repository";
import { isOpenAt, localDayAndMinute } from "./receptionist.rules";
import { LIMITS, hoursFor, sendToClient } from "./receptionist.service";

// Salon-local hours in which a client may be messaged unasked: 9:00 to 20:59.
const FROM_MINUTE = 9 * 60;
const UNTIL_MINUTE = 21 * 60;
const SWEEP_EVERY_MS = 10 * 60 * 1000;

export const followUpText = (salonName: string, serviceName: string | null) =>
    `Hi! This is ${salonName}'s automated assistant. You were booking ${serviceName ? `a ${serviceName}` : "an appointment"} with us but didn't finish. ` +
    `If you'd still like it, reply here and we'll find a time. Reply STOP if you don't want automatic replies.`;

/** Sends one candidate's follow-up if everything still allows it. */
export async function followUp(c: FollowUpCandidate, now = new Date()): Promise<boolean> {
    if (!(await isLunoxEnabled(c.salon_id))) return false;
    const salon = await salonsRepository.findById(c.salon_id);
    if (!salon) return false;
    const tz = salon.timezone || "Asia/Kolkata";
    const { minute } = localDayAndMinute(tz, now);
    if (minute < FROM_MINUTE || minute >= UNTIL_MINUTE) return false; // waits for daytime, while the window lasts
    if (c.reply_mode !== "always") {
        const { slots } = await hoursFor(c.salon_id);
        if (isOpenAt(slots, tz, now) !== false) return false; // same rule as replies: quiet while open or unknown
    }

    // Only offer to carry on if the assistant can still book here.
    const ctx = await loadBookingContext(c.salon_id, salon, c.contact_phone, c.contact_phone);
    if (!ctx) return false;
    const service = ctx.services.find((s) => s.id === c.draft.serviceId)?.name ?? null;

    if (!(await followUpRepository.claim(c))) return false;
    // The client may have written, or staff stepped in, since the list was read.
    const newest = [...(await repo.recentMessages(c.salon_id, c.contact_phone, 5))].reverse().find((m) => m.direction === "INBOUND");
    if (newest?.wamid !== c.last_inbound_wamid) return false;
    if ((await repo.getChat(c.salon_id, c.contact_phone)).paused) return false;

    const phone = chatPhone(c.contact_phone);
    const claim = await repo.claimReply({
        salonId: c.salon_id, phone, wamid: `followup:${c.last_inbound_wamid}`,
        perChatPerHour: LIMITS.perChatPerHour, perSalonPerDay: LIMITS.perSalonPerDay,
    });
    if (claim.status !== "claimed") return false;
    try {
        await sendToClient(c.salon_id, c.contact_phone, followUpText(salon.business_name, service));
    } catch (err: any) {
        // Not retried: one attempt is better than risking two messages.
        await repo.finishReply(claim.id, "failed");
        logger.warn("[receptionist] follow-up not sent", { salonId: c.salon_id, message: err?.message });
        return false;
    }
    await repo.markIntroduced(c.salon_id, phone);
    await repo.finishReply(claim.id, "followup");
    return true;
}

let running = false;
let timer: NodeJS.Timeout | null = null;

export async function runFollowUpSweep(now = new Date()): Promise<number> {
    if (running) return 0;
    running = true;
    let sent = 0;
    try {
        for (const candidate of await followUpRepository.candidates()) {
            try {
                if (await followUp(candidate, now)) sent++;
            } catch (err: any) {
                logger.error("[receptionist] follow-up failed", { salonId: candidate.salon_id, message: err?.message });
            }
        }
        await followUpRepository.deleteOldDrafts();
    } finally {
        running = false;
    }
    if (sent > 0) logger.info("[receptionist] follow-ups sent", { sent });
    return sent;
}

export function startReceptionistFollowUpScheduler() {
    if (timer) return;
    // Two servers on one database are safe: each draft can be claimed once.
    timer = setInterval(() => void runFollowUpSweep().catch((err) => logger.error("Receptionist follow-up sweep failed", { error: err?.message })), SWEEP_EVERY_MS);
}

export function stopReceptionistFollowUpScheduler() {
    if (timer) clearInterval(timer);
    timer = null;
}
