import pool from "../../config/database";
import logger from "../../config/logger";
import { AppError } from "../../middleware/error.middleware";
import { staffWagesRepository } from "../staff/staffSettings.repository";
import { attendanceService } from "../attendance/attendance.service";
import { staffRequestsService } from "../staff-requests/staffRequests.service";
import { commissionCalculationService } from "../commission/commissionCalculation.service";
import { tipCalculationService } from "../tips/tipCalculation.service";
import { emailService } from "../utils/email.service";
import { renderPayrollReceiptPdf } from "./payroll-receipt-pdf.service";
import { renderPayrollSlipPdf } from "./payroll-slip-pdf.service";
import { buildSlipDocumentId, buildReceiptDocumentId } from "./payroll-document-id.util";
import { translator } from "../../config/i18n";
import { getSalonLanguage } from "../../config/language";
import {
    payrollEntryRepository, payrollAdjustmentRepository, payrollPaymentRepository, salaryAdvanceRepository,
} from "./payroll.repository";
import {
    AdjustPayrollBody, CommissionByCategory, PayPayrollBody, StaffPayrollSummary, PayrollStatement, PayrollPayment,
    CreateSalaryAdvanceBody, SalaryAdvanceListQuery, UpdateSalaryAdvanceBody,
} from "./payroll.types";
import { amountInWords } from "../salon-client-invoices/amount-in-words.util";
import { payableDays, salaryBase, attendanceBonusAmount, belowCommissionThreshold, type AttendanceDayCounts } from "./payroll.payableDays";

type SalonBranding = { business_name: string; logo_url: string | null; email: string | null; phone: string | null; address: string | null; timezone: string | null; currency: string | null };

async function getSalonBranding(salonId: string): Promise<SalonBranding> {
    const { rows } = await pool.query(
        `SELECT business_name, logo_url, email, phone, address, timezone, currency FROM salons WHERE id = $1`,
        [salonId]
    );
    const salon = rows[0] ?? {};
    return {
        business_name: salon.business_name ?? "Salon",
        logo_url: salon.logo_url ?? null,
        email: salon.email ?? null,
        phone: salon.phone ?? null,
        address: salon.address ?? null,
        timezone: salon.timezone ?? null,
        currency: salon.currency ?? null,
    };
}

async function getStaffNameAndDesignation(staffId: string): Promise<{ name: string; designation: string | null; email: string | null; firstName: string }> {
    const { rows } = await pool.query(`SELECT first_name, last_name, designation, email FROM staff WHERE id = $1`, [staffId]);
    const staff = rows[0];
    if (!staff) throw new AppError(404, "Staff member not found", "NOT_FOUND");
    return {
        name: [staff.first_name, staff.last_name].filter(Boolean).join(" "),
        designation: staff.designation ?? null,
        email: staff.email ?? null,
        firstName: staff.first_name,
    };
}

// commission_earned's category enum also includes gift_cards/cancellation,
// which the plan's breakdown (services/products/memberships/packages) never
// asked for — lumped into "other" here rather than silently dropped, so the
// aggregate total still reconciles against commissionCalculationService's
// own combined total. Flagged as a deviation in the implementation report.
const COMMISSION_CATEGORIES: (keyof CommissionByCategory)[] = ["services", "products", "memberships", "packages"];

async function getActiveStaffForSalon(salonId: string): Promise<{ id: string }[]> {
    const { rows } = await pool.query(
        `SELECT id FROM staff WHERE salon_id = $1 AND (is_active IS NULL OR is_active = true)`,
        [salonId]
    );
    return rows;
}

// Reuses commissionCalculationService.getEarnedBySalon per-category (one
// call per category) instead of duplicating its SQL — the existing
// aggregate function doesn't break commission out by category in one call
// (it groups by staff only), so this loops it. Cleanest reuse per the
// plan's "reusing the existing function, not duplicating SQL" instruction;
// documented as a deviation since the plan assumed a single-call breakdown.
async function getCommissionByCategoryForSalon(
    salonId: string, startDate: string, endDate: string
): Promise<Map<string, CommissionByCategory & { total: number }>> {
    const byStaff = new Map<string, CommissionByCategory & { total: number }>();
    const categoryResults = await Promise.all(
        COMMISSION_CATEGORIES.map((cat) =>
            commissionCalculationService.getEarnedBySalon(salonId, undefined, startDate, endDate, undefined, cat)
                .then((rows) => ({ cat, rows }))
        )
    );
    // "other" (gift_cards/cancellation) computed as the delta between the
    // per-category sum and the salon-wide total, so a staff member earning
    // commission in an uncovered category still shows up in the grand total
    // instead of silently vanishing.
    const totalRows = await commissionCalculationService.getEarnedBySalon(salonId, undefined, startDate, endDate);

    for (const { cat, rows } of categoryResults) {
        for (const row of rows) {
            const entry = byStaff.get(row.staff_id) ?? { services: 0, products: 0, memberships: 0, packages: 0, other: 0, total: 0 };
            entry[cat] = row.total_earned;
            byStaff.set(row.staff_id, entry);
        }
    }
    for (const row of totalRows) {
        const entry = byStaff.get(row.staff_id) ?? { services: 0, products: 0, memberships: 0, packages: 0, other: 0, total: 0 };
        const categorized = entry.services + entry.products + entry.memberships + entry.packages;
        entry.other = Math.max(0, Math.round((row.total_earned - categorized) * 100) / 100);
        entry.total = row.total_earned;
        byStaff.set(row.staff_id, entry);
    }
    return byStaff;
}

