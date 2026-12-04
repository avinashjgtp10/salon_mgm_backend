// A manual stock adjustment saves the reason picked on screen, and refuses reasons that aren't supported.
// The real service, movement and ledger code run on a fake database, to see exactly what is stored.
const written: { sql: string; params: any[] }[] = [];
const run = async (sql: string, params: any[] = []) => {
    if (/^\s*INSERT/.test(sql)) written.push({ sql, params });
    if (/SELECT name, amount FROM products/.test(sql)) return { rows: [{ name: "Colour", amount: 100 }] };
    if (/UPDATE products SET amount/.test(sql)) return { rows: [{ amount: 100 + params[0] }] };
    return { rows: [] };
};
jest.mock("../../config/database", () => ({ __esModule: true, default: { query: run, connect: async () => ({ query: run, release() {} }) }, safeQuery: (f: any) => f() }));
jest.mock("./inventory-alerts.service", () => ({ inventoryAlertsService: { checkAndNotify: jest.fn(async () => {}) } }));
jest.mock("../products/products.repository", () => ({ productsRepository: { findById: jest.fn(async () => ({ id: "p1", measure_unit: "ml" })) } }));

import { consumableInventoryService } from "./consumable-inventory.service";

const adjust = (body: Record<string, unknown>) =>
    consumableInventoryService.adjustStock({ productId: "p1", salonId: "salon", userId: "user", body: { qty: 5, branch_id: "branch", ...body } as any });
const stored = (table: string) => written.find((w) => w.sql.includes(`INSERT INTO ${table}`))!.params;

beforeEach(() => { written.length = 0; });

describe("stock adjustment reason", () => {
    it.each([
        ["purchase", "increase", "purchase", "Purchase"],
        ["damage", "decrease", "damage", "Damage"],
        ["expired", "decrease", "expired", "Expired"],
        ["manual_correction", "increase", "adjustment_in", "Manual correction"],
        ["manual_correction", "decrease", "adjustment_out", "Manual correction"],
    ])("saves %s (%s) in the ledger and the stock history", async (reason, direction, type, label) => {
        await adjust({ reason, direction });
        const ledger = stored("stock_ledger");
        expect(ledger).toContain(type);
        expect(ledger).toContain(label);
        expect(stored("stock_movements")[4]).toBe(`${label} · Adjustment (manual)`);
    });

    it("keeps the note typed with the reason", async () => {
        await adjust({ reason: "damage", direction: "decrease", note: "  bottle broke  " });
        expect(stored("stock_ledger")).toContain("Damage: bottle broke");
    });

    it.each([
        [{ reason: "stolen", direction: "decrease" }, /reason must be one of/],
        [{ reason: "constructor", direction: "decrease" }, /reason must be one of/],
        [{ direction: "decrease" }, /reason must be one of/],
        [{ reason: "purchase", direction: "decrease" }, /"Purchase" can only be used when stock is added/],
        [{ reason: "damage", direction: "increase" }, /"Damage" can only be used when stock is removed/],
        [{ reason: "expired", direction: "increase" }, /"Expired" can only be used when stock is removed/],
        [{ reason: "damage", direction: "sideways" }, /direction must be/],
        [{ reason: "damage", direction: "decrease", note: 42 }, /note must be text/],
        [{ reason: "damage", direction: "decrease", note: "x".repeat(501) }, /note must be text/],
        [{ reason: "damage", direction: "decrease", qty: 0 }, /qty must be a positive number/],
    ])("refuses %j and saves nothing", async (body, message) => {
        await expect(adjust(body)).rejects.toMatchObject({ statusCode: 400, message: expect.stringMatching(message) });
        expect(written).toEqual([]);
    });
});
