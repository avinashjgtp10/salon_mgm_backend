// Super Admin's plan list: the current duration options, not the old monthly / quarterly / yearly rows.
const query = jest.fn();
jest.mock("../../config/database", () => ({ __esModule: true, default: { query: (...a: unknown[]) => query(...a), connect: jest.fn() } }));
jest.mock("../subscription-pricing/billing-schema", () => ({ billingSchemaReady: jest.fn(async () => true) }));
jest.mock("../subscription-billing/plan-tier", () => ({ dbDate: jest.fn(), tierOfPlan: jest.fn() }));

import { salonSubscriptionRepository as repo } from "./salon-subscription.repository";

beforeEach(() => query.mockReset());

describe("listActivePlans", () => {
    it("offers duration options (and tier-less custom plans), never the fixed monthly / quarterly / yearly rows", async () => {
        query.mockResolvedValueOnce({ rows: [{ id: "t3" }] });
        expect(await repo.listActivePlans()).toEqual([{ id: "t3" }]);
        const sql = String(query.mock.calls[0][0]).replace(/\s+/g, " ");
        expect(sql).toContain("duration_value IS NOT NULL AND is_archived = FALSE");
        expect(sql).toContain("OR tier IS NULL");
        expect(sql).not.toMatch(/duration-%/);
    });

    it("returns the duration fields the screen needs to build the end date", async () => {
        query.mockResolvedValueOnce({ rows: [] });
        await repo.listActivePlans();
        expect(String(query.mock.calls[0][0])).toMatch(/tier, duration_label, duration_value, duration_unit/);
    });

    it("falls back to the old list only when the duration columns are missing", async () => {
        query.mockRejectedValueOnce(Object.assign(new Error("column does not exist"), { code: "42703" }));
        query.mockResolvedValueOnce({ rows: [{ id: "old" }] });
        expect(await repo.listActivePlans()).toEqual([{ id: "old" }]);
        expect(String(query.mock.calls[1][0])).toContain("duration-%");
    });

    it("does not hide a real database error behind the fallback", async () => {
        query.mockRejectedValueOnce(Object.assign(new Error("connection lost"), { code: "08006" }));
        await expect(repo.listActivePlans()).rejects.toThrow("connection lost");
        expect(query).toHaveBeenCalledTimes(1);
    });
});
