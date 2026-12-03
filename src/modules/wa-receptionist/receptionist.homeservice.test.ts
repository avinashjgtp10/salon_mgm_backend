jest.mock("./receptionist.repository", () => ({ receptionistRepository: { clientsByPhoneKey: jest.fn() } }));
jest.mock("../bookings/bookings.service", () => ({ bookingsService: { getAvailability: jest.fn(), createBooking: jest.fn() } }));
jest.mock("../bookings/bookings.repository", () => ({ bookingsRepository: {} }));
jest.mock("../../middleware/moduleLock.middleware", () => ({ isModuleLocked: jest.fn() }));
jest.mock("../../config/currency", () => ({ formatMoney: (n: number) => `₹${n}` }));
jest.mock("../../config/logger", () => ({ __esModule: true, default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

import { asksForHome, confirmBooking, nextStep, parseExtraction, readAddress, type BookingContext, type Extraction } from "./receptionist.booking";
import { receptionistRepository } from "./receptionist.repository";
import { bookingsService } from "../bookings/bookings.service";

const getAvailability = bookingsService.getAvailability as jest.Mock;
const createBooking = bookingsService.createBooking as jest.Mock;

const ctx: BookingContext = {
    salonId: "s1", salon: { business_name: "Glow", country: "India", currency: "INR" }, from: "919876543210", phone: "+919876543210", tz: "Asia/Kolkata",
    services: [
        { id: "svc1", name: "Haircut", price: 500, price_type: "fixed", duration: 45, home_service_enabled: true, home_service_price: "800" },
        { id: "svc2", name: "Hair Spa", price: 900, price_type: "fixed", duration: 60 },
    ],
    staff: [{ id: "st1", name: "Priya Shah" }],
    homeOffered: true,
};
const said = (over: Partial<Extraction> = {}): Extraction => ({ intent: "book", service: null, date: null, time: null, stylist: null, name: null, ...over });
const DATE = "2099-03-02";
const ADDRESS = "Flat 4, Park Road, Pune";
const wants = { service: "haircut", date: DATE, time: "14:30", name: "Meera", atHome: true };

beforeEach(() => {
    jest.clearAllMocks();
    (receptionistRepository.clientsByPhoneKey as jest.Mock).mockResolvedValue([]);
    getAvailability.mockResolvedValue({ slots: ["2:30 PM"] });
    createBooking.mockResolvedValue({});
});

describe("home service in chat", () => {
    it("asks for the address after the time, using home availability", async () => {
        const turn: any = await nextStep(ctx, null, said(wants));
        expect(turn.kind).toBe("say");
        expect(turn.draft).toMatchObject({ home: true, asking: "address", serviceId: "svc1" });
        expect(getAvailability).toHaveBeenCalledWith(expect.objectContaining({ homeService: true, serviceStaff: [{ service_id: "svc1" }] }));
    });

    it("books at the home price with the address exactly as typed", async () => {
        const asked: any = await nextStep(ctx, null, said(wants));
        const ready: any = await nextStep(ctx, asked.draft, said({ homeAddress: ADDRESS }));
        expect(ready.kind).toBe("book");
        const done: any = await confirmBooking(ctx, ready.draft);
        expect(createBooking).toHaveBeenCalledWith(expect.objectContaining({ home_service: true, home_service_address: ADDRESS }), expect.anything());
        expect(done.text).toContain("₹800");
        expect(done.text).toContain(ADDRESS);
    });

    it("offers only home services when the one asked for isn't offered at home", async () => {
        const turn: any = await nextStep(ctx, { step: "collect", serviceId: "svc2" }, said({ atHome: true }));
        expect(turn.text).toContain("Hair Spa isn't available as a home service");
        expect(turn.text).toContain("Haircut - ₹800");
        expect(turn.draft.serviceChoices).toEqual(["svc1"]);
    });

    it("says so when the salon doesn't offer it, and carries on as a salon booking", async () => {
        const turn: any = await nextStep({ ...ctx, homeOffered: false }, null, said(wants));
        expect(turn.kind).toBe("book");
        expect(turn.draft.home).toBeFalsy();
        expect(getAvailability).toHaveBeenCalledWith(expect.not.objectContaining({ homeService: true }));
    });

    it("never asks a salon booking for an address, or sends one", async () => {
        const turn: any = await nextStep(ctx, null, said({ ...wants, atHome: undefined }));
        expect(turn.kind).toBe("book");
        await confirmBooking(ctx, turn.draft);
        expect(createBooking.mock.calls[0][0]).not.toHaveProperty("home_service");
    });
});

describe("reading the client's words", () => {
    it.each(["I want a haircut at home", "do you do home service?", "can someone come to my house", "ghar pe haircut chahiye"])("spots %s", (text) => {
        expect(asksForHome(text)).toBe(true);
    });

    it("takes an address but not a question or a remark", () => {
        expect(readAddress("  Flat 4, Park Road,\nPune ")).toBe("Flat 4, Park Road, Pune");
        for (const text of ["ok", "what do you mean by address?", "never mind then please"]) expect(readAddress(text)).toBeNull();
    });

    it("reads the home choice only when the model gives one", () => {
        expect(parseExtraction('{"intent":"book","home_service":true}')?.atHome).toBe(true);
        expect(parseExtraction('{"intent":"book"}')).not.toHaveProperty("atHome");
    });
});
