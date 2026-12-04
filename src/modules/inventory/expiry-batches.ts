// How much of a product's stock has expired.
//
// The database keeps ONE stock total per product, not how much is left of each delivery. So this removes only the stock
// that MUST come from an expired batch. Everything that could still be good is kept:
//   - whatever was already on the shelf when the first expired batch arrived,
//   - everything added after that which isn't an expired batch (newer or undated deliveries, manual additions, returns,
//     transfers, count corrections), including additions the ledger never recorded (they show up as a jump in the balance).
// Anything on the shelf beyond that can only be from the expired batches. It is also never more than those batches
// brought in, minus what has already been written off. This matches "oldest expiry is used first", and it still can't
// remove good stock when staff used the newer stock first.

export interface LedgerRow {
    type: string;
    /** Signed: positive added, negative removed. */
    quantity: number;
    balanceAfter: number;
    reference: string | null;
    createdAt: string;
    transferGroupId?: string | null;
}

export interface ExpiredReceipts {
    /** By purchase number: the share (0 to 1) of that purchase's units of this product whose expiry date has passed. */
    purchases: Map<string, number>;
    /** The product's own expiry date has passed. It dates the stock the product was created with (its opening stock). */
    openingStock: boolean;
}

export interface ExpiryResult {
    /** Base units to remove now. */
    writeOff: number;
    /** Expired purchases found in the ledger, which the figure is based on. */
    batches: string[];
}

const EPSILON = 0.0005;
const round3 = (n: number) => Math.round(n * 1000) / 1000;
const before = (r: LedgerRow) => r.balanceAfter - r.quantity;

/**
 * Rows saved in one transaction carry the same time (two lines of one delivery, for example). Within such a group they are
 * put in the order their balances follow each other.
 */
export function inBalanceOrder(rows: LedgerRow[]): LedgerRow[] {
    const out: LedgerRow[] = [];
    for (let i = 0; i < rows.length;) {
        let j = i + 1;
        while (j < rows.length && rows[j].createdAt === rows[i].createdAt) j++;
        const group = rows.slice(i, j);
        while (group.length) {
            const previous = out.length ? out[out.length - 1].balanceAfter : null;
            let next = previous === null ? -1 : group.findIndex((r) => Math.abs(before(r) - previous) < EPSILON);
            // No row follows the previous one: start with a row that no other row of the group leads into.
            if (next < 0) next = group.findIndex((r) => !group.some((o) => o !== r && Math.abs(o.balanceAfter - before(r)) < EPSILON));
            out.push(...group.splice(Math.max(next, 0), 1));
        }
        i = j;
    }
    return out;
}

/**
 * Drops transfers between a salon's own branches: both rows are on the same product and cancel out. Counted one by one,
 * the transfer_in would look like new, non-expired stock, and moving an expired batch would stop it being written off.
 * A salon-to-salon transfer has only one of its rows on a product, so it stays.
 */
export function withoutInternalMoves(rows: LedgerRow[]): LedgerRow[] {
    const sides = new Map<string, Set<string>>();
    for (const r of rows) {
        if (r.transferGroupId) sides.set(r.transferGroupId, (sides.get(r.transferGroupId) ?? new Set()).add(r.type));
    }
    return rows.filter((r) => {
        const side = r.transferGroupId ? sides.get(r.transferGroupId) : undefined;
        return !(side?.has("transfer_out") && side.has("transfer_in"));
    });
}

/** `ledger` is the product's whole Stock Ledger, oldest first; `stock` is its current total. */
export function expiredQuantity(stock: number, ledger: LedgerRow[], expired: ExpiredReceipts): ExpiryResult {
    const nothing: ExpiryResult = { writeOff: 0, batches: [] };
    if (!(stock > 0)) return nothing;
    const expiredShare = (r: LedgerRow): number => {
        if (r.quantity <= 0) return 0;
        if (r.type === "purchase" && r.reference) return Math.min(1, Math.max(0, expired.purchases.get(r.reference) ?? 0));
        return r.type === "opening_stock" && expired.openingStock ? 1 : 0;
    };
    const rows = inBalanceOrder(withoutInternalMoves(ledger));
    // Without a ledger record of an expired batch arriving, nothing can be shown to be expired, so nothing is removed.
    const first = rows.findIndex((r) => expiredShare(r) > 0);
    if (first < 0) return nothing;

    let previous = before(rows[first]);
    let good = Math.max(0, previous); // on the shelf before the first expired batch arrived
    let expiredIn = 0;
    let writtenOff = 0;
    const batches = new Set<string>();
    for (const row of rows.slice(first)) {
        if (before(row) - previous > EPSILON) good += before(row) - previous; // stock added without a ledger entry
        if (row.quantity > 0) {
            const share = expiredShare(row);
            expiredIn += row.quantity * share;
            good += row.quantity * (1 - share);
            if (share > 0) batches.add(row.reference || "Opening stock");
        } else if (row.type === "expired") {
            writtenOff -= row.quantity;
        }
        previous = row.balanceAfter;
    }
    if (stock - previous > EPSILON) good += stock - previous;

    const writeOff = round3(Math.max(0, Math.min(stock - good, expiredIn - writtenOff, stock)));
    return writeOff > 0 ? { writeOff, batches: [...batches] } : nothing;
}
