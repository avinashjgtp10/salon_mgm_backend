// Supplier Purchase Report: per supplier, what was bought in a period and how much of it is paid. Drill down to one supplier for its bills.
//
// Payments are shared over a supplier's bills by the ONE app-wide rule (inventory/payment-allocation.ts: bills a payment was made for first,
// then oldest first), worked out over ALL of the supplier's bills and only then narrowed to the period. So a bill's Paid / Balance here is the
// same as on My Orders and the Orders tab, whatever date range is chosen.
import { NextFunction, Request, Response } from "express";
import pool from "../../config/database";
import { AppError } from "../../middleware/error.middleware";
import { sendSuccess } from "../utils/response.util";
import { getSalonId } from "../utils/salon.util";
import { allocatePayments, loadAllocations } from "../inventory/payment-allocation";

export interface BillInput {
    id: string;
    supplier_id: string;
    supplier_name: string;
    purchase_number: string;
    /** The purchase order this bill came from, if any. */
    po_number: string | null;
    /** 'YYYY-MM-DD' */
    purchase_date: string;
    total: number;
    units: number;
    /** Payment terms in days: the order's own, else the supplier's, else 0. */
    terms_days: number;
}

export type BillState = "paid" | "partial" | "unpaid" | "overdue";

export interface BillRow {
    id: string;
    supplier_id: string;
    supplier_name: string;
    purchase_number: string;
    po_number: string | null;
    purchase_date: string;
    due_date: string;
    units: number;
    total: number;
    paid: number;
    balance: number;
    status: BillState;
}

export interface SupplierRow {
    supplier_id: string;
    supplier_name: string;
    bills: number;
    units: number;
    purchased: number;
    paid: number;
    balance: number;
    overdue_amount: number;
    last_purchase_date: string;
}

const cents = (n: number) => Math.round(n * 100) / 100;

