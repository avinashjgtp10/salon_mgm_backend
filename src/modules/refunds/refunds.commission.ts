// A refund takes back the same share of the staff member's commission as the
// share refunded of what they earned it on. The original rows are never changed:
// the take-back is a negative row marked with refund_id. If the commission is
// still pending it carries the original date (same pay period); if it was already
// paid out it is dated now, so it comes off the next payout.
//
// Re-runnable: it only writes the difference between what should have been taken
// back and what already has been. So it is also run after commission is
// recalculated (for example when the rest of a part-paid bill is collected).

import { PoolClient } from "pg";
import pool from "../../config/database";
import { AppError } from "../../middleware/error.middleware";
import { appointmentsRepository } from "../appointments/appointments.repository";
import { salesRepository } from "../sales/sales.repository";
import { billHasRefund } from "./refunds.lock";
import { computeState } from "./refunds.state";
import { round2 } from "./refunds.calc";
import { lineStaff, splitForStaff } from "../commission/sharedService";

const CATEGORY: Record<string, string> = { service: "services", product: "products" };

export async function assertCommissionColumn(db: Pick<PoolClient, "query">): Promise<void> {
    const { rows } = await db.query(
        `SELECT 1 FROM information_schema.columns WHERE table_name = 'commission_earned' AND column_name = 'refund_id'`,
    );
    if (!rows.length) {
        throw new AppError(503, "Refunds need a database update first (Migration/add_refund_commission.sql)", "MIGRATION_REQUIRED");
    }
}

/** Must run inside a transaction that holds the bill's refund lock. */
export async function syncRefundCommission(db: PoolClient, appointment: any, sale: any): Promise<void> {
    const latest = await db.query(
        `SELECT id FROM refunds WHERE appointment_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [appointment.id],
    );
    const refundId = latest.rows[0]?.id;
    if (!refundId) return;

    const { lines, summary } = await computeState(appointment, sale, db);
    // Commission follows the money received, so a part-paid bill has only earned this share.
    const paidRatio = summary.billed > 0 ? Math.min(1, summary.received / summary.billed) : 0;
    const packageIds = new Set((appointment.package_items ?? []).map((p: any) => p.package_id));

    const groups = new Map<string, { staffId: string; category: string; value: number; refunded: number }>();
    for (const line of lines) {
        const category = CATEGORY[line.item_type];
        if (!category || (line.item_id && packageIds.has(line.item_id))) continue;
        // A shared service is split the same way its commission was.
        const allStaff = lineStaff(line, sale.staff_id || appointment.staff_id);
        const staffIds = category === "services" ? allStaff : allStaff.slice(0, 1);
        const values = splitForStaff(line.value, line, staffIds);
        const refunds = splitForStaff(line.refunded_amount, line, staffIds);
        staffIds.forEach((staffId, i) => {
            const key = `${staffId}::${category}`;
            const group = groups.get(key) ?? { staffId, category, value: 0, refunded: 0 };
            group.value += values[i];
            group.refunded += refunds[i];
            groups.set(key, group);
        });
    }

    for (const group of groups.values()) {
        if (group.refunded <= 0) continue;
        const { rows } = await db.query(
            `SELECT * FROM commission_earned WHERE sale_id = $1 AND staff_id = $2 AND category = $3 ORDER BY earned_at FOR UPDATE`,
            [sale.id, group.staffId, group.category],
        );
        const originals = rows.filter((r: any) => !r.refund_id);
        const takenBack = rows.filter((r: any) => r.refund_id);
        const pending = originals.find((r: any) => r.status === "pending");
        const source = pending ?? originals[0] ?? takenBack[0];
        if (!source) continue;

        const earnedOn = group.value * paidRatio;
        const share = earnedOn > 0 ? Math.min(1, group.refunded / earnedOn) : 0;
        const difference = (column: string) => {
            const sum = (list: any[]) => list.reduce((s: number, r: any) => s + (Number(r[column]) || 0), 0);
            return round2(-round2(sum(originals) * share) - sum(takenBack));
        };
        const commission = difference("commission_amount");
        const revenue = difference("revenue_amount");
        if (Math.abs(commission) < 0.005 && Math.abs(revenue) < 0.005) continue;

        await db.query(
            `INSERT INTO commission_earned
                (salon_id, staff_id, sale_id, appointment_id, category, revenue_amount, commission_kind,
                 commission_rate, commission_amount, status, rule_id, tier_id, earned_at, refund_id)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending',$10,$11, COALESCE($12::timestamptz, NOW()), $13)`,
            [source.salon_id, group.staffId, sale.id, source.appointment_id, group.category, revenue,
             source.commission_kind, source.commission_rate, commission, source.rule_id, source.tier_id,
             pending ? pending.earned_at : null, refundId],
        );
    }
}

/** For callers outside a refund: re-applies the take-back after commission was rewritten. */
export async function reapplyRefundCommission(appointmentId: string): Promise<void> {
    if (!(await billHasRefund(appointmentId))) return;
    const appointment: any = await appointmentsRepository.findById(appointmentId);
    const sale: any = await salesRepository.findByAppointmentId(appointmentId);
    if (!appointment || !sale) return;
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`refund:${appointmentId}`]);
        await assertCommissionColumn(client);
        await syncRefundCommission(client, appointment, sale);
        await client.query("COMMIT");
    } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}
