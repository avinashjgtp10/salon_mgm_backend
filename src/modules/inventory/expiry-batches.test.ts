// INV: the nightly expiry job removes only what has expired, batch by batch.
import { expiredQuantity, inBalanceOrder, LedgerRow } from "./expiry-batches";

// Builds a ledger the way the app writes it: each row's balance follows the one before.
const ledger = (...moves: [type: string, quantity: number, reference?: string][]): LedgerRow[] => {
    let balance = 0;
    return moves.map(([type, quantity, reference], i) => ({ type, quantity, reference: reference ?? null, balanceAfter: (balance += quantity), createdAt: `2026-01-${String(i + 1).padStart(2, "0")}` }));
};
const expired = (refs: Record<string, number> = { OLD: 1 }, openingStock = false) => ({ purchases: new Map(Object.entries(refs)), openingStock });
const left = (rows: LedgerRow[]) => rows[rows.length - 1].balanceAfter;
const off = (rows: LedgerRow[], e = expired(), stock = left(rows)) => expiredQuantity(stock, rows, e).writeOff;

describe("mixed expiry", () => {
    it("removes the expired batch and keeps the one still in date", () => {
        expect(off(ledger(["purchase", 10, "OLD"], ["purchase", 20, "FRESH"]))).toBe(10);
    });

    it("counts sales as taking the batch that expires first", () => {
        expect(off(ledger(["purchase", 10, "OLD"], ["purchase", 20, "FRESH"], ["sale", -4]))).toBe(6);
        expect(off(ledger(["purchase", 10, "OLD"], ["purchase", 20, "FRESH"], ["sale", -15]))).toBe(0);
    });

    it("handles two expired batches and several good ones", () => {
        expect(off(ledger(["purchase", 5, "OLD"], ["purchase", 8, "FRESH"], ["purchase", 6, "OLDER"], ["sale", -3], ["purchase", 4, "NEW"]), expired({ OLD: 1, OLDER: 1 }))).toBe(8);
    });

    it("takes only the expired lines of one delivery that had both", () => {
        // 10 units, 3 of them dated and expired: the ledger holds them as base units (bottles of 500).
        expect(off(ledger(["purchase", 5000, "MIXED"]), expired({ MIXED: 0.3 }))).toBe(1500);
    });
});

describe("undated stock is preserved", () => {
    it("keeps a delivery without an expiry date, received after the expired one", () => {
        expect(off(ledger(["purchase", 10, "OLD"], ["purchase", 7, "UNDATED"]))).toBe(10);
    });

    it("keeps what was already on the shelf when the expired batch arrived", () => {
        expect(off(ledger(["opening_stock", 12], ["purchase", 10, "OLD"]))).toBe(10);
        expect(off(ledger(["opening_stock", 12], ["purchase", 10, "OLD"], ["sale", -10]))).toBe(0);
    });

    it.each(["adjustment_in", "return", "transfer_in", "audit_adjustment_in"])("keeps stock added by hand (%s)", (type) => {
        expect(off(ledger(["purchase", 10, "OLD"], [type, 6]))).toBe(10);
        expect(off(ledger(["purchase", 10, "OLD"], ["sale", -10], [type, 6]))).toBe(0);
    });

    it("keeps stock that was added without any ledger entry, at the end or in the middle", () => {
        const rows = ledger(["purchase", 10, "OLD"], ["sale", -10]);
        expect(off(rows, expired(), 25)).toBe(0);
        const jump: LedgerRow[] = [...ledger(["purchase", 10, "OLD"]), { type: "sale", quantity: -2, balanceAfter: 28, reference: null, createdAt: "2026-02-01" }];
        expect(off(jump)).toBe(8); // 20 appeared unrecorded: only 8 of the expired 10 can still be there
    });
});

