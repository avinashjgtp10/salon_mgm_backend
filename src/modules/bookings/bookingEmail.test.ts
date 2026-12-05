import { validateCreateBooking } from "./bookings.validator";

const ID = "11111111-1111-4111-8111-111111111111";

const submit = (client_email?: unknown) => {
    const req: any = {
        body: { salon_id: ID, service_ids: [ID], scheduled_at: "2027-01-01T10:00:00Z", client_name: "Test Client", client_phone: "9876543210", client_email },
    };
    const next = jest.fn();
    validateCreateBooking(req, {} as any, next);
    return { email: req.body.client_email, error: next.mock.calls[0]?.[0] };
};

describe("online booking email", () => {
    it.each([undefined, null, "", "   "])("is optional (%p)", (value) => {
        expect(submit(value)).toEqual({ email: "", error: undefined });
    });
    it("is trimmed when given", () => {
        expect(submit(" a@example.com ")).toEqual({ email: "a@example.com", error: undefined });
    });
    it.each(["abc", "a@b", 5])("is refused when it is not an address (%p)", (value) => {
        expect(submit(value).error).toBeDefined();
    });
});
