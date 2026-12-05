// INV-051 to 059 and INV-020. A fake database: it checks what would be sent to it, not real locking.
let sqlLog: { sql: string; params: any[] }[] = [];
let answer: (sql: string, params: any[]) => any[] = () => [];
const run = async (sql: string, params: any[] = []) => {
    sqlLog.push({ sql, params });
    const rows = answer(sql, params);
    return { rows, rowCount: rows.length };
};
jest.mock("../../config/database", () => ({ __esModule: true, default: { query: run, connect: async () => ({ query: run, release() {} }) } }));
jest.mock("./inventory-alerts.service", () => ({ inventoryAlertsService: { checkAndNotify: jest.fn(async () => {}) } }));

import { suppliersRepository, stockMovementsRepository } from "./inventory.repository";
import { validateUpdateSupplier } from "./inventory.validator";
import { appointmentConsumablesService, consumableUsageService } from "./inventory.service";
import { productAuditRepository } from "./product-audit.repository";
import { productAuditService } from "./product-audit.service";
import { assertSalonLinks } from "./salon-links";
import { ordersRepository } from "./orders.repository";

const SALON = "11111111-1111-4111-8111-111111111111";
const ID = "22222222-2222-4222-8222-222222222222";
const validate = (body: any) => new Promise<any>((resolve) => validateUpdateSupplier({ body } as any, {} as any, ((err: any) => resolve(err ?? null)) as any));
const wrote = () => sqlLog.filter((q) => /^\s*(INSERT|UPDATE|DELETE)/.test(q.sql));

beforeEach(() => { sqlLog = []; answer = () => []; });

describe("supplier updates", () => {
    it.each([
        ["SQL in a field name", { "name = 'x', salon_id": "y" }],
        ["a field that doesn't exist", { is_admin: true }],
    ])("refuses %s", async (_name, body) => {
        expect(await validate(body)).toMatchObject({ statusCode: 400 });
    });

    it("drops fields only the server sets", async () => {
        const body = { name: "A", salon_id: "other", id: "x", supplier_code: "y" };
        expect(await validate(body)).toBeNull();
        expect(body).toEqual({ name: "A" });
    });

    it("never puts an unlisted name into the SQL", async () => {
        answer = () => [{ id: ID }];
        await suppliersRepository.update(ID, { name: "A", "salon_id = salon_id, notes": "x", salon_id: "other" } as any, SALON);
        expect(sqlLog[0].sql).toMatch(/SET name = \$1, updated_at = NOW\(\)/);
        expect(sqlLog[0].params).toEqual(["A", ID, SALON]);
    });
});

describe("linked records", () => {
    it("refuses another salon's id", async () => {
        await expect(assertSalonLinks(SALON, { suppliers: [ID] })).rejects.toMatchObject({ statusCode: 404, code: "SUPPLIER_NOT_FOUND" });
        expect(sqlLog[0].params).toEqual([[ID], SALON]);
    });
    it("accepts the salon's own, listed twice, and skips empty ones", async () => {
        answer = () => [{ id: ID }];
        await assertSalonLinks(SALON, { products: [ID, ID.toUpperCase(), null, ""], branches: [undefined] });
        expect(sqlLog).toHaveLength(1);
    });
});

describe("consumable usage", () => {
    it.each([-5, 0, Number.NaN, "3"])("refuses a quantity of %p", async (qty) => {
        await expect(consumableUsageService.save({ requesterUserId: "u", salonId: SALON, body: { branch_id: ID, items: [{ product_id: ID, qty }] } as any }))
            .rejects.toMatchObject({ statusCode: 400 });
        expect(wrote()).toEqual([]);
    });

    it("a negative figure on an appointment gives back no more than was used", () => {
        const row = { service_row_id: "r", product_id: "p", actual_qty: 10 } as any;
        expect(appointmentConsumablesService.computeDelta([row], [{ ...row, actual_qty: -100 }]).toRestore[0].qty).toBe(10);
    });
});

describe("stock movements", () => {
    const movement = { branch_id: ID, product_id: ID, movement_type: "out", quantity: 3 } as any;
    const stock = (amount: number) => (sql: string) =>
        /FROM products/.test(sql) ? [{ amount }] : /FROM branches/.test(sql) ? [{ id: ID }] : [{ id: "m" }];

    it("changes the stock and writes the Stock Ledger", async () => {
        answer = stock(10);
        await stockMovementsRepository.create(movement, "u", SALON);
        expect(wrote().find((q) => /UPDATE products/.test(q.sql))?.params).toEqual([7, ID]);
        expect(wrote().some((q) => /INSERT INTO stock_ledger/.test(q.sql))).toBe(true);
    });
    it("refuses to take more than there is, writing nothing", async () => {
        answer = stock(2);
        await expect(stockMovementsRepository.create(movement, "u", SALON)).rejects.toMatchObject({ code: "QUANTITY_EXCEEDS_STOCK" });
        expect(wrote()).toEqual([]);
    });
    it("refuses a type that doesn't say which way stock goes", async () => {
        await expect(stockMovementsRepository.create({ ...movement, movement_type: "adjustment" }, "u", SALON)).rejects.toMatchObject({ code: "USE_STOCK_LEDGER" });
    });
});

describe("deleting a purchase order", () => {
    it("is refused once stock has been received", async () => {
        answer = (sql) => (/^SELECT 1 FROM orders/.test(sql) ? [{}] : []);
        await expect(ordersRepository.delete(ID, SALON)).rejects.toMatchObject({ code: "ORDER_HAS_RECEIPTS" });
        expect(sqlLog[0].sql).toMatch(/NOT EXISTS/);
    });
    it("says not found for an order that isn't this salon's", async () => {
        await expect(ordersRepository.delete(ID, SALON)).resolves.toBe(false);
    });
});

describe("product audits", () => {
    afterEach(() => jest.restoreAllMocks());

    it("stops the signed-in auditor approving by naming someone else as reviewer", async () => {
        jest.spyOn(productAuditRepository, "getById").mockResolvedValue({ status: "pending_review", auditor_id: "me", auditor_staff_id: null } as any);
        jest.spyOn(productAuditRepository, "findStaff").mockResolvedValue({ id: "other", user_id: "them", is_active: true });
        jest.spyOn(productAuditRepository, "staffIdForUser").mockResolvedValue(null);
        const approve = jest.spyOn(productAuditRepository, "approveWithAdjustments");
        await expect(productAuditService.approve({ auditId: "a", salonId: SALON, reviewerId: "me", requestedReviewerStaffId: "other" }))
            .rejects.toMatchObject({ code: "SELF_REVIEW_NOT_ALLOWED" });
        expect(approve).not.toHaveBeenCalled();
    });

    it("a rejection arriving after an approval changes nothing", async () => {
        await expect(productAuditRepository.transitionStatus("a", SALON, "pending_review", { status: "rejected" }))
            .rejects.toMatchObject({ code: "INVALID_TRANSITION" });
        expect(sqlLog[0].sql).toMatch(/AND status = \$7/);
    });

    it("won't delete a completed audit", async () => {
        await expect(productAuditRepository.delete("a", SALON)).rejects.toMatchObject({ code: "AUDIT_COMPLETE" });
        expect(sqlLog[0].sql).toMatch(/status <> 'complete'/);
    });
});