// Total hours each staff member worked in the period, keyed by staff id. Uses the same
// attendanceService.getRange the Attendance report uses, so payroll hours always match that
// report: break time is already excluded and approved-leave days are already zeroed.
async function getHoursWorkedByStaff(salonId: string, startDate: string, endDate: string): Promise<Map<string, number>> {
    const { records } = await attendanceService.getRange(salonId, startDate, endDate);
    const hours = new Map<string, number>();
    for (const r of records) {
        hours.set(r.staff_id, (hours.get(r.staff_id) ?? 0) + Number(r.hours_worked ?? 0));
    }
    return hours;
}

// Days each staff member was rostered in the period, and how many of those were Absent / Half Day (approved-leave days are left out of
// both: leave is paid). A date-specific schedule row beats the weekly one, and a day off is not a rostered day. Used for the
// fixed-salary base pay (payroll.payableDays.ts), so payroll, the Attendance report and the auto-absent job all read the same rows.
async function getAttendanceDayCounts(salonId: string, startDate: string, endDate: string): Promise<Map<string, AttendanceDayCounts>> {
    // Unpaid leave (Phase 2) needs staff_leaves.unpaid_days; before that SQL has run the older, unpaid-free count is used.
    try {
        return await queryAttendanceDayCounts(salonId, startDate, endDate, true);
    } catch (e: any) {
        if (e?.code !== "42703" && e?.code !== "42P01") throw e;
        return queryAttendanceDayCounts(salonId, startDate, endDate, false);
    }
}

async function queryAttendanceDayCounts(salonId: string, startDate: string, endDate: string, withUnpaid: boolean): Promise<Map<string, AttendanceDayCounts>> {
    // Unpaid approved leave, plus an unpaid salon holiday, come off the payable days like an absence (QA P1-14, P3-11).
    const unpaidPart = withUnpaid
        ? `(COALESCE((SELECT SUM(l.unpaid_days / GREATEST(1, (l.end_date::date - l.start_date::date + 1))) FROM staff_leaves l
                     WHERE l.staff_id = s.id AND l.status = 'approved' AND days.day BETWEEN l.start_date::date AND l.end_date::date), 0)
           + (SELECT COUNT(*) FROM salon_holidays h WHERE h.salon_id = s.salon_id AND h.date = days.day AND NOT h.is_paid))::float`
        : `0::float`;
    const holidayPart = withUnpaid ? `EXISTS (SELECT 1 FROM salon_holidays h WHERE h.salon_id = s.salon_id AND h.date = days.day)` : `false`;
    const { rows } = await pool.query(
        `WITH days AS (SELECT d::date AS day FROM generate_series($2::date, $3::date, interval '1 day') AS d),
         roster AS (
           SELECT s.id AS staff_id, days.day,
                  EXISTS (SELECT 1 FROM staff_leaves l WHERE l.staff_id = s.id AND l.status = 'approved'
                          AND days.day BETWEEN l.start_date::date AND l.end_date::date) AS on_leave,
                  ${unpaidPart} AS unpaid_part,
                  ${holidayPart} AS on_holiday
           FROM staff s CROSS JOIN days
           JOIN LATERAL (
             SELECT ss.is_available, ss.start_time, ss.end_time FROM staff_schedules ss
             WHERE ss.staff_id = s.id AND (ss.date = days.day OR (ss.date IS NULL AND ss.day_of_week = EXTRACT(DOW FROM days.day)))
             ORDER BY ss.date NULLS LAST LIMIT 1
           ) sh ON sh.is_available = true AND sh.start_time IS NOT NULL AND sh.end_time IS NOT NULL
           WHERE s.salon_id = $1 AND s.is_active = true
         )
         SELECT r.staff_id,
                COUNT(*)::int AS rostered_days,
                COUNT(*) FILTER (WHERE a.status = 'absent' AND NOT r.on_leave AND NOT r.on_holiday)::int AS absent_days,
                COUNT(*) FILTER (WHERE a.status = 'half_day' AND NOT r.on_leave AND NOT r.on_holiday)::int AS half_days,
                (COUNT(*) FILTER (WHERE a.status IN ('present','late') AND NOT r.on_leave)
                 + 0.5 * COUNT(*) FILTER (WHERE a.status = 'half_day' AND NOT r.on_leave))::float AS present_days,
                COALESCE(SUM(r.unpaid_part) FILTER (WHERE r.on_leave OR r.on_holiday), 0)::float AS unpaid_leave_days
         FROM roster r
         LEFT JOIN attendance a ON a.salon_id = $1 AND a.staff_id = r.staff_id AND a.date = r.day
         GROUP BY r.staff_id`,
        [salonId, startDate, endDate]
    );
    return new Map(rows.map((r: any) => [String(r.staff_id), { rostered_days: Number(r.rostered_days), absent_days: Number(r.absent_days), half_days: Number(r.half_days), present_days: Number(r.present_days), unpaid_leave_days: Number(r.unpaid_leave_days) }]));
}

