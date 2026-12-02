// Every ledger entry carries a reason, and entries are permanent.
jest.mock("../../config/database", () => ({ __esModule: true, default: { query: jest.fn(), connect: jest.fn() }, safeQuery: (f: any) => f() }));
jest.mock("./inventory.service", () => ({ appointmentConsumablesService: {} }));
jest.mock("./stock-ledger.repository", () => ({ stockLedgerRepository: { findById: jest.fn(async () => ({ id: "e1" })) } }));

import { STOCK_LEDGER_TRANSACTION_TYPES } from "./stock-ledger.types";
import { ledgerReason, writeStockLedger } from "./stock-ledger.write";
import { stockLedgerService } from "./stock-ledger.service";

describe("stock ledger entries", () => {
    it.each(STOCK_LEDGER_TRANSACTION_TYPES)("has a readable default reason for %s", (type) => {
        expect(ledgerReason(type)).not.toBe(type);
        expect(ledgerReason(type, "   ")).toBe(ledgerReason(type));
    });

    it("keeps the reason the caller gave, and stores quantity, reason and actor", async () => {
        const query = jest.fn(async (_sql: string, _params?: any[]) => ({ rows: [] }));
        await writeStockLedger({ query }, { salonId: "s", productId: "p", branchId: "b", type: "damage", quantity: -2, balanceAfter: 8, reason: "Bottle broke", createdBy: "u" });
        expect(query.mock.calls[0][1]).toEqual(expect.arrayContaining([-2, 8, "Bottle broke", "u"]));
        await writeStockLedger({ query }, { salonId: "s", productId: "p", branchId: "b", type: "sale", quantity: -1, balanceAfter: 7 });
        expect(query.mock.calls[1][1]).toEqual(expect.arrayContaining(["Sale"]));
    });

    it("refuses to delete an entry", async () => {
        await expect(stockLedgerService.delete("e1", "s")).rejects.toMatchObject({ statusCode: 409, code: "LEDGER_ENTRY_PERMANENT" });
    });
});
