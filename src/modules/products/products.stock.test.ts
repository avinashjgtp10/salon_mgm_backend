// INV-001: saving a product must never write its stock.
const query = jest.fn();
jest.mock("../../config/database", () => ({ __esModule: true, default: { query: (...a: unknown[]) => query(...a), connect: jest.fn() } }));

import { EDITABLE_PRODUCT_COLUMNS, productsRepository } from "./products.repository";
import { validateUpdateProduct } from "./products.validator";
import { stockQty, writeStockLedger } from "../inventory/stock-ledger.write";

const validate = (body: Record<string, unknown>) => {
    const req = { body } as any;
    let error: any;
    validateUpdateProduct(req, {} as any, (e?: any) => { error = e; });
    return { body: req.body, error };
};
const sql = () => String(query.mock.calls[0][0]);

beforeEach(() => { query.mockReset(); query.mockResolvedValue({ rows: [{ id: "p1" }] }); });

describe("saving a product", () => {
    it("drops a quantity sent with the details", () => {
        const { body, error } = validate({ name: "Shampoo", amount: 3000 });
        expect(error).toBeUndefined();
        expect(body).toEqual({ name: "Shampoo" });
    });

    it("never writes the stock, even if the repository is handed one", async () => {
        expect(EDITABLE_PRODUCT_COLUMNS.has("amount")).toBe(false);
        await productsRepository.update("p1", { name: "Shampoo", amount: 3000 }, "s1");
        expect(sql()).toContain("name = $1");
        expect(sql().split("RETURNING")[0]).not.toMatch(/\bamount\b/);
        expect(query.mock.calls[0][1]).toEqual(["Shampoo", "p1", "s1"]);
    });

    it("keeps unknown request field names out of the SQL", async () => {
        await productsRepository.update("p1", { name: "A", salon_id: "other", "amount = 0, name": "x" } as any, "s1");
        expect(sql()).not.toMatch(/salon_id = \$1|amount = 0/);
        expect(query.mock.calls[0][1]).toEqual(["A", "p1", "s1"]);
    });

    it("changes the unit only while there is no stock", async () => {
        await productsRepository.update("p1", { measure_unit: "g" }, "s1");
        expect(sql()).toMatch(/COALESCE\(amount, 0\) = 0/);
        query.mockResolvedValueOnce({ rows: [] });
        await expect(productsRepository.update("p1", { measure_unit: "g" }, "s1")).rejects.toMatchObject({ statusCode: 409, code: "UNIT_CHANGE_WITH_STOCK" });
    });
});

describe("unit size", () => {
    it("is checked inside the same update, and may always stay as it is", async () => {
        await productsRepository.update("p1", { bottle_size: 500 }, "s1");
        expect(sql()).toMatch(/bottle_size IS NOT DISTINCT FROM \$4::numeric OR COALESCE\(amount, 0\) = 0/);
        expect(query.mock.calls[0][1]).toEqual([500, "p1", "s1", 500]);
    });
});

describe("writing the Stock Ledger", () => {
    const entry = { salonId: "s1", productId: "p1", type: "usage" as const, quantity: -0.125, balanceAfter: 99.875, branchId: "b1" };

    it("keeps three decimals and only removes floating-point noise", () => {
        expect(stockQty(99.875)).toBe(99.875);
        expect(stockQty(0.1 + 0.2)).toBe(0.3);
        expect(stockQty(-0.125)).toBe(-0.125);
    });

    it("writes the real movement and nothing when nothing moved", async () => {
        await writeStockLedger({ query } as any, entry);
        expect(query.mock.calls[0][1]).toEqual(["s1", "b1", "p1", "usage", null, -0.125, null, 99.875, "Used for a service", null, null, null]);
        query.mockClear();
        await writeStockLedger({ query } as any, { ...entry, quantity: 0 });
        expect(query).not.toHaveBeenCalled();
    });

    it("refuses, so the stock change is rolled back, when there is no branch to record it against", async () => {
        query.mockResolvedValueOnce({ rows: [] });
        await expect(writeStockLedger({ query } as any, { ...entry, branchId: null })).rejects.toMatchObject({ code: "NO_BRANCH" });
        expect(query).toHaveBeenCalledTimes(1);
    });
});
