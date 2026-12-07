import type { PoolClient } from "pg";
import pool from "../../config/database";
import { AppError } from "../../middleware/error.middleware";

const blocked = (message: string) => new AppError(409, message, "BILL_CLIENT_CHANGE_BLOCKED");

const found = async (db: PoolClient, sql: string, params: unknown[]) => (await db.query(sql, params)).rows.length > 0;

/**
 * Moves a bill to another client when the appointment's client is changed:
 * payments, sale, the reward points it earned, and the packages and memberships
 * sold on it. Revenue is summed from payments.client_id, so without this it
 * stays on the old client.
 *
 * All or nothing. Refused when the bill used something that belongs to the old
 * client (wallet, points, referral credit, a package or membership), or when
 * what it earned or sold has already been used elsewhere.
 *
 * Returns false when nothing has been billed yet — the normal appointment
 * update is then all that's needed.
 */
export async function transferBillToClient(params: {
    appointmentId: string;
    salonId: string;
    toClientId: string | null;
}): Promise<boolean> {
    const { appointmentId, salonId, toClientId } = params;
    const db = await pool.connect();
    try {
        await db.query("BEGIN");

        const { rows: [appt] } = await db.query(
            `SELECT client_id, sale_id, membership_items FROM appointments WHERE id = $1 AND salon_id = $2 FOR UPDATE`,
            [appointmentId, salonId]
        );
        if (!appt) throw new AppError(404, "Appointment not found", "NOT_FOUND");
        const fromClientId: string | null = appt.client_id ?? null;

        const { rows: payments } = await db.query(
            `SELECT id, ewallet_used, membership_wallet_used, membership_discount_used,
                    reward_points_used, referral_credit_used, package_used
               FROM payments WHERE appointment_id = $1 FOR UPDATE`,
            [appointmentId]
        );
        const { rows: sales } = await db.query(
            `SELECT id, referral_source FROM sales WHERE appointment_id = $1 OR id = $2 FOR UPDATE`,
            [appointmentId, appt.sale_id ?? null]
        );
        const saleIds: string[] = sales.map((s: any) => s.id);
        const soldHere = `appointment_id = $1 OR sale_id = ANY($2::uuid[])`;
        const { rows: packages } = await db.query(`SELECT id FROM client_packages WHERE ${soldHere}`, [appointmentId, saleIds]);
        const { rows: memberships } = await db.query(`SELECT id FROM client_memberships WHERE ${soldHere}`, [appointmentId, saleIds]);
        const packageIds: string[] = packages.map((p: any) => p.id);
        const membershipIds: string[] = memberships.map((m: any) => m.id);

        if (!payments.length && !sales.length && !packageIds.length && !membershipIds.length) {
            await db.query("ROLLBACK");
            return false;
        }
        if (!toClientId) throw blocked("This appointment has a bill, so it must have a client. Choose another client instead of removing it.");

        const { rows: [target] } = await db.query(
            `SELECT COALESCE(full_name, first_name || ' ' || COALESCE(last_name, '')) AS name, phone_number, email
               FROM clients WHERE id = $1 AND salon_id = $2 FOR UPDATE`,
            [toClientId, salonId]
        );
        if (!target) throw new AppError(404, "Client not found", "NOT_FOUND");

        // ── What can't move ─────────────────────────────────────────────────
        const benefitColumns = ["ewallet_used", "membership_wallet_used", "membership_discount_used",
            "reward_points_used", "referral_credit_used", "package_used"];
        if (payments.some((p: any) => benefitColumns.some((c) => Number(p[c]) > 0)))
            throw blocked("This bill used the client's wallet, points, referral credit, package or membership, so the client can't be changed. Delete the bill and create it again.");

        const referral = sales.some((s: any) => s.referral_source === "referral_program") || await found(db,
            `SELECT 1 FROM referral_ledger l
               JOIN payments p ON p.appointment_id = $1 AND p.client_id::text = l.source_id::text
              WHERE l.source_type IN ('referral_welcome', 'referral_payout') AND l.type = 'earn'
                AND l.created_at BETWEEN p.created_at - INTERVAL '30 seconds' AND p.created_at + INTERVAL '30 seconds'
              LIMIT 1`,
            [appointmentId]
        );
        if (referral) throw blocked("This bill gave a referral reward, so the client can't be changed. Delete the bill and create it again.");

        // Used here from a package/membership bought earlier, or one sold here that has been used elsewhere
        const packageInUse = await found(db,
            `SELECT 1 FROM client_package_session_history
              WHERE (appointment_id = $1 AND NOT client_package_id = ANY($2::uuid[]))
                 OR (client_package_id = ANY($2::uuid[]) AND appointment_id IS DISTINCT FROM $1)
             UNION ALL
             SELECT 1 FROM client_package_service_schedules
              WHERE (appointment_id = $1 AND NOT client_package_id = ANY($2::uuid[]))
                 OR (client_package_id = ANY($2::uuid[]) AND appointment_id IS DISTINCT FROM $1 AND status = 'Scheduled')
             LIMIT 1`,
            [appointmentId, packageIds]
        );
        const membershipInUse = await found(db,
            `SELECT 1 FROM membership_usage_log
              WHERE (appointment_id = $1 AND NOT client_membership_id = ANY($2::uuid[]))
                 OR (client_membership_id = ANY($2::uuid[]) AND appointment_id IS DISTINCT FROM $1)
              LIMIT 1`,
            [appointmentId, membershipIds]
        );
        if (packageInUse || membershipInUse)
            throw blocked("A package or membership on this appointment is already in use, so the client can't be changed.");

        // A renewal, or a membership not linked to this bill, can't be told apart from the client's own
        if (payments.length && (appt.membership_items?.length ?? 0) > membershipIds.length)
            throw blocked("A membership on this bill can't be moved automatically. Delete the bill and create it again.");

        // ── Reward points the bill earned ───────────────────────────────────
        const paymentIds: string[] = payments.map((p: any) => String(p.id));
        const pointRows = `source_type = 'payment' AND source_id::text = ANY($1::text[]) AND client_id = $2`;
        const { rows: [{ points }] } = await db.query(
            `SELECT COALESCE(SUM(points), 0) AS points FROM reward_points_ledger WHERE ${pointRows}`,
            [paymentIds, fromClientId]
        );
        const earned = Number(points) || 0;
        if (earned > 0) {
            const { rowCount } = await db.query(
                `UPDATE clients SET reward_points_balance = reward_points_balance - $1
                  WHERE id = $2 AND reward_points_balance >= $1`,
                [earned, fromClientId]
            );
            if (!rowCount) throw blocked("The client has already spent the reward points this bill earned, so the client can't be changed.");
            await db.query(`UPDATE clients SET reward_points_balance = reward_points_balance + $1 WHERE id = $2`, [earned, toClientId]);
            // Re-pointed rather than reversed, so deleting this bill later takes the points from the right client
            await db.query(`UPDATE reward_points_ledger SET client_id = $3 WHERE ${pointRows}`, [paymentIds, fromClientId, toClientId]);
        }

        // ── Move the bill ───────────────────────────────────────────────────
        await db.query(`UPDATE payments SET client_id = $2 WHERE appointment_id = $1`, [appointmentId, toClientId]);
        await db.query(`UPDATE sales SET client_id = $2, updated_at = NOW() WHERE id = ANY($1::uuid[])`, [saleIds, toClientId]);
        const owner = [toClientId, target.name?.trim() ?? "", target.phone_number ?? null, target.email ?? null];
        await db.query(
            `UPDATE client_packages SET client_id = $1, client_name = $2, mobile = $3, email = $4 WHERE id = ANY($5::uuid[])`,
            [...owner, packageIds]
        );
        await db.query(
            `UPDATE client_memberships SET client_id = $1, client_name = $2, mobile = $3, email = $4 WHERE id = ANY($5::uuid[])`,
            [...owner, membershipIds]
        );
        await db.query(
            `UPDATE membership_usage_log SET client_id = $2 WHERE client_membership_id = ANY($1::uuid[])`,
            [membershipIds, toClientId]
        );
        await db.query(`UPDATE appointments SET client_id = $2, updated_at = NOW() WHERE id = $1`, [appointmentId, toClientId]);

        await db.query("COMMIT");
        return true;
    } catch (err) {
        await db.query("ROLLBACK");
        throw err;
    } finally {
        db.release();
    }
}
