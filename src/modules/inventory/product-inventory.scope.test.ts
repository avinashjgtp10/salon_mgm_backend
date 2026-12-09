// Product Inventory lists resale stock only; ordering stock can also list consumable-only products (opt in).
const query = jest.fn(async () => ({ rows: [{ count: "0" }] }));
jest.mock("../../config/database", () => ({ __esModule: true, default: { query: (...a: unknown[]) => (query as any)(...a) } }));
jest.mock("./product-suppliers.repository", () => ({ productSuppliersRepository: {} }));

import { productInventoryRepository } from "./product-inventory.repository";

const countSql = () => String((query.mock.calls[0] as unknown[])[0]).replace(/\s+/g, " ");
beforeEach(() => query.mockClear());

describe("product inventory scope", () => {
    it("lists only retail / both products by default", async () => {
        await productInventoryRepository.list({}, "s1");
        expect(countSql()).toContain("IN ('retail', 'both')");
    });

    it("also lists consumable-only products when ordering stock asks for them", async () => {
        await productInventoryRepository.list({ include_consumables: true }, "s1");
        expect(countSql()).not.toContain("IN ('retail', 'both')");
        expect(countSql()).toContain("p.salon_id = $1 AND TRUE");
    });

    it("still hides deactivated products either way", async () => {
        await productInventoryRepository.list({ include_consumables: true }, "s1");
        expect(countSql()).toContain("COALESCE(p.is_active, TRUE) = TRUE");
    });

    it("offers consumable products' categories and brands to the filters only when asked", async () => {
        query.mockResolvedValue({ rows: [] } as any);
        await productInventoryRepository.filterOptions("s1");
        expect(String((query.mock.calls[0] as unknown[])[0])).toContain("IN ('retail', 'both')");
        query.mockClear();
        await productInventoryRepository.filterOptions("s1", { includeConsumables: true });
        expect(String((query.mock.calls[0] as unknown[])[0])).not.toContain("IN ('retail', 'both')");
    });
});
