import { allocatePayments, splitOverBills } from "./payment-allocation";

const bills = [{ id: "po1", total: 300 }, { id: "po2", total: 400 }, { id: "po3", total: 250 }];
const none = new Map<string, number>();

describe("allocatePayments", () => {
    it("with no bill named, payments clear the oldest bills first", () => {
        const paid = allocatePayments(bills, 500, none);
        expect(paid.get("po1")).toBe(300);
        expect(paid.get("po2")).toBe(200);
        expect(paid.get("po3")).toBe(0);
    });

    it("a payment made for one bill pays that bill only, not the older ones", () => {
        const paid = allocatePayments(bills, 250, new Map([["po3", 250]]));
        expect(paid.get("po3")).toBe(250);
        expect(paid.get("po1")).toBe(0);
        expect(paid.get("po2")).toBe(0);
    });

    it("general payments still clear older bills first, around the bill that was paid directly", () => {
        // 250 was paid for po3; another 300 was paid with no bill named
        const paid = allocatePayments(bills, 550, new Map([["po3", 250]]));
        expect(paid.get("po3")).toBe(250);
        expect(paid.get("po1")).toBe(300);
        expect(paid.get("po2")).toBe(0);
    });

    it("money named for a bill is never spent on another bill, even above that bill's total", () => {
        const paid = allocatePayments(bills, 400, new Map([["po1", 400]]));
        expect(paid.get("po1")).toBe(300);
        expect(paid.get("po2")).toBe(0);
    });
});

describe("splitOverBills", () => {
    it("fills the chosen bills oldest first and stops when the amount runs out", () => {
        const { allocations, left } = splitOverBills(450, [{ id: "a", due: 300 }, { id: "b", due: 400 }]);
        expect(allocations).toEqual([{ purchase_id: "a", amount: 300 }, { purchase_id: "b", amount: 150 }]);
        expect(left).toBe(0);
    });

    it("reports what the chosen bills could not take", () => {
        expect(splitOverBills(500, [{ id: "a", due: 300 }]).left).toBe(200);
    });

    it("skips a bill that is already paid", () => {
        const { allocations } = splitOverBills(100, [{ id: "a", due: 0 }, { id: "b", due: 400 }]);
        expect(allocations).toEqual([{ purchase_id: "b", amount: 100 }]);
    });
});
