// The slicing / continuing behaviour of the bulk-billing import, with the database replaced by in-memory fakes.
const batch: { record: any } = { record: null };
const sales: string[] = [];
let failSaleWith: Error | null = null;

jest.mock("../../config/database", () => ({ __esModule: true, default: { query: jest.fn(async (sql: string) => {
    if (sql.includes("FROM clients")) return { rows: [{ id: "c1", full_name: "Client A", phone_number: "9876543210" }] };
    if (sql.includes("FROM staff")) return { rows: [{ id: "s1", first_name: "Staff", last_name: "A" }] };
    if (sql.includes("FROM services")) return { rows: [{ id: "v1", name: "Haircut" }] };
    return { rows: [] };
}) }, safeQuery: jest.fn() }));
jest.mock("../../config/logger", () => ({ __esModule: true, default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock("./sales.import.batch", () => ({
    withImportLock: (_s: string, _h: string, work: () => unknown) => work(),
    importBatches: {
        find: async () => batch.record && { id: "b1", totalRows: batch.record.total, processed: batch.record.ok + batch.record.failed, failed: batch.record.failed },
        create: async (b: any) => { batch.record = { total: b.totalRows, ok: 0, failed: 0 }; return "b1"; },
        rowImported: async () => { batch.record.ok++; },
        rowFailed: async () => { batch.record.failed++; },
        dropIfNothingSaved: async () => { if (batch.record?.ok === 0) batch.record = null; },
    },
}));
jest.mock("./sales.repository", () => ({ salesRepository: {
    create: async (d: any, _by: string, _shortfall: string, importBatchId?: string) => {
        if (failSaleWith) throw failSaleWith;
        if (importBatchId !== "b1") throw new Error("an imported bill must be marked, or it would take current stock");
        sales.push(d.created_at);
        return { id: `sale${sales.length}`, invoice_number: "INV-1" };
    },
    findItemsBySaleId: async () => [],
} }));
jest.mock("../payments/payments.repository", () => ({ paymentsRepository: { create: async () => ({}) } }));
jest.mock("../commission/commissionCalculation.service", () => ({ commissionCalculationService: { calculateForSale: async () => {} } }));
jest.mock("../tips/tipCalculation.service", () => ({ tipCalculationService: { earnForSale: async () => {} } }));
jest.mock("../clients/clients.service", () => ({ clientsService: { create: async () => ({ id: "c2" }) } }));
jest.mock("../salons/salons.repository", () => ({ salonsRepository: { findById: async () => ({ country: "IN" }) } }));
jest.mock("../staff/staff.repository", () => ({ staffRepository: {} }));
jest.mock("../roles/roles.repository", () => ({ rolesRepository: {} }));
jest.mock("../roles/roles.service", () => ({ ensureDefaultRole: async () => "r1" }));
jest.mock("../appointments/appointments.service", () => ({ appointmentsService: { create: async () => ({ id: "a1" }) } }));
jest.mock("../appointments/appointments.repository", () => ({ appointmentsRepository: { deleteById: async () => {} } }));

import { salesImportService } from "./sales.import";

const line = (day: number, item = "Haircut") => `0${day}-01-2025,Client A,9876543210,Staff A,${item},500`;
const file = Buffer.from(["Date *,Client *,Client Phone *,Staff *,Service/Product *,Amount *", line(1), line(2), line(3, "Unknown"), line(4), line(5)].join("\n"));
const run = (dry_run = false, batch_size?: number) =>
    salesImportService.importSales({ file, filename: "bills.csv", salonId: "salon", requesterUserId: "u", dry_run, batch_size });

beforeEach(() => { batch.record = null; sales.length = 0; failSaleWith = null; });

describe("bulk billing import in slices", () => {
    it("imports every row exactly once, then refuses the same file", async () => {
        const first = await run(false, 2);
        expect(first).toMatchObject({ total: 5, success: 2, next_row: 2, done: false, already_processed: 0 });
        const second = await run(false, 2);
        expect(second).toMatchObject({ success: 1, failed: 1, next_row: 4, done: false, already_processed: 2 });
        expect(second.issues[0].row).toBe(4); // the row number in the file, not within the slice
        const third = await run(false, 2);
        expect(third).toMatchObject({ success: 1, next_row: 5, done: true });
        expect(sales).toEqual(["2025-01-01", "2025-01-02", "2025-01-04", "2025-01-05"]);
        expect(await run(false, 2)).toMatchObject({ duplicate_batch: true, success: 0 });
    });

    it("stops on a lost connection without counting the row, and continues from it", async () => {
        await run(false, 2);
        failSaleWith = new Error("Connection terminated unexpectedly");
        await expect(run(false, 2)).rejects.toMatchObject({ code: "IMPORT_INTERRUPTED" });
        expect(batch.record).toMatchObject({ ok: 2, failed: 1 }); // rows 1-2 saved, row 3 rejected, row 4 interrupted
        failSaleWith = null;
        expect(await run(true)).toMatchObject({ duplicate_batch: false, already_processed: 3, already_failed: 1, success: 2, failed: 0 });
        expect(await run()).toMatchObject({ success: 2, failed: 0, done: true });
        expect(sales).toHaveLength(4);
    });

    it("keeps a file importable when nothing from it was saved", async () => {
        failSaleWith = new Error("bad row");
        expect(await run()).toMatchObject({ success: 0, failed: 5, done: true });
        expect(batch.record).toBeNull();
    });
});
