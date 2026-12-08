// Supplier bills, payments, filters, counting and repeated adjustments. A fake database: it checks what would be sent
// to it, not real locking.
let sqlLog: { sql: string; params: any[] }[] = [];
let answer: (sql: string, params: any[]) => any[] = () => [];
const run = async (sql: string, params: any[] = []) => {
    sqlLog.push({ sql, params });
    const rows = answer(sql, params);
    return { rows, rowCount: rows.length };
};
jest.mock("../../config/database", () => ({ __esModule: true, default: { query: run, connect: async () => ({ query: run, release() {} }) } }));
jest.mock("./inventory-alerts.service", () => ({ inventoryAlertsService: { checkAndNotify: jest.fn(async () => {}) } }));

import { deliveryLine, priceChange } from "./bill-math";
import { suppliersRepository } from "./inventory.repository";
import { supplierPaymentsRepository } from "./supplier-payments.repository";
import { supplierPaymentsService } from "./supplier-payments.service";
import { anyOf, stockLedgerRepository } from "./stock-ledger.repository";
import { ordersRepository } from "./orders.repository";

const wrote = () => sqlLog.filter((q) => /^\s*(INSERT|UPDATE|DELETE)/.test(q.sql));
beforeEach(() => { sqlLog = []; answer = () => []; });

describe("the bill of a delivery", () => {
    // 10 ordered at 100 with 10% off and 18% tax: 900 + 162
    const line = { cost_price: "100", discount_percent: "10", total_cost_wo_tax: "900", total_tax: "162" };

    it("applies the order's discount and tax to what arrives", () => {
        expect(deliveryLine(line, 10)).toEqual({ purchase_price: 90, tax_percent: 18, line_total: 1062 });
        expect(deliveryLine(line, 4).line_total).toBe(424.8);
    });
    it("uses a cost typed at delivery", () => {
        expect(deliveryLine(line, 10, 120)).toEqual({ purchase_price: 108, tax_percent: 18, line_total: 1274.4 });
        expect(priceChange(line, 10, 120)).toEqual({ preTax: 180, tax: 32.4 });
    });
    it("adds nothing to an order without tax or discount", () => {
        expect(deliveryLine({ cost_price: "5" }, 3)).toEqual({ purchase_price: 5, tax_percent: 0, line_total: 15 });
    });
});

describe("supplier balances", () => {
    it("fall due after the payment terms, not the day after the bill", async () => {
        await suppliersRepository.listAllWithBalance("salon");
        expect(sqlLog[0].sql).toMatch(/purchase_date \+ COALESCE\(o\.payment_terms_days, sup\.payment_terms_days, 0\)/);
        expect(sqlLog[0].sql).toMatch(/MIN\(due_on\)/);
    });
});

describe("supplier payments", () => {
    const previous = { id: "p", supplier_id: "s", salon_id: "salon", amount: "100", created_at: "2026-01-01" };
    afterEach(() => jest.restoreAllMocks());

    it("can't be changed before the database keeps their history", async () => {
        answer = (sql) => (/to_regclass/.test(sql) ? [{ present: false }] : []);
        await expect(supplierPaymentsRepository.change(previous, null, "u")).rejects.toMatchObject({ code: "PAYMENT_MIGRATION_NEEDED" });
        expect(wrote()).toEqual([]);
    });

    it("keeps what a deleted payment was", async () => {
        answer = (sql) => (/to_regclass/.test(sql) ? [{ present: true }] : /^DELETE/.test(sql) ? [previous] : []);
        await supplierPaymentsRepository.change(previous, null, "u");
        const history = wrote().find((q) => /supplier_payment_history/.test(q.sql));
        expect(history?.params).toEqual(["salon", "s", "p", "delete", JSON.stringify(previous), null, "u"]);
    });

    it("can't be raised above what is owed", async () => {
        jest.spyOn(supplierPaymentsRepository, "findById").mockResolvedValue(previous as any);
        jest.spyOn(suppliersRepository, "findByIdWithBalance").mockResolvedValue({ due_amount: 50 } as any);
        const change = jest.spyOn(supplierPaymentsRepository, "change");
        await expect(supplierPaymentsService.change({
            supplierId: "s", paymentId: "p", requesterUserId: "u", salonId: "salon",
            body: { amount: 151, payment_date: "2026-01-02", payment_method: "cash" },
        })).rejects.toMatchObject({ statusCode: 400 });
        expect(change).not.toHaveBeenCalled();
    });
});

describe("Stock Ledger", () => {
    it("matches any of the values ticked in a filter", () => {
        const conditions: string[] = [];
        const values: unknown[] = [];
        expect(anyOf(conditions, values, 2, "sl.branch_id::text", "a,b")).toBe(3);
        expect(conditions).toEqual(["sl.branch_id::text = ANY($2::text[])"]);
        expect(values).toEqual([["a", "b"]]);
        expect(anyOf(conditions, values, 3, "sl.created_by::text", undefined)).toBe(3);
    });

    it("applies a repeated adjustment only once", async () => {
        answer = (sql) => /FROM products/.test(sql) ? [{ id: "pr", amount: "10" }]
            : /pg_attribute/.test(sql) ? [{}]
            : /request_id = \$2/.test(sql) ? [{ id: "e", product_id: "pr", transaction_type: "damage", quantity: "-2" }]
            : [{ id: "e" }];
        await stockLedgerRepository.create({ request_id: "r", branch_id: "b", product_id: "pr", transaction_type: "damage", quantity: 2 } as any, "u", "salon");
        expect(wrote()).toEqual([]);
    });
});

describe("verifying an order", () => {
    const send = (items: any[]) => ordersRepository.verify("o", { items } as any, "salon");
    const line = (qty: number) => ({ order_item_id: "i1", received_qty: qty });

    it("refuses the same line twice in one request", async () => {
        await expect(send([line(6), line(6)])).rejects.toMatchObject({ statusCode: 400 });
        expect(sqlLog).toEqual([]);
    });

    it("counts what was already received as accounted for, under the order's lock", async () => {
        answer = (sql) => /FOR UPDATE/.test(sql) ? [{ status: "sent" }]
            : /FROM order_items oi/.test(sql) ? [{ id: "i1", qty: "10", verified_qty: "0", verified_damaged_qty: "0", received_qty: "7", damaged_qty: "0" }] : [];
        await expect(send([line(4)])).rejects.toMatchObject({ statusCode: 400 });
        expect(wrote()).toEqual([]);
    });
});