// "Rupees Three Hundred Sixty Two and Twenty Five Paise Only". The shared helper is Indian-rupee only,
// so for any other currency the statement simply leaves the line out rather than print the wrong currency.
function netPayInWords(amount: number, currency: string | null): string | null {
    if (currency && currency.toUpperCase() !== "INR") return null;
    const safe = Math.max(0, Math.round(amount * 100) / 100);
    const rupees = Math.floor(safe);
    const paise = Math.round((safe - rupees) * 100);
    const base = amountInWords(rupees).replace(/ Only$/, "");
    if (!paise) return `${base} Only`;
    const paiseWords = amountInWords(paise).replace(/^Rupees /, "").replace(/ Only$/, "");
    return `${base} and ${paiseWords} Paise Only`;
}

// The staff member's own branch; falls back to the salon's main branch when none is set. Each query uses
// exactly the parameters it is given — Postgres rejects an unused $n ("could not determine data type").
async function loadBranch(salonId: string, branchId: string | null) {
    const { rows } = branchId
        ? await pool.query(`SELECT * FROM branches WHERE id = $1 AND salon_id = $2`, [branchId, salonId])
        : await pool.query(`SELECT * FROM branches WHERE salon_id = $1 ORDER BY is_main DESC, created_at ASC LIMIT 1`, [salonId]);
    const b = rows[0];
    return {
        name: (b?.name ?? null) as string | null,
        address: b ? ([b.address_line1, b.address_line2, b.city, b.state, b.pincode].filter(Boolean).join(", ") || null) : null,
        phone: (b?.phone ?? null) as string | null,
        email: (b?.email ?? null) as string | null,
    };
}

// Renders the "Salary Payment Receipt" PDF — used by both the e-mailed copy and the on-screen download,
// so the two can never drift apart.
async function renderReceiptPdfFor(
    salonId: string, staffId: string, summary: StaffPayrollSummary, payment: PayrollPayment, periodStart: string, periodEnd: string
): Promise<Buffer> {
    const [salon, staffRes] = await Promise.all([
        getSalonBranding(salonId),
        pool.query(`SELECT first_name, last_name, designation, staff_code, joined_date, branch_id FROM staff WHERE id = $1 AND salon_id = $2`, [staffId, salonId]),
    ]);
    const st = staffRes.rows[0];
    if (!st) throw new AppError(404, "Staff member not found", "NOT_FOUND");
    const branch = await loadBranch(salonId, st.branch_id ?? null);

    return renderPayrollReceiptPdf({
        // The header shows the staff member's branch contact details, falling back to the salon's own.
        salon: { ...salon, address: branch.address || salon.address, phone: branch.phone || salon.phone, email: branch.email || salon.email },
        branchName: branch.name,
        staffName: [st.first_name, st.last_name].filter(Boolean).join(" "),
        staffDesignation: st.designation ?? null,
        employeeCode: st.staff_code ?? null,
        joinedDate: dateOnly(st.joined_date),
        periodStart,
        periodEnd,
        documentId: buildReceiptDocumentId(payment.id, periodStart),
        summary,
        payment,
        amountInWords: netPayInWords(Number(payment.amount), salon.currency),
    });
}

