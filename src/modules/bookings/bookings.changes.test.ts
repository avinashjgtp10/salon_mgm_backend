// The real booking service: new bookings are saved inside the per-day lock, and moving one is checked like a new one.
import { assertWithinNotice, bookingsService, staffToMove } from "./bookings.service";
import { bookingsRepository } from "./bookings.repository";
import { appointmentsService } from "../appointments/appointments.service";
import { appointmentsRepository } from "../appointments/appointments.repository";
import { blockedTimesRepository } from "../blocked_times/blocked_times.repository";
import { clientsRepository } from "../clients/clients.repository";

jest.mock("./bookings.repository", () => ({
    bookingsRepository: Object.fromEntries(
        ["findSalonById", "findBookingPolicy", "findServiceById", "findActiveStaff", "withBookingLock", "findStaffScheduleForDate", "findMarketplaceDayHours",
            "findAppointmentsForDate", "hasAppointmentOverlap", "createAppointment"].map((n) => [n, jest.fn()])
    ),
}));
// A slot being paid for on Tabby also blocks a booking; no slot is ever held in these tests.
jest.mock("./booking-holds.repository", () => ({
    bookingHoldsRepository: { hasOverlap: jest.fn().mockResolvedValue(false), listLiveForDate: jest.fn().mockResolvedValue([]) },
}));
jest.mock("../tabby/tabby.repository", () => ({ tabbyRepository: { findCapturedOnlineForBill: jest.fn().mockResolvedValue(null) } }));
jest.mock("../appointments/appointments.service", () => ({ appointmentsService: { update: jest.fn(), cancel: jest.fn() } }));
jest.mock("../appointments/appointments.repository", () => ({ appointmentsRepository: { findById: jest.fn() } }));
jest.mock("../blocked_times/blocked_times.repository", () => ({ blockedTimesRepository: { hasOverlap: jest.fn(), list: jest.fn().mockResolvedValue([]) } }));
jest.mock("../clients/clients.repository", () => ({ clientsRepository: { findActiveByPhone: jest.fn(), create: jest.fn() } }));
jest.mock("../clients/clients.service", () => ({ generateUniqueReferralCode: jest.fn() }));
jest.mock("../notifications/notifications.service", () => ({ notificationsService: { create: jest.fn().mockResolvedValue(null) } }));
jest.mock("../whatsapp-automation/whatsapp-automation.service", () => ({ whatsappAutomationService: { trigger: jest.fn().mockResolvedValue(null) } }));
jest.mock("../whatsapp-automation/wa-scheduled-messages.service", () => ({ waScheduledMessagesService: { scheduleAppointmentReminder: jest.fn().mockResolvedValue(null) } }));
jest.mock("../attendance/attendance.presence", () => ({ loadStaffPresence: jest.fn().mockResolvedValue(null) }));
jest.mock("../../middleware/moduleLock.middleware", () => ({ isModuleLocked: jest.fn().mockResolvedValue(false) }));
jest.mock("../../config/salonTimezone", () => ({ getSalonTimezone: jest.fn().mockResolvedValue("Asia/Kolkata") }));
jest.mock("../../config/currency", () => ({ formatMoney: () => "", getSalonDateLocale: jest.fn().mockResolvedValue("en-IN") }));
jest.mock("../../config/i18n", () => ({ salonTranslator: jest.fn().mockResolvedValue((k: string) => k) }));
jest.mock("../../config/logger", () => ({ __esModule: true, default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

const repo = bookingsRepository as unknown as Record<string, jest.Mock>;
const update = appointmentsService.update as jest.Mock;
const blocked = blockedTimesRepository.hasOverlap as jest.Mock;

const DATE = "2099-03-02";
const at = (hhmm: string) => `${DATE}T${hhmm}:00+05:30`;
const appointment = (over: Record<string, unknown> = {}) => ({
    id: "a1", salon_id: "s1", status: "booked", staff_id: "st1", scheduled_at: at("11:00"), duration_minutes: 45,
    services: [{ service_id: "svc1", staff_id: "st1" }], package_items: [], source: "online_booking", ...over,
});

let lockOpen = false;
beforeEach(() => {
    jest.clearAllMocks();
    repo.findSalonById.mockResolvedValue({ id: "s1" });
    repo.findBookingPolicy.mockResolvedValue({ cancellation_notice_hours: 0, min_notice_hours: 0, max_advance_days: 0 });
    repo.findStaffScheduleForDate.mockResolvedValue([]);
    repo.findMarketplaceDayHours.mockResolvedValue({ is_open: true, open_time: "10:00:00", close_time: "20:00:00", slot_interval_minutes: 30 });
    repo.findAppointmentsForDate.mockResolvedValue([]);
    repo.hasAppointmentOverlap.mockResolvedValue(false);
    repo.withBookingLock.mockImplementation(async (_s: string, _d: string, work: (c: unknown) => Promise<unknown>) => {
        lockOpen = true;
        try { return await work("tx"); } finally { lockOpen = false; }
    });
    blocked.mockResolvedValue(false);
    update.mockResolvedValue({ id: "a1" });
});

describe("a new booking", () => {
    beforeEach(() => {
        repo.findServiceById.mockResolvedValue({ name: "Haircut", duration: 45, price: 500 });
        repo.findActiveStaff.mockResolvedValue([{ id: "st1" }]);
        (clientsRepository.findActiveByPhone as jest.Mock).mockResolvedValue({ id: "c1" });
        (appointmentsRepository.findById as jest.Mock).mockResolvedValue(null);
    });

    const request = { salon_id: "s1", service_ids: ["svc1"], scheduled_at: at("14:30"), client_name: "Meera", client_email: "", client_phone: "9876543210" };

    it("is saved before the lock is released, on the locking connection", async () => {
        let savedUnderLock = false;
        repo.createAppointment.mockImplementation(async () => { savedUnderLock = lockOpen; return { id: "new" }; });
        await expect(bookingsService.createBooking(request)).resolves.toMatchObject({ id: "new" });
        expect(savedUnderLock).toBe(true);
        expect(repo.createAppointment).toHaveBeenCalledWith(expect.objectContaining({ clientId: "c1", staffId: "st1" }), "tx");
    });

    it("saves nothing when the time is taken", async () => {
        repo.hasAppointmentOverlap.mockResolvedValue(true);
        await expect(bookingsService.createBooking(request)).rejects.toMatchObject({ code: "SLOT_TAKEN" });
        expect(repo.createAppointment).not.toHaveBeenCalled();
    });
});

describe("what can be moved", () => {
    it("a plain booking", () => expect(staffToMove(appointment())).toEqual(["st1"]));
    it("an online booking with two stylists needs both", () => {
        expect(staffToMove(appointment({ services: [{ staff_id: "st1" }, { staff_id: "st2" }] }))).toEqual(["st1", "st2"]);
    });
    it.each([
        ["a paid bill", { status: "paid" }],
        ["a cancelled one", { status: "cancelled" }],
        ["a package visit", { services: [{ staff_id: "st1", is_package_service: true }] }],
        ["rows with their own times", { services: [{ staff_id: "st1", time: "11:00" }] }],
        ["several services made on the salon calendar", { source: "calendar", services: [{ staff_id: "st1" }, { staff_id: "st1" }] }],
        ["no stylist", { staff_id: null, services: [] }],
    ])("not %s", (_n, over) => expect(() => staffToMove(appointment(over))).toThrow(expect.objectContaining({ code: "NOT_RESCHEDULABLE" })));

    it("applies the notice period", () => {
        const soon = appointment({ scheduled_at: new Date(Date.now() + 3600_000).toISOString() });
        expect(() => assertWithinNotice(soon, 2, "reschedule")).toThrow(expect.objectContaining({ code: "RESCHEDULE_TOO_LATE" }));
        expect(() => assertWithinNotice(soon, 0, "cancel")).not.toThrow();
        expect(() => assertWithinNotice(appointment(), 24, "cancel")).not.toThrow();
    });
});

describe("moving a booking", () => {
    const move = (to: string, over: Record<string, unknown> = {}) => bookingsService.rescheduleWithChecks(appointment(over), to, "public-client");

    it("checks the new time under the lock, ignoring the booking's own slot, then saves", async () => {
        let savedUnderLock = false;
        update.mockImplementation(async () => { savedUnderLock = lockOpen; return { id: "a1" }; });
        await move(at("14:30"));
        expect(repo.hasAppointmentOverlap).toHaveBeenCalledWith(expect.objectContaining({ staffId: "st1", dateStr: DATE, startMinute: 870, endMinute: 915, excludeId: "a1" }), "tx");
        expect(savedUnderLock).toBe(true);
        expect(update).toHaveBeenCalledWith({ appointmentId: "a1", requesterUserId: "public-client", patch: { scheduled_at: new Date(at("14:30")).toISOString() } });
    });

    it.each([
        ["another booking is there", () => repo.hasAppointmentOverlap.mockResolvedValue(true), at("14:30"), "SLOT_TAKEN"],
        ["the time is blocked", () => blocked.mockResolvedValue(true), at("14:30"), "BLOCKED_TIME"],
        ["the salon is closed by then", () => undefined, at("19:45"), "OUTSIDE_WORKING_HOURS"],
        ["the date has passed", () => undefined, "2020-01-06T14:30:00+05:30", "DATE_NOT_BOOKABLE"],
        ["the date is nonsense", () => undefined, "next week", "VALIDATION_ERROR"],
    ])("refuses when %s", async (_n, arrange, to, code) => {
        arrange();
        await expect(move(to)).rejects.toMatchObject({ code });
        expect(update).not.toHaveBeenCalled();
    });

    it("offers the booking's own time range again when moving it slightly", async () => {
        repo.findAppointmentsForDate.mockResolvedValue([{ id: "a1", staff_id: "st1", start_minute: 660, duration_minutes: 45 }, { id: "a2", staff_id: "st1", start_minute: 780, duration_minutes: 60 }]);
        const slots = await bookingsService.getRescheduleSlots(appointment(), DATE);
        expect(slots).toContain("11:30 AM");
        expect(slots).not.toContain("1:00 PM");
    });
});
