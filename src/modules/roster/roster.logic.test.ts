import { addDays, weekDates, mondayOf, sameCell, coverWarnings } from "./roster.logic";

describe("roster rules (QA plan Phase 3)", () => {
    it("builds a Monday to Sunday week and finds its Monday", () => {
        expect(weekDates("2026-12-07")).toEqual(["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"]);
        expect(mondayOf("2026-12-13")).toBe("2026-12-07");   // a Sunday belongs to the week before
        expect(mondayOf("2026-12-09")).toBe("2026-12-07");
        expect(addDays("2026-12-07", -7)).toBe("2026-11-30");
    });
    it("same shift written with or without seconds is the same cell; an off day only equals an off day", () => {
        expect(sameCell({ start: "15:00:00", end: "23:00:00", off: false }, { start: "15:00", end: "23:00", off: false })).toBe(true);
        expect(sameCell({ start: "15:00", end: "23:00", off: false }, { start: "10:00", end: "19:00", off: false })).toBe(false);
        expect(sameCell({ start: null, end: null, off: true }, null)).toBe(true);
        expect(sameCell({ start: "10:00", end: "19:00", off: false }, null)).toBe(false);
    });
    it("P3-09: Saturday needs 2 and has 1 gives '1 of 2'", () => {
        const w = coverWarnings({ "2026-12-12": 1, "2026-12-11": 3 }, { "6": 2 });
        expect(w).toEqual([{ date: "2026-12-12", rostered: 1, required: 2 }]);
    });
    it("no minimum means no warning", () => {
        expect(coverWarnings({ "2026-12-12": 0 }, {})).toEqual([]);
    });
});
