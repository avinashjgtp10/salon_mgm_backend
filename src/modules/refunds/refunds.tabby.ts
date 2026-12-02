import type { PoolClient } from "pg";
import pool from "../../config/database";
import logger from "../../config/logger";
import { AppError } from "../../middleware/error.middleware";
import { TabbyApiError } from "../tabby/tabby.client";
import { tabbyService } from "../tabby/tabby.service";
import { syncPaymentFromTabby } from "../tabby/tabby.sync";
import type { TabbyPaymentRow } from "../tabby/tabby.types";
import { round2 } from "./refunds.calc";
import type { RefundMethodLeg } from "./refunds.types";

// Refunding money back through Tabby. The order matters and is deliberate:
//   1. BEFORE anything is saved, ask Tabby how much can still be refunded (its own numbers,
//      not ours) and refuse a refund Tabby would refuse;
//   2. save the SalonOx refund as PENDING, inside the refund's own transaction;
//   3. AFTER it commits, call Tabby with one fixed reference (refund-<refundId>);
//   4. mark it REFUNDED only once Tabby's answer is in.
// A Tabby call that fails halfway is safe to repeat: the same reference makes Tabby return the
// first refund instead of making a second one, which is also what the scheduler's retry relies on.

export const GATEWAY = "tabby";
const isTabbyLeg = (leg: RefundMethodLeg) => leg.method.trim().toLowerCase() === GATEWAY;
const EPS = 0.005;

export const tabbyLegs = (legs: RefundMethodLeg[]) => legs.filter(isTabbyLeg);
export const tabbyLegAmount = (legs: RefundMethodLeg[]): number => round2(tabbyLegs(legs).reduce((s, l) => s + Number(l.amount), 0));
export const refundReference = (refundId: string) => `refund-${refundId}`;

/** An older database without the Tabby tables/columns simply has no Tabby refunds. */
const isMissingSchema = (err: any) => err?.code === "42P01" || err?.code === "42703";

/** The Tabby payment that paid this bill: captured, and still inside Tabby's 180 day refund window. */
async function findPaidTabbyPayment(salonId: string, appointmentId: string): Promise<(TabbyPaymentRow & { within_window: boolean }) | null> {
    const { rows } = await pool.query(
        `SELECT *, (created_at > NOW() - INTERVAL '180 days') AS within_window
           FROM tabby_payments
          WHERE salon_id = $1 AND bill_id = $2 AND status = 'CLOSED' AND captured_amount > 0
          ORDER BY created_at DESC LIMIT 1`,
        [salonId, appointmentId],
    );
    return rows[0] ?? null;
}

/** Tabby refunds saved but not yet confirmed by Tabby: they still count against what is left. */
async function pendingTabbyAmount(appointmentId: string): Promise<number> {
    const { rows } = await pool.query(
        `SELECT COALESCE(SUM((leg->>'amount')::numeric), 0) AS pending
           FROM refunds r, jsonb_array_elements(r.payment_methods) leg
          WHERE r.appointment_id = $1 AND r.gateway_provider = 'tabby' AND r.gateway_status = 'PENDING'
            AND LOWER(BTRIM(leg->>'method')) = 'tabby'`,
        [appointmentId],
    );
    return round2(Number(rows[0]?.pending ?? 0));
}

/** For the refund screen: how much can still go back through Tabby (0 = not a Tabby bill). Local numbers only. */
export async function tabbyRefundableLocal(salonId: string, appointmentId: string): Promise<number> {
    try {
        const row = await findPaidTabbyPayment(salonId, appointmentId);
        if (!row || !row.within_window) return 0;
        const left = round2(Number(row.captured_amount) - Number(row.refunded_amount) - (await pendingTabbyAmount(appointmentId)));
        return Math.max(0, left);
    } catch (err) {
        if (isMissingSchema(err)) return 0;
        throw err;
    }
}

/** Step 1: refuse, with a clear reason, a Tabby leg Tabby itself would refuse. Changes nothing. */
export async function assertTabbyRefundAllowed(salonId: string, appointmentId: string, legs: RefundMethodLeg[]): Promise<void> {
    const mine = tabbyLegs(legs);
    if (mine.length === 0) return;
    if (mine.length > 1) throw new AppError(400, "Use the Tabby method once", "VALIDATION_ERROR");
    const amount = tabbyLegAmount(legs);

    let row: Awaited<ReturnType<typeof findPaidTabbyPayment>>;
    try {
        row = await findPaidTabbyPayment(salonId, appointmentId);
    } catch (err) {
        if (isMissingSchema(err)) row = null;
        else throw err;
    }
    if (!row) throw new AppError(400, "This bill wasn't paid with Tabby, so it can't be refunded to Tabby.", "TABBY_NOT_PAID");
    if (!row.within_window) throw new AppError(400, "Tabby can only refund within 180 days of the payment. Choose another way to pay the client back.", "TABBY_REFUND_WINDOW");

    let remote;
    try {
        const creds = await tabbyService.getSalonTabbyConfig(salonId, { environment: row.environment, followUp: true });
        remote = await tabbyService.retrieveTabbyPayment(creds, row.tabby_payment_id as string);
    } catch (err) {
        if (err instanceof AppError) throw err;
        throw new AppError(503, "Couldn't reach Tabby to check this refund. Try again in a moment.", "TABBY_UNAVAILABLE");
    }
    const captured = round2((remote.captures ?? []).reduce((s, c) => s + (Number(c.amount) || 0), 0));
    const refunded = round2((remote.refunds ?? []).reduce((s, r) => s + (Number(r.amount) || 0), 0));
    if (String(remote.status).toUpperCase() !== "CLOSED" || captured <= 0) {
        throw new AppError(409, "Tabby hasn't captured this payment yet, so it can't be refunded.", "TABBY_NOT_CAPTURED");
    }
    const left = round2(captured - refunded - (await pendingTabbyAmount(appointmentId)));
    if (amount > left + EPS) {
        throw new AppError(409, `Only ${left.toFixed(2)} can still be refunded through Tabby.`, "TABBY_REFUND_EXCEEDS");
    }
}

