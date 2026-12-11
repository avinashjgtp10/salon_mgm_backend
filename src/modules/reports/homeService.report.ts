// Home Service Report: one row per Home Service booking (appointments.is_home_service), in the salon's own time zone.
// The client's address follows the app's Home Service rule (see appointments/homeServiceAddress.ts): only managers,
// receptionists, owners and the staff on that booking see it. Everyone else gets the row with the address withheld,
// and the search can't be used to find an address either.
import pool from "../../config/database";
import { PermUser } from "../../middleware/permission.middleware";
import { assignedStaffIds, loadViewer } from "../appointments/homeServiceAddress";

export interface HomeServiceReportFilters {
    from: string;
    to: string;
    statuses?: string[];
    staff_ids?: string[];
    search?: string;
}

export interface HomeServiceReportRow {
    id: string;
    appointment_date: string;
    time: string;
    client_name: string | null;
    phone_number: string | null;
    /** null when withheld (address_hidden) or when none was entered. */
    address: string | null;
    address_hidden: boolean;
    /** null = billed on the spot, no departure. */
    travel_minutes: number | null;
    services: string;
    staff_names: string;
    status: string;
    bill_amount: number;
    paid_amount: number;
    due_amount: number;
    payment_method: string | null;
    invoice_number: string | null;
}

export interface HomeServiceReportStats {
    bookings: number;
    completed: number;
    cancelled: number;
    no_show: number;
    upcoming: number;
    total_billed: number;
    total_collected: number;
    average_travel_minutes: number | null;
}

export interface HomeServiceReportResponse {
    rows: HomeServiceReportRow[];
    stats: HomeServiceReportStats;
    /** True when more bookings matched than the report returns. */
    truncated: boolean;
}

export const HOME_SERVICE_REPORT_LIMIT = 5000;

const COMPLETED = new Set(["paid", "completed"]);
const CANCELLED = new Set(["cancelled", "deleted"]);
const UPCOMING = new Set(["booked", "confirmed", "in_progress", "partial"]);

// Same rule as the other appointment reports: an old unpaid "booked" slot that has passed counts as a no-show.
const STATUS_SQL = `(CASE
    WHEN a.status::text = 'no_show' THEN 'no-show'
    WHEN a.status::text = 'booked' AND a.ends_at < NOW() AND a.deleted_at IS NULL THEN 'no-show'
    ELSE a.status::text END)`;
const TZ = `COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')`;
const ITEMS = `(COALESCE(a.services, '[]'::jsonb) || COALESCE(a.package_items, '[]'::jsonb) || COALESCE(a.product_items, '[]'::jsonb) || COALESCE(a.membership_items, '[]'::jsonb))`;

const round2 = (n: number): number => Math.round((Number(n) || 0) * 100) / 100;

