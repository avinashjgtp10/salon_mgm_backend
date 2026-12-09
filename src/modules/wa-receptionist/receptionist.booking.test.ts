import { asksWhoStylists, confirmBooking, isNo, isYes, matchClient, nextStep, parseExtraction, pickSlots, salonInstant, toSlot, type BookingContext, type Extraction } from "./receptionist.booking";
import { receptionistRepository } from "./receptionist.repository";
import { bookingsService } from "../bookings/bookings.service";
import { AppError } from "../../middleware/error.middleware";

jest.mock("./receptionist.repository", () => ({ receptionistRepository: { clientsByPhoneKey: jest.fn() } }));
jest.mock("../bookings/bookings.service", () => ({ bookingsService: { getAvailability: jest.fn(), createBooking: jest.fn() } }));
jest.mock("../bookings/bookings.repository", () => ({ bookingsRepository: {} }));
jest.mock("../../middleware/moduleLock.middleware", () => ({ isModuleLocked: jest.fn() }));
jest.mock("../../config/currency", () => ({ formatMoney: (n: number) => `₹${n}` }));
jest.mock("../../config/logger", () => ({ __esModule: true, default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

const clients = receptionistRepository.clientsByPhoneKey as jest.Mock;
const availability = bookingsService.getAvailability as jest.Mock;
const create = bookingsService.createBooking as jest.Mock;

const ctx: BookingContext = {
    salonId: "s1", salon: { business_name: "Glow", country: "India", currency: "INR" }, from: "919876543210", phone: "+919876543210", tz: "Asia/Kolkata",
    services: [{ id: "svc1", name: "Haircut", price: 500, price_type: "fixed", duration: 45 }],
    staff: [{ id: "st1", name: "Priya Shah" }, { id: "st2", name: "Anu Rao" }],
};
const said = (over: Partial<Extraction> = {}): Extraction => ({ intent: "book", service: null, date: null, time: null, stylist: null, name: null, ...over });
const DATE = "2099-03-02";
const ready = { step: "confirm" as const, serviceId: "svc1", date: DATE, time: "2:30 PM", staffId: "st1", clientName: "Meera" };

beforeEach(() => {
    jest.clearAllMocks();
    clients.mockResolvedValue([]);
    availability.mockResolvedValue({ slots: ["11:00 AM", "2:30 PM", "5:00 PM"] });
    create.mockResolvedValue({ id: "a1" });
});

describe("yes and no", () => {
    it.each(["YES", "yes please", "Confirm", "yes, book it", "हाँ", "Yes 👍"])("books on: %s", (m) => expect(isYes(m)).toBe(true));
    it.each(["ok", "sure", "yes but at 5", "yesterday", "no", "👍", "can you confirm the price?"])("does not book on: %s", (m) => expect(isYes(m)).toBe(false));
    it("reads a plain no", () => {
        expect(isNo("No thanks")).toBe(true);
        expect(isNo("cancel")).toBe(false); // "cancel" asks to cancel a booking
        expect(isNo("no, make it 5pm")).toBe(false);
    });
});

describe("times", () => {
    it("writes times the way the availability list does", () => {
        expect(toSlot("14:30")).toBe("2:30 PM");
        expect(toSlot("00:05")).toBe("12:05 AM");
        expect(toSlot("25:00")).toBeNull();
    });

    it("turns salon time into the right instant, including where clocks change", () => {
        expect(salonInstant("2026-11-30", 14 * 60 + 30, "Asia/Kolkata")).toBe("2026-11-30T09:00:00.000Z");
        expect(salonInstant("2026-11-30", 14 * 60 + 30, "Asia/Dubai")).toBe("2026-11-30T10:30:00.000Z");
        expect(salonInstant("2026-07-01", 9 * 60, "Europe/London")).toBe("2026-07-01T08:00:00.000Z");
        expect(salonInstant("2026-01-01", 9 * 60, "Europe/London")).toBe("2026-01-01T09:00:00.000Z");
    });

    it("offers the closest times to the one asked for", () => {
        const day = ["9:00 AM", "10:00 AM", "11:00 AM", "12:00 PM", "1:00 PM", "2:00 PM", "3:00 PM", "4:00 PM", "5:00 PM"];
        expect(pickSlots(day, "5:00 PM")).toEqual(["12:00 PM", "1:00 PM", "2:00 PM", "3:00 PM", "4:00 PM", "5:00 PM"]);
        expect(pickSlots(day)).toHaveLength(6);
    });
});

describe("matching the client", () => {
    it("uses the saved number exactly, so no duplicate client is made", async () => {
        clients.mockResolvedValue([{ first_name: "Meera", last_name: "K", phone_number: "9876543210", is_blocked: false }]);
        await expect(matchClient(ctx)).resolves.toEqual({ ok: true, phone: "9876543210", name: "Meera K" });
        expect(clients).toHaveBeenCalledWith("s1", "9876543210");
    });

    it("saves a new local client under the local number", async () => {
        await expect(matchClient(ctx)).resolves.toEqual({ ok: true, phone: "9876543210", name: null, dialCode: "+91" });
    });

    it.each([
        ["two records for one number", [{ phone_number: "9876543210" }, { phone_number: "919876543210" }]],
        ["a blocked client", [{ phone_number: "9876543210", is_blocked: true }]],
        ["a number saved with spaces or +", [{ phone_number: "+91 98765 43210" }]],
    ])("leaves it to staff: %s", async (_n, rows) => {
        clients.mockResolvedValue(rows);
        await expect(matchClient(ctx)).resolves.toMatchObject({ ok: false });
    });

    const uae: BookingContext = { ...ctx, salon: { business_name: "Glow", country: "AE", currency: "AED" } };

    it.each([
        ["919876543210", "+91", "9876543210"],
        ["971501234567", "+971", "501234567"],
        ["31634224378", "+31", "634224378"],
        ["447700900123", "+44", "7700900123"],
    ])("saves a new client from any listed country: %s", async (from, dialCode, phone) => {
        await expect(matchClient({ ...uae, from })).resolves.toEqual({ ok: true, phone, name: null, dialCode });
    });

    it("leaves a number it can't split to staff", async () => {
        await expect(matchClient({ ...uae, from: "99912345" })).resolves.toMatchObject({ ok: false });
        await expect(matchClient({ ...uae, from: "9198765" })).resolves.toMatchObject({ ok: false });
    });

    it("finds a returning client whose national number is shorter than the matching key", async () => {
        clients.mockResolvedValueOnce([]).mockResolvedValueOnce([{ first_name: "Sam", phone_number: "634224378", phone_country_code: "+31" }]);
        await expect(matchClient({ ...uae, from: "31634224378" })).resolves.toEqual({ ok: true, phone: "634224378", name: "Sam" });
        expect(clients).toHaveBeenLastCalledWith("s1", "634224378");
    });

    it("never uses another country's record with the same digits", async () => {
        clients.mockResolvedValueOnce([]).mockResolvedValueOnce([{ first_name: "Sam", phone_number: "634224378", phone_country_code: "+971" }]);
        await expect(matchClient({ ...uae, from: "31634224378" })).resolves.toMatchObject({ ok: false });
        clients.mockResolvedValue([{ first_name: "Raj", phone_number: "9876543210", phone_country_code: "+91" }]);
        await expect(matchClient({ ...uae, from: "19876543210" })).resolves.toMatchObject({ ok: false });
    });

    it("still matches a record tagged with a code its number can't belong to", async () => {
        clients.mockResolvedValue([{ first_name: "Raj", phone_number: "9876543210", phone_country_code: "+971" }]);
        await expect(matchClient(uae)).resolves.toEqual({ ok: true, phone: "9876543210", name: "Raj" });
    });
});

describe("the conversation", () => {
    it("asks for the service, time and day together, then only for what is missing", async () => {
        await expect(nextStep(ctx, null, said())).resolves.toMatchObject({ text: "Can you tell me your name, service, time, and day?", draft: { asking: "details" } });
        await expect(nextStep(ctx, null, said({ name: "Shubh", service: "haircut" }))).resolves.toMatchObject({ text: "Yes, we do Haircut, it takes about 45 minutes. Can you tell me your time and day?" });
        await expect(nextStep(ctx, null, said({ name: "Shubh", service: "haircut", time: "14:30" }))).resolves.toMatchObject({ text: expect.stringContaining("Which day works for you?") });
        await expect(nextStep(ctx, null, said({ name: "Shubh", service: "haircut", date: DATE }))).resolves.toMatchObject({ text: expect.stringContaining("What time would you like?"), draft: { timeAsked: true } });
        await expect(nextStep(ctx, null, said({ service: "haircut", date: DATE, time: "14:30" }))).resolves.toMatchObject({ text: expect.stringContaining("Can you tell me your name?") });
    });

    it("asks the stylist once the other details are known, and books on the answer", async () => {
        const first = await nextStep(ctx, null, said({ name: "Shubh", service: "haircut", date: DATE, time: "14:30" }));
        expect(first).toMatchObject({ kind: "say", draft: { asking: "stylist" }, text: expect.stringContaining("Which stylist would you like") });
        const draft = (first as { draft: Parameters<typeof nextStep>[1] }).draft;
        await expect(nextStep(ctx, draft, said({ stylist: "Priya" }))).resolves.toMatchObject({
            kind: "book", draft: { serviceId: "svc1", staffId: "st1", date: DATE, time: "2:30 PM", clientName: "Shubh" },
        });
    });

    it("doesn't ask a returning client for their name", async () => {
        clients.mockResolvedValue([{ first_name: "Meera", phone_number: "9876543210" }]);
        await expect(nextStep(ctx, null, said())).resolves.toMatchObject({ text: "Can you tell me your service, time, and day?" });
    });

    it("shows free times when the time still isn't given", async () => {
        const turn = await nextStep(ctx, { step: "collect", serviceId: "svc1", staffId: null, date: DATE, clientName: "Meera", timeAsked: true }, said());
        expect(turn).toMatchObject({ text: expect.stringContaining("11:00 AM, 2:30 PM, 5:00 PM") });
    });

    it("never offers or accepts a time that isn't free", async () => {
        const turn = await nextStep(ctx, { step: "collect", serviceId: "svc1", staffId: null, date: DATE, clientName: "Meera" }, said({ time: "16:00" }));
        expect(turn).toMatchObject({ draft: { step: "collect" }, text: expect.stringContaining("4:00 PM isn't free") });
    });

    it("asks for each stylist's own times", async () => {
        await nextStep(ctx, null, said({ name: "Meera", service: "Haircut", date: DATE, time: "14:30", stylist: "Priya" }));
        expect(availability).toHaveBeenCalledWith(expect.objectContaining({ staffId: "st1", date: DATE, durationMinutes: 45 }));
    });

    it("asks again when the stylist isn't recognised", async () => {
        await expect(nextStep(ctx, null, said({ name: "Meera", service: "Haircut", date: DATE, time: "14:30", stylist: "Neha" }))).resolves.toMatchObject({ text: expect.stringContaining("Priya Shah, Anu Rao") });
    });

    it("books with no summary when everything is given at once", async () => {
        await expect(nextStep(ctx, null, said({ service: "Haircut", date: DATE, time: "14:30", stylist: "Priya", name: "Meera" }))).resolves.toMatchObject({
            kind: "book", draft: { time: "2:30 PM", staffId: "st1" },
        });
    });

    it("drops the time when the day changes", async () => {
        const turn = await nextStep(ctx, ready, said({ date: "2099-03-03" }));
        expect(turn).toMatchObject({ draft: { step: "collect", date: "2099-03-03" } });
        expect((turn as { draft: { time?: string } }).draft.time).toBeUndefined();
    });
});

describe("a chat like a receptionist's", () => {
    const day = ["10:00 AM", "11:00 AM", "1:00 PM", "2:30 PM", "4:00 PM", "6:00 PM"];
    const salonCtx: BookingContext = {
        ...ctx,
        services: [
            { id: "bal", name: "Balayage", price: 4000, duration: 120, category_name: "Hair Colour" },
            { id: "f1", name: "Gold Facial", price: 900, duration: 60, category_name: "Facial", booking_count: 9 },
            { id: "f2", name: "Fruit Facial", price: 700, duration: 45, category_name: "Facial", booking_count: 2 },
        ],
    };
    const draftOf = (turn: unknown) => (turn as { draft: Parameters<typeof nextStep>[1] }).draft;
    const textOf = (turn: unknown) => (turn as { text: string }).text;

    it("asks the details, then the stylist, then books", async () => {
        availability.mockResolvedValue({ slots: day });
        clients.mockResolvedValue([{ first_name: "Meera", phone_number: "9876543210" }]);
        const first = await nextStep(salonCtx, null, said({ service: "balayage" }));
        expect(textOf(first)).toBe("Yes, we do Balayage, it takes about 2 hours. Can you tell me your time and day?");
        const second = await nextStep(salonCtx, draftOf(first), said({ service: "balayage", date: DATE, time: "14:30" }));
        expect(textOf(second)).toBe("Which stylist would you like, or does it not matter?");
        const last = await nextStep(salonCtx, draftOf(second), said({ stylist: "Anu" }));
        expect(last).toMatchObject({ kind: "book", draft: { serviceId: "bal", staffId: "st2", time: "2:30 PM" } });
    });

    it("lists that part of the day's free times", async () => {
        availability.mockResolvedValue({ slots: day });
        const turn = await nextStep(salonCtx, { step: "collect", serviceId: "bal", staffId: "st2", date: DATE, clientName: "Meera" }, said({ period: "afternoon" }));
        expect(textOf(turn)).toMatch(/with Anu Rao I have: 1:00 PM, 2:30 PM, 4:00 PM\. Which time works\?$/);
    });

    it("says so when that part of the day is full", async () => {
        availability.mockResolvedValue({ slots: ["1:00 PM"] });
        const turn = await nextStep(salonCtx, { step: "collect", serviceId: "bal", staffId: null, date: DATE, clientName: "Meera" }, said({ period: "morning" }));
        expect(textOf(turn)).toMatch(/^I've nothing free in the morning\..*1:00 PM/);
    });

    it("takes a day given to the stylist question as 'it doesn't matter'", async () => {
        availability.mockResolvedValue({ slots: day });
        const turn = await nextStep(salonCtx, { step: "collect", serviceId: "bal", date: DATE, time: "2:30 PM", clientName: "Meera", asking: "stylist" }, said({ time: "14:30" }));
        expect(turn).toMatchObject({ kind: "book", draft: { staffId: null } });
    });

    it("names the stylists when asked, instead of repeating the question", async () => {
        const turn = await nextStep(salonCtx, { step: "collect", serviceId: "bal", asking: "stylist" }, said({ asksStylists: true }));
        expect(textOf(turn)).toBe("We have Priya Shah, Anu Rao. Who would you like, or does it not matter?");
        expect(draftOf(turn)).toMatchObject({ serviceId: "bal", asking: "stylist" });
        expect(textOf(await nextStep(salonCtx, null, said({ asksStylists: true })))).toBe("We have Priya Shah, Anu Rao. Can you tell me your service, time, and day?");
    });

    it.each(["which stylist you have ??", "Which stylists do you have?", "who are the stylists available", "stylist names please", "what staff do u have", "who is available?"])(
        "reads '%s' as asking who the stylists are", (m) => expect(asksWhoStylists(m)).toBe(true));
    it.each(["anyone is fine", "Anu please", "which day is Anu available", "I want the same stylist as last time", "what time"])(
        "does not read '%s' that way", (m) => expect(asksWhoStylists(m)).toBe(false));

    it("offers a short numbered list when several services fit", async () => {
        const turn = await nextStep(salonCtx, null, said({ service: "facial" }));
        expect(textOf(turn)).toBe("Sure, which one would you like?\n1. Gold Facial - ₹900, 1 hour\n2. Fruit Facial - ₹700, 45 minutes\nReply with the number.");
        expect(draftOf(turn)).toMatchObject({ serviceChoices: ["f1", "f2"] });
    });

    it("keeps the chosen service when the first broad word is repeated", async () => {
        const turn = await nextStep(salonCtx, { step: "collect", serviceId: "f2", clientName: "Meera" }, said({ service: "facial", stylist: "any" }));
        expect(draftOf(turn)).toMatchObject({ serviceId: "f2" });
        expect(textOf(turn)).toBe("Can you tell me your time and day?");
    });

    it("asks once more when nothing matches, then hands over", async () => {
        const first = await nextStep(salonCtx, null, said({ service: "car wash" }));
        expect(textOf(first)).toContain("couldn't find that");
        await expect(nextStep(salonCtx, draftOf(first), said({ service: "car wash" }))).resolves.toMatchObject({ kind: "handoff" });
    });
});

describe("booking after YES", () => {
    it("books through the online-booking engine", async () => {
        await expect(confirmBooking(ctx, ready)).resolves.toMatchObject({ done: "booked", draft: null });
        expect(create).toHaveBeenCalledWith(expect.objectContaining({
            salon_id: "s1", service_ids: ["svc1"], staff_id: "st1", client_name: "Meera", client_phone: "9876543210", scheduled_at: "2099-03-02T09:00:00.000Z",
        }), { clientDialCode: "+91" });
    });

    it("leaves the stylist to the engine for 'anyone'", async () => {
        await confirmBooking(ctx, { ...ready, staffId: null });
        expect(create.mock.calls[0][0]).not.toHaveProperty("staff_id");
    });

    it("offers new times if the slot was just taken", async () => {
        create.mockRejectedValue(new AppError(409, "taken", "SLOT_TAKEN"));
        availability.mockResolvedValue({ slots: ["5:00 PM"] });
        const turn = await confirmBooking(ctx, ready);
        expect(turn).toMatchObject({ kind: "say", draft: { step: "collect" }, text: expect.stringContaining("no longer available") });
        expect(turn).not.toHaveProperty("done");
    });

    it("hands over on any other failure, without claiming it's booked", async () => {
        create.mockRejectedValue(new Error("db"));
        await expect(confirmBooking(ctx, ready)).resolves.toMatchObject({ kind: "handoff" });
    });
});

describe("reading the model", () => {
    it("accepts only known intents and treats 'null' text as empty", () => {
        expect(parseExtraction('{"intent":"book","service":"Haircut","time":"null"}')).toMatchObject({ service: "Haircut", time: null });
        expect(parseExtraction('{"intent":"book_now"}')).toBeNull();
        expect(parseExtraction("yes, booked")).toBeNull();
    });
});
