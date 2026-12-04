// Payments of bills with products take turns, one at a time per salon, so that "is there enough stock?" and the sale
// that takes it can't be split by another payment. Stock itself is protected by the product row lock (sale-stock.ts):
// this only makes the refusal come BEFORE the payment is saved.
import pool from "../../config/database";
import { AppError } from "../../middleware/error.middleware";

const WAIT_MS = 15_000;
const tails = new Map<string, Promise<void>>();

// Each payment holding a lock keeps one database connection for it and needs more to do its work. So only a few may hold
// one at the same moment, across all salons: otherwise the lock holders could use up the pool (20) and all wait forever.
const MAX_HOLDERS = 4;
let holders = 0;
const waiting: (() => void)[] = [];
async function withHolderSlot<T>(work: () => Promise<T>): Promise<T> {
    if (holders >= MAX_HOLDERS) await new Promise<void>((resolve) => waiting.push(resolve)); // the slot is handed over
    else holders++;
    try {
        return await work();
    } finally {
        const next = waiting.shift();
        if (next) next();
        else holders--;
    }
}

export async function oneStockBillAtATime<T>(salonId: string, work: () => Promise<T>): Promise<T> {
    // First in this server process: those waiting hold no database connection.
    const previous = tails.get(salonId) ?? Promise.resolve();
    let done!: () => void;
    const mine = new Promise<void>((resolve) => (done = resolve));
    const tail = previous.then(() => mine);
    tails.set(salonId, tail);
    await previous;
    try {
        return await withHolderSlot(() => acrossServers(`stock-bill:${salonId}`, work));
    } finally {
        done();
        if (tails.get(salonId) === tail) tails.delete(salonId);
    }
}

// Then across server processes. The lock is only tried, never waited for, so a connection is kept only by its holder.
async function acrossServers<T>(key: string, work: () => Promise<T>): Promise<T> {
    const deadline = Date.now() + WAIT_MS;
    for (;;) {
        const client = await pool.connect();
        let locked = false;
        try {
            const { rows } = await client.query("SELECT pg_try_advisory_lock(hashtext($1)) AS locked", [key]);
            locked = rows[0]?.locked === true;
            if (locked) return await work();
        } finally {
            if (locked) await client.query("SELECT pg_advisory_unlock(hashtext($1))", [key]).catch(() => {});
            client.release();
        }
        if (Date.now() > deadline) throw new AppError(409, "Another bill is being paid right now. Please try again.", "STOCK_BUSY");
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
}
