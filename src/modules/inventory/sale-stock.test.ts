// The one rule for sale stock: make what the ledger shows a sale has taken match what it should hold now.
// These use a fake database: they check the quantities and rows written, not real locking.
jest.mock("./inventory-alerts.service", () => ({ inventoryAlertsService: { checkAndNotify: jest.fn(async () => {}) } }));

import { syncSaleStock } from "./sale-stock";

interface World {
    status: string;
    appointmentStatus?: string;
    lines: Record<string, number>;
    stock: Record<string, number>;
    bottle?: Record<string, number>;
    imported?: boolean;
}

const world = (w: World) => {
    const ledger: { product: string; type: string; quantity: number }[] = [];
    const query = async (sql: string, p: any[] = []): Promise<{ rows: any[] }> => {
        if (/FROM sales WHERE id/.test(sql)) return { rows: [{ salon_id: "salon", invoice_number: "INV-1", status: w.status, appointment_id: w.appointmentStatus ? "appt" : null, import_batch_id: w.imported ? "batch" : null }] };
        if (/FROM appointments/.test(sql)) return { rows: [{ status: w.appointmentStatus }] };
        if (/FROM stock_ledger/.test(sql)) {
            const taken = new Map<string, number>();
            for (const r of ledger) taken.set(r.product, (taken.get(r.product) ?? 0) - r.quantity);
            return { rows: [...taken].map(([product_id, t]) => ({ product_id, taken: t, branch_id: "branch" })) };
        }
        if (/FROM sale_items/.test(sql)) return { rows: Object.entries(w.lines).map(([item_id, units]) => ({ item_id, units })) };
        if (/FROM products/.test(sql)) return { rows: p[0] in w.stock ? [{ amount: w.stock[p[0]], bottle_size: w.bottle?.[p[0]] ?? null }] : [] };
        if (/^UPDATE products/.test(sql)) w.stock[p[1]] = p[0];
        if (/INSERT INTO stock_ledger/.test(sql)) ledger.push({ product: p[2], type: p[3], quantity: p[5] });
        if (/FROM branches/.test(sql)) return { rows: [{ id: "branch" }] };
        return { rows: [] };
    };
    const sync = (options: Parameters<typeof syncSaleStock>[2] = {}) => syncSaleStock({ query } as any, "sale", options);
    return { w, ledger, sync };
};

describe("sale stock", () => {
    const sold = async () => {
        const t = world({ status: "completed", lines: { a: 3, b: 2 }, stock: { a: 10, b: 1000 }, bottle: { b: 100 } });
        await t.sync();
        return t;
    };

    it("takes each product once, bottles in base units", async () => {
        const t = await sold();
        await t.sync();
        expect(t.w.stock).toEqual({ a: 7, b: 800 });
        expect(t.ledger.map((r) => [r.product, r.type, r.quantity])).toEqual([["a", "sale", -3], ["b", "sale", -200]]);
    });

    it.each(["cancelled", "refunded"])("gives everything back when the sale is %s, and only once", async (status) => {
        const t = await sold();
        t.w.status = status;
        await t.sync({ onlyIfTracked: true });
        await t.sync({ onlyIfTracked: true });
        await t.sync({ release: true });
        expect(t.w.stock).toEqual({ a: 10, b: 1000 });
        expect(t.ledger.filter((r) => r.type === "return").map((r) => r.quantity)).toEqual([3, 200]);
    });

    it("gives everything back before a delete, and when the appointment is cancelled", async () => {
        const deleted = await sold();
        await deleted.sync({ release: true });
        expect(deleted.w.stock).toEqual({ a: 10, b: 1000 });
        const cancelled = await sold();
        cancelled.w.appointmentStatus = "cancelled";
        await cancelled.sync({ onlyIfTracked: true });
        expect(cancelled.w.stock).toEqual({ a: 10, b: 1000 });
    });

    it("gives back only the part removed from a bill", async () => {
        const t = await sold();
        t.w.lines = { a: 1 };
        await t.sync({ onlyIfTracked: true });
        expect(t.w.stock).toEqual({ a: 9, b: 1000 });
    });

    it("leaves stock that staff chose to keep out, even if checkout's stock step runs afterwards", async () => {
        const t = await sold();
        t.w.appointmentStatus = "cancelled";
        await t.sync({ fromCheckout: true });
        expect(t.w.stock).toEqual({ a: 7, b: 800 });
    });

    it("never gives back stock the ledger doesn't show the sale took", async () => {
        const t = world({ status: "refunded", lines: { a: 5 }, stock: { a: 10 } });
        await t.sync({ onlyIfTracked: true });
        await t.sync({ release: true });
        expect(t.w.stock).toEqual({ a: 10 });
        expect(t.ledger).toEqual([]);
    });

    it("takes nothing for a sale that was refunded before checkout's stock step ran", async () => {
        const t = world({ status: "refunded", lines: { a: 5 }, stock: { a: 10 } });
        await t.sync();
        expect(t.ledger).toEqual([]);
    });
});

describe("a bill from Bulk Billing Import", () => {
    it("never takes current stock, however it is completed or checked out", async () => {
        const t = world({ status: "completed", imported: true, lines: { a: 3 }, stock: { a: 10 } });
        await t.sync({ shortfall: "clamp" });
        await t.sync({ fromCheckout: true });
        await t.sync();
        t.w.status = "cancelled";
        await t.sync({ onlyIfTracked: true });
        await t.sync({ release: true });
        expect(t.w.stock).toEqual({ a: 10 });
        expect(t.ledger).toEqual([]);
    });

    it("takes only what a later edit adds, and gives only that back", async () => {
        const t = world({ status: "completed", imported: true, lines: { a: 3, b: 1 }, stock: { a: 10, b: 10 } });
        await t.sync({ unitsBefore: new Map([["a", 3]]) });
        await t.sync({ fromCheckout: true });
        expect(t.w.stock).toEqual({ a: 10, b: 9 });
        await t.sync({ release: true });
        expect(t.w.stock).toEqual({ a: 10, b: 10 });
    });
});

describe("products added to a bill (only the change is applied)", () => {
    const before = (units: Record<string, number>) => new Map(Object.entries(units));

    it("takes only the added units, once, however often the bill is saved", async () => {
        const t = world({ status: "completed", lines: { a: 2 }, stock: { a: 10, b: 10 } });
        await t.sync();
        t.w.lines = { a: 5, b: 1 };
        await t.sync({ unitsBefore: before({ a: 2 }) });
        await t.sync({ unitsBefore: before({ a: 5, b: 1 }) });
        await t.sync();
        expect(t.w.stock).toEqual({ a: 5, b: 9 });
        expect(t.ledger.map((r) => [r.product, r.quantity])).toEqual([["a", -2], ["a", -3], ["b", -1]]);
    });

    it("leaves unchanged lines alone on a bill with no stock record", async () => {
        const t = world({ status: "completed", lines: { a: 4, b: 1 }, stock: { a: 10, b: 10 } });
        await t.sync({ unitsBefore: before({ a: 4 }) });
        expect(t.w.stock).toEqual({ a: 10, b: 9 });
    });

    it("gives back no more than the sale took when an unrecorded line is reduced", async () => {
        const t = world({ status: "completed", lines: { a: 1 }, stock: { a: 10 } });
        await t.sync({ unitsBefore: before({ a: 4 }) });
        expect(t.w.stock).toEqual({ a: 10 });
        expect(t.ledger).toEqual([]);
    });
});
