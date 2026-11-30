import { receptionistAdmin } from "./receptionist.admin";
import { receptionistRepository } from "./receptionist.repository";
import { lunoxAccessState } from "../ai-credentials/ai-credentials.service";
import { followUpRepository } from "./receptionist.followup.repository";

jest.mock("./receptionist.repository", () => ({
    receptionistRepository: Object.fromEntries(
        ["getSettings", "settingsOverview", "saveSettings", "getChat", "pauseChat", "resumeChat", "weeklyHours", "bookingDraftsReady", "faqReady", "saveFaq"].map((name) => [name, jest.fn()])
    ),
}));
jest.mock("./receptionist.followup.repository", () => ({ followUpRepository: { ready: jest.fn(), setEnabled: jest.fn() } }));
jest.mock("../../middleware/moduleLock.middleware", () => ({ isModuleLocked: jest.fn().mockResolvedValue(false) }));
jest.mock("../bookings/bookings.repository", () => ({ bookingsRepository: { findSalonById: jest.fn().mockResolvedValue({ id: "s1" }) } }));
jest.mock("../ai-credentials/ai-credentials.service", () => ({ lunoxAccessState: jest.fn() }));
jest.mock("../marketing/whatsapp/flows/flows.service", () => ({ flowsService: { getBookingFlow: jest.fn().mockResolvedValue({ flow: null }) } }));
jest.mock("../marketing/whatsapp/inbox/inbox.repository", () => ({ chatPhone: (p: string) => `+${p.replace(/\D/g, "")}` }));
jest.mock("../marketing/whatsapp/config/config.repository", () => ({ configRepository: { findBySalonId: jest.fn().mockResolvedValue({ app_secret: "x" }) } }));

const repo = receptionistRepository as unknown as Record<string, jest.Mock>;
const lunox = lunoxAccessState as jest.Mock;
const chatState = { paused: true, pause_reason: "staff", manual_resume_only: false, quiet_expired: false, introduced: true };

beforeEach(() => {
    jest.clearAllMocks();
    repo.settingsOverview.mockResolvedValue({ migrated: true, enabled: false, reply_mode: "closed_only" });
    repo.getSettings.mockResolvedValue({ enabled: true, reply_mode: "always" });
    repo.getChat.mockResolvedValue(chatState);
    repo.weeklyHours.mockResolvedValue([]);
    repo.bookingDraftsReady.mockResolvedValue(true);
    repo.faqReady.mockResolvedValue(true);
    (followUpRepository.ready as jest.Mock).mockResolvedValue(true);
    lunox.mockResolvedValue("ready");
});

