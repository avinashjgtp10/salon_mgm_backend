import { readHomeLocation } from "./homeServiceLocation";
import { validateCreateBooking } from "./bookings.validator";

const pin = { latitude: 25.2048, longitude: 55.2708, confirmed: true };
const ID = "11111111-1111-4111-8111-111111111111";

const submit = (extra: Record<string, unknown>) => {
    const req: any = {
        body: {
            salon_id: ID, service_ids: [ID], scheduled_at: "2027-01-01T10:00:00Z",
            client_name: "Test Client", client_phone: "9876543210", client_email: "a@example.com", ...extra,
        },
    };
    const next = jest.fn();
    validateCreateBooking(req, {} as any, next);
    return { body: req.body, error: next.mock.calls[0]?.[0] };
};

describe("home service location", () => {
    it("accepts a confirmed pin and drops unknown detail fields", () => {
        expect(readHomeLocation({ ...pin, details: { city: " Dubai ", hack: "x", landmark: "" } }))
            .toEqual({ location: { ...pin, details: { city: "Dubai" } } });
    });

    it.each([
        undefined, "25,55", {},
        { ...pin, latitude: undefined }, { ...pin, latitude: "25.2" }, { ...pin, latitude: NaN },
        { ...pin, latitude: 91 }, { ...pin, longitude: -181 }, { ...pin, longitude: Infinity },
        { ...pin, confirmed: false }, { ...pin, confirmed: "true" },
        { ...pin, details: { city: 5 } }, { ...pin, details: { postal_code: "x".repeat(21) } },
    ])("refuses %p", (raw) => {
        expect(readHomeLocation(raw)).toHaveProperty("error");
    });

    it("is required by the public API for a home service", () => {
        const home = { home_service: true, home_service_address: "Villa 4, Palm Street, Dubai" };
        expect(submit(home).error?.statusCode).toBe(400);
        expect(submit({ ...home, home_location: { ...pin, confirmed: false } }).error?.statusCode).toBe(400);
        expect(submit({ ...home, home_location: pin }).error).toBeUndefined();
        expect(submit({ home_location: pin }).error).toBeUndefined();
    });

    it("strips leftover home fields from a salon booking", () => {
        const { body } = submit({ home_service: false, home_location: pin, home_service_address: "old address here" });
        expect(body).not.toHaveProperty("home_location");
        expect(body).not.toHaveProperty("home_service_address");
    });
});
