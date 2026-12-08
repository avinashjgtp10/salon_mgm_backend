// The one way a stock change is written to the Stock Ledger from inside another operation. Call it with the SAME
// transaction client that changes products.amount, while the product row is locked: then the stock and its ledger row
// are saved together or not at all.
import { AppError } from "../../middleware/error.middleware";
import type { StockLedgerTransactionType } from "./stock-ledger.types";

type Db = { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> };

export interface LedgerWrite {
    salonId: string;
    productId: string;
    type: StockLedgerTransactionType;
    /** The real change to products.amount in base units: positive added, negative removed. */
    quantity: number;
    /** products.amount right after the change. */
    balanceAfter: number;
    /** Left out (or null) = the salon's main branch. */
    branchId?: string | null;
    reference?: string | null;
    reason?: string | null;
    notes?: string | null;
    supplierId?: string | null;
    unitCost?: number | null;
    createdBy?: string | null;
    /** When the stock really moved, if that is not now (a sale dated in the past). Left out = now. Not used for transfers. */
    occurredAt?: Date | string | null;
    /** Only for transfers: what links the two rows, and where the stock went from and to. */
    transfer?: { groupId: string; sourceBranchId: string; destinationBranchId: string };
}

/** The ledger keeps three decimals, like bottle sizes and usage quantities. This only removes floating-point noise. */
export const stockQty = (n: number): number => Math.round((n + Number.EPSILON * Math.sign(n)) * 1000) / 1000;

/** Why stock moved, when the caller has nothing more specific to say. Every ledger entry carries a reason. */
const DEFAULT_REASONS: Record<StockLedgerTransactionType, string> = {
    opening_stock: "Opening stock", purchase: "Purchase", usage: "Used for a service", sale: "Sale", return: "Stock returned",
    damage: "Damage", expired: "Expired", adjustment_in: "Stock added by adjustment", adjustment_out: "Stock removed by adjustment",
    transfer_in: "Transfer received", transfer_out: "Transfer sent", sample: "Sample", lost: "Lost / missing", internal_use: "Internal use",
    audit_adjustment_in: "Stock count correction", audit_adjustment_out: "Stock count correction",
};
export const ledgerReason = (type: StockLedgerTransactionType, reason?: string | null): string => reason?.trim() || DEFAULT_REASONS[type] || type;

export async function writeStockLedger(db: Db, entry: LedgerWrite): Promise<void> {
    const quantity = stockQty(entry.quantity);
    if (quantity === 0) return; // nothing moved
    let branchId = entry.branchId ?? null;
    if (!branchId) {
        const { rows } = await db.query("SELECT id FROM branches WHERE salon_id = $1 ORDER BY is_main DESC, created_at DESC LIMIT 1", [entry.salonId]);
        branchId = rows[0]?.id ?? null;
    }
    // Refusing keeps the rule that no stock changes without a record: the caller's transaction is rolled back.
    if (!branchId) throw new AppError(400, "No branch found for this salon, so the stock change can't be recorded in the Stock Ledger.", "NO_BRANCH");
    // The transfer columns are named only for transfers, so every other stock change works without them. A transfer's two
    // rows are timed one after the other (not both at the transaction's start), so history lists them in the order applied.
    const t = entry.transfer;
    const when = !t && entry.occurredAt ? entry.occurredAt : null;
    await db.query(
        `INSERT INTO stock_ledger (salon_id, branch_id, product_id, transaction_type, reference, quantity, unit_cost, balance_after, reason, notes, created_by, supplier_id${t ? ", transfer_group_id, source_branch_id, destination_branch_id, created_at" : when ? ", created_at" : ""})
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12${t ? ",$13,$14,$15,clock_timestamp()" : when ? ",$13" : ""})`,
        [
            entry.salonId, branchId, entry.productId, entry.type, entry.reference?.slice(0, 100) ?? null, quantity, entry.unitCost ?? null,
            stockQty(entry.balanceAfter), ledgerReason(entry.type, entry.reason), entry.notes ?? null, entry.createdBy ?? null, entry.supplierId ?? null,
            ...(t ? [t.groupId, t.sourceBranchId, t.destinationBranchId] : when ? [when] : []),
        ],
    );
}