export async function getHomeServiceReport(salonId: string, filters: HomeServiceReportFilters, user?: PermUser): Promise<HomeServiceReportResponse> {
    const values: unknown[] = [salonId, filters.from, filters.to];
    const where = [
        "a.salon_id = $1",
        "a.is_home_service = TRUE",
        // Anchored to the salon's own midnight, not the database's (UTC).
        `a.scheduled_at >= ($2::date::timestamp AT TIME ZONE ${TZ})`,
        `a.scheduled_at < (($3::date + interval '1 day')::timestamp AT TIME ZONE ${TZ})`,
    ];
    if (filters.statuses?.length) {
        values.push(filters.statuses);
        where.push(`${STATUS_SQL} = ANY($${values.length}::text[])`);
    }

    const { rows } = await pool.query(
        `SELECT a.id, a.staff_id, a.services, a.package_items, a.membership_items,
                TO_CHAR(a.scheduled_at AT TIME ZONE ${TZ}, 'YYYY-MM-DD') AS appointment_date,
                TO_CHAR(a.scheduled_at AT TIME ZONE ${TZ}, 'HH12:MI AM') AS time,
                ${STATUS_SQL} AS status,
                a.home_service_address, a.home_service_travel_minutes,
                c.full_name AS client_name, c.phone_number,
                COALESCE((SELECT string_agg(x->>'name', ', ') FROM jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) x WHERE COALESCE(x->>'name', '') <> ''), '') AS services_text,
                COALESCE((SELECT string_agg(DISTINCT NULLIF(x->>'staff_name', ''), ', ') FROM jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) x),
                         NULLIF(TRIM(CONCAT(st.first_name, ' ', COALESCE(st.last_name, ''))), ''), '') AS staff_text,
                COALESCE(sale.total_amount, (SELECT SUM(COALESCE(NULLIF(i->>'price', '')::numeric, 0) * COALESCE(NULLIF(COALESCE(i->>'quantity', i->>'qty'), '')::numeric, 1))
                                               FROM jsonb_array_elements(${ITEMS}) i), 0) + CASE WHEN sale.total_amount IS NULL THEN COALESCE(a.travel_charge, 0) ELSE 0 END AS bill_amount,
                COALESCE(pay.paid, 0) AS paid_amount, pay.methods AS payment_method, sale.invoice_number
           FROM appointments a
           LEFT JOIN clients c ON c.id = a.client_id
           LEFT JOIN staff st ON st.id = a.staff_id
           LEFT JOIN LATERAL (SELECT s.invoice_number, s.total_amount FROM sales s WHERE s.appointment_id = a.id ORDER BY s.created_at DESC LIMIT 1) sale ON TRUE
           LEFT JOIN LATERAL (SELECT SUM(p.paid_amount) AS paid, string_agg(DISTINCT p.payment_method, ', ') AS methods FROM payments p WHERE p.appointment_id = a.id) pay ON TRUE
          WHERE ${where.join(" AND ")}
          ORDER BY a.scheduled_at DESC
          LIMIT ${HOME_SERVICE_REPORT_LIMIT + 1}`,
        values,
    );

    const viewer = await loadViewer(user);
    const search = filters.search?.trim().toLowerCase();
    const staffFilter = filters.staff_ids?.length ? new Set(filters.staff_ids) : null;

    const out: HomeServiceReportRow[] = [];
    for (const r of rows) {
        const onVisit = assignedStaffIds(r);
        if (staffFilter && !onVisit.some((id) => staffFilter.has(id))) continue;
        const canSeeAddress = viewer.seesAll || (!!viewer.staffId && onVisit.includes(viewer.staffId));
        const row: HomeServiceReportRow = {
            id: r.id,
            appointment_date: r.appointment_date,
            time: r.time,
            client_name: r.client_name ?? null,
            phone_number: r.phone_number ?? null,
            address: canSeeAddress ? (r.home_service_address || null) : null,
            address_hidden: !canSeeAddress,
            travel_minutes: r.home_service_travel_minutes === null || r.home_service_travel_minutes === undefined ? null : Number(r.home_service_travel_minutes),
            services: r.services_text,
            staff_names: r.staff_text,
            status: r.status,
            bill_amount: round2(r.bill_amount),
            paid_amount: round2(r.paid_amount),
            due_amount: 0,
            payment_method: r.payment_method ?? null,
            invoice_number: r.invoice_number != null ? String(r.invoice_number) : null,
        };
        // Money still owed only makes sense on a booking that is not cancelled, deleted or missed.
        if (!CANCELLED.has(row.status) && row.status !== "no-show") row.due_amount = round2(Math.max(0, row.bill_amount - row.paid_amount));
        // The address is deliberately not searched: a hidden address must not be discoverable by guessing.
        if (search && ![row.client_name, row.phone_number, row.invoice_number, row.services, row.staff_names].some((v) => (v ?? "").toLowerCase().includes(search))) continue;
        out.push(row);
    }

    const truncated = rows.length > HOME_SERVICE_REPORT_LIMIT;
    if (truncated && out.length > HOME_SERVICE_REPORT_LIMIT) out.length = HOME_SERVICE_REPORT_LIMIT;

    const travel = out.filter((r) => r.travel_minutes !== null).map((r) => r.travel_minutes as number);
    const billable = out.filter((r) => !CANCELLED.has(r.status) && r.status !== "no-show");
    return {
        rows: out,
        truncated,
        stats: {
            bookings: out.length,
            completed: out.filter((r) => COMPLETED.has(r.status)).length,
            cancelled: out.filter((r) => CANCELLED.has(r.status)).length,
            no_show: out.filter((r) => r.status === "no-show").length,
            upcoming: out.filter((r) => UPCOMING.has(r.status)).length,
            total_billed: round2(billable.reduce((s, r) => s + r.bill_amount, 0)),
            total_collected: round2(out.reduce((s, r) => s + r.paid_amount, 0)),
            average_travel_minutes: travel.length ? Math.round(travel.reduce((s, m) => s + m, 0) / travel.length) : null,
        },
    };
}