const addDays = (date: string, days: number): string => {
    const d = new Date(`${date}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return date;
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
};

/**
 * @param bills       every bill of the suppliers concerned, OLDEST FIRST
 * @param totalPaid   everything paid to each supplier
 * @param earmarked   money paid for particular bills (loadAllocations)
 * @param from / to   the period, 'YYYY-MM-DD' (either may be left out)
 * @param today       'YYYY-MM-DD'; a bill is overdue only once its due date is BEFORE today
 */
export function buildSupplierPurchaseReport(
    bills: BillInput[],
    totalPaid: Map<string, number>,
    earmarked: Map<string, number>,
    opts: { from?: string; to?: string; today: string },
): { rows: SupplierRow[]; bills: BillRow[] } {
    const bySupplier = new Map<string, BillInput[]>();
    for (const b of bills) bySupplier.set(b.supplier_id, [...(bySupplier.get(b.supplier_id) ?? []), b]);

    const allBills: BillRow[] = [];
    for (const [supplier, list] of bySupplier) {
        const paidByBill = allocatePayments(list.map((b) => ({ id: b.id, total: b.total })), totalPaid.get(supplier) ?? 0, earmarked);
        for (const b of list) {
            const paid = cents(paidByBill.get(b.id) ?? 0);
            const balance = cents(Math.max(0, b.total - paid));
            const due = addDays(b.purchase_date, b.terms_days);
            const status: BillState = balance <= 0.005 ? "paid" : due < opts.today ? "overdue" : paid > 0 ? "partial" : "unpaid";
            allBills.push({
                id: b.id, supplier_id: b.supplier_id, supplier_name: b.supplier_name, purchase_number: b.purchase_number, po_number: b.po_number,
                purchase_date: b.purchase_date, due_date: due, units: b.units, total: cents(b.total), paid, balance, status,
            });
        }
    }

    const inPeriod = allBills.filter((b) => (!opts.from || b.purchase_date >= opts.from) && (!opts.to || b.purchase_date <= opts.to));

    const rows = new Map<string, SupplierRow>();
    for (const b of inPeriod) {
        const r = rows.get(b.supplier_id) ?? {
            supplier_id: b.supplier_id, supplier_name: b.supplier_name, bills: 0, units: 0, purchased: 0, paid: 0, balance: 0, overdue_amount: 0, last_purchase_date: "",
        };
        r.bills += 1;
        r.units += b.units;
        r.purchased += b.total;
        r.paid += b.paid;
        r.balance += b.balance;
        if (b.status === "overdue") r.overdue_amount += b.balance;
        if (b.purchase_date > r.last_purchase_date) r.last_purchase_date = b.purchase_date;
        rows.set(b.supplier_id, r);
    }
    const summary = [...rows.values()]
        .map((r) => ({ ...r, units: cents(r.units), purchased: cents(r.purchased), paid: cents(r.paid), balance: cents(r.balance), overdue_amount: cents(r.overdue_amount) }))
        .sort((a, b) => b.purchased - a.purchased || a.supplier_name.localeCompare(b.supplier_name));
    return { rows: summary, bills: inPeriod };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const list = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x)).filter(Boolean) : undefined);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** POST /report/supplier-purchase  { from?, to?, supplier_ids?, search?, supplier_id? }  ->  { rows, totals } (+ bills when supplier_id is given) */
export async function supplierPurchaseReportHandler(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};
        const from = typeof body.from === "string" && body.from ? body.from : undefined;
        const to = typeof body.to === "string" && body.to ? body.to : undefined;
        if ((from && !DAY.test(from)) || (to && !DAY.test(to))) throw new AppError(400, "from and to must be YYYY-MM-DD", "VALIDATION_ERROR");
        if (from && to && to < from) throw new AppError(400, "to must not be before from", "VALIDATION_ERROR");
        const supplierIds = list(body.supplier_ids);
        if (supplierIds?.some((id) => !UUID.test(id))) throw new AppError(400, "supplier_ids must be supplier ids", "VALIDATION_ERROR");
        const one = typeof body.supplier_id === "string" && body.supplier_id ? body.supplier_id : undefined;
        if (one && !UUID.test(one)) throw new AppError(400, "supplier_id must be a supplier id", "VALIDATION_ERROR");
        const search = typeof body.search === "string" ? body.search.trim().toLowerCase() : "";

        const scope = one ? [one] : supplierIds?.length ? supplierIds : null;
        const { rows: bills } = await pool.query(
            `SELECT p.id, p.supplier_id, s.name AS supplier_name, p.purchase_number, o.order_number AS po_number,
                    p.purchase_date::text AS purchase_date, p.total_amount::float8 AS total,
                    COALESCE(u.units, 0)::float8 AS units,
                    COALESCE(o.payment_terms_days, s.payment_terms_days, 0)::int AS terms_days
               FROM purchases p
               JOIN suppliers s ON s.id = p.supplier_id
               LEFT JOIN orders o ON o.id = p.order_id
               LEFT JOIN (SELECT purchase_id, SUM(quantity) AS units FROM purchase_items GROUP BY purchase_id) u ON u.purchase_id = p.id
              WHERE p.salon_id = $1 ${scope ? "AND p.supplier_id = ANY($2::uuid[])" : ""}
              ORDER BY p.purchase_date ASC, p.created_at ASC`,
            scope ? [salonId, scope] : [salonId],
        );
        const supplierIdsInUse = [...new Set(bills.map((b) => b.supplier_id as string))];
        const { rows: payments } = supplierIdsInUse.length
            ? await pool.query(
                `SELECT supplier_id, COALESCE(SUM(amount), 0)::float8 AS total_paid FROM supplier_payments
                  WHERE salon_id = $1 AND supplier_id = ANY($2::uuid[]) GROUP BY supplier_id`,
                [salonId, supplierIdsInUse],
            )
            : { rows: [] as any[] };

        const today = new Date().toISOString().slice(0, 10);
        const built = buildSupplierPurchaseReport(
            bills.map((b) => ({ ...b, purchase_date: String(b.purchase_date).slice(0, 10) })) as BillInput[],
            new Map(payments.map((p: any) => [p.supplier_id as string, Number(p.total_paid) || 0])),
            await loadAllocations(pool, salonId, supplierIdsInUse),
            { from, to, today },
        );

        const rows = search ? built.rows.filter((r) => r.supplier_name.toLowerCase().includes(search)) : built.rows;
        const totals = rows.reduce(
            (t, r) => ({ suppliers: t.suppliers + 1, bills: t.bills + r.bills, units: t.units + r.units, purchased: cents(t.purchased + r.purchased), paid: cents(t.paid + r.paid), balance: cents(t.balance + r.balance), overdue_amount: cents(t.overdue_amount + r.overdue_amount) }),
            { suppliers: 0, bills: 0, units: 0, purchased: 0, paid: 0, balance: 0, overdue_amount: 0 },
        );
        sendSuccess(res, 200, { rows, totals, ...(one ? { bills: built.bills.filter((b) => b.supplier_id === one) } : {}) }, "Supplier purchase report fetched successfully");
    } catch (err) { next(err); }
}
