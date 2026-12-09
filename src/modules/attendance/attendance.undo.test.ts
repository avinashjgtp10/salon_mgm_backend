jest.mock("../../config/database", () => ({ __esModule: true, default: { query: jest.fn(), connect: jest.fn() } }));
jest.mock("../../config/logger", () => ({ __esModule: true, default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

import { undoBlock } from "./attendance.undo";

const IN = "2026-11-10T09:00:00+05:30";
const OUT = "2026-11-10T18:00:00+05:30";
const checkIn = { action: "check_in" as const, after_state: { check_in: IN, check_out: null, status: "present" }, breaks_changed: false, undone_at: null };
const checkOut = { action: "check_out" as const, after_state: { check_in: IN, check_out: OUT, status: "present" }, breaks_changed: false, undone_at: null };
const day = (current: Record<string, unknown> | null, extra: Partial<{ hasLaterAction: boolean; breakCount: number; payrollPaid: boolean }> = {}) =>
    ({ current, hasLaterAction: false, breakCount: 0, payrollPaid: false, ...extra });
const codeOf = (...args: Parameters<typeof undoBlock>) => undoBlock(...args)?.code ?? null;

describe("undoBlock", () => {
    it("allows an untouched check-in and check-out", () => {
        expect(codeOf(checkIn, day(checkIn.after_state))).toBeNull();
        expect(codeOf(checkOut, day(checkOut.after_state))).toBeNull();
    });

    it("treats the same moment written in another time zone as unchanged", () => {
        expect(codeOf(checkIn, day({ ...checkIn.after_state, check_in: "2026-11-10T03:30:00Z" }))).toBeNull();
    });

    it("refuses to undo the same action twice", () => {
        expect(codeOf({ ...checkIn, undone_at: OUT }, day(checkIn.after_state))).toBe("ALREADY_UNDONE");
    });

    it("makes the latest action go first", () => {
        expect(codeOf(checkIn, day(checkOut.after_state, { hasLaterAction: true }))).toBe("UNDO_LATER_FIRST");
    });

    it("refuses when the record was edited or removed afterwards", () => {
        expect(codeOf(checkIn, day({ ...checkIn.after_state, status: "half_day" }))).toBe("CHANGED_SINCE");
        expect(codeOf(checkOut, day({ ...checkOut.after_state, check_out: "2026-11-10T19:00:00+05:30" }))).toBe("CHANGED_SINCE");
        expect(codeOf(checkIn, day(null))).toBe("CHANGED_SINCE");
    });

    it("keeps break history safe", () => {
        expect(codeOf(checkIn, day(checkIn.after_state, { breakCount: 1 }))).toBe("HAS_BREAKS");
        expect(codeOf(checkOut, day(checkOut.after_state, { breakCount: 1 }))).toBeNull();
        expect(codeOf({ ...checkOut, breaks_changed: true }, day(checkOut.after_state))).toBe("BREAKS_CHANGED");
    });

    it("does not change a day whose salary is already paid", () => {
        expect(codeOf(checkIn, day(checkIn.after_state, { payrollPaid: true }))).toBe("PAYROLL_PAID");
        expect(codeOf(checkOut, day(checkOut.after_state, { payrollPaid: true }))).toBe("PAYROLL_PAID");
    });
});
