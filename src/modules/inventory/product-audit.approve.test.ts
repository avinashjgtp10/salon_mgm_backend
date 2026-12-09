// Approving an audit applies the difference found at counting time to today's stock; it never sets stock to the count.
// A fake database: it checks the figures written, not real locking.
let world: { status: string; item: any; tracked: boolean; corrected: boolean };
const writes: { sql: string; params: any[] }[] = [];
const run = async (sql: string, params: any[] = []) => {
    if (/^\s*(INSERT|UPDATE)/.test(sql)) writes.push({ sql, params });
    if (/FROM product_audits WHERE id = \$1 AND salon_id = \$2 FOR UPDATE/.test(sql)) return { rows: [{ id: "a", status: world.status, name: "Count", branch_id: "b" }] };
    if (/FROM pg_attribute/.test(sql)) return { rows: world.tracked ? [{}] : [] };
    if (/FROM product_audit_items pai\s+JOIN products/.test(sql)) return { rows: [world.item] };
    if (/audit_adjustment_in', 'audit_adjustment_out/.test(sql)) return { rows: world.corrected ? [{}] : [] };
    if (/UPDATE product_audits/.test(sql)) return { rows: [{ id: "a", status: "complete" }] };
    return { rows: [] };
};
jest.mock("../../config/database", () => ({ __esModule: true, default: { query: run, connect: async () => ({ query: run, release() {} }) } }));
jest.mock("./inventory-alerts.service", () => ({ inventoryAlertsService: { checkAndNotify: jest.fn(async () => {}) } }));

import { productAuditRepository } from "./product-audit.repository";

const item = (extra: object) => ({ id: "i", product_id: "p", product_name: "Shampoo", bottle_size: null, reason: "Missing", system_qty: "10", physical_qty: "8", count_stock_base: "10", counted_at: "2026-01-01", amount: "7", ...extra });
const approve = () => productAuditRepository.approveWithAdjustments("a", "salon", "reviewer");
const stockSet = () => writes.find((w) => /UPDATE products SET amount/.test(w.sql))?.params[0];
const ledger = () => writes.find((w) => /INSERT INTO stock_ledger/.test(w.sql))?.params;

beforeEach(() => { writes.length = 0; world = { status: "pending_review", item: item({}), tracked: true, corrected: false }; });

describe("approving a product audit", () => {
    it.each([
        ["sold 3 after counting 2 short", { amount: "7" }, 5, -2],
        ["bought 20 after counting 2 short", { amount: "30" }, 28, -2],
        ["sold 3 after counting 4 extra", { physical_qty: "14", amount: "7" }, 11, 4],
        ["bottles: one short, one sold", { bottle_size: "500", system_qty: "4", physical_qty: "3", count_stock_base: "2000", amount: "1500" }, 1000, -500],
    ])("keeps later movements: %s", async (_name, extra, stock, difference) => {
        world.item = item(extra);
        await approve();
        expect(stockSet()).toBe(stock);
        expect(ledger()).toEqual(expect.arrayContaining([difference, stock, "reviewer"]));
    });

    it("changes nothing when the count matched, whatever happened since", async () => {
        world.item = item({ physical_qty: "10" });
        await approve();
        expect(stockSet()).toBeUndefined();
        expect(ledger()).toBeUndefined();
    });

    it.each([
        ["the database isn't updated yet", () => { world.tracked = false; }, "AUDIT_MIGRATION_NEEDED"],
        ["the count has no snapshot", () => { world.item = item({ count_stock_base: null }); }, "COUNT_SNAPSHOT_MISSING"],
        ["another audit already corrected the product", () => { world.corrected = true; }, "RECOUNT_NEEDED"],
        ["the difference would take stock below zero", () => { world.item = item({ amount: "1" }); }, "RECOUNT_NEEDED"],
        ["it was already approved", () => { world.status = "complete"; }, "INVALID_TRANSITION"],
    ])("refuses and writes nothing when %s", async (_name, arrange, code) => {
        arrange();
        await expect(approve()).rejects.toMatchObject({ code });
        expect(writes).toEqual([]);
    });
});
