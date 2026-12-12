import { requestDays, balanceFor, splitPaid, withinCorrectionWindow, dayShift } from "./leave.logic";

describe("leave rules (QA plan Phase 2)", () => {
    it("P2-01/P2-02: a full day is 1, a half day is 0.5, a range counts every day", () => {
        expect(requestDays("2026-12-10", "2026-12-10", "full")).toBe(1);
        expect(requestDays("2026-12-11", "2026-12-11", "first_half")).toBe(0.5);
        expect(requestDays("2026-12-10", "2026-12-12", "full")).toBe(3);
        expect(requestDays("2026-12-12", "2026-12-10", "full")).toBe(0);
    });
    it("P2-03: 8 of 12 used shows 4 left, then 2.5 left (1.5 pending)", () => {
        expect(balanceFor("Casual", 12, 8, 0).label).toBe("Casual · 4 left");
        expect(balanceFor("Casual", 12, 8, 1.5).label).toBe("Casual · 2.5 left (1.5 pending)");
    });
    it("no limit shows as such", () => {
        expect(balanceFor("Unpaid", null, 20, 0).label).toBe("Unpaid · No limit");
    });
    it("P2-04: over quota becomes unpaid and still sends", () => {
        expect(splitPaid(true, 12, 12, 0, 1)).toEqual({ unpaidDays: 1, overQuota: true });
        expect(splitPaid(true, 12, 11, 0, 2)).toEqual({ unpaidDays: 1, overQuota: true });
        expect(splitPaid(true, 12, 8, 0, 1)).toEqual({ unpaidDays: 0, overQuota: false });
    });
    it("unpaid type is always unpaid, and is never over quota", () => {
        expect(splitPaid(false, null, 0, 0, 2)).toEqual({ unpaidDays: 2, overQuota: false });
    });
    it("P2-15: 7 days back is allowed, 8 days back is blocked", () => {
        expect(withinCorrectionWindow("2026-12-03", "2026-12-10", 7)).toBe(true);
        expect(withinCorrectionWindow("2026-12-02", "2026-12-10", 7)).toBe(false);
    });
    it("P2-13: a check-out after midnight shows +1 day", () => {
        expect(dayShift("2026-12-03", "2026-12-03T19:10:00+05:30", "Asia/Kolkata")).toBe(0);
        expect(dayShift("2026-12-03", "2026-12-04T00:30:00+05:30", "Asia/Kolkata")).toBe(1);
    });
});
