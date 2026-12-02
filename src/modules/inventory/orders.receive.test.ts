// INV: receiving a purchase order is one transaction, and a repeated request adds nothing.
// These use a fake database: they check what is sent and on which connection, not real locking.
const log: string[] = [];
let priorReceipt: any[] = [];
let failOn: RegExp | null = null;

const answer = (sql: string): any[] => {
    if (/FROM orders WHERE id = \$1 AND salon_id = \$2 FOR UPDATE/.test(sql)) return [{ id: "o1", status: "sent", supplier_id: "s1" }];
    if (/FROM order_receiving_log WHERE id/.test(sql)) return priorReceipt;
    if (/FROM order_receiving_log_items WHERE log_id = \$1/.test(sql)) return [{ order_item_id: "i1", product_id: "p1", received_qty: "3.000", damaged_qty: "0", rejected_qty: "0" }];
    if (/FROM order_items oi/.test(sql)) return [{ id: "i1", product_id: "p1", product_name: "Shampoo", qty: "10", received_qty: "0", damaged_qty: "0", rejected_qty: "0", cost_price: "5" }];
    return [{ qty: "10", received_qty: "3", damaged_qty: "0", rejected_qty: "0" }];
};
const run = async (sql: string) => {
    log.push(sql.replace(/\s+/g, " ").trim());
    if (failOn?.test(sql)) throw new Error("forced failure");
    return { rows: answer(sql), rowCount: 1 };
};
const release = jest.fn();
const connect = jest.fn(async () => ({ query: run, release }));

jest.mock("../../config/database", () => ({ __esModule: true, default: { connect: () => connect(), query: jest.fn(async () => ({ rows: [] })) } }));
jest.mock("./purchases.repository", () => ({
    purchasesRepository: {
        // Records that the stock-in was handed the order's own connection.
        createInTransaction: jest.fn(async (client: any) => { await client.query("-- stock in"); return { purchase: { id: "pu1" }, productIds: ["p1"] }; }),
        afterStockAdded: jest.fn(async () => []),
        create: jest.fn(),
        getOrderPaymentSummary: jest.fn(async () => null),
    },
}));
jest.mock("./product-inventory.repository", () => ({ productInventoryRepository: { getRowsByProductIds: jest.fn(async () => []) } }));

import { ordersRepository } from "./orders.repository";
import { purchasesRepository } from "./purchases.repository";

const delivery = (qty = 3) => ({ receipt_id: "r1", items: [{ order_item_id: "i1", received_qty: qty }] });
const receive = (data = delivery()) => {
    jest.spyOn(ordersRepository, "getById").mockResolvedValue({ id: "o1" } as any);
    return ordersRepository.receive("o1", data, "salon1", "user1");
};
const at = (pattern: RegExp) => log.findIndex((s) => pattern.test(s));
const writes = () => log.filter((s) => /^(INSERT|UPDATE|-- stock in)/.test(s));

beforeEach(() => { log.length = 0; priorReceipt = []; failOn = null; jest.clearAllMocks(); });

describe("receiving an order", () => {
    it("saves stock and order progress on one connection, between one BEGIN and one COMMIT", async () => {
        await receive();
        expect(connect).toHaveBeenCalledTimes(1);
        expect(purchasesRepository.create).not.toHaveBeenCalled(); // that one commits by itself
        expect(log.filter((s) => s === "BEGIN" || s === "COMMIT")).toEqual(["BEGIN", "COMMIT"]);
        expect(at(/^BEGIN/)).toBeLessThan(at(/FOR UPDATE/));
        expect(at(/FOR UPDATE/)).toBeLessThan(at(/FROM order_items oi/)); // pending quantity is read under the lock
        for (const step of [/stock in/, /INSERT INTO order_receiving_log \(id/, /UPDATE order_items/, /UPDATE orders SET status/]) {
            expect(at(step)).toBeGreaterThan(at(/FOR UPDATE/));
            expect(at(step)).toBeLessThan(at(/^COMMIT/));
        }
    });

    it.each([["the stock-in", /stock in/], ["the history entry", /INSERT INTO order_receiving_log \(id/], ["the order line", /UPDATE order_items/], ["the order status", /UPDATE orders SET status/]])(
        "rolls everything back when %s fails", async (_name, step) => {
            failOn = step;
            await expect(receive()).rejects.toThrow("forced failure");
            expect(log).toContain("ROLLBACK");
            expect(log).not.toContain("COMMIT");
            expect(release).toHaveBeenCalled();
            expect(purchasesRepository.afterStockAdded).not.toHaveBeenCalled();
        });

    it("adds nothing when the same delivery is sent again", async () => {
        priorReceipt = [{ salon_id: "salon1", order_id: "o1" }];
        await expect(receive()).resolves.toMatchObject({ already_applied: true });
        expect(writes()).toEqual([]);
    });

    it("refuses a used receipt ID with a different quantity", async () => {
        priorReceipt = [{ salon_id: "salon1", order_id: "o1" }];
        await expect(receive(delivery(4))).rejects.toMatchObject({ code: "RECEIPT_ID_REUSED" });
        expect(writes()).toEqual([]);
    });

    it("refuses more than is still pending, before writing anything", async () => {
        await expect(receive(delivery(11))).rejects.toThrow(/only 10 remaining/);
        expect(writes()).toEqual([]);
        expect(log).toContain("ROLLBACK");
    });
});
