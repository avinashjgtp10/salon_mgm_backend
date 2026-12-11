// A bill with a refund is locked: lowering it afterwards would return the same
// money twice, and removing it would lose the record. Bills without a refund
// behave as before.

import pool from "../../config/database";
import { AppError } from "../../middleware/error.middleware";

export async function billHasRefund(appointmentId: string): Promise<boolean> {
    try {
        const { rows } = await pool.query(`SELECT 1 FROM refunds WHERE appointment_id = $1 LIMIT 1`, [appointmentId]);
        return rows.length > 0;
    } catch (err: any) {
        // The refunds table doesn't exist until Migration/add_refunds.sql has been
        // run. No table means no refunds — editing bills must keep working.
        if (err?.code !== "42P01") throw err;
        return false;
    }
}

export async function assertBillNotRefunded(appointmentId: string | null | undefined, action: "edited" | "cancelled" | "deleted"): Promise<void> {
    if (!appointmentId || !(await billHasRefund(appointmentId))) return;
    throw new AppError(409, `This bill has a refund, so it can't be ${action}.`, "BILL_HAS_REFUND");
}

const ITEM_LISTS = ["services", "package_items", "product_items", "membership_items"];

const rowSignatures = (rows: any[] | null | undefined): string =>
    (rows ?? [])
        .map((r) => {
            const qty = Number(r?.quantity) || Number(r?.qty) || 1;
            const price = Number(r?.price) || 0;
            const total = r?.total === undefined || r?.total === null ? price * qty : Number(r.total) || 0;
            const itemId = r?.service_id ?? r?.package_id ?? r?.product_id ?? r?.membership_id ?? "";
            return [itemId, qty, price.toFixed(2), total.toFixed(2), r?.staff_id ?? ""].join("|");
        })
        .sort()
        .join(";");

/**
 * Does this update change the bill itself? Screens re-send the whole appointment
 * (for example when collecting a due amount), so the values are compared rather
 * than just checking which fields were sent.
 */
export function changesBill(existing: any, patch: any): boolean {
    if (patch.status === "cancelled" || patch.status === "deleted") return true;
    if (patch.client_id !== undefined && String(patch.client_id ?? "") !== String(existing.client_id ?? "")) return true;
    if (ITEM_LISTS.some((k) => k in patch && rowSignatures(patch[k]) !== rowSignatures(existing[k]))) return true;
    if (["discount_value", "ex_charges", "travel_charge", "tip_amount"].some((k) => k in patch && Math.abs((Number(patch[k]) || 0) - (Number(existing[k]) || 0)) > 0.005)) return true;
    if ("discount_type" in patch && Number(existing.discount_value) > 0 && patch.discount_type !== existing.discount_type) return true;
    return "include_gst" in patch && (patch.include_gst !== false) !== (existing.include_gst !== false);
}