describe("receptionist settings", () => {
    it("never returns the App Secret itself", async () => {
        const view = await receptionistAdmin.getSettings("s1");
        expect(view.has_app_secret).toBe(true);
        expect(JSON.stringify(view)).not.toContain('"app_secret"');
    });

    it("needs LUNOX to turn on, but can always be turned off", async () => {
        lunox.mockResolvedValue("not_configured");
        await expect(receptionistAdmin.saveSettings("s1", "u1", { enabled: true, reply_mode: "always" })).rejects.toMatchObject({ code: "LUNOX_NOT_CONFIGURED" });
        expect(repo.saveSettings).not.toHaveBeenCalled();
        await receptionistAdmin.saveSettings("s1", "u1", { enabled: false, reply_mode: "always" });
        expect(repo.saveSettings).toHaveBeenCalledWith("s1", { enabled: false, reply_mode: "always", booking_enabled: false }, "u1");
    });

    it("turns booking on only when asked for, and only when its tables exist", async () => {
        repo.bookingDraftsReady.mockResolvedValue(false);
        await expect(receptionistAdmin.saveSettings("s1", "u1", { enabled: true, reply_mode: "always", booking_enabled: true })).rejects.toMatchObject({ code: "NOT_MIGRATED" });
        repo.bookingDraftsReady.mockResolvedValue(true);
        await receptionistAdmin.saveSettings("s1", "u1", { enabled: true, reply_mode: "always", booking_enabled: true });
        expect(repo.saveSettings).toHaveBeenLastCalledWith("s1", { enabled: true, reply_mode: "always", booking_enabled: true }, "u1");
    });

    it("rejects bad input and a missing migration", async () => {
        await expect(receptionistAdmin.saveSettings("s1", "u1", { enabled: "yes", reply_mode: "always" })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        await expect(receptionistAdmin.saveSettings("s1", "u1", { enabled: true, reply_mode: "sometimes" })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        repo.settingsOverview.mockResolvedValue({ migrated: false, enabled: false, reply_mode: "closed_only" });
        await expect(receptionistAdmin.saveSettings("s1", "u1", { enabled: false, reply_mode: "always" })).rejects.toMatchObject({ code: "NOT_MIGRATED" });
    });
});

describe("the Salon FAQ", () => {
    const base = { enabled: true, reply_mode: "always" };

    it("is saved trimmed, can be cleared, and is kept when left out", async () => {
        await receptionistAdmin.saveSettings("s1", "u1", { ...base, faq: "  Parking: yes.\r\nCards: yes.  " });
        expect(repo.saveFaq).toHaveBeenLastCalledWith("s1", "Parking: yes.\nCards: yes.");
        await receptionistAdmin.saveSettings("s1", "u1", { ...base, faq: "" });
        expect(repo.saveFaq).toHaveBeenLastCalledWith("s1", "");
        repo.saveFaq.mockClear();
        await receptionistAdmin.saveSettings("s1", "u1", base);
        expect(repo.saveFaq).not.toHaveBeenCalled();
    });

    it("rejects text that is too long or not text, and saves nothing", async () => {
        for (const faq of ["a".repeat(3001), 5, null]) {
            await expect(receptionistAdmin.saveSettings("s1", "u1", { ...base, faq })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        }
        expect(repo.saveSettings).not.toHaveBeenCalled();
    });

    it("needs its migration to hold text, but doesn't block other settings", async () => {
        repo.faqReady.mockResolvedValue(false);
        await expect(receptionistAdmin.saveSettings("s1", "u1", { ...base, faq: "Parking: yes." })).rejects.toMatchObject({ code: "NOT_MIGRATED" });
        expect(repo.saveSettings).not.toHaveBeenCalled();
        await receptionistAdmin.saveSettings("s1", "u1", { ...base, faq: "" });
        expect(repo.saveSettings).toHaveBeenCalled();
        expect(repo.saveFaq).not.toHaveBeenCalled();
    });
});

describe("the follow-up switch", () => {
    const setEnabled = followUpRepository.setEnabled as jest.Mock;
    const base = { enabled: true, reply_mode: "always" };

    it("is on only with booking in chat", async () => {
        await receptionistAdmin.saveSettings("s1", "u1", { ...base, booking_enabled: false, followup_enabled: true });
        expect(setEnabled).toHaveBeenLastCalledWith("s1", false);
        await receptionistAdmin.saveSettings("s1", "u1", { ...base, booking_enabled: true, followup_enabled: true });
        expect(setEnabled).toHaveBeenLastCalledWith("s1", true);
        await receptionistAdmin.saveSettings("s1", "u1", { ...base, booking_enabled: true });
        expect(setEnabled).toHaveBeenLastCalledWith("s1", false);
    });

    it("can't be turned on before its migration", async () => {
        (followUpRepository.ready as jest.Mock).mockResolvedValue(false);
        await expect(receptionistAdmin.saveSettings("s1", "u1", { ...base, booking_enabled: true, followup_enabled: true })).rejects.toMatchObject({ code: "NOT_MIGRATED" });
        expect(repo.saveSettings).not.toHaveBeenCalled();
    });
});

describe("one chat", () => {
    it("shows nothing when the salon has it off", async () => {
        repo.getSettings.mockResolvedValue(null);
        await expect(receptionistAdmin.getChat("s1", "+919999999999")).resolves.toEqual({ enabled: false });
    });

    it("counts a pause with 24 quiet hours as over, unless it needs a person", async () => {
        await expect(receptionistAdmin.getChat("s1", "+919999999999")).resolves.toMatchObject({ paused: true, reason: "staff" });
        repo.getChat.mockResolvedValue({ ...chatState, quiet_expired: true });
        await expect(receptionistAdmin.getChat("s1", "+919999999999")).resolves.toMatchObject({ paused: false, reason: null });
        repo.getChat.mockResolvedValue({ ...chatState, quiet_expired: true, manual_resume_only: true });
        await expect(receptionistAdmin.getChat("s1", "+919999999999")).resolves.toMatchObject({ paused: true, manual_resume_only: true });
    });

    it("pauses until resumed by hand, and resumes", async () => {
        await receptionistAdmin.pause("s1", "+919999999999");
        expect(repo.pauseChat).toHaveBeenCalledWith("s1", "+919999999999", "staff", true);
        await receptionistAdmin.resume("s1", "+919999999999");
        expect(repo.resumeChat).toHaveBeenCalledWith("s1", "+919999999999");
    });

    it("rejects something that isn't a phone number", async () => {
        await expect(receptionistAdmin.resume("s1", "abc")).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        expect(repo.resumeChat).not.toHaveBeenCalled();
    });
});