function dateOnly(value: unknown): string | null {
    if (value instanceof Date && !isNaN(value.getTime())) {
        const p = (n: number) => String(n).padStart(2, "0");
        return `${value.getFullYear()}-${p(value.getMonth() + 1)}-${p(value.getDate())}`;
    }
    return typeof value === "string" ? value.slice(0, 10) : null;
}

export const payrollService = {
    async getStaffSummary(salonId: string, periodStart: string, periodEnd: string): Promise<StaffPayrollSummary[]> {
        const [staffRows, commissionByStaff, tipsByStaff, entries, hoursByStaff, dayCounts, attSettings] = await Promise.all([
            getActiveStaffForSalon(salonId),
            getCommissionByCategoryForSalon(salonId, periodStart, periodEnd),
            tipCalculationService.getEarnedBySalon(salonId, periodStart, periodEnd),
            payrollEntryRepository.listForPeriod(salonId, periodStart, periodEnd),
            getHoursWorkedByStaff(salonId, periodStart, periodEnd),
            getAttendanceDayCounts(salonId, periodStart, periodEnd),
            attendanceService.getSettings(salonId),
        ]);
        const bonusSetting = Number(attSettings.attendance_bonus ?? 0);
        const thresholdDays = Number(attSettings.commission_threshold_days ?? 0);

        const tipsMap = new Map(tipsByStaff.map((t) => [t.staff_id, t]));
        const entryMap = new Map(entries.map((e) => [e.staff_id, e]));

        // Staff rows fetched separately for first/last name etc. — the
        // commission/tip aggregates already carry staff display fields, but
        // a staff member with zero commission/tips this period wouldn't
        // appear in either, so names come from a plain staff lookup instead.
        const { rows: staffDetails } = await pool.query(
            `SELECT id, first_name, last_name, email, calendar_color, designation FROM staff WHERE id = ANY($1::uuid[])`,
            [staffRows.map((s) => s.id)]
        );

        const summaries = await Promise.all(staffDetails.map(async (staff): Promise<StaffPayrollSummary> => {
            const wage = await staffWagesRepository.findByStaffId(staff.id);
            const commission = commissionByStaff.get(staff.id) ?? { services: 0, products: 0, memberships: 0, packages: 0, other: 0, total: 0 };
            const tips = tipsMap.get(staff.id);
            const entry = entryMap.get(staff.id);
            const advanceTotal = await salaryAdvanceRepository.totalForPeriod(salonId, staff.id, periodStart, periodEnd);

            // pg returns NUMERIC columns as strings ("9000.00"). Left as-is, "+" below
            // concatenates instead of adding ("9000.00" + 1720 -> "9000.001720"), which
            // silently dropped commission and bonus from Net. Coerce every addend.
            // How basic salary is worked out depends on the staff member's pay type:
            //   hourly -> hours worked in the period x hourly rate
            //   salary -> the fixed salary_amount
            // A manual "Basic Salary" adjustment saved on the payroll entry still wins over both.
            const isHourly = wage?.compensation_type === "hourly";
            const hourlyRate = isHourly ? Number(wage?.hourly_rate ?? 0) : null;
            const hoursWorked = isHourly ? Math.round((hoursByStaff.get(staff.id) ?? 0) * 100) / 100 : null;
            // A fixed salary is cut for the days the person was rostered but absent (half a day for a half day). No roster, or no
            // absences, means the full salary as before.
            const days = !isHourly ? dayCounts.get(String(staff.id)) : undefined;
            const calculatedBase = isHourly
                ? Math.round((hoursWorked ?? 0) * (hourlyRate ?? 0) * 100) / 100
                : salaryBase(Number(wage?.salary_amount ?? 0), days);
            const baseSalary = Number(entry?.base_salary && entry.base_salary > 0 ? entry.base_salary : calculatedBase);
            // commission/tips columns on payroll_entries hold a manual
            // adjustment override once one has been made (see
            // payroll.repository.updateField's comment) — otherwise the
            // live calculated total is authoritative, matching the plan's
            // "re-fetch live totals at pay time" requirement.
            // Owner's minimum-days rule: below it the live commission is held back (a manual commission adjustment still wins).
            const commissionHeld = !(entry && entry.commission > 0) && belowCommissionThreshold(thresholdDays, days);
            const commissionTotal = commissionHeld ? 0 : Number(entry && entry.commission > 0 ? entry.commission : commission.total);
            const tipsTotal = Number(entry && entry.tips > 0 ? entry.tips : (tips?.total_tips ?? 0));
            const bonus = Number(entry?.bonus ?? 0);
            // Automatic clean-attendance bonus, kept separate from the manual bonus so an adjustment never hides or doubles it.
            const attendanceBonus = !isHourly ? attendanceBonusAmount(bonusSetting, days) : 0;
            const deductions = Number(entry?.deductions ?? 0);
            const otherEarning = Number(entry?.other_earning ?? 0);
            // payroll_entries.salary_advance holds a manual adjustment override once
            // one has been made; otherwise the recorded advances total applies.
            const advance = Number(entry && entry.salary_advance > 0 ? entry.salary_advance : advanceTotal);
            const netSalary = baseSalary + commissionTotal + tipsTotal + bonus + attendanceBonus + otherEarning - deductions - advance;

            const adjustments = entry ? await payrollAdjustmentRepository.listByEntry(entry.id) : [];

            return {
                staff_id: staff.id,
                staff_first_name: staff.first_name,
                staff_last_name: staff.last_name,
                staff_email: staff.email,
                staff_calendar_color: staff.calendar_color,
                staff_designation: staff.designation,
                base_salary: baseSalary,
                compensation_type: wage?.compensation_type ?? "none",
                hourly_rate: hourlyRate,
                hours_worked: hoursWorked,
                rostered_days: days ? days.rostered_days : null,
                absent_days: days ? days.absent_days : null,
                half_days: days ? days.half_days : null,
                payable_days: days ? payableDays(days) : null,
                unpaid_leave_days: days ? (days.unpaid_leave_days ?? 0) : null,
                present_days: days && days.present_days !== undefined ? days.present_days : null,
                attendance_bonus: attendanceBonus,
                commission_note: commissionHeld ? `Below ${thresholdDays} days` : null,
                commission_by_category: { services: commission.services, products: commission.products, memberships: commission.memberships, packages: commission.packages, other: commission.other },
                commission_total: commissionTotal,
                tips_total: tipsTotal,
                tips_pending: tips?.pending_payout ?? 0,
                tips_paid: tips?.paid_out ?? 0,
                bonus,
                deductions,
                other_earning: otherEarning,
                salary_advance: advance,
                net_salary: Math.round(netSalary * 100) / 100,
                status: entry?.status ?? "draft",
                payment_method: entry?.payment_method ?? null,
                payment_date: entry?.payment_date ?? null,
                payroll_entry_id: entry?.id ?? null,
                adjustments,
            };
        }));

        return summaries.sort((a, b) => a.staff_first_name.localeCompare(b.staff_first_name));
    },

    async adjustPayroll(salonId: string, staffId: string, body: AdjustPayrollBody, adjustedBy?: string | null): Promise<StaffPayrollSummary> {
        if (typeof body.adjusted_value !== "number" || !Number.isFinite(body.adjusted_value)) {
            throw new AppError(400, "adjusted_value must be a number", "VALIDATION_ERROR");
        }

        const entry = await payrollEntryRepository.ensureForPeriod(salonId, staffId, body.period_start, body.period_end);
        if (entry.status === "paid" || entry.locked_at) {
            throw new AppError(409, "This payroll period has already been paid and is locked", "PAYROLL_LOCKED");
        }

        const COLUMN_TO_FIELD_VALUE: Record<string, number> = {
            commission: entry.commission,
            bonus: entry.bonus,
            tips: entry.tips,
            deduction: entry.deductions,
            other_earning: entry.other_earning,
            salary: entry.base_salary,
            salary_advance: entry.salary_advance > 0
                ? entry.salary_advance
                : await salaryAdvanceRepository.totalForPeriod(salonId, staffId, body.period_start, body.period_end),
        };
        const originalValue = COLUMN_TO_FIELD_VALUE[body.field];

        await payrollAdjustmentRepository.insert({
            salon_id: salonId,
            staff_id: staffId,
            payroll_entry_id: entry.id,
            field: body.field,
            original_value: originalValue,
            adjusted_value: body.adjusted_value,
            reason: (body.reason ?? "").trim(), // optional - stored as an empty string when left blank
            adjusted_by: adjustedBy ?? null,
        });

        await payrollEntryRepository.updateField(entry.id, salonId, body.field, body.adjusted_value);

        const [summary] = await this.getStaffSummary(salonId, body.period_start, body.period_end)
            .then((rows) => rows.filter((r) => r.staff_id === staffId));
        return summary;
    },

    // "Delete" on a Payroll row: drops this staff member's unpaid payroll record for the period, including every
    // adjustment made to it, so the row goes back to the calculated figures. A paid period can't be deleted.
    async resetPayroll(salonId: string, staffId: string, periodStart: string, periodEnd: string): Promise<StaffPayrollSummary | undefined> {
        const entry = await payrollEntryRepository.findForPeriod(salonId, staffId, periodStart, periodEnd);
        if (entry) {
            if (entry.status === "paid" || entry.locked_at) {
                throw new AppError(409, "This payroll period has already been paid and is locked", "PAYROLL_LOCKED");
            }
            await payrollEntryRepository.deleteUnpaid(entry.id, salonId);
        }
        const rows = await this.getStaffSummary(salonId, periodStart, periodEnd);
        return rows.find((r) => r.staff_id === staffId);
    },

    async payStaff(salonId: string, staffId: string, body: PayPayrollBody, paidBy?: string | null): Promise<{
        summary: StaffPayrollSummary; receiptSent: boolean;
    }> {
        const [summary] = await this.getStaffSummary(salonId, body.period_start, body.period_end)
            .then((rows) => rows.filter((r) => r.staff_id === staffId));
        if (!summary) throw new AppError(404, "Staff member not found for this salon", "NOT_FOUND");
        if (summary.status === "paid") {
            throw new AppError(409, "This payroll period has already been paid", "ALREADY_PAID");
        }

        // Payroll checklist (QA P2-20): a leave request or correction still waiting in this period blocks Pay until it is decided or skipped.
        if (!body.skip_pending_checks) {
            const waiting = await staffRequestsService.pendingForPayroll(salonId, body.period_start, body.period_end, staffId).catch(() => []);
            if (waiting.length) {
                throw new AppError(409, `${waiting.length} request${waiting.length === 1 ? " is" : "s are"} still waiting for this period. Decide ${waiting.length === 1 ? "it" : "them"} first, or skip.`, "PENDING_REQUESTS");
            }
        }

        const entry = await payrollEntryRepository.ensureForPeriod(salonId, staffId, body.period_start, body.period_end);

        const client = await pool.connect();
        let paymentId: string;
        try {
            await client.query("BEGIN");

            // Duplicate-payment guard — belt-and-suspenders with the
            // UNIQUE(payroll_entry_id) constraint: this re-check inside the
            // transaction closes the race between the getStaffSummary read
            // above and this insert.
            const { rows: existingPayment } = await client.query(
                `SELECT id FROM payroll_payments WHERE payroll_entry_id = $1`,
                [entry.id]
            );
            if (existingPayment[0]) {
                throw new AppError(409, "This payroll period has already been paid", "ALREADY_PAID");
            }

            const netSalary = summary.net_salary;
            const { rows: paymentRows } = await client.query(
                `INSERT INTO payroll_payments (salon_id, staff_id, payroll_entry_id, amount, payment_method, payment_reference, paid_by)
                 VALUES ($1,$2,$3,$4,$5,$6,$7)
                 RETURNING id`,
                [salonId, staffId, entry.id, netSalary, body.payment_method, body.payment_reference ?? null, paidBy ?? null]
            );
            paymentId = paymentRows[0].id;

            await client.query(
                `UPDATE payroll_entries
                 SET status = 'paid', paid_amount = $1, payment_method = $2, payment_date = NOW(), locked_at = NOW(), updated_at = NOW()
                 WHERE id = $3 AND salon_id = $4`,
                [netSalary, body.payment_method, entry.id, salonId]
            );

            // The payout covers this period's commission and tips as well as the salary, so those earnings are settled in the SAME
            // transaction: the Commission and Tip tables show them as Settled the moment the payroll shows Paid, and if either step
            // fails the payment is rolled back too, so the three can never disagree. Only pending rows dated inside the period are
            // touched (the same rows the payroll summary counted); anything outside the period or already settled is left alone.
            await commissionCalculationService.settleStaffCommissionForPeriod(client, salonId, staffId, body.period_start, body.period_end, paidBy ?? null);
            await tipCalculationService.settleStaffTipForPeriod(client, salonId, staffId, body.period_start, body.period_end, body.payment_method, paidBy ?? null);

            await client.query("COMMIT");
        } catch (err) {
            await client.query("ROLLBACK");
            throw err;
        } finally {
            client.release();
        }

        const [paidSummary] = await this.getStaffSummary(salonId, body.period_start, body.period_end)
            .then((rows) => rows.filter((r) => r.staff_id === staffId));

        // Fire-and-forget: never rolls back the payment already committed
        // above, matches calculateForSale/earnForSale's convention. Failure
        // just leaves receipt_sent_at null for manual resend.
        const receiptSent = await this.sendReceiptEmail(salonId, staffId, paymentId, paidSummary, body).catch((err) => {
            logger.error("payrollService: receipt email failed", { salonId, staffId, paymentId, error: err });
            return false;
        });

        return { summary: paidSummary, receiptSent };
    },

    async sendReceiptEmail(
        salonId: string, staffId: string, paymentId: string, summary: StaffPayrollSummary, period: { period_start: string; period_end: string }
    ): Promise<boolean> {
        try {
            const staff = await getStaffNameAndDesignation(staffId);
            if (!staff.email) return false;

            const payment = await payrollPaymentRepository.findByEntryId(summary.payroll_entry_id ?? "");
            if (!payment) return false;

            const salon = await getSalonBranding(salonId);
            // The PDF keeps the English wording; only the e-mail's own "from … to …" follows the salon's language.
            const emailPeriodLabel = translator(await getSalonLanguage(salonId))("email.salary.periodRange", { from: period.period_start, to: period.period_end });
            const pdfBuffer = await renderReceiptPdfFor(salonId, staffId, summary, payment, period.period_start, period.period_end);
            const pdfFilename = `payment-receipt-${period.period_start}-to-${period.period_end}.pdf`;

            await emailService.sendSalaryReceiptEmail({
                to: staff.email,
                salonId,
                staffFirstName: staff.firstName,
                salonName: salon.business_name,
                periodLabel: emailPeriodLabel,
                netPay: summary.net_salary,
                currency: salon.currency,
                pdfBuffer,
                pdfFilename,
            });

            await payrollPaymentRepository.markReceiptSent(paymentId);
            return true;
        } catch (err) {
            logger.error("payrollService.sendReceiptEmail failed", { salonId, staffId, paymentId, error: err });
            return false;
        }
    },

    // Salary Slip — the calculation breakdown, available whether or not the
    // period has been paid yet (unlike the Payment Receipt below).
    async getSalarySlipPdf(salonId: string, staffId: string, periodStart: string, periodEnd: string): Promise<{ buffer: Buffer; filename: string }> {
        const [summary] = await this.getStaffSummary(salonId, periodStart, periodEnd)
            .then((rows) => rows.filter((r) => r.staff_id === staffId));
        if (!summary) throw new AppError(404, "Staff member not found for this salon", "NOT_FOUND");

        const staff = await getStaffNameAndDesignation(staffId);
        const salon = await getSalonBranding(salonId);
        const periodLabel = `${periodStart} to ${periodEnd}`;
        // Falls back to a period-only id when no payroll_entries row exists
        // yet (no adjustment or payment has happened for this staff member
        // this period) so the slip is still downloadable in that case.
        const documentId = buildSlipDocumentId(summary.payroll_entry_id ?? `${staffId}-${periodStart}`, periodStart);

        const buffer = await renderPayrollSlipPdf({ salon, staffName: staff.name, staffDesignation: staff.designation, periodLabel, documentId, summary });
        return { buffer, filename: `salary-slip-${periodStart}-to-${periodEnd}.pdf` };
    },

    // Payment Receipt — proof of payment, only exists once payStaff has
    // created a payroll_payments row for this period.
    async getPaymentReceiptPdf(salonId: string, staffId: string, periodStart: string, periodEnd: string): Promise<{ buffer: Buffer; filename: string }> {
        const [summary] = await this.getStaffSummary(salonId, periodStart, periodEnd)
            .then((rows) => rows.filter((r) => r.staff_id === staffId));
        if (!summary) throw new AppError(404, "Staff member not found for this salon", "NOT_FOUND");
        if (summary.status !== "paid" || !summary.payroll_entry_id) {
            throw new AppError(404, "No payment recorded for this payroll period", "NOT_PAID");
        }

        const payment = await payrollPaymentRepository.findByEntryId(summary.payroll_entry_id);
        if (!payment) throw new AppError(404, "No payment recorded for this payroll period", "NOT_PAID");

        const buffer = await renderReceiptPdfFor(salonId, staffId, summary, payment, periodStart, periodEnd);
        return { buffer, filename: `payment-receipt-${periodStart}-to-${periodEnd}.pdf` };
    },

    // Everything the "Salary Statement" page prints for one staff member and period, in one call.
    async getStatement(salonId: string, staffId: string, periodStart: string, periodEnd: string): Promise<PayrollStatement> {
        const [summary] = await this.getStaffSummary(salonId, periodStart, periodEnd)
            .then((rows) => rows.filter((r) => r.staff_id === staffId));
        if (!summary) throw new AppError(404, "Staff member not found for this salon", "NOT_FOUND");

        const [salon, staffRes, attendance] = await Promise.all([
            getSalonBranding(salonId),
            pool.query(
                `SELECT first_name, last_name, designation, staff_code, joined_date, branch_id FROM staff WHERE id = $1 AND salon_id = $2`,
                [staffId, salonId]
            ),
            attendanceService.getRange(salonId, periodStart, periodEnd),
        ]);
        const staffRow = staffRes.rows[0];
        if (!staffRow) throw new AppError(404, "Staff member not found", "NOT_FOUND");

        const b = await loadBranch(salonId, staffRow.branch_id ?? null);

        // Scheduled days = days in the period that the staff member's schedule marks as working
        // (a dated override beats the recurring weekly row, same rule the attendance module uses).
        const { rows: schedRows } = await pool.query(
            `SELECT COUNT(*)::int AS n
               FROM generate_series($2::date, $3::date, interval '1 day') AS d(day)
              WHERE COALESCE((
                    SELECT ss.is_available FROM staff_schedules ss
                     WHERE ss.staff_id = $1
                       AND (ss.date = d.day::date OR (ss.date IS NULL AND ss.day_of_week = EXTRACT(DOW FROM d.day)::int))
                     ORDER BY ss.date NULLS LAST LIMIT 1), false)`,
            [staffId, periodStart, periodEnd]
        );

        const mine = attendance.records.filter((r) => r.staff_id === staffId);
        const onLeave = (r: (typeof mine)[number]) => r.on_approved_leave === true;
        const att = {
            // Same rostered-day count payroll uses for base pay, so the statement, slip and Attendance report agree.
            scheduled_days: summary.rostered_days ?? Number(schedRows[0]?.n ?? 0),
            working_days: mine.filter((r) => !onLeave(r) && (r.status === "present" || r.status === "late")).length,
            half_days: mine.filter((r) => !onLeave(r) && r.status === "half_day").length,
            leave_days: mine.filter(onLeave).length,
            absent_days: mine.filter((r) => !onLeave(r) && r.status === "absent").length,
            late_marks: mine.filter((r) => !onLeave(r) && r.status === "late").length,
            total_hours: Math.round(mine.reduce((s, r) => s + Number(r.hours_worked ?? 0), 0) * 100) / 100,
        };

        const paymentRow = summary.status === "paid" && summary.payroll_entry_id
            ? await payrollPaymentRepository.findByEntryId(summary.payroll_entry_id)
            : null;

        return {
            summary,
            salon: { business_name: salon.business_name, logo_url: salon.logo_url, email: salon.email, phone: salon.phone, currency: salon.currency },
            branch: { name: b.name, address: b.address || salon.address, phone: b.phone ?? salon.phone, email: b.email ?? salon.email },
            employee: {
                name: [staffRow.first_name, staffRow.last_name].filter(Boolean).join(" "),
                designation: staffRow.designation ?? null,
                employee_code: staffRow.staff_code ?? null,
                joined_date: dateOnly(staffRow.joined_date),
            },
            document: {
                payroll_id: buildSlipDocumentId(summary.payroll_entry_id ?? `${staffId}-${periodStart}`, periodStart),
                generated_on: new Date().toISOString(),
            },
            attendance: att,
            payment: paymentRow
                ? {
                    amount: Number(paymentRow.amount),
                    method: paymentRow.payment_method,
                    reference: paymentRow.payment_reference,
                    paid_at: String(paymentRow.paid_at),
                    receipt_no: buildReceiptDocumentId(paymentRow.id, periodStart),
                }
                : null,
            amount_in_words: netPayInWords(summary.status === "paid" && paymentRow ? Number(paymentRow.amount) : summary.net_salary, salon.currency),
        };
    },

    async getHistory(salonId: string, staffId: string) {
        return payrollAdjustmentRepository.listByStaffAcrossPeriods(salonId, staffId);
    },

    // ─── Salary advances (unchanged from the pre-existing module) ─────────

    async listSalaryAdvances(salonId: string, q: SalaryAdvanceListQuery) {
        return salaryAdvanceRepository.list(salonId, q);
    },

    async createSalaryAdvance(salonId: string, data: CreateSalaryAdvanceBody) {
        return salaryAdvanceRepository.create(salonId, data);
    },

    async updateSalaryAdvance(id: string, salonId: string, data: UpdateSalaryAdvanceBody) {
        return salaryAdvanceRepository.update(id, salonId, data);
    },

    async deleteSalaryAdvance(id: string, salonId: string) {
        return salaryAdvanceRepository.delete(id, salonId);
    },
};
