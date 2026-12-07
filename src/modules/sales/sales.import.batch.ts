// The record of one bulk-billing file (sales_import_batches): it blocks importing a file twice, and its counts say how far
// an import got, so one that stopped part-way continues from the next row.
import pool from "../../config/database";
import { AppError } from "../../middleware/error.middleware";

export interface ImportBatchProgress {
    id: string;
    totalRows: number;
    /** Rows already handled, saved or failed. Rows are handled in file order, so this is also where to continue. */
    processed: number;
    failed: number;
}

export const importBatches = {
    async find(salonId: string, fileHash: string): Promise<ImportBatchProgress | null> {
        const { rows } = await pool.query(
            `SELECT id, total_rows, success_count, failed_count, skipped_count
               FROM sales_import_batches WHERE salon_id = $1 AND file_hash = $2 LIMIT 1`,
            [salonId, fileHash],
        );
        const b = rows[0];
        if (!b) return null;
        return {
            id: b.id,
            totalRows: Number(b.total_rows),
            processed: Number(b.success_count) + Number(b.failed_count) + Number(b.skipped_count),
            failed: Number(b.failed_count),
        };
    },

    async create(b: { salonId: string; filename: string; fileHash: string; uploadedBy: string; totalRows: number }): Promise<string> {
        const { rows } = await pool.query(
            `INSERT INTO sales_import_batches (salon_id, filename, file_hash, uploaded_by, total_rows)
             VALUES ($1,$2,$3,$4,$5) RETURNING id`,
            [b.salonId, b.filename, b.fileHash, b.uploadedBy, b.totalRows],
        );
        return rows[0].id;
    },

    // One statement, so the bill is never tagged without being counted (or counted without being tagged).
    async rowImported(batchId: string, saleId: string, billed: number): Promise<void> {
        await pool.query(
            `WITH tagged AS (UPDATE sales SET import_batch_id = $1 WHERE id = $2)
             UPDATE sales_import_batches SET success_count = success_count + 1, total_billed = total_billed + $3 WHERE id = $1`,
            [batchId, saleId, billed],
        );
    },

    async rowFailed(batchId: string): Promise<void> {
        await pool.query(`UPDATE sales_import_batches SET failed_count = failed_count + 1 WHERE id = $1`, [batchId]);
    },

    async dropIfNothingSaved(batchId: string): Promise<void> {
        await pool.query(`DELETE FROM sales_import_batches WHERE id = $1 AND success_count = 0`, [batchId]);
    },
};

// Only one request at a time may import a given file: the server keeps working after a browser gives up waiting, and a second
// run alongside it would create the same bills twice. The lock is released with its connection if the process dies.
export async function withImportLock<T>(salonId: string, fileHash: string, work: () => Promise<T>): Promise<T> {
    const client = await pool.connect();
    const key = [salonId, fileHash];
    let broken = false;
    try {
        const { rows } = await client.query(`SELECT pg_try_advisory_lock(hashtext($1), hashtext($2)) AS locked`, key);
        if (!rows[0]?.locked) {
            throw new AppError(409, "This file is still being imported. Wait a minute, then import it again.", "IMPORT_IN_PROGRESS");
        }
        try {
            return await work();
        } finally {
            await client.query(`SELECT pg_advisory_unlock(hashtext($1), hashtext($2))`, key).catch(() => { broken = true; });
        }
    } finally {
        client.release(broken);
    }
}
