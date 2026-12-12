import { calcStatus, type StatusRuleSettings } from "./attendance.status";
import { zonedInstant } from "./staffAttendance.rules";

// The QA plan's cases (BUG-1, BUG-2, P1-01 to P1-08) for the one status rule. Salon time zone: Asia/Kolkata.
const TZ = "Asia/Kolkata";
const DAY = "2026-12-02";
const settings: StatusRuleSettings = {
    grace_minutes: 15, min_full_day_hours: 7, min_half_day_hours: 3.5,
    active: false, threshold_hours: 2, staff_scope: "all", selected_staff_ids: [],
};
const at = (hhmm: string) => zonedInstant(DAY, hhmm, TZ);
const iso = (hhmm: string) => at(hhmm).toISOString();
const asha = at("10:00"); // 10:00-19:00 shift
const ravi = at("15:00"); // 15:00-23:00 shift

describe("calcStatus", () => {
    it("P1-01: on time within the grace", () => {
        expect(calcStatus({ checkIn: iso("10:05"), shiftStart: asha, settings })).toBe("present");
    });
    it("BUG-1 / P1-02: late is judged in the salon time zone against the staff member's own shift", () => {
        expect(calcStatus({ checkIn: iso("10:20"), shiftStart: asha, settings })).toBe("late");
        expect(calcStatus({ checkIn: iso("10:40"), shiftStart: asha, settings })).toBe("late");
    });
    it("BUG-1: an evening shift starting on time is not late", () => {
        expect(calcStatus({ checkIn: iso("15:00"), shiftStart: ravi, settings })).toBe("present");
    });
    it("P1-04: evening shift, 30 minutes late", () => {
        expect(calcStatus({ checkIn: iso("15:30"), shiftStart: ravi, settings })).toBe("late");
    });
    it("BUG-2 / P1-03: an on-time evening shift stays Present after check-out", () => {
        expect(calcStatus({ checkIn: iso("15:05"), checkOut: iso("23:00"), shiftStart: ravi, settings })).toBe("present");
    });
    it("P1-05: 4 hours is a half day", () => {
        expect(calcStatus({ checkIn: iso("10:00"), checkOut: iso("14:00"), shiftStart: asha, settings })).toBe("half_day");
    });
    it("P1-06: 1.5 hours is absent", () => {
        expect(calcStatus({ checkIn: iso("10:00"), checkOut: iso("11:30"), shiftStart: asha, settings })).toBe("absent");
    });
    it("P1-07: late with full hours stays Late", () => {
        expect(calcStatus({ checkIn: iso("10:30"), checkOut: iso("19:30"), shiftStart: asha, settings })).toBe("late");
    });
    it("uses the net hours it is given (breaks already taken off)", () => {
        expect(calcStatus({ checkIn: iso("10:00"), checkOut: iso("19:00"), workedHours: 6, shiftStart: asha, settings })).toBe("half_day");
    });
    it("a day with no shift to be late for is never late", () => {
        expect(calcStatus({ checkIn: iso("13:00"), shiftStart: null, settings })).toBe("present");
    });
    it("the owner's Half Day Rule: checking in the threshold or more after the shift start is a half day", () => {
        const rule = { ...settings, active: true, threshold_hours: 2 };
        expect(calcStatus({ checkIn: iso("11:59"), shiftStart: asha, settings: rule, staffId: "a" })).toBe("late");
        expect(calcStatus({ checkIn: iso("12:00"), shiftStart: asha, settings: rule, staffId: "a" })).toBe("half_day");
    });
    it("the Half Day Rule only applies to the staff it is set for", () => {
        const rule = { ...settings, active: true, threshold_hours: 2, staff_scope: "selected" as const, selected_staff_ids: ["only-this"] };
        expect(calcStatus({ checkIn: iso("12:30"), shiftStart: asha, settings: rule, staffId: "other" })).toBe("late");
        expect(calcStatus({ checkIn: iso("12:30"), shiftStart: asha, settings: rule, staffId: "only-this" })).toBe("half_day");
    });
    it("P3-16: an overnight shift 18:00-02:00, checked out at 01:55 the next morning, is Present", () => {
        const night = at("18:00");
        const out = zonedInstant("2026-12-03", "01:55", TZ).toISOString();
        expect(calcStatus({ checkIn: iso("18:00"), checkOut: out, workedHours: 7.92, shiftStart: night, settings })).toBe("present");
    });
});
