jest.mock("../../config/database", () => ({ __esModule: true, default: { query: jest.fn(), connect: jest.fn() } }));
import { pastDateOrUndefined } from "./inventory.service";
import { writeStockLedger } from "./stock-ledger.write";

describe("pastDateOrUndefined (which date consumable usage is recorded on)", () => {
    it("uses the sale's date when it is in the past", () => {
        const d = pastDateOrUndefined("2026-11-01T10:00:00.000Z");
        expect(d?.toISOString()).toBe("2026-11-01T10:00:00.000Z");
    });
    it("uses today (nothing passed) for a sale dated now or in the future", () => {
        expect(pastDateOrUndefined(new Date(Date.now() + 86_400_000))).toBeUndefined();
    });
    it("ignores a missing or invalid date", () => {
        expect(pastDateOrUndefined(undefined)).toBeUndefined();
        expect(pastDateOrUndefined(null)).toBeUndefined();
        expect(pastDateOrUndefined("nonsense")).toBeUndefined();
    });
});

describe("stock ledger date", () => {
    const entry = { salonId: "s", productId: "p", branchId: "b", type: "usage" as const, quantity: -2, balanceAfter: 8 };
    const run = async (extra: object) => {
        const calls: { sql: string; params: any[] }[] = [];
        await writeStockLedger({ query: async (sql, params = []) => { calls.push({ sql, params }); return { rows: [] }; } }, { ...entry, ...extra });
        return calls[0];
    };
    it("is stamped with the sale's date when one is given", async () => {
        const when = new Date("2026-11-01T10:00:00.000Z");
        const call = await run({ occurredAt: when });
        expect(call.sql).toContain(", created_at)");
        expect(call.params[12]).toBe(when);
    });
    it("keeps the database's own time when no date is given", async () => {
        const call = await run({});
        expect(call.sql).not.toContain("created_at");
    });
});
