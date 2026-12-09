// Booking page counts: what the browser may report, how steps are stored, and that counting never breaks booking.
import pool from "../../config/database";
import { bookingVisitsRepository } from "./booking-visits.repository";
import { validateBookingVisit } from "./bookings.validator";
import { validateStatsRange } from "../marketplace/marketplace.validator";
import { bookingsController } from "./bookings.controller";
import { bookingsService } from "./bookings.service";

jest.mock("../../config/database", () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock("../../config/redis", () => ({ __esModule: true, default: { on: jest.fn(), defineCommand: jest.fn() } }));

const query = (pool as unknown as { query: jest.Mock }).query;
const SALON = "11111111-1111-4111-8111-111111111111";
const VISIT = "22222222-2222-4222-8222-222222222222";

beforeEach(() => query.mockReset().mockResolvedValue({ rows: [] }));

const check = (middleware: (req: any, res: any, next: any) => unknown, req: object) => {
    const next = jest.fn();
    middleware(req, {}, next);
    return next.mock.calls[0][0];
};

describe("validateBookingVisit", () => {
    const body = (over: object = {}) => ({ body: { salon_id: SALON, visit_id: VISIT, step: "visit", ...over } });

    it.each(["visit", "services", "confirm"])("accepts the %s step", (step) => {
        expect(check(validateBookingVisit, body({ step }))).toBeUndefined();
    });

    it.each([
        ["a booking claimed by the browser", { step: "booked" }],
        ["an unknown step", { step: "anything" }],
        ["a salon that is not an ID", { salon_id: "1; DROP TABLE salons" }],
        ["a visit that is not an ID", { visit_id: "abc" }],
    ])("refuses %s", (_label, over) => {
        expect(check(validateBookingVisit, body(over))).toMatchObject({ statusCode: 400 });
    });
});

describe("validateStatsRange", () => {
    it("accepts dates, or no dates at all", () => {
        expect(check(validateStatsRange, { query: { from: "2026-11-01", to: "2026-11-30" } })).toBeUndefined();
        expect(check(validateStatsRange, { query: {} })).toBeUndefined();
    });

    it.each(["30-11-2026", "2026-02-31", "yesterday"])("refuses %s", (from) => {
        expect(check(validateStatsRange, { query: { from } })).toMatchObject({ statusCode: 400 });
    });
});

describe("bookingVisitsRepository", () => {
    it.each([
        ["visit", false, false],
        ["services", true, false],
        ["confirm", true, true],
    ] as const)("the %s step also fills the steps before it", async (step, services, confirm) => {
        await bookingVisitsRepository.record(SALON, VISIT, step, true);
        expect(query.mock.calls[0][1]).toEqual([SALON, VISIT, services, confirm, true]);
    });

    it.each(["42P01", "23503"])("ignores error %s (no table yet, or no such salon)", async (code) => {
        query.mockRejectedValueOnce(Object.assign(new Error("db"), { code }));
        await expect(bookingVisitsRepository.record(SALON, VISIT, "visit", false)).resolves.toBeUndefined();
    });

    it("splits the counts into everyone and Meta ad visitors", async () => {
        query
            .mockResolvedValueOnce({ rows: [
                { from_meta_ad: false, visits: 10, saw_services: 8, reached_confirm: 4, booked: 2, completed: 1 },
                { from_meta_ad: true, visits: 5, saw_services: 5, reached_confirm: 2, booked: 1, completed: 1 },
            ] })
            .mockResolvedValueOnce({ rows: [{ since: "2026-11-30" }] });
        await expect(bookingVisitsRepository.stats(SALON, null, null, "Asia/Kolkata")).resolves.toEqual({
            all: { visits: 15, saw_services: 13, reached_confirm: 6, booked: 3, completed: 2 },
            meta_ads: { visits: 5, saw_services: 5, reached_confirm: 2, booked: 1, completed: 1 },
            counting_since: "2026-11-30",
        });
    });
});

describe("bookingsController and counting", () => {
    const reply = () => {
        const res: any = { statusCode: 0 };
        res.status = jest.fn((code: number) => { res.statusCode = code; return res; });
        res.json = jest.fn(() => res);
        res.end = jest.fn(() => res);
        return res;
    };
    const booking = () => ({
        body: {
            salon_id: SALON, service_ids: [VISIT], scheduled_at: "2026-12-01T10:00:00Z",
            client_name: "A", client_phone: "9999999999", visit_id: VISIT,
        },
    }) as any;

    afterEach(() => jest.restoreAllMocks());

    it("answers 204 even when the count cannot be saved", async () => {
        query.mockRejectedValueOnce(new Error("database down"));
        const res = reply();
        await bookingsController.recordVisit({ body: { salon_id: SALON, visit_id: VISIT, step: "visit" } } as any, res);
        expect(res.statusCode).toBe(204);
    });

    it("counts a saved booking against its visit", async () => {
        jest.spyOn(bookingsService, "createBooking").mockResolvedValue({ id: "appt-1" } as any);
        const spy = jest.spyOn(bookingVisitsRepository, "markBooked").mockResolvedValue();
        await bookingsController.createBooking(booking(), reply(), jest.fn());
        expect(spy).toHaveBeenCalledWith(SALON, VISIT, "appt-1");
    });

    it("still confirms the booking when counting it fails", async () => {
        jest.spyOn(bookingsService, "createBooking").mockResolvedValue({ id: "appt-1" } as any);
        jest.spyOn(bookingVisitsRepository, "markBooked").mockRejectedValue(new Error("database down"));
        const res = reply();
        const next = jest.fn();
        await bookingsController.createBooking(booking(), res, next);
        expect(res.statusCode).toBe(201);
        expect(next).not.toHaveBeenCalled();
    });

    it("counts nothing for a refused booking", async () => {
        jest.spyOn(bookingsService, "createBooking").mockRejectedValue(new Error("slot taken"));
        const spy = jest.spyOn(bookingVisitsRepository, "markBooked");
        await bookingsController.createBooking(booking(), reply(), jest.fn());
        expect(spy).not.toHaveBeenCalled();
    });
});
