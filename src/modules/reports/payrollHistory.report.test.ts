// Payroll History Report: Commission and Tips must be the Payroll page's live figures, not the zeros stored on payroll_entries.
const mockRows = jest.fn();
const mockFilters = jest.fn();
const mockSummary = jest.fn();

jest.mock("./reports.repository", () => ({
    reportsRepository: {
        getPayrollHistoryReportRows: (...a: unknown[]) => mockRows(...a),
        getPayrollHistoryFiltersAvailable: (...a: unknown[]) => mockFilters(...a),
    },
}));
jest.mock("../payroll/payroll.service", () => ({
    payrollService: { getStaffSummary: (...a: unknown[]) => mockSummary(...a) },
}));

import { reportsService } from "./reports.service";

const row = (o: Record<string, unknown> = {}) => ({
    id: "e1", staff_id: "st1", staff_name: "Asha", staff_designation: null, period_type: "custom",
    period_start: "2026-11-01", period_end: "2026-11-30",
    base_salary: 0, commission: 0, tips: 0, bonus: 0, salary_advance: 0, deductions: 0,
    net_pay: 0, paid_amount: 0, pending_amount: 0, payment_status: "unpaid", payment_method: null, payment_date: null, ...o,
});
const summary = (o: Record<string, unknown> = {}) => ({
    staff_id: "st1", base_salary: 20000, commission_total: 3500, tips_total: 750, bonus: 500, deductions: 200, salary_advance: 300,
    net_salary: 24250, status: "draft", ...o,
});

beforeEach(() => {
    mockRows.mockReset(); mockFilters.mockReset(); mockSummary.mockReset();
    mockFilters.mockResolvedValue({ staff: [] });
});

describe("getPayrollHistoryReport", () => {
    it("shows live Commission, Tips, Base and Net instead of the stored zeros", async () => {
        mockRows.mockResolvedValue({ items: [row()], pagination: {} });
        mockSummary.mockResolvedValue([summary()]);
        const res = await reportsService.getPayrollHistoryReport("salon", { start_date: "2026-11-01", end_date: "2026-11-30" });
        expect(res.rows[0]).toMatchObject({ base_salary: 20000, commission: 3500, tips: 750, net_pay: 24250, pending_amount: 24250, payment_status: "unpaid" });
        expect(res.stats).toEqual({ total_entries: 1, total_net_payroll: 24250, total_paid: 0, total_pending: 24250 });
    });

    it("asks for each period only once", async () => {
        mockRows.mockResolvedValue({ items: [row({ id: "a" }), row({ id: "b", staff_id: "st2" })], pagination: {} });
        mockSummary.mockResolvedValue([summary(), summary({ staff_id: "st2" })]);
        await reportsService.getPayrollHistoryReport("salon", {});
        expect(mockSummary).toHaveBeenCalledTimes(1);
        expect(mockSummary).toHaveBeenCalledWith("salon", "2026-11-01", "2026-11-30");
    });

    it("keeps a period that was paid through Pay as Paid", async () => {
        mockRows.mockResolvedValue({ items: [row({ paid_amount: 24000 })], pagination: {} });
        mockSummary.mockResolvedValue([summary({ status: "paid" })]);
        const res = await reportsService.getPayrollHistoryReport("salon", {});
        expect(res.rows[0]).toMatchObject({ payment_status: "paid", pending_amount: 0, commission: 3500, tips: 750 });
    });

    it("marks a part-payment as partial", async () => {
        mockRows.mockResolvedValue({ items: [row({ paid_amount: 10000 })], pagination: {} });
        mockSummary.mockResolvedValue([summary()]);
        const res = await reportsService.getPayrollHistoryReport("salon", {});
        expect(res.rows[0]).toMatchObject({ payment_status: "partial", pending_amount: 14250 });
    });

    it("filters by the corrected payment status, and pages after filtering", async () => {
        mockRows.mockResolvedValue({ items: [row({ id: "a" }), row({ id: "b", paid_amount: 24250 }), row({ id: "c" })], pagination: {} });
        mockSummary.mockResolvedValue([summary()]);
        const res = await reportsService.getPayrollHistoryReport("salon", { payment_statuses: ["unpaid"], page: 2, limit: 1 });
        expect(res.pagination).toMatchObject({ total: 2, page: 2, limit: 1, total_pages: 2 });
        expect(res.rows.map((r) => r.id)).toEqual(["c"]);
        // The payment-status filter is applied after correcting the rows, never in the database query.
        expect(mockRows.mock.calls[0][1]).toMatchObject({ payment_status: undefined, payment_statuses: undefined, is_export: true });
    });

    it("keeps the stored figures for a staff member the payroll page does not list, and survives a failed period", async () => {
        mockRows.mockResolvedValue({ items: [row({ commission: 10 })], pagination: {} });
        mockSummary.mockRejectedValue(new Error("boom"));
        const res = await reportsService.getPayrollHistoryReport("salon", {});
        expect(res.rows[0].commission).toBe(10);
    });

    it("returns every row for an export", async () => {
        mockRows.mockResolvedValue({ items: [row({ id: "a" }), row({ id: "b" }), row({ id: "c" })], pagination: {} });
        mockSummary.mockResolvedValue([summary()]);
        const res = await reportsService.getPayrollHistoryReport("salon", { is_export: true, limit: 1 });
        expect(res.rows).toHaveLength(3);
    });
});
