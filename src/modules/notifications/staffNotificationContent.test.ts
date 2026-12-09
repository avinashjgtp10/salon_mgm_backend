import { buildStaffNotificationContent, StaffAppointmentRow } from "./staffNotificationContent";
import { translator } from "../../config/i18n";

const row = (over: Partial<StaffAppointmentRow> = {}): StaffAppointmentRow => ({
    user_id: "u1", staff_id: "s1", appointment_staff_id: "s1", client_name: "Meera Rao", invoice_number: "12", status: "booked",
    service_name: "Haircut", services: [{ staff_id: "s1", name: "Cut" }, { staff_id: "s1", name: "Colour" }], ...over,
});

describe("staff appointment notification text", () => {
    it("is unchanged in English (also the default when no translator is given)", () => {
        const expected = [{ userId: "u1", title: "INV-00012 · booked", body: "Me******* — Cut, Colour" }];
        expect(buildStaffNotificationContent([row()])).toEqual(expected);
        expect(buildStaffNotificationContent([row()], translator("en"))).toEqual(expected);
    });

    it("falls back to English words for a walk-in with no invoice yet", () => {
        const [n] = buildStaffNotificationContent([row({ client_name: null, invoice_number: null, services: [{ staff_id: "s1" }] })]);
        expect(n.title).toBe("Invoice not generated · booked");
        expect(n.body).toBe("Wa***** — Service");
    });

    it("speaks Arabic and Hindi, keeping the client's own letters and the service names", () => {
        const [ar] = buildStaffNotificationContent([row({ client_name: null, invoice_number: null })], translator("ar"));
        expect(ar.title).toBe("لم تُصدر Invoice · booked"); // "Booked" and "Invoice" are on the Do Not Translate list
        expect(ar.body).toContain("Cut, Colour");
        const [hi] = buildStaffNotificationContent([row()], translator("hi"));
        expect(hi.title).toBe("INV-00012 · booked");
    });

    describe("home service departure", () => {
        const clock = { timeZone: "Asia/Kolkata", locale: "en-US" };
        // 11:00 AM in India
        const home = { is_home_service: true, scheduled_at: "2026-12-03T05:30:00.000Z", home_service_travel_minutes: 30 };

        it("puts the leave-by time first, in the salon's time zone", () => {
            const [n] = buildStaffNotificationContent([row(home)], translator("en"), clock);
            const [first, second] = n.body.split("\n");
            expect(first.replace(/\s/g, " ")).toBe("Home Service: leave by 10:30 AM (appointment 11:00 AM, 03-12-2026)");
            expect(second).toBe("Me******* — Cut, Colour");
        });

        it("stays on a paid visit that hasn't started, such as a Quick Sale for later", () => {
            const later = new Date(Date.now() + 86400000).toISOString();
            const [n] = buildStaffNotificationContent([row({ ...home, scheduled_at: later, status: "paid" })], translator("en"), clock);
            expect(n.body).toContain("Home Service: leave by");
        });

        it("is left out of a paid visit that has already started", () => {
            const [n] = buildStaffNotificationContent([row({ ...home, scheduled_at: "2020-01-01T05:30:00.000Z", status: "paid" })], translator("en"), clock);
            expect(n.body).toBe("Me******* — Cut, Colour");
        });

        it("is left out of a Home Service billed on the spot", () => {
            const [n] = buildStaffNotificationContent([row({ ...home, home_service_travel_minutes: null })], translator("en"), clock);
            expect(n.body).toBe("Me******* — Cut, Colour");
        });

        it.each(["cancelled", "no-show"])("is left out once the visit is %s", (status) => {
            const [n] = buildStaffNotificationContent([row({ ...home, status })], translator("en"), clock);
            expect(n.body).toBe("Me******* — Cut, Colour");
        });

        it("is never added to a salon appointment", () => {
            const [n] = buildStaffNotificationContent([row({ ...home, is_home_service: false })], translator("en"), clock);
            expect(n.body).toBe("Me******* — Cut, Colour");
        });
    });

    it("shows a status it has no word for exactly as it came", () => {
        const [n] = buildStaffNotificationContent([row({ status: "rescheduled" })], translator("ar"));
        expect(n.title).toBe("INV-00012 · rescheduled");
    });
});
