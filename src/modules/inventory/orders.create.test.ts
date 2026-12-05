// A repeated "create order" request makes one order. Uses a fake database: it checks what is sent, not real locking.
const log: string[] = [];
let existing: any[] = [];

const run = async (sql: string) => {
    log.push(sql.replace(/\s+/g, " ").trim());
    if (/SELECT \* FROM orders WHERE id/.test(sql)) return { rows: existing };
    if (/SELECT \* FROM order_items/.test(sql)) return { rows: [{ product_id: "p1", qty: "3.000", cost_price: "5.00" }] };
    if (/RETURNING next_order_seq/.test(sql)) return { rows: [{ seq: 7 }] };
    return { rows: [{ id: "new", total_tax: "0" }] };
};

jest.mock("../../config/database", () => ({ __esModule: true, default: { connect: async () => ({ query: run, release: jest.fn() }), query: jest.fn() } }));
jest.mock("./purchases.repository", () => ({ purchasesRepository: {} }));
jest.mock("./product-inventory.repository", () => ({ productInventoryRepository: {} }));

import { ordersRepository } from "./orders.repository";

const order = (qty = 3) => ({
    request_id: "11111111-1111-4111-8111-111111111111", supplier_id: "s1", tax_type: "exclusive" as const,
    items: [{ product_id: "p1", qty, cost_price: 5, selling_price: 8 }],
});
const inserted = () => log.some((s) => /^INSERT INTO orders/.test(s));
const saved = { id: order().request_id, salon_id: "salon1", supplier_id: "s1", order_number: "PO-0001" };

beforeEach(() => { log.length = 0; existing = []; });

describe("creating an order with a request id", () => {
    it("creates it the first time", async () => {
        await ordersRepository.create(order(), "salon1", "user1");
        expect(inserted()).toBe(true);
    });

    it("returns the saved order when the request is repeated", async () => {
        existing = [saved];
        const result = await ordersRepository.create(order(), "salon1", "user1");
        expect(result.order_number).toBe("PO-0001");
        expect(inserted()).toBe(false);
    });

    it("refuses the same id with different products, or from another salon", async () => {
        existing = [saved];
        await expect(ordersRepository.create(order(4), "salon1", "user1")).rejects.toMatchObject({ code: "ORDER_ALREADY_SAVED" });
        await expect(ordersRepository.create(order(), "salon2", "user1")).rejects.toMatchObject({ code: "ORDER_ALREADY_SAVED" });
        expect(inserted()).toBe(false);
    });
});
