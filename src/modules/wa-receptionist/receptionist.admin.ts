// What staff see and change: the salon's switch, and pause / resume for one chat.
import { AppError } from "../../middleware/error.middleware";
import { isModuleLocked } from "../../middleware/moduleLock.middleware";
import { bookingsRepository } from "../bookings/bookings.repository";
import { lunoxAccessState } from "../ai-credentials/ai-credentials.service";
import { flowsService } from "../marketing/whatsapp/flows/flows.service";
import { chatPhone } from "../marketing/whatsapp/inbox/inbox.repository";
import { configRepository } from "../marketing/whatsapp/config/config.repository";
import { receptionistRepository as repo, type ReceptionistSettings } from "./receptionist.repository";
import { followUpRepository } from "./receptionist.followup.repository";

export type SettingsView = ReceptionistSettings & {
    migrated: boolean;
    lunox: "ready" | "not_configured" | "plan_locked";
    // Things that change how it behaves; shown as warnings.
    has_hours: boolean;
    has_booking_form: boolean;
    has_app_secret: boolean;
    // Booking in chat needs its own migration, and online booking switched on for the salon.
    booking_enabled: boolean;
    booking_migrated: boolean;
    has_online_booking: boolean;
    // The one follow-up about an unfinished booking; needs booking in chat, and its own migration.
    followup_enabled: boolean;
    followup_migrated: boolean;
    // What the salon wrote for the assistant to answer from; needs its own migration.
    faq: string;
    faq_migrated: boolean;
};

export const FAQ_MAX_CHARS = 3000;

export type ChatView =
    | { enabled: false }
    | { enabled: true; paused: boolean; reason: string | null; manual_resume_only: boolean };

function requirePhone(raw: string): string {
    const phone = String(raw ?? "").trim();
    if (!/^\+?[0-9]{8,15}$/.test(phone.replace(/[\s-]/g, ""))) throw new AppError(400, "A valid phone number is required.", "VALIDATION_ERROR");
    return chatPhone(phone);
}

async function requireTables(salonId: string): Promise<void> {
    if (!(await repo.settingsOverview(salonId)).migrated) {
        throw new AppError(409, "The AI receptionist isn't set up on this server yet.", "NOT_MIGRATED");
    }
}

export const receptionistAdmin = {
    async getSettings(salonId: string): Promise<SettingsView> {
        const [overview, lunox, hours, flow, config, bookingReady, published, onlineLocked, followUpReady, faqReady] = await Promise.all([
            repo.settingsOverview(salonId),
            lunoxAccessState(salonId),
            repo.weeklyHours(salonId).catch(() => []),
            flowsService.getBookingFlow(salonId).catch(() => ({ flow: null })),
            configRepository.findBySalonId(salonId).catch(() => null),
            repo.bookingDraftsReady().catch(() => false),
            bookingsRepository.findSalonById(salonId).catch(() => null),
            isModuleLocked(salonId, "online_booking"),
            followUpRepository.ready().catch(() => false),
            repo.faqReady().catch(() => false),
        ]);
        return {
            ...overview,
            booking_enabled: overview.booking_enabled === true,
            booking_migrated: bookingReady,
            followup_enabled: overview.followup_enabled === true,
            followup_migrated: followUpReady,
            faq: overview.faq ?? "",
            faq_migrated: faqReady,
            has_online_booking: !!published && !onlineLocked,
            lunox,
            has_hours: hours.length > 0,
            has_booking_form: !!flow.flow,
            has_app_secret: !!(config as any)?.app_secret,
        };
    },

    async saveSettings(salonId: string, userId: string, body: any): Promise<SettingsView> {
        if (typeof body?.enabled !== "boolean" || !["closed_only", "always"].includes(body?.reply_mode)) {
            throw new AppError(400, "enabled (true/false) and reply_mode ('closed_only' or 'always') are required.", "VALIDATION_ERROR");
        }
        // Left out = keep what is saved, so a screen without the box can't wipe it.
        if (body.faq !== undefined && typeof body.faq !== "string") {
            throw new AppError(400, "faq must be text.", "VALIDATION_ERROR");
        }
        const faq: string | undefined = body.faq?.replace(/\r\n/g, "\n").trim();
        if (faq !== undefined && faq.length > FAQ_MAX_CHARS) {
            throw new AppError(400, `The Salon FAQ can be at most ${FAQ_MAX_CHARS} characters.`, "VALIDATION_ERROR");
        }
        await requireTables(salonId);
        // Switching it off must always work; switching it on needs LUNOX.
        if (body.enabled && (await lunoxAccessState(salonId)) !== "ready") {
            throw new AppError(409, "LUNOX must be set up for this salon before the AI receptionist can be turned on.", "LUNOX_NOT_CONFIGURED");
        }
        // Left out = keep what is saved, so a partial save can't switch booking or follow-up off.
        const current = await repo.settingsOverview(salonId);
        const bookingEnabled = body.booking_enabled === undefined ? current.booking_enabled === true : body.booking_enabled === true;
        if (bookingEnabled && !(await repo.bookingDraftsReady())) {
            throw new AppError(409, "Booking in chat isn't set up on this server yet.", "NOT_MIGRATED");
        }
        // A follow-up is about a booking made in chat, so it can't be on without it.
        const followUpEnabled = bookingEnabled && (body.followup_enabled === undefined ? current.followup_enabled === true : body.followup_enabled === true);
        const followUpReady = await followUpRepository.ready();
        if (followUpEnabled && !followUpReady) {
            throw new AppError(409, "Follow-up messages aren't set up on this server yet.", "NOT_MIGRATED");
        }
        const faqReady = faq !== undefined && (await repo.faqReady());
        if (faq && !faqReady) throw new AppError(409, "The Salon FAQ isn't set up on this server yet.", "NOT_MIGRATED");
        await repo.saveSettings(salonId, { enabled: body.enabled, reply_mode: body.reply_mode, booking_enabled: bookingEnabled }, userId);
        if (followUpReady) await followUpRepository.setEnabled(salonId, followUpEnabled);
        if (faqReady) await repo.saveFaq(salonId, faq as string);
        return this.getSettings(salonId);
    },

    async getChat(salonId: string, rawPhone: string): Promise<ChatView> {
        const phone = requirePhone(rawPhone);
        const settings = await repo.getSettings(salonId);
        if (!settings?.enabled) return { enabled: false };
        const chat = await repo.getChat(salonId, phone);
        // A pause that has had 24 quiet hours ends with the client's next message, so it already counts as active.
        const paused = chat.paused && (chat.manual_resume_only || !chat.quiet_expired);
        return { enabled: true, paused, reason: paused ? chat.pause_reason ?? null : null, manual_resume_only: paused && chat.manual_resume_only };
    },

    // Paused with the button: stays paused until someone presses Resume.
    async pause(salonId: string, rawPhone: string): Promise<ChatView> {
        const phone = requirePhone(rawPhone);
        await requireTables(salonId);
        await repo.pauseChat(salonId, phone, "staff", true);
        return this.getChat(salonId, phone);
    },

    async resume(salonId: string, rawPhone: string): Promise<ChatView> {
        const phone = requirePhone(rawPhone);
        await requireTables(salonId);
        await repo.resumeChat(salonId, phone);
        return this.getChat(salonId, phone);
    },
};
