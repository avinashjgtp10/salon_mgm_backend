import { PoolClient } from "pg";
import { AppError } from "../../middleware/error.middleware";

// Not ewalletRepository.applyLedgerEntry: the credit must be saved together with
// the refund or not at all, so it runs on the refund's own connection.
export async function creditEwallet(db: Pick<PoolClient, "query">, params: {
    salonId: string; clientId: string; amount: number; refundId: string; note: string; userId: string;
}): Promise<void> {
    const { salonId, clientId, amount, refundId, note, userId } = params;
    const { rows } = await db.query(
        `UPDATE clients SET ewallet_balance = COALESCE(ewallet_balance, 0) + $1
          WHERE id = $2 AND salon_id = $3 RETURNING ewallet_balance`,
        [amount, clientId, salonId],
    );
    if (!rows.length) {
        throw new AppError(400, "This client's eWallet wasn't found. Choose another way to return the money.", "VALIDATION_ERROR");
    }
    await db.query(
        `INSERT INTO ewallet_ledger (client_id, salon_id, type, amount, balance_after, source_type, source_id, note, created_by)
         VALUES ($1,$2,'topup',$3,$4,'refund',$5,$6,$7)`,
        [clientId, salonId, amount, rows[0].ewallet_balance, refundId, note, userId],
    );
}