/** Step 2, inside the refund's transaction: remember that Tabby still owes this refund. */
export async function markTabbyPending(db: PoolClient, refundId: string): Promise<void> {
    await db.query(
        `UPDATE refunds SET gateway_provider = 'tabby', gateway_status = 'PENDING', gateway_reference = $2 WHERE id = $1`,
        [refundId, refundReference(refundId)],
    );
}

export type TabbyRefundOutcome = { status: "REFUNDED" | "PENDING" | "FAILED"; message: string | null };

/** 4xx means Tabby understood and said no, so repeating can't help. 409 (disputed / busy) and 429 can, so they stay pending. */
const isPermanent = (err: unknown) =>
    err instanceof TabbyApiError && err.status !== null && err.status >= 400 && err.status < 500 && err.status !== 409 && err.status !== 429;

function friendly(err: unknown): string {
    if (err instanceof TabbyApiError) {
        if (err.status === 409) return "Tabby can't refund this payment right now (it may be under dispute, or busy). It will be tried again.";
        if (err.status === 400) return "Tabby did not accept this refund amount.";
        if (err.status === 401 || err.status === 403) return "Tabby did not accept the saved keys.";
        if (err.status === 404) return "Tabby could not find this payment.";
        return "Tabby could not be reached. It will be tried again.";
    }
    return "The refund could not be sent to Tabby. It will be tried again.";
}

/** Steps 3 and 4. Safe to run any number of times for the same refund. */
export async function runTabbyRefund(refundId: string): Promise<TabbyRefundOutcome> {
    const { rows } = await pool.query(
        `SELECT id, salon_id, appointment_id, reason, payment_methods, gateway_status, gateway_reference
           FROM refunds WHERE id = $1 AND gateway_provider = 'tabby'`,
        [refundId],
    );
    const refund = rows[0];
    if (!refund) return { status: "FAILED", message: "Refund not found." };
    if (refund.gateway_status === "REFUNDED") return { status: "REFUNDED", message: null };

    const fail = async (status: "PENDING" | "FAILED", message: string): Promise<TabbyRefundOutcome> => {
        await pool.query(`UPDATE refunds SET gateway_status = $2, gateway_error = $3 WHERE id = $1`, [refundId, status, message.slice(0, 500)]);
        return { status, message };
    };

    try {
        const payRow = await findPaidTabbyPayment(refund.salon_id, refund.appointment_id);
        if (!payRow) return fail("FAILED", "No captured Tabby payment was found for this bill.");
        const amount = tabbyLegAmount(refund.payment_methods as RefundMethodLeg[]);
        const creds = await tabbyService.getSalonTabbyConfig(refund.salon_id, { environment: payRow.environment, followUp: true });
        const remote = await tabbyService.refundTabbyPayment(
            creds, payRow.tabby_payment_id as string, amount, refund.gateway_reference || refundReference(refundId), refund.reason,
        );
        const entry = (remote.refunds ?? []).find((r) => r.reference_id === (refund.gateway_reference || refundReference(refundId)));
        await pool.query(
            `UPDATE refunds SET gateway_status = 'REFUNDED', gateway_refund_id = $2, gateway_error = NULL WHERE id = $1`,
            [refundId, entry?.id ?? null],
        );
        // Bring our Tabby payment record (refunded amount) in line with what Tabby now says.
        await syncPaymentFromTabby(payRow).catch((err) => logger.warn("[tabby] refund sync failed", { message: err?.message }));
        return { status: "REFUNDED", message: null };
    } catch (err: any) {
        logger.warn("[tabby] refund not confirmed", { refundId, status: err?.status ?? null, permanent: isPermanent(err) });
        return fail(isPermanent(err) ? "FAILED" : "PENDING", friendly(err));
    }
}

/** Scheduler: Tabby refunds saved but never confirmed (Tabby was busy, or the server restarted). */
export async function retryPendingTabbyRefunds(): Promise<void> {
    let ids: string[] = [];
    try {
        const { rows } = await pool.query(
            `SELECT id FROM refunds
              WHERE gateway_provider = 'tabby' AND gateway_status = 'PENDING'
                AND created_at < NOW() - INTERVAL '1 minute' AND created_at > NOW() - INTERVAL '2 days'
              ORDER BY created_at LIMIT 50`,
        );
        ids = rows.map((r) => r.id);
    } catch (err) {
        if (isMissingSchema(err)) return; // migration not run here yet: nothing to retry
        throw err;
    }
    for (const id of ids) {
        try { await runTabbyRefund(id); }
        catch (err: any) { logger.warn("[tabby] refund retry failed", { refundId: id, message: err?.message }); }
    }
}
