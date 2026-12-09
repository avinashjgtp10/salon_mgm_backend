// My Orders: every order with its payment figures in a fixed number of queries. Uses a fake database.
const queries: string[] = [];
let orders: any[] = [];
let purchases: any[] = [];
let payments: any[] = [];

const query = jest.fn(async (sql: string) => {
    queries.push(sql.replace(/\s+/g, " ").trim());
    if (/FROM orders o/.test(sql)) return { rows: orders };
    if (/FROM purchases/.test(sql)) return { rows: purchases };
    if (/FROM supplier_payments/.test(sql)) return { rows: payments };
    return { rows: [] };
});

jest.mock("../../config/database", () => ({ __esModule: true, default: { query: (sql: string, v?: unknown[]) => (query as any)(sql, v), connect: jest.fn() } }));
jest.mock("./purchases.repository", () => ({ purchasesRepository: {} }));
jest.mock("./product-inventory.repository", () => ({ productInventoryRepository: {} }));

import { ordersRepository } from "./orders.repository";

const order = (id: string, status: string, total: number, supplier = "s1") => ({ id, status, total_price: String(total), supplier_id: supplier });

beforeEach(() => { queries.length = 0; orders = []; purchases = []; payments = []; });

describe("ordersRepository.listWithPayments", () => {
    it("returns nothing, and asks only once, when there are no orders", async () => {
        expect(await ordersRepository.listWithPayments("salon1")).toEqual({ data: [], total: 0 });
        expect(queries).toHaveLength(1);
    });

    it("uses a fixed number of queries (4) however many orders there are", async () => {
        orders = Array.from({ length: 50 }, (_, i) => order(`o${i}`, "sent", 100, `s${i % 5}`));
        await ordersRepository.listWithPayments("salon1");
        expect(queries).toHaveLength(4);
    });

    it("an order that was not received yet owes its full price", async () => {
        orders = [order("o1", "sent", 500)];
        const [row] = (await ordersRepository.listWithPayments("salon1")).data;
        expect(row).toMatchObject({ paid_amount: 0, pending_amount: 500, bill_payment_status: "unpaid" });
    });

    it("payments clear a supplier's oldest bills first", async () => {
        orders = [order("o1", "received", 300), order("o2", "received", 400)];
        purchases = [
            { id: "p1", supplier_id: "s1", order_id: "o1", total_amount: "300" },
            { id: "p2", supplier_id: "s1", order_id: "o2", total_amount: "400" },
        ];
        payments = [{ supplier_id: "s1", total_paid: 500 }];
        const rows = Object.fromEntries((await ordersRepository.listWithPayments("salon1")).data.map((r: any) => [r.id, r]));
        expect(rows.o1).toMatchObject({ paid_amount: 300, pending_amount: 0, bill_payment_status: "paid" });
        expect(rows.o2).toMatchObject({ paid_amount: 200, pending_amount: 200, bill_payment_status: "partial" });
    });

    it("one supplier's payments never pay another supplier's orders", async () => {
        orders = [order("o1", "received", 100, "s1"), order("o2", "received", 100, "s2")];
        purchases = [
            { id: "p1", supplier_id: "s1", order_id: "o1", total_amount: "100" },
            { id: "p2", supplier_id: "s2", order_id: "o2", total_amount: "100" },
        ];
        payments = [{ supplier_id: "s1", total_paid: 100 }];
        const rows = Object.fromEntries((await ordersRepository.listWithPayments("salon1")).data.map((r: any) => [r.id, r]));
        expect(rows.o1.bill_payment_status).toBe("paid");
        expect(rows.o2).toMatchObject({ paid_amount: 0, pending_amount: 100, bill_payment_status: "unpaid" });
    });

    it("a received order owes what was billed, not its order price (damaged goods are not billed)", async () => {
        orders = [order("o1", "received", 500)];
        purchases = [{ id: "p1", supplier_id: "s1", order_id: "o1", total_amount: "450" }];
        const [row] = (await ordersRepository.listWithPayments("salon1")).data;
        expect(row.pending_amount).toBe(450);
    });

    it("leaves out wishlist orders when asked to", async () => {
        await ordersRepository.listWithPayments("salon1", { includeDrafts: false });
        expect(queries[0]).toContain("<> 'draft'");
    });
});

describe("ordersRepository.listWithPayments: bills and due date", () => {
    it("gives each order its bills and a due date from the payment terms", async () => {
        orders = [{ ...order("o1", "received", 300), payment_terms_days: 15, supplier_terms_days: 30 }];
        purchases = [{ id: "p1", supplier_id: "s1", order_id: "o1", total_amount: "300", purchase_date: "2026-12-01" }];
        const [row] = (await ordersRepository.listWithPayments("salon1")).data as any[];
        expect(row.purchase_ids).toEqual(["p1"]);
        expect(row.due_date).toBe("2026-12-16"); // the order's own terms win over the supplier's
    });
    it("falls back to the supplier's terms, then to none", async () => {
        orders = [{ ...order("o1", "received", 100), supplier_terms_days: 7 }, { ...order("o2", "received", 100, "s2") }];
        purchases = [
            { id: "p1", supplier_id: "s1", order_id: "o1", total_amount: "100", purchase_date: "2026-12-01" },
            { id: "p2", supplier_id: "s2", order_id: "o2", total_amount: "100", purchase_date: "2026-12-01" },
        ];
        const rows = Object.fromEntries(((await ordersRepository.listWithPayments("salon1")).data as any[]).map((r) => [r.id, r]));
        expect(rows.o1.due_date).toBe("2026-12-08");
        expect(rows.o2.due_date).toBe("2026-12-01");
    });
    it("has no due date and no bills before the order is received", async () => {
        orders = [order("o1", "sent", 100)];
        const [row] = (await ordersRepository.listWithPayments("salon1")).data as any[];
        expect(row.due_date).toBeNull();
        expect(row.purchase_ids).toEqual([]);
    });
});
