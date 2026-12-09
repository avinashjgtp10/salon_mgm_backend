import { confirmChange, manageStep, salonDayAndTime } from "./receptionist.manage";
import type { BookingContext, Extraction } from "./receptionist.booking";
import { receptionistRepository } from "./receptionist.repository";
import { appointmentsRepository } from "../appointments/appointments.repository";
import { assertWithinNotice, bookingsService, staffToMove } from "../bookings/bookings.service";
import { AppError } from "../../middleware/error.middleware";

jest.mock("./receptionist.repository", () => ({ receptionistRepository: { clientsByPhoneKey: jest.fn(), upcomingAppointments: jest.fn() } }));
jest.mock("../appointments/appointments.repository", () => ({ appointmentsRepository: { findById: jest.fn() } }));
jest.mock("../bookings/bookings.service", () => ({
    assertWithinNotice: jest.fn(), staffToMove: jest.fn(),
    bookingsService: { getRescheduleSlots: jest.fn(), rescheduleWithChecks: jest.fn(), cancelWithNotice: jest.fn(), createBooking: jest.fn(), getAvailability: jest.fn() },
}));
jest.mock("../bookings/bookings.repository", () => ({ bookingsRepository: { findBookingPolicy: jest.fn().mockResolvedValue({ cancellation_notice_hours: 4 }) } }));
jest.mock("../../middleware/moduleLock.middleware", () => ({ isModuleLocked: jest.fn() }));
jest.mock("../../config/logger", () => ({ __esModule: true, default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

const repo = receptionistRepository as unknown as Record<string, jest.Mock>;
const findById = appointmentsRepository.findById as jest.Mock;
const service = bookingsService as unknown as Record<string, jest.Mock>;

const ctx: BookingContext = { salonId: "s1", salon: { business_name: "Glow", country: "India" }, from: "919876543210", phone: "+919876543210", tz: "Asia/Kolkata", services: [], staff: [] };
const AT = "2099-03-02T09:00:00.000Z"; // 2:30 PM in India
const mine = { id: "a1", salon_id: "s1", client_id: "c1", status: "booked", title: "Haircut", scheduled_at: AT };
const row = { id: "a1", title: "Haircut", scheduled_at: new Date(AT), staff_name: "Priya Shah" };
const second = { id: "a2", title: "Facial", scheduled_at: new Date("2099-03-09T09:00:00.000Z"), staff_name: null };
const said = (over: Partial<Extraction> = {}): Extraction => ({ intent: "cancel", service: null, date: null, time: null, stylist: null, name: null, ...over });
const cancelDraft = { step: "confirm" as const, kind: "cancel" as const, appointmentId: "a1", currentAt: AT };
const moveDraft = { step: "confirm" as const, kind: "reschedule" as const, appointmentId: "a1", currentAt: AT, date: "2099-03-03", time: "5:00 PM" };

beforeEach(() => {
    jest.clearAllMocks();
    (assertWithinNotice as jest.Mock).mockImplementation(() => undefined);
    (staffToMove as jest.Mock).mockReturnValue(["st1"]);
    repo.clientsByPhoneKey.mockResolvedValue([{ id: "c1", is_blocked: false }]);
    repo.upcomingAppointments.mockResolvedValue([row]);
    findById.mockResolvedValue(mine);
    service.getRescheduleSlots.mockResolvedValue(["2:30 PM", "5:00 PM"]);
    service.cancelWithNotice.mockResolvedValue({});
    service.rescheduleWithChecks.mockResolvedValue({});
});

it("writes an instant in the salon's own day and time", () => {
    expect(salonDayAndTime(AT, "Asia/Kolkata")).toEqual({ date: "2099-03-02", time: "2:30 PM" });
});

describe("only the client's own booking", () => {
    it.each([
        ["an unknown number", () => repo.clientsByPhoneKey.mockResolvedValue([])],
        ["a number shared by two clients", () => repo.clientsByPhoneKey.mockResolvedValue([{ id: "c1" }, { id: "c2" }])],
        ["a blocked client", () => repo.clientsByPhoneKey.mockResolvedValue([{ id: "c1", is_blocked: true }])],
        ["no upcoming booking", () => repo.upcomingAppointments.mockResolvedValue([])],
        ["a booking that is someone else's", () => findById.mockResolvedValue({ ...mine, client_id: "other" })],
        ["a booking at another salon", () => findById.mockResolvedValue({ ...mine, salon_id: "other" })],
        ["a booking no longer open", () => findById.mockResolvedValue({ ...mine, status: "paid" })],
    ])("goes to staff for %s", async (_n, arrange) => {
        arrange();
        await expect(manageStep(ctx, null, "cancel", said())).resolves.toMatchObject({ kind: "handoff" });
        await expect(confirmChange(ctx, cancelDraft)).resolves.toMatchObject({ kind: expect.any(String) });
        if (_n !== "no upcoming booking") expect(service.cancelWithNotice).not.toHaveBeenCalled();
    });
});

describe("cancelling", () => {
    it("shows the booking and waits for YES", async () => {
        const turn = await manageStep(ctx, null, "cancel", said());
        expect(turn).toMatchObject({ kind: "say", draft: { step: "confirm", kind: "cancel", appointmentId: "a1", currentAt: AT } });
        expect((turn as { text: string }).text).toMatch(/^Cancel your Haircut with Priya Shah on Monday,? 2 March at 2:30 PM\?\nReply YES/);
        expect(service.cancelWithNotice).not.toHaveBeenCalled();
    });

    it("asks which one when there are several, and uses the day the client names", async () => {
        repo.upcomingAppointments.mockResolvedValue([row, second]);
        await expect(manageStep(ctx, null, "cancel", said())).resolves.toMatchObject({ draft: { step: "collect", choices: ["a1", "a2"] }, text: expect.stringContaining("2. Facial") });
        await expect(manageStep(ctx, null, "cancel", said({ currentDate: "2099-03-02" }))).resolves.toMatchObject({ draft: { step: "confirm", appointmentId: "a1" } });
    });

    it("explains the notice period and leaves it to staff", async () => {
        (assertWithinNotice as jest.Mock).mockImplementation(() => { throw new AppError(409, "late", "CANCELLATION_TOO_LATE"); });
        await expect(manageStep(ctx, null, "cancel", said())).resolves.toMatchObject({ kind: "handoff", text: expect.stringContaining("at least 4 hours notice") });
    });

    it("cancels after YES", async () => {
        await expect(confirmChange(ctx, cancelDraft)).resolves.toMatchObject({ done: "changed", text: expect.stringContaining("is cancelled") });
        expect(service.cancelWithNotice).toHaveBeenCalledWith(mine, "Cancelled by the client in WhatsApp chat", "public-client");
    });

    it("does not act if the booking moved after the client saw it", async () => {
        findById.mockResolvedValue({ ...mine, scheduled_at: "2099-03-05T09:00:00.000Z" });
        await expect(confirmChange(ctx, cancelDraft)).resolves.toMatchObject({ kind: "handoff" });
        expect(service.cancelWithNotice).not.toHaveBeenCalled();
    });
});

describe("rescheduling", () => {
    const re = (over: Partial<Extraction> = {}) => said({ intent: "reschedule", ...over });

    it("asks for the day, offers only other free times, then waits for YES", async () => {
        await expect(manageStep(ctx, null, "reschedule", re())).resolves.toMatchObject({ text: expect.stringContaining("What day and time") });
        await expect(manageStep(ctx, null, "reschedule", re({ date: "2099-03-02" }))).resolves.toMatchObject({ text: expect.stringContaining("I have: 5:00 PM.") });
        await expect(manageStep(ctx, null, "reschedule", re({ date: "2099-03-03", time: "17:00" }))).resolves.toMatchObject({ draft: { step: "confirm", date: "2099-03-03", time: "5:00 PM" } });
        expect(service.rescheduleWithChecks).not.toHaveBeenCalled();
    });

    it("keeps the same day when only a time is given", async () => {
        await expect(manageStep(ctx, null, "reschedule", re({ time: "17:00" }))).resolves.toMatchObject({ draft: { step: "confirm", date: "2099-03-02", time: "5:00 PM" } });
    });

    it("leaves a change of stylist to staff", async () => {
        await expect(manageStep(ctx, null, "reschedule", re({ stylist: "Anu Rao" }))).resolves.toMatchObject({ kind: "handoff" });
        await expect(manageStep(ctx, null, "reschedule", re({ stylist: "Priya" }))).resolves.toMatchObject({ kind: "say" });
    });

    it("leaves a booking that can't be moved safely to staff", async () => {
        (staffToMove as jest.Mock).mockImplementation(() => { throw new AppError(409, "no", "NOT_RESCHEDULABLE"); });
        await expect(manageStep(ctx, null, "reschedule", re())).resolves.toMatchObject({ kind: "handoff" });
    });

    it("moves it after YES, at the salon's time", async () => {
        await expect(confirmChange(ctx, moveDraft)).resolves.toMatchObject({ done: "changed" });
        expect(service.rescheduleWithChecks).toHaveBeenCalledWith(mine, "2099-03-03T11:30:00.000Z", "public-client");
    });

    it("offers new times if the slot was just taken", async () => {
        service.rescheduleWithChecks.mockRejectedValue(new AppError(409, "taken", "SLOT_TAKEN"));
        const turn = await confirmChange(ctx, moveDraft);
        expect(turn).toMatchObject({ draft: { step: "collect" }, text: expect.stringContaining("no longer available") });
        expect(turn).not.toHaveProperty("done");
    });
});
