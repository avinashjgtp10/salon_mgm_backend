import { coStaffOf, lineStaff, percentsFor, splitByPercents, splitEvenly, splitForStaff } from "./sharedService";
import { buildRefundLines, lineKey } from "../refunds/refunds.calc";

const A = "11111111-1111-1111-1111-111111111111";
const B = "22222222-2222-2222-2222-222222222222";
const C = "33333333-3333-3333-3333-333333333333";

describe("splitEvenly", () => {
    it.each([
        [1000, 2, [500, 500]],
        [100, 3, [33.34, 33.33, 33.33]],
        [0.01, 2, [0.01, 0]],
        [-100, 3, [-33.34, -33.33, -33.33]],
        [250.5, 1, [250.5]],
    ])("%p into %p", (amount, parts, expected) => {
        expect(splitEvenly(amount, parts)).toEqual(expected);
    });
});

describe("percentage split", () => {
    it.each([
        [2000, [60, 40], [1200, 800]],
        [100, [33.34, 33.33, 33.33], [33.34, 33.33, 33.33]],
        [0.01, [50, 50], [0.01, 0]],
        [-1000, [70, 30], [-700, -300]],
        [100, [43, 57], [43, 57]],
    ])("%p by %p", (amount, percents, expected) => {
        expect(splitByPercents(amount, percents)).toEqual(expected);
    });
    it("follows the staff order, not the order the percentages were saved in", () => {
        expect(percentsFor({ [B]: 40, [A]: 60 }, [A, B])).toEqual([60, 40]);
    });
    it.each([
        ["nothing typed", null],
        ["under 100", { [A]: 60, [B]: 30 }],
        ["over 100", { [A]: 60, [B]: 50 }],
        ["someone else's id", { [A]: 60, [C]: 40 }],
        ["a zero share", { [A]: 100, [B]: 0 }],
    ])("splits equally with %s", (_, shares) => {
        expect(splitForStaff(1000, { staff_shares: shares }, [A, B])).toEqual([500, 500]);
    });
    it("averages identical bill lines by value when their percentages differ", () => {
        const row = { item_type: "service", item_id: "s1", name: "Spa", quantity: 1, unit_price: 1000, total_price: 1000, staff_id: A, co_staff_ids: [B] };
        const [line] = buildRefundLines({
            saleItems: [{ ...row, staff_shares: { [A]: 60, [B]: 40 } }, row],
            coveredServices: [], taxBreakdown: [], billed: 2000, priorRefunds: [],
        });
        expect(splitForStaff(line.value, line, [A, B])).toEqual([1100, 900]);
    });
});

describe("staff on a line", () => {
    it("lists the main staff first and drops repeats, the main one and non-ids", () => {
        expect(lineStaff({ staff_id: A, co_staff_ids: [B, A, B, "x", C] })).toEqual([A, B, C]);
    });
    it("uses the fallback when the line has no staff", () => {
        expect(lineStaff({ staff_id: null }, A)).toEqual([A]);
        expect(lineStaff({})).toEqual([]);
    });
    it("reads a line from before the column existed as unshared", () => {
        expect(coStaffOf({ staff_id: A, co_staff_ids: null })).toEqual([]);
    });
});

describe("refund line key", () => {
    const line = { item_type: "service", item_id: "s1", name: "Cut", quantity: 1, unit_price: 100, staff_id: A };
    it("is unchanged for an unshared line, so earlier refunds still match", () => {
        expect(lineKey({ ...line, co_staff_ids: [] })).toBe(`service|s1|Cut|100.00|${A}`);
    });
    it("keeps shared and unshared lines apart", () => {
        expect(lineKey({ ...line, co_staff_ids: [B, C] })).toBe(`service|s1|Cut|100.00|${A}|${B},${C}`);
    });
});
