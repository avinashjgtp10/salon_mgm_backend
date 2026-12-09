jest.mock("../../config/database", () => ({ __esModule: true, default: { query: jest.fn() } }));
import { buildSupplierPurchaseReport, BillInput } from "./supplier-purchase.report";

const bill = (o: Partial<BillInput> & { id: string }): BillInput => ({
    supplier_id: "s1", supplier_name: "Acme", purchase_number: o.id.toUpperCase(), po_number: null, purchase_date: "2026-12-01", total: 100, units: 10, terms_days: 0, ...o,
});
const none = new Map<string, number>();
const TODAY = "2026-12-09";

describe("buildSupplierPurchaseReport", () => {
    it("adds up a supplier's bills in the period: count, units, purchased, paid, balance", () => {
        const { rows } = buildSupplierPurchaseReport(
            [bill({ id: "b1", total: 300, units: 5 }), bill({ id: "b2", total: 200, units: 7, purchase_date: "2026-12-05" })],
            new Map([["s1", 350]]), none, { today: TODAY },
        );
        expect(rows).toEqual([expect.objectContaining({ supplier_id: "s1", bills: 2, units: 12, purchased: 500, paid: 350, balance: 150, last_purchase_date: "2026-12-05" })]);
    });

    it("pays the oldest bill first, so a part payment leaves the newer bill unpaid", () => {
        const { bills } = buildSupplierPurchaseReport([bill({ id: "b1", total: 300 }), bill({ id: "b2", total: 200, purchase_date: "2026-12-05" })], new Map([["s1", 300]]), none, { today: TODAY });
        expect(bills.map((b) => [b.id, b.status])).toEqual([["b1", "paid"], ["b2", "overdue"]]);
    });

    it("a bill paid for directly is paid, and the older bill is not touched", () => {
        const { bills } = buildSupplierPurchaseReport([bill({ id: "b1", total: 300 }), bill({ id: "b2", total: 200, purchase_date: "2026-12-05", terms_days: 30 })], new Map([["s1", 200]]), new Map([["b2", 200]]), { today: TODAY });
        expect(bills.find((b) => b.id === "b2")?.status).toBe("paid");
        expect(bills.find((b) => b.id === "b1")?.paid).toBe(0);
    });

    it("is overdue only after the due date (bill date + terms) has passed", () => {
        const b = [bill({ id: "b1", purchase_date: "2026-12-01", terms_days: 8 })];
        expect(buildSupplierPurchaseReport(b, none, none, { today: "2026-12-09" }).bills[0]).toMatchObject({ due_date: "2026-12-09", status: "unpaid" });
        expect(buildSupplierPurchaseReport(b, none, none, { today: "2026-12-10" }).bills[0].status).toBe("overdue");
    });

    it("keeps payments allocated over ALL bills, then narrows to the period", () => {
        // 100 was paid: it clears the old November bill, so the December bill in the period is still unpaid
        const { rows, bills } = buildSupplierPurchaseReport(
            [bill({ id: "old", purchase_date: "2026-11-01", total: 100 }), bill({ id: "new", purchase_date: "2026-12-05", total: 100, terms_days: 30 })],
            new Map([["s1", 100]]), none, { from: "2026-12-01", to: "2026-12-31", today: TODAY },
        );
        expect(bills.map((b) => b.id)).toEqual(["new"]);
        expect(rows[0]).toMatchObject({ purchased: 100, paid: 0, balance: 100, overdue_amount: 0 });
    });

    it("counts the overdue amount, leaves suppliers with no bills in the period out, and sorts biggest first", () => {
        const { rows } = buildSupplierPurchaseReport(
            [bill({ id: "a", supplier_id: "s1", total: 100 }), bill({ id: "b", supplier_id: "s2", supplier_name: "Zed", total: 900, terms_days: 30 }), bill({ id: "c", supplier_id: "s3", supplier_name: "Old", purchase_date: "2026-01-01" })],
            none, none, { from: "2026-12-01", today: TODAY },
        );
        expect(rows.map((r) => r.supplier_id)).toEqual(["s2", "s1"]);
        expect(rows.find((r) => r.supplier_id === "s1")?.overdue_amount).toBe(100);
        expect(rows.find((r) => r.supplier_id === "s2")?.overdue_amount).toBe(0);
    });
});
