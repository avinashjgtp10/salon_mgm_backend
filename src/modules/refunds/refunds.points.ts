// A refund takes back the same share of the reward points the bill earned as the
// share refunded of the money received. The original 'earn' rows are never
// changed: the take-back is an 'adjust' row marked with the refund's id.
//
// Re-runnable: it only writes the difference between what should have been taken
// back and what already has been. So it is also run after points are earned on a
// bill that already has a refund (the rest of a part-paid bill is collected).
//
// The client's balance never goes below 0, so points already spent stay spent.

import { PoolClient } from "pg";
import pool from "../../config/database";
import { appointmentsRepository } from "../appointments/appointments.repository";
import { salesRepository } from "../sales/sales.repository";
import { rewardPointsRepository } from "../reward-points/reward-points.repository";
import { billHasRefund } from "./refunds.lock";
import { computeState } from "./refunds.state";

/** Must run inside a transaction that holds the bill's refund lock. */
export async function syncRefundPoints(db: PoolClient, appointment: any, sale: any): Promise<void> {
    const latest = await db.query(
        `SELECT id FROM refunds WHERE appointment_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [appointment.id],
    );
    const refundId = latest.rows[0]?.id;
    if (!refundId) return;

    const { rows: earnedRows } = await db.query(
        `SELECT client_id, salon_id, SUM(points) AS points FROM reward_points_ledger
          WHERE type = 'earn' AND source_type = 'payment'
            AND source_id::text IN (SELECT id::text FROM payments WHERE appointment_id = $1)
          GROUP BY client_id, salon_id`,
        [appointment.id],
    );
    if (!earnedRows.length) return;

    const { summary } = await computeState(appointment, sale, db);
    const share = summary.received > 0 ? Math.min(1, summary.refunded / summary.received) : 0;

    for (const earned of earnedRows) {
        const { rows } = await db.query(
            `SELECT COALESCE(SUM(-points), 0) AS points FROM reward_points_ledger
              WHERE type = 'adjust' AND source_type = 'refund' AND client_id = $2
                AND source_id::text IN (SELECT id::text FROM refunds WHERE appointment_id = $1)`,
            [appointment.id, earned.client_id],
        );
        // Rounded on the running total, so refunding the whole bill takes back exactly what it earned.
        const points = Math.round(Number(earned.points) * share) - Number(rows[0]?.points ?? 0);
        if (points <= 0) continue;

        await rewardPointsRepository.applyLedgerEntry({
            clientId: earned.client_id,
            salonId: earned.salon_id,
            type: "adjust",
            delta: -points,
            sourceType: "refund",
            sourceId: refundId,
            note: "Reversed — bill refunded",
        }, db);
    }
}

/** For callers outside a refund: takes back the share of points earned after the refund was made. */
export async function reapplyRefundPoints(appointmentId: string): Promise<void> {
    if (!(await billHasRefund(appointmentId))) return;
    const appointment: any = await appointmentsRepository.findById(appointmentId);
    const sale: any = await salesRepository.findByAppointmentId(appointmentId);
    if (!appointment || !sale) return;
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`refund:${appointmentId}`]);
        await syncRefundPoints(client, appointment, sale);
        await client.query("COMMIT");
    } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}