describe("newer deliveries", () => {
    it("never removes a newer delivery after the expired batch is gone", () => {
        expect(off(ledger(["purchase", 10, "OLD"], ["sale", -10], ["purchase", 30, "NEW"]))).toBe(0);
    });

    it("never zeroes the stock because every DATED batch has expired", () => {
        const rows = ledger(["purchase", 10, "OLD"], ["purchase", 50, "UNDATED"], ["adjustment_in", 5]);
        expect(left(rows) - off(rows)).toBe(55);
    });

    it("does not remove the same batch twice, even after more stock arrives", () => {
        const once = ledger(["purchase", 10, "OLD"], ["purchase", 20, "FRESH"], ["expired", -10]);
        expect(off(once)).toBe(0);
        expect(off(ledger(["purchase", 10, "OLD"], ["expired", -10], ["purchase", 20, "NEW"], ["adjustment_in", 3]))).toBe(0);
    });

    it("removes the next batch when it expires later, and only that one", () => {
        const rows = ledger(["purchase", 10, "OLD"], ["purchase", 20, "LATER"], ["expired", -10], ["purchase", 5, "NEW"]);
        expect(off(rows, expired({ OLD: 1, LATER: 1 }))).toBe(20);
    });
});

describe("only what can be shown to be expired", () => {
    it("removes the whole stock only when all of it really is the expired batch", () => {
        expect(off(ledger(["purchase", 10, "OLD"], ["sale", -4]))).toBe(6);
    });

    it("removes nothing when the ledger never saw the batch arrive", () => {
        expect(off(ledger(["opening_stock", 40], ["sale", -4]))).toBe(0);
        expect(off([], expired(), 40)).toBe(0);
    });

    it("never removes more than the stock, or from empty or negative stock", () => {
        expect(off(ledger(["purchase", 10, "OLD"]), expired(), 3)).toBe(3);
        expect(off(ledger(["purchase", 10, "OLD"], ["sale", -12]))).toBe(0);
    });

    it("applies the product's own expiry date to its opening stock only", () => {
        const rows = ledger(["opening_stock", 10], ["sale", -3], ["adjustment_in", 9], ["purchase", 4, "UNDATED"]);
        expect(off(rows, expired({}, true))).toBe(7);
        expect(off(rows, expired({}, false))).toBe(0);
    });

    it("keeps part quantities exact", () => {
        expect(off(ledger(["purchase", 100.125, "OLD"], ["sale", -0.025], ["purchase", 50.5, "FRESH"]))).toBe(100.1);
    });
});

describe("two lines of one delivery saved at the same moment", () => {
    it("puts them in the order their balances follow, whichever way they were read", () => {
        const a = { type: "purchase", quantity: 10, balanceAfter: 17, reference: "P", createdAt: "t2" };
        const b = { type: "purchase", quantity: 5, balanceAfter: 22, reference: "P", createdAt: "t2" };
        const start = { type: "opening_stock", quantity: 7, balanceAfter: 7, reference: null, createdAt: "t1" };
        for (const rows of [[start, a, b], [start, b, a]]) expect(inBalanceOrder(rows).map((r) => r.balanceAfter)).toEqual([7, 17, 22]);
        expect(inBalanceOrder([b, a]).map((r) => r.balanceAfter)).toEqual([17, 22]);
        // 22 on the shelf: the 7 that were there first are kept, both expired lines go.
        expect(off([start, b, a], expired({ P: 1 }), 22)).toBe(15);
    });
});

describe("transfers", () => {
    const move = (rows: LedgerRow[], group: string, quantity: number): LedgerRow[] => {
        const stock = left(rows);
        return [...rows,
            { type: "transfer_out", quantity: -quantity, balanceAfter: stock - quantity, reference: null, createdAt: "2026-03-01", transferGroupId: group },
            { type: "transfer_in", quantity, balanceAfter: stock, reference: null, createdAt: "2026-03-02", transferGroupId: group }];
    };

    it("still removes an expired batch that was moved between the salon's own branches", () => {
        expect(off(move(ledger(["purchase", 10, "OLD"]), "g1", 10))).toBe(10);
        expect(off(move(move(ledger(["purchase", 10, "OLD"], ["purchase", 5, "FRESH"]), "g1", 15), "g2", 4))).toBe(10);
    });

    it("keeps stock that arrived from another salon (only one side is on this product)", () => {
        const rows: LedgerRow[] = [...ledger(["purchase", 10, "OLD"]), { type: "transfer_in", quantity: 6, balanceAfter: 16, reference: null, createdAt: "2026-03-01", transferGroupId: "g3" }];
        expect(off(rows)).toBe(10);
    });
});
