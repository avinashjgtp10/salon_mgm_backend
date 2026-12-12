import { payableDays, salaryBase, attendanceBonusAmount, belowCommissionThreshold } from "./payroll.payableDays";

describe("payroll payable days (QA plan P1-14, BUG-4)", () => {
    it("P1-14: 27 rostered, 1 absent, 1 half day gives 25.5 here (unpaid leave is not tracked yet)", () => {
        expect(payableDays({ rostered_days: 27, absent_days: 1, half_days: 1 })).toBe(25.5);
    });
    it("P1-14 with the plan's counts: payable 24.5 gives 23,592.59", () => {
        // the plan also takes 1 unpaid leave day off; modelled here as 2 absent so the same 24.5 comes out
        expect(salaryBase(26000, { rostered_days: 27, absent_days: 2, half_days: 1 })).toBe(23592.59);
    });
    it("BUG-4: one no-show in a 27-day month reduces the base pay", () => {
        expect(salaryBase(26000, { rostered_days: 27, absent_days: 1, half_days: 0 })).toBe(25037.04);
    });
    it("pays the full salary when nothing is taken off, or when there is no roster", () => {
        expect(salaryBase(26000, { rostered_days: 27, absent_days: 0, half_days: 0 })).toBe(26000);
        expect(salaryBase(26000, { rostered_days: 0, absent_days: 0, half_days: 0 })).toBe(26000);
        expect(salaryBase(26000, undefined)).toBe(26000);
    });
    it("never goes below zero", () => {
        expect(salaryBase(26000, { rostered_days: 2, absent_days: 5, half_days: 0 })).toBe(0);
    });
});

describe("attendance bonus and commission threshold (QA plan P1-16..P1-18)", () => {
    it("P1-16: no absence gives the bonus", () => {
        expect(attendanceBonusAmount(500, { rostered_days: 26, absent_days: 0, half_days: 0 })).toBe(500);
    });
    it("P1-17: one absence, or a half day, gives no bonus", () => {
        expect(attendanceBonusAmount(500, { rostered_days: 26, absent_days: 1, half_days: 0 })).toBe(0);
        expect(attendanceBonusAmount(500, { rostered_days: 26, absent_days: 0, half_days: 1 })).toBe(0);
    });
    it("no bonus when it is switched off or there is no roster", () => {
        expect(attendanceBonusAmount(0, { rostered_days: 26, absent_days: 0, half_days: 0 })).toBe(0);
        expect(attendanceBonusAmount(500, { rostered_days: 0, absent_days: 0, half_days: 0 })).toBe(0);
        expect(attendanceBonusAmount(500, undefined)).toBe(0);
    });
    it("P1-18: 18 days worked against a 20 day minimum holds commission back", () => {
        expect(belowCommissionThreshold(20, { rostered_days: 26, absent_days: 8, half_days: 0, present_days: 18 })).toBe(true);
        expect(belowCommissionThreshold(20, { rostered_days: 26, absent_days: 6, half_days: 0, present_days: 20 })).toBe(false);
    });
    it("no minimum set means commission is never held back", () => {
        expect(belowCommissionThreshold(0, { rostered_days: 26, absent_days: 20, half_days: 0, present_days: 6 })).toBe(false);
    });
});

describe("unpaid leave (QA plan P1-14 with leave types)", () => {
    it("P1-14: 27 rostered, 1 absent, 1 half day, 1 unpaid leave, 2 paid leave gives 24.5 payable days and 23,592.59", () => {
        const counts = { rostered_days: 27, absent_days: 1, half_days: 1, unpaid_leave_days: 1 };
        expect(payableDays(counts)).toBe(24.5);
        expect(salaryBase(26000, counts)).toBe(23592.59);
    });
});
