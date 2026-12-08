import pool from "../../config/database";
import logger from "../../config/logger";
import { AppError } from "../../middleware/error.middleware";
import { staffCommissionsRepository, commissionSlabsRepository, commissionHistoryRepository } from "../staff/staffSettings.repository";
import { commissionRulesRepository } from "../commissionRules/commissionRules.repository";
import { getSalonTimezone } from "../../config/salonTimezone";
import { clientMembershipsRepository } from "../client-memberships/client-memberships.repository";
import { SaleItem } from "../sales/sales.types";
import { lineStaff, percentsFor, splitForStaff } from "./sharedService";
import { reapplyRefundCommission } from "../refunds/refunds.commission";
import { normalizeDiscountAppliesTo, type DiscountScope } from "../pricing/pricing.engine";

// ─── Types ────────────────────────────────────────────────────────────────────

type CommissionCategory = "services" | "products" | "memberships" | "gift_cards" | "cancellation" | "packages";

const ITEM_TYPE_TO_CATEGORY: Record<string, CommissionCategory> = {
    service:    "services",
    product:    "products",
    membership: "memberships",
    gift_card:  "gift_cards",
};

interface CommissionEarned {
    id: string;
    staff_id: string;
    sale_id: string;
    category: CommissionCategory;
    revenue_amount: number;
    commission_kind: string;
    commission_rate: number;
    commission_amount: number;
    status: string;
    earned_at: string;
    rule_id?: string | null;
    tier_id?: string | null;
}

// ─── Repository ───────────────────────────────────────────────────────────────

const commissionEarnedRepository = {
    async insert(params: {
        salon_id: string;
        staff_id: string;
        sale_id: string;
        appointment_id?: string | null;
        category: CommissionCategory;
        revenue_amount: number;
        commission_kind: string;
        commission_rate: number;
        commission_amount: number;
        rule_id?: string | null;
        tier_id?: string | null;
    }): Promise<CommissionEarned> {
        const { rows } = await pool.query(
            `INSERT INTO commission_earned
                (salon_id, staff_id, sale_id, appointment_id, category,
                 revenue_amount, commission_kind, commission_rate, commission_amount, status,
                 rule_id, tier_id)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending',$10,$11)
             RETURNING *`,
            [
                params.salon_id,
                params.staff_id,
                params.sale_id,
                params.appointment_id ?? null,
                params.category,
                params.revenue_amount,
                params.commission_kind,
                params.commission_rate,
                params.commission_amount,
                params.rule_id ?? null,
                params.tier_id ?? null,
            ]
        );
        return rows[0];
    },

    async listByStaff(staffId: string, month?: string): Promise<CommissionEarned[]> {
        if (month) {
            // month format: "YYYY-MM"
            const { rows } = await pool.query(
                `SELECT * FROM commission_earned
                 WHERE staff_id = $1
                   AND date_trunc('month', earned_at) = date_trunc('month', $2::date)
                 ORDER BY earned_at DESC`,
                [staffId, `${month}-01`]
            );
            return rows;
        }
        const { rows } = await pool.query(
            `SELECT * FROM commission_earned WHERE staff_id = $1 ORDER BY earned_at DESC`,
            [staffId]
        );
        return rows;
    },

    async summaryBySalon(
        salonId: string, month?: string, startDate?: string, endDate?: string,
        staffIds?: string[], category?: string
    ): Promise<{
        total_commission: number;
        total_revenue: number;
        pending_payout: number;
        paid_out: number;
        count: number;
    }> {
        const params: any[] = [salonId];
        const clauses: string[] = [];
        let idx = 2;
        if (startDate && endDate) {
            clauses.push(`earned_at::date BETWEEN $${idx++}::date AND $${idx++}::date`);
            params.push(startDate, endDate);
        } else if (month) {
            clauses.push(`date_trunc('month', earned_at) = date_trunc('month', $${idx++}::date)`);
            params.push(`${month}-01`);
        }
        if (staffIds && staffIds.length > 0) {
            clauses.push(`staff_id = ANY($${idx++}::uuid[])`);
            params.push(staffIds);
        }
        if (category) {
            clauses.push(`category = $${idx++}`);
            params.push(category);
        }
        const filter = clauses.length ? `AND ${clauses.join(" AND ")}` : "";
        const { rows } = await pool.query(
            `SELECT
                COALESCE(SUM(commission_amount), 0)                           AS total_commission,
                COALESCE(SUM(revenue_amount), 0)                             AS total_revenue,
                COALESCE(SUM(CASE WHEN status='pending' THEN commission_amount ELSE 0 END), 0) AS pending_payout,
                COALESCE(SUM(CASE WHEN status='paid'    THEN commission_amount ELSE 0 END), 0) AS paid_out,
                COUNT(*) FILTER (WHERE commission_amount >= 0)                AS count
             FROM commission_earned
             WHERE salon_id = $1 ${filter}`,
            params
        );
        return {
            total_commission: parseFloat(rows[0].total_commission),
            total_revenue:    parseFloat(rows[0].total_revenue),
            pending_payout:   parseFloat(rows[0].pending_payout),
            paid_out:         parseFloat(rows[0].paid_out),
            count:            parseInt(rows[0].count),
        };
    },

    async earnedBySalon(
        salonId: string, month?: string, startDate?: string, endDate?: string,
        staffIds?: string[], category?: string, status?: string
    ): Promise<{
        staff_id: string;
        staff_first_name: string;
        staff_last_name: string | null;
        staff_email: string;
        staff_calendar_color: string | null;
        staff_designation: string | null;
        total_revenue: number;
        total_earned: number;
        pending_payout: number;
        paid_out: number;
        transaction_count: number;
        categories: string[];
    }[]> {
        const params: any[] = [salonId];
        const clauses: string[] = [];
        let idx = 2;
        if (startDate && endDate) {
            clauses.push(`ce.earned_at::date BETWEEN $${idx++}::date AND $${idx++}::date`);
            params.push(startDate, endDate);
        } else if (month) {
            clauses.push(`date_trunc('month', ce.earned_at) = date_trunc('month', $${idx++}::date)`);
            params.push(`${month}-01`);
        }
        if (staffIds && staffIds.length > 0) {
            clauses.push(`ce.staff_id = ANY($${idx++}::uuid[])`);
            params.push(staffIds);
        }
        if (category) {
            clauses.push(`ce.category = $${idx++}`);
            params.push(category);
        }
        const filter = clauses.length ? `AND ${clauses.join(" AND ")}` : "";

        // "Partial" (status filter) isn't a per-row concept — commission_earned
        // rows are always 'pending' or 'paid' individually — so it's applied
        // post-aggregation below: a staff row counts as Partial when it has
        // both pending and paid commission in the filtered range.
        const { rows } = await pool.query(
            `SELECT
                ce.staff_id,
                s.first_name        AS staff_first_name,
                s.last_name         AS staff_last_name,
                s.email             AS staff_email,
                s.calendar_color    AS staff_calendar_color,
                s.designation       AS staff_designation,
                COALESCE(SUM(ce.revenue_amount), 0)::numeric(12,2)    AS total_revenue,
                COALESCE(SUM(ce.commission_amount), 0)::numeric(12,2)  AS total_earned,
                COALESCE(SUM(CASE WHEN ce.status='pending' THEN ce.commission_amount ELSE 0 END),0)::numeric(12,2) AS pending_payout,
                COALESCE(SUM(CASE WHEN ce.status='paid'    THEN ce.commission_amount ELSE 0 END),0)::numeric(12,2) AS paid_out,
                (COUNT(*) FILTER (WHERE ce.commission_amount >= 0))::int AS transaction_count,
                array_agg(DISTINCT ce.category) AS categories
             FROM commission_earned ce
             JOIN staff s ON s.id = ce.staff_id
             WHERE ce.salon_id = $1 ${filter}
             GROUP BY ce.staff_id, s.first_name, s.last_name, s.email, s.calendar_color, s.designation
             ORDER BY total_earned DESC`,
            params
        );
        const mapped = rows.map((r) => ({
            ...r,
            total_revenue:     parseFloat(r.total_revenue),
            total_earned:      parseFloat(r.total_earned),
            pending_payout:    parseFloat(r.pending_payout),
            paid_out:          parseFloat(r.paid_out),
            transaction_count: parseInt(r.transaction_count),
        }));

        if (!status) return mapped;
        return mapped.filter((r) => {
            const hasPending = r.pending_payout !== 0;
            const hasPaid = r.paid_out !== 0;
            if (status === "partial") return hasPending && hasPaid;
            if (status === "pending") return hasPending && !hasPaid;
            if (status === "paid") return hasPaid && !hasPending;
            return true;
        });
    },

    async markPaid(salonId: string, staffId: string): Promise<number> {
        const { rowCount } = await pool.query(
            `UPDATE commission_earned
             SET status = 'paid', paid_at = NOW(), updated_at = NOW()
             WHERE salon_id = $1 AND staff_id = $2 AND status = 'pending'`,
            [salonId, staffId]
        );
        return rowCount ?? 0;
    },

    // Settles EVERY pending commission row a staff member earned between two dates (inclusive), using the caller's own database
    // connection so it can sit inside the caller's transaction. Payroll uses this: paying a payroll period pays that period's commission
    // too, and the Commission table must stop showing it as Pending in the same moment. The date test is the same one the payroll summary
    // uses to pick the period's commission (earned_at::date BETWEEN start AND end), so exactly the rows that were paid are the ones settled.
    // Rows outside the period stay pending, and rows already paid are left alone. Also writes the settlement-history row a normal Settle
    // writes, so the history agrees with the rows.
    async settleForPeriod(
        db: { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> },
        salonId: string,
        staffId: string,
        startDate: string,
        endDate: string,
        settledBy?: string | null
    ): Promise<{ settledAmount: number; remainingBalance: number; rowsSettled: number }> {
        const { rows: settled } = await db.query(
            `UPDATE commission_earned
                SET status = 'paid', paid_at = NOW(), updated_at = NOW()
              WHERE salon_id = $1 AND staff_id = $2 AND status = 'pending'
                AND earned_at::date BETWEEN $3::date AND $4::date
          RETURNING commission_amount`,
            [salonId, staffId, startDate, endDate]
        );
        if (settled.length === 0) return { settledAmount: 0, remainingBalance: 0, rowsSettled: 0 };

        const settledAmount = Math.round(settled.reduce((sum: number, r: any) => sum + parseFloat(r.commission_amount), 0) * 100) / 100;
        const { rows: left } = await db.query(
            `SELECT COALESCE(SUM(commission_amount), 0) AS pending FROM commission_earned
              WHERE salon_id = $1 AND staff_id = $2 AND status = 'pending'`,
            [salonId, staffId]
        );
        const remainingBalance = Math.round(parseFloat(left[0].pending) * 100) / 100;

        await db.query(
            `INSERT INTO commission_settlements (salon_id, staff_id, settled_amount, remaining_balance, status, settled_by)
             VALUES ($1,$2,$3,$4,$5,$6)`,
            [salonId, staffId, settledAmount, remainingBalance, remainingBalance <= 0 ? "paid" : "partial", settledBy ?? null]
        );
        return { settledAmount, remainingBalance, rowsSettled: settled.length };
    },

    // Settles `amount` against a staff member's pending commission_earned rows,
    // oldest first. A row fully covered by the remaining amount is marked paid
    // outright; a row only partially covered is split in two — the paid
    // portion becomes a new 'paid' row (revenue/commission apportioned by the
    // same ratio so salon-wide revenue totals aren't double-counted), and the
    // original row keeps the leftover as still-pending. Locks the pending rows
    // (FOR UPDATE) for the duration so two settlements can't race each other.
    async settlePartial(
        salonId: string,
        staffId: string,
        amount: number,
        settledBy?: string | null
    ): Promise<{ settledAmount: number; remainingBalance: number; totalPendingBefore: number }> {
        const client = await pool.connect();
        try {
            await client.query("BEGIN");

            const { rows: pendingRows } = await client.query(
                `SELECT * FROM commission_earned
                 WHERE salon_id = $1 AND staff_id = $2 AND status = 'pending'
                 -- Refund take-backs (negative) first, so they are netted against what is paid out.
                 ORDER BY (commission_amount >= 0), earned_at ASC
                 FOR UPDATE`,
                [salonId, staffId]
            );

            const totalPending = pendingRows.reduce((sum: number, r: any) => sum + parseFloat(r.commission_amount), 0);

            if (!Number.isFinite(amount) || amount <= 0) {
                throw new AppError(400, "Settlement amount must be greater than 0", "VALIDATION_ERROR");
            }
            if (amount > totalPending) {
                throw new AppError(400, "Settlement amount cannot exceed the unpaid commission", "VALIDATION_ERROR");
            }

            let remaining = amount;
            for (const row of pendingRows) {
                if (remaining <= 0) break;
                const rowAmount = parseFloat(row.commission_amount);
                const rowRevenue = parseFloat(row.revenue_amount);

                if (rowAmount <= remaining) {
                    await client.query(
                        `UPDATE commission_earned SET status = 'paid', paid_at = NOW(), updated_at = NOW() WHERE id = $1`,
                        [row.id]
                    );
                    remaining = Math.round((remaining - rowAmount) * 100) / 100;
                } else {
                    const ratio = remaining / rowAmount;
                    const paidRevenue = Math.round(rowRevenue * ratio * 100) / 100;
                    const remainingRevenue = rowRevenue - paidRevenue;
                    const remainingCommission = rowAmount - remaining;

                    await client.query(
                        `UPDATE commission_earned
                         SET commission_amount = $1, revenue_amount = $2, updated_at = NOW()
                         WHERE id = $3`,
                        [remainingCommission, remainingRevenue, row.id]
                    );
                    await client.query(
                        `INSERT INTO commission_earned
                            (salon_id, staff_id, sale_id, appointment_id, category,
                             revenue_amount, commission_kind, commission_rate, commission_amount, status,
                             earned_at, paid_at, rule_id, tier_id)
                         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'paid',$10,NOW(),$11,$12)`,
                        [
                            row.salon_id, row.staff_id, row.sale_id, row.appointment_id, row.category,
                            paidRevenue, row.commission_kind, row.commission_rate, remaining,
                            row.earned_at, row.rule_id, row.tier_id,
                        ]
                    );
                    remaining = 0;
                }
            }

            const remainingBalance = Math.round((totalPending - amount) * 100) / 100;

            await client.query(
                `INSERT INTO commission_settlements
                    (salon_id, staff_id, settled_amount, remaining_balance, status, settled_by)
                 VALUES ($1,$2,$3,$4,$5,$6)`,
                [salonId, staffId, amount, remainingBalance, remainingBalance <= 0 ? "paid" : "partial", settledBy ?? null]
            );

            await client.query("COMMIT");
            return { settledAmount: amount, remainingBalance, totalPendingBefore: totalPending };
        } catch (err) {
            await client.query("ROLLBACK");
            throw err;
        } finally {
            client.release();
        }
    },

    async deleteBySaleId(saleId: string): Promise<void> {
        await pool.query(
            `DELETE FROM commission_earned WHERE sale_id = $1 AND status = 'pending'`,
            [saleId]
        );
    },
};

// ─── Settlement history (audit trail) ────────────────────────────────────────

const commissionSettlementsRepository = {
    async listByStaff(salonId: string, staffId: string, limit = 50): Promise<{
        id: string;
        staff_id: string;
        settled_amount: number;
        remaining_balance: number;
        status: string;
        settled_at: string;
    }[]> {
        const { rows } = await pool.query(
            `SELECT id, staff_id, settled_amount, remaining_balance, status, settled_at
             FROM commission_settlements
             WHERE salon_id = $1 AND staff_id = $2
             ORDER BY settled_at DESC
             LIMIT $3`,
            [salonId, staffId, limit]
        );
        return rows.map((r: any) => ({
            ...r,
            settled_amount: parseFloat(r.settled_amount),
            remaining_balance: parseFloat(r.remaining_balance),
        }));
    },

    async listBySalon(salonId: string, limit = 200): Promise<{
        id: string;
        staff_id: string;
        staff_first_name: string;
        staff_last_name: string | null;
        settled_amount: number;
        remaining_balance: number;
        status: string;
        settled_at: string;
    }[]> {
        const { rows } = await pool.query(
            `SELECT cs.id, cs.staff_id, s.first_name AS staff_first_name, s.last_name AS staff_last_name,
                    cs.settled_amount, cs.remaining_balance, cs.status, cs.settled_at
             FROM commission_settlements cs
             JOIN staff s ON s.id = cs.staff_id
             WHERE cs.salon_id = $1
             ORDER BY cs.settled_at DESC
             LIMIT $2`,
            [salonId, limit]
        );
        return rows.map((r: any) => ({
            ...r,
            settled_amount: parseFloat(r.settled_amount),
            remaining_balance: parseFloat(r.remaining_balance),
        }));
    },
};

// ─── New-engine (commission_rules) evaluation ────────────────────────────────

/**
 * Evaluates the new commission_rules engine for one (staff_id, category) group.
 * Returns true if a matching ACTIVE rule was found and handled (whether or not
 * it actually produced a payout this time — e.g. a milestone tier not yet
 * reached still counts as "handled" so the legacy system doesn't double-count).
 */
async function tryNewEngineRule(params: {
    salonId: string;
    saleId: string;
    appointmentId?: string | null;
    staff_id: string;
    category: CommissionCategory;
    revenue: number;
    // True when this group had commissionable value on the sale, but
    // membership-wallet or package coverage brought it to exactly ₹0 — see
    // the caller in calculateForSale for the originalRevenue/revenue comparison.
    fullyCovered: boolean;
    inserts: Promise<any>[];
    // Share of the bill received so far; scales a flat per-sale amount so a half-paid bill earns half of it.
    // A shared service reduces it further, so the people sharing split that amount.
    paidRatio: number;
    // The same share of the bill received, NOT reduced for a shared service (see targetJustReached).
    billRatio: number;
}): Promise<boolean> {
    const { salonId, saleId, appointmentId, staff_id, category, revenue, fullyCovered, inserts, paidRatio, billRatio } = params;
    // services/products/memberships/packages map 1:1 onto the new engine's source enum
    const source = category as "services" | "products" | "memberships" | "packages";

    const { rows: staffRows } = await pool.query(`SELECT designation FROM staff WHERE id = $1`, [staff_id]);
    const designation = staffRows[0]?.designation ?? null;

    const rule = await commissionRulesRepository.findActiveForCalculation(salonId, source, staff_id, designation);
    if (!rule) return false;

    // Window the threshold / once-per-period checks below are measured over.
    const periodUnit: "day" | "month" = rule.frequency === "daily" ? "day" : "month";

    if (fullyCovered) {
        // Record the ₹0 explicitly instead of running threshold/milestone/rate
        // logic against a ₹0 base, so reports.repository.ts's staff-commission
        // query can trust this persisted zero instead of recomputing commission
        // from the item's raw (pre-coverage) catalog price.
        inserts.push(
            commissionEarnedRepository.insert({
                salon_id: salonId, staff_id, sale_id: saleId,
                appointment_id: appointmentId ?? null, category,
                revenue_amount: 0,
                commission_kind: rule.type === "percentage" ? "percentage" : "fixed_rate",
                commission_rate: Number(rule.rate),
                commission_amount: 0,
                rule_id: rule.id,
            })
        );
        return true;
    }

    // ── Milestone ladder ─────────────────────────────────────────────────────────
    // Cumulative monthly revenue (salon-local month) unlocks one-time flat bonuses that STACK:
    // crossing ₹500 pays ₹50, then ₹1,000 adds ₹100, and so on. Owed = sum of rewards
    // for every step now reached; what to pay now = owed − already earned on this rule
    // this month. Using the SUM of commission_amount (not a row count) keeps this
    // correct even after a partial settlement splits a row in two.
    if (rule.type === "milestone_ladder") {
        const tiers = (rule.tiers ?? []) as { target: number; reward: number }[];
        const salonTz = await getSalonTimezone(salonId);
        const { rows } = await pool.query(
            `SELECT COALESCE(SUM(revenue_amount),0)::float    AS revenue,
                    COALESCE(SUM(commission_amount),0)::float AS earned
             FROM commission_earned
             WHERE staff_id=$1 AND rule_id=$2
               AND date_trunc('month', earned_at AT TIME ZONE '${salonTz}') = date_trunc('month', NOW() AT TIME ZONE '${salonTz}')`,
            [staff_id, rule.id]
        );
        const periodRevenue = parseFloat(rows[0]?.revenue ?? "0") + revenue;
        const alreadyEarned = parseFloat(rows[0]?.earned ?? "0");
        const owed = tiers
            .filter((t) => periodRevenue >= Number(t.target))
            .reduce((sum, t) => sum + Number(t.reward), 0);
        const payNow = Math.max(0, parseFloat((owed - alreadyEarned).toFixed(2)));

        // Always write a row — even at ₹0 — so this sale's revenue counts toward
        // next time's cumulative total (the revenue lives on these rows).
        if (revenue > 0 || payNow > 0) {
            inserts.push(
                commissionEarnedRepository.insert({
                    salon_id: salonId, staff_id, sale_id: saleId,
                    appointment_id: appointmentId ?? null, category,
                    revenue_amount: parseFloat(revenue.toFixed(2)),
                    commission_kind: "fixed_rate",
                    commission_rate: payNow,
                    commission_amount: payNow,
                    rule_id: rule.id,
                })
            );
        }
        logger.info("commissionCalculationService: milestone_ladder evaluated", {
            staff_id, saleId, category, ruleId: rule.id, periodRevenue, owed, alreadyEarned, payNow,
        });
        return true;
    }

    // ── Threshold gate (applies to all 3 types) ──────────────────────────────────
    // "They receive [rate] when they generate [condition_target] based on [condition_metric]"
    let periodMetric: number | null = null;
    // True for the one sale that takes this person's own total up to the condition target.
    let targetJustReached = false;
    if (rule.condition_target && rule.condition_metric) {
        const salonTz = await getSalonTimezone(salonId);
        // The threshold window follows the rule's Payout Frequency: a Daily rule's
        // condition is a DAILY target (resets each salon-local day); anything else resets
        // monthly. It used to be monthly regardless, so a rule set to Daily with a
        // ₹5,000 condition was really asking for ₹5,000 over the whole month.
        const dateClause = `AND date_trunc('${periodUnit}', earned_at AT TIME ZONE '${salonTz}') = date_trunc('${periodUnit}', NOW() AT TIME ZONE '${salonTz}')`;

        const { rows: metricRows } = await pool.query(
            rule.condition_metric === "count"
                ? `SELECT COUNT(*)::float AS total FROM commission_earned WHERE staff_id=$1 AND rule_id=$2 ${dateClause}`
                : `SELECT COALESCE(SUM(revenue_amount),0)::float AS total FROM commission_earned WHERE staff_id=$1 AND rule_id=$2 ${dateClause}`,
            [staff_id, rule.id]
        );
        const priorMetric = parseFloat(metricRows[0]?.total ?? "0");
        periodMetric = priorMetric + (rule.condition_metric === "count" ? 1 : revenue);

        if (periodMetric < Number(rule.condition_target)) {
            if (rule.type === "tiered_target") {
                // Below the monthly target — pay the lower "before target" rate
                // (rule.rate) instead of nothing, unlike milestone's all-or-nothing gate.
                const beforeRate = Number(rule.rate);
                const commissionAmount = parseFloat((revenue * beforeRate / 100).toFixed(2));
                // Written even at ₹0 — the period total is the SUM of these rows' revenue.
                if (commissionAmount > 0 || revenue > 0) {
                    inserts.push(
                        commissionEarnedRepository.insert({
                            salon_id: salonId, staff_id, sale_id: saleId,
                            appointment_id: appointmentId ?? null,
                            category, revenue_amount: parseFloat(revenue.toFixed(2)),
                            commission_kind: "percentage",
                            commission_rate: beforeRate,
                            commission_amount: commissionAmount,
                            rule_id: rule.id,
                        })
                    );
                }
                logger.info("commissionCalculationService: tiered_target below monthly target", {
                    staff_id, saleId, category, ruleId: rule.id, beforeRate, periodMetric, target: rule.condition_target,
                });
                return true;
            }
            // Remember this sale (₹0 commission) so it counts toward the period
            // total. With no row, Client A's ₹3,000 left no trace and Client B's
            // ₹2,000 started again from zero — a ₹5,000 target was unreachable
            // across separate bills. A ₹0 row also counts as one toward a "count"
            // metric, which is the intent there too.
            if (revenue > 0 || rule.condition_metric === "count") {
                inserts.push(
                    commissionEarnedRepository.insert({
                        salon_id: salonId, staff_id, sale_id: saleId,
                        appointment_id: appointmentId ?? null,
                        category, revenue_amount: parseFloat(revenue.toFixed(2)),
                        commission_kind: rule.type === "percentage" ? "percentage" : "fixed_rate",
                        commission_rate: Number(rule.rate),
                        commission_amount: 0,
                        rule_id: rule.id,
                    })
                );
            }
            logger.info("commissionCalculationService: below condition threshold", {
                staff_id, category, ruleId: rule.id, periodMetric, target: rule.condition_target, periodUnit,
            });
            return true; // handled — just didn't earn anything yet
        }
        targetJustReached = priorMetric < Number(rule.condition_target);
    }

    const rate = Number(rule.rate);

    if (rule.type === "milestone") {
        // One-time bonus per period once the threshold is crossed — check it hasn't
        // already been paid out this period before awarding again. Only rows that
        // actually paid (commission_amount > 0) count — the ₹0 "remember this sale"
        // rows written below the threshold must not be mistaken for an award.
        const salonTz = await getSalonTimezone(salonId);
        const dateClause = `AND date_trunc('${periodUnit}', earned_at AT TIME ZONE '${salonTz}') = date_trunc('${periodUnit}', NOW() AT TIME ZONE '${salonTz}')`;
        const { rows: alreadyPaidRows } = await pool.query(
            `SELECT 1 FROM commission_earned WHERE staff_id=$1 AND rule_id=$2 AND commission_amount > 0 ${dateClause} LIMIT 1`,
            [staff_id, rule.id]
        );
        if (alreadyPaidRows.length > 0) return true; // already awarded this period

        inserts.push(
            commissionEarnedRepository.insert({
                salon_id: salonId, staff_id, sale_id: saleId,
                appointment_id: appointmentId ?? null,
                category, revenue_amount: parseFloat(revenue.toFixed(2)),
                commission_kind: "fixed_rate",
                commission_rate: rate,
                commission_amount: rate,
                rule_id: rule.id,
            })
        );
        logger.info("commissionCalculationService: milestone bonus awarded", {
            staff_id, saleId, category, ruleId: rule.id, reward: rate, periodMetric,
        });
        return true;
    }

    if (rule.type === "tiered_target") {
        // Reached here only once monthly cumulative revenue has hit the target
        // (the gate above returns early below it) — pay the higher rate.
        const afterRate = Number(rule.rate_after_target ?? rule.rate);
        const commissionAmount = parseFloat((revenue * afterRate / 100).toFixed(2));
        if (commissionAmount > 0) {
            inserts.push(
                commissionEarnedRepository.insert({
                    salon_id: salonId, staff_id, sale_id: saleId,
                    appointment_id: appointmentId ?? null,
                    category, revenue_amount: parseFloat(revenue.toFixed(2)),
                    commission_kind: "percentage",
                    commission_rate: afterRate,
                    commission_amount: commissionAmount,
                    rule_id: rule.id,
                })
            );
        }
        logger.info("commissionCalculationService: tiered_target at/above monthly target", {
            staff_id, saleId, category, ruleId: rule.id, afterRate, periodMetric,
        });
        return true;
    }

    // percentage / fixed
    const commissionAmount = rule.type === "percentage"
        ? parseFloat((revenue * rate / 100).toFixed(2))
        // The target is each person's own, so reaching it pays their whole amount even on a shared service.
        : parseFloat((rate * (targetJustReached ? billRatio : paidRatio)).toFixed(2));

    if (commissionAmount > 0) {
        inserts.push(
            commissionEarnedRepository.insert({
                salon_id: salonId, staff_id, sale_id: saleId,
                appointment_id: appointmentId ?? null,
                category, revenue_amount: parseFloat(revenue.toFixed(2)),
                commission_kind: rule.type === "percentage" ? "percentage" : "fixed_rate",
                commission_rate: rate,
                commission_amount: commissionAmount,
                rule_id: rule.id,
            })
        );
        logger.debug("commissionCalculationService: new-engine commission earned", {
            staff_id, saleId, category, ruleId: rule.id, type: rule.type, commissionAmount,
        });
    }

    return true;
}

// ─── Eligible revenue: after discount, for what has actually been paid ─────────

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Pro-rata split of `amount` across `weights`; no entry is ever given more than its own weight. */
function allocatePro(amount: number, weights: number[]): number[] {
    const total = weights.reduce((sum, w) => sum + w, 0);
    if (amount <= 0 || total <= 0) return weights.map(() => 0);
    const capped = Math.min(amount, total);
    return weights.map((w) => Math.min(w, round2((capped * w) / total)));
}

interface BillContext {
    /** sales.discount_amount: manual + coupon + referral, PLUS membership wallet / membership discount used. */
    discount: number;
    /** The manual ("Bill Discount") part of it, the only part that follows the bill's "Apply to" scope. */
    manualDiscount: number;
    /** True when the sale's appointment (and so its "Apply to" selection) could be read. */
    hasScope: boolean;
    /** undefined = legacy bill (NULL discount_applies_to): everything except products. */
    scope: DiscountScope[] | undefined;
    /** Share of the bill already received, from the appointment's latest payment; null when unknown. */
    paidRatio: number | null;
}

/**
 * What the sale itself says about discount and payment. Every lookup is best-effort: on any failure the
 * commission falls back to the sale items as they are (the behaviour before discount/partial support),
 * never to a silent zero.
 */
async function loadBillContext(saleId: string, appointmentId?: string | null): Promise<BillContext> {
    const ctx: BillContext = { discount: 0, manualDiscount: 0, hasScope: false, scope: undefined, paidRatio: null };
    let total = 0;
    try {
        // SELECT * so a column an environment has not migrated yet (manual_discount_amount) just reads as undefined.
        const { rows } = await pool.query(`SELECT * FROM sales WHERE id = $1`, [saleId]);
        const sale = rows[0];
        if (sale) {
            ctx.discount = Math.max(0, Number(sale.discount_amount) || 0);
            ctx.manualDiscount = Math.max(0, Number(sale.manual_discount_amount) || 0);
            total = Number(sale.total_amount) || 0;
        }
    } catch (err) {
        logger.warn("commissionCalculationService: sale discount lookup failed, using item prices as stored", { saleId, err });
        return ctx;
    }
    if (!appointmentId) return ctx;

    try {
        const { rows } = await pool.query(`SELECT discount_applies_to FROM appointments WHERE id = $1`, [appointmentId]);
        if (rows[0]) {
            ctx.hasScope = true;
            ctx.scope = normalizeDiscountAppliesTo(rows[0].discount_applies_to);
        }
    } catch (err) {
        logger.warn("commissionCalculationService: discount scope lookup failed, spreading discount over the whole bill", { appointmentId, err });
    }

    try {
        // due_amount is what was STILL owed after that payment, so it falls to 0 once the bill is settled.
        const { rows } = await pool.query(
            `SELECT due_amount FROM payments
             WHERE appointment_id = $1 AND status IN ('completed', 'partial')
             ORDER BY created_at DESC LIMIT 1`,
            [appointmentId]
        );
        if (rows[0] && total > 0) {
            const due = Math.max(0, Number(rows[0].due_amount) || 0);
            ctx.paidRatio = Math.min(1, Math.max(0, 1 - due / total));
        }
    } catch (err) {
        logger.warn("commissionCalculationService: payment lookup failed, treating the bill as fully paid", { appointmentId, err });
    }
    return ctx;
}

// ─── Calculation Service ──────────────────────────────────────────────────────

export const commissionCalculationService = {

    /**
     * Called after a sale is checked out (status → completed).
     * Groups sale items by (staff_id, category), looks up commission rules,
     * calculates earned commission, and inserts records.
     *
     * Fire-and-forget safe — never throws, never blocks the checkout flow.
     */
    async calculateForSale(params: {
        salonId:       string;
        saleId:        string;
        appointmentId?: string | null;
        fallbackStaffId?: string | null;  // sale.staff_id (used when item has no staff)
        items:         SaleItem[];
        // sale_items has no 'package' item_type (DB CHECK constraint only allows
        // service/product/membership/gift_card/quick), so package line items are
        // stored as item_type='service' — this is how callers tell us which of
        // those item_ids are actually packages, so they get the "packages" rate
        // instead of silently being billed at the "services" rate.
        packageItemIds?: Set<string>;
        // Share of the bill actually received (0..1). Omit to read it from the appointment's latest payment;
        // a sale with no payment on record counts as fully paid. Commission follows the money received:
        // a half-paid bill earns half, and the rest is added when the balance is collected.
        paidRatio?: number;
    }): Promise<void> {
        const { salonId, saleId, appointmentId, fallbackStaffId, items, packageItemIds } = params;

        if (!items || items.length === 0) return;

        try {
            // ── Membership-wallet-covered revenue must not earn commission again ──
            // Redeeming a membership wallet balance for a service/product only
            // reduces the bill at the payment level (payments.net_amount/
            // membership_wallet_used) — sale_items.total_price keeps showing the
            // full catalog price. Without this, the staff who sold the membership
            // earns "memberships" commission on that money once, and the staff who
            // performs/sells the redeemed service or product would earn commission
            // on the exact same money again. Exact per-item amounts (not a bill-
            // level ratio) — membership_usage_log already records how much wallet
            // was drawn against each specific service/product (service_id also
            // holds the product's id for a product redemption — see
            // deductWalletAcrossMemberships in client-memberships.repository.ts).
            // Applies to "services" and "products" only — payments.service.ts only
            // ever feeds appt.services and (when a membership opts in) product_items
            // into wallet redemption, so memberships/packages/gift_cards are untouched.
            let walletUsedByItem = new Map<string, number>();
            if (appointmentId) {
                try {
                    walletUsedByItem = await clientMembershipsRepository.getWalletUsedPerItemForAppointment(appointmentId);
                } catch (qErr) {
                    logger.warn("commissionCalculationService: membership wallet per-item lookup failed, treating as none covered", { appointmentId, qErr });
                }
            }

            // ── Fully package-covered services must not earn services commission
            // either ─────────────────────────────────────────────────────────────
            // A fully-covered row correctly computes total=0 in the booking UI, but
            // useAppointment.ts's buildServiceApiItems() restores the full catalog
            // price before sending it (sending 0 fails appointment validation) — so
            // sale_items.total_price ends up at full price for these rows too,
            // exactly like the membership case, except here it's a per-service
            // binary flag rather than a bill-level ratio: appointments.services[]
            // already carries is_package_service + service_id for each line, keyed
            // the same way sale_items.item_id is populated. A *partially* covered
            // row already sends its true reduced total (see ServiceRow.tsx/
            // buildServiceApiItems), so this only ever needs to zero out fully-
            // covered ones — no ratio math needed here, unlike wallet coverage above.
            let packageCoveredServiceIds = new Set<string>();
            if (appointmentId) {
                try {
                    const { rows: apptRows } = await pool.query(
                        `SELECT services FROM appointments WHERE id = $1`,
                        [appointmentId]
                    );
                    const services: any[] = apptRows[0]?.services ?? [];
                    packageCoveredServiceIds = new Set(
                        services
                            .filter((s) => s?.is_package_service === true && s?.service_id)
                            .map((s) => String(s.service_id))
                    );
                } catch (qErr) {
                    logger.warn("commissionCalculationService: package coverage lookup failed, treating as none covered", { appointmentId, qErr });
                }
            }

            // ── Per-service commission overrides ─────────────────────────────────
            // A service can carry its own rate (services.commission_rate/_kind),
            // which REPLACES the staff-level rule for that service's revenue —
            // the staff member who performed it earns exactly that instead. Only
            // real services are eligible: package line items are stored as
            // item_type='service' too (see packageItemIds above) but are priced
            // and commissioned as packages, so they're excluded here.
            //
            // A service with no override (commission_rate IS NULL) is untouched
            // and still flows through the (staff, category) grouping below, so
            // existing salons see no change until they set a rate.
            let serviceOverrides = new Map<string, { rate: number; kind: "percentage" | "fixed" }>();
            const overridableServiceIds = items
                .filter((i) => i.item_type === "service" && i.item_id && !packageItemIds?.has(i.item_id))
                .map((i) => String(i.item_id));
            if (overridableServiceIds.length > 0) {
                try {
                    const { rows: ovRows } = await pool.query(
                        `SELECT id, commission_rate, commission_kind
                         FROM services
                         WHERE id = ANY($1::uuid[])
                           AND commission_rate IS NOT NULL
                           AND commission_kind IS NOT NULL`,
                        [overridableServiceIds]
                    );
                    serviceOverrides = new Map(
                        ovRows.map((r: any) => [
                            String(r.id),
                            { rate: Number(r.commission_rate), kind: r.commission_kind as "percentage" | "fixed" },
                        ])
                    );
                } catch (qErr) {
                    // Most likely the column doesn't exist yet on this environment.
                    // Falling back to "no overrides" means every service keeps
                    // earning under the staff rules exactly as it did before this
                    // feature — never a silent drop to zero commission.
                    logger.warn("commissionCalculationService: per-service commission lookup failed, using staff rules only", { saleId, qErr });
                }
            }

            // Commission from per-service overrides, computed per line item so
            // two services at different rates on one bill each pay their own.
            const overrideEarnings: {
                staff_id: string;
                revenue: number;
                rate: number;
                kind: "percentage" | "fixed";
                commission: number;
            }[] = [];

            // ── Eligible revenue per line ───────────────────────────────────────────
            // sale_items.total_price is the line total after the ROW's own discount, but the bill-level
            // discount (manual, coupon, referral, membership benefits) lives only on the sale, so the item
            // prices still look full-price. Commission is on what the client was actually charged:
            //   1. membership-wallet / package coverage comes off per line (as before),
            //   2. the rest of the bill discount is spread over the lines it applies to,
            //   3. the result is scaled by the share of the bill actually received.
            const billCtx = await loadBillContext(saleId, appointmentId);
            const ratio = Math.min(1, Math.max(0, params.paidRatio ?? billCtx.paidRatio ?? 1));

            const lines = items.map((item) => {
                const category = (item.item_id && packageItemIds?.has(item.item_id))
                    ? "packages"
                    : ITEM_TYPE_TO_CATEGORY[item.item_type];
                // total_price already includes the quantity (quantity x unit price - row discount).
                const original = parseFloat(String(item.total_price)) || 0;
                let covered = original;
                if (category === "services" && item.item_id && packageCoveredServiceIds.has(String(item.item_id))) {
                    covered = 0;
                } else if (category === "services" || category === "products") {
                    const walletUsed = item.item_id ? (walletUsedByItem.get(String(item.item_id)) ?? 0) : 0;
                    if (walletUsed > 0) covered = Math.max(0, covered - walletUsed);
                }
                return { category, original, covered };
            });

            // Wallet draws are already off the lines above, but they also sit inside sales.discount_amount.
            const walletCovered = Array.from(walletUsedByItem.values()).reduce((sum, v) => sum + v, 0);
            const residualDiscount = Math.max(0, billCtx.discount - walletCovered);
            const manualPart = Math.min(residualDiscount, billCtx.manualDiscount);

            const bucketOf = (c?: CommissionCategory): DiscountScope | null =>
                c === "services" ? "service" : c === "packages" ? "packages"
                    : c === "products" ? "product" : c === "memberships" ? "membership" : null;
            const manualApplies = (c?: CommissionCategory): boolean => {
                if (!c || c === "gift_cards") return false;
                if (!billCtx.hasScope) return true;                   // no appointment: the whole bill
                const bucket = bucketOf(c);
                if (!bucket) return false;
                if (billCtx.scope === undefined) return bucket !== "product"; // legacy bill: everything but products
                return billCtx.scope.includes("bill") || billCtx.scope.includes(bucket);
            };

            const discountable = lines.map((l) => (l.category && l.category !== "gift_cards" ? l.covered : 0));
            const manualShares = allocatePro(manualPart, discountable.map((w, i) => (manualApplies(lines[i].category) ? w : 0)));
            const afterManual = discountable.map((w, i) => w - manualShares[i]);
            // Coupon, referral and membership discounts (and any manual part nothing could absorb) reduce the
            // whole bill pro rata.
            const otherShares = allocatePro(residualDiscount - manualShares.reduce((sum, v) => sum + v, 0), afterManual);
            const netRevenue = lines.map((l, i) => round2(Math.max(0, l.covered - manualShares[i] - otherShares[i]) * ratio));

            // Step 1: Group items by (staff_id, category) and sum revenue.
            // originalRevenue (pre-coverage) is tracked alongside revenue
            // (post-coverage) so Step 2 can tell "reduced to ₹0 by membership/
            // package coverage" apart from "genuinely no revenue" (e.g. no rule
            // configured) — the former still needs a ₹0 commission_earned row
            // recorded (see fullyCovered below), the latter doesn't.
            const groups = new Map<string, {
                staff_id: string;
                category: CommissionCategory;
                revenue: number;
                originalRevenue: number;
                // Portion of a flat per-sale amount this person gets: all of it, unless
                // every line of theirs in this group is shared with others.
                flatShare: number;
            }>();

            for (let idx = 0; idx < items.length; idx++) {
                const item = items[idx];
                const category = lines[idx].category;
                if (!category) continue; // unknown item type — skip

                // Only a service can be shared; everything else stays with its one staff member.
                const allStaff = lineStaff(item, fallbackStaffId);
                const staffIds = category === "services" ? allStaff : allStaff.slice(0, 1);
                if (!staffIds.length) continue; // no staff assigned — skip

                const originalShares = splitForStaff(lines[idx].original, item, staffIds);
                const revenueShares  = splitForStaff(netRevenue[idx], item, staffIds);
                const percents       = percentsFor(item.staff_shares, staffIds);
                const revenue        = netRevenue[idx];

                // A service with its own rate is settled here and deliberately
                // kept OUT of the category grouping below — otherwise its revenue
                // would also be fed to the staff-level rule and the same money
                // would earn commission twice.
                const override = category === "services" && item.item_id
                    ? serviceOverrides.get(String(item.item_id))
                    : undefined;
                if (override) {
                    // Revenue already reflects membership-wallet and package
                    // coverage, so a fully covered service pays 0 under a flat
                    // rate too — consistent with how covered revenue is treated
                    // everywhere else in this file.
                    const commission = revenue <= 0
                        ? 0
                        : override.kind === "percentage"
                            ? parseFloat((revenue * override.rate / 100).toFixed(2))
                            : parseFloat((override.rate * (item.quantity ?? 1) * ratio).toFixed(2));
                    // The service's own commission is for the whole line, so sharers split it.
                    const commissionShares = splitForStaff(commission, item, staffIds);
                    staffIds.forEach((staffId, i) => overrideEarnings.push({
                        staff_id: staffId, revenue: revenueShares[i], rate: override.rate,
                        kind: override.kind, commission: commissionShares[i],
                    }));
                    continue;
                }

                staffIds.forEach((staffId, i) => {
                    const key = `${staffId}::${category}`;
                    const flatShare = percents ? percents[i] / 100 : 1 / staffIds.length;
                    const g = groups.get(key);
                    if (g) {
                        g.revenue += revenueShares[i];
                        g.originalRevenue += originalShares[i];
                        g.flatShare = Math.max(g.flatShare, flatShare);
                    } else {
                        groups.set(key, { staff_id: staffId, category, revenue: revenueShares[i], originalRevenue: originalShares[i], flatShare });
                    }
                });
            }

            if (groups.size === 0 && overrideEarnings.length === 0) return;

            const inserts: Promise<any>[] = [];

            // Step 1b: Per-service overrides settle on their own — they never
            // consult commission_rules or staff_commission_settings, which is
            // the whole point of setting a rate on the service. A ₹0 row is
            // still written when coverage zeroed the revenue, matching the
            // fullyCovered handling below so reports can trust the stored value.
            for (const e of overrideEarnings) {
                inserts.push(
                    commissionEarnedRepository.insert({
                        salon_id: salonId,
                        staff_id: e.staff_id,
                        sale_id: saleId,
                        appointment_id: appointmentId ?? null,
                        category: "services",
                        revenue_amount: parseFloat(e.revenue.toFixed(2)),
                        commission_kind: e.kind === "percentage" ? "percentage" : "fixed_rate",
                        commission_rate: e.rate,
                        commission_amount: e.commission,
                    })
                );
            }
            if (overrideEarnings.length > 0) {
                logger.info("commissionCalculationService: per-service override commission", {
                    saleId, count: overrideEarnings.length,
                    total: overrideEarnings.reduce((sum, e) => sum + e.commission, 0),
                });
            }

            // Step 2: For each group, look up commission rule and calculate

            for (const { staff_id, category, revenue, originalRevenue, flatShare } of groups.values()) {
                try {
                    // This category had commissionable value on the sale, but
                    // membership-wallet or package coverage brought it to ₹0 —
                    // distinct from "no revenue at all" (e.g. a genuinely $0
                    // catalog item), which should keep skipping quietly below.
                    const fullyCovered = originalRevenue > 0 && revenue === 0;

                    // ── New-engine commission_rules first — services/products/memberships only;
                    // gift_cards/cancellation aren't covered by the new engine yet, so those always
                    // fall through to the legacy path below. ──────────────────────────────────
                    if (category !== "gift_cards" && category !== "cancellation") {
                        const handled = await tryNewEngineRule({
                            salonId, saleId, appointmentId, staff_id, category, revenue, fullyCovered, inserts, paidRatio: ratio * flatShare, billRatio: ratio,
                        });
                        if (handled) continue;
                    }

                    // Legacy staff_commission_settings predates "packages" as a category —
                    // packages are new-engine only, so there's nothing to fall back to here.
                    if (category === "packages") continue;

                    // Check if commission is enabled for this staff + category
                    const rule = await staffCommissionsRepository.findByCategory(staff_id, category);
                    if (!rule || !rule.is_enabled) continue;

                    if (fullyCovered) {
                        // Record the ₹0 explicitly (rather than skipping the insert)
                        // so reports.repository.ts's staff-commission query can trust
                        // this persisted zero instead of recomputing commission from
                        // the item's raw (pre-coverage) catalog price.
                        inserts.push(
                            commissionEarnedRepository.insert({
                                salon_id: salonId, staff_id, sale_id: saleId,
                                appointment_id: appointmentId ?? null, category,
                                revenue_amount: 0,
                                commission_kind: rule.commission_kind,
                                commission_rate: Number(rule.default_rate),
                                commission_amount: 0,
                            })
                        );
                        continue;
                    }

                    const period = (rule as any).period ?? "monthly";

                    // ── Fetch accumulated period revenue (daily or monthly) ──────────────
                    // Used for threshold checks; commission amount is always on current sale revenue.
                    let periodRevenue = revenue;
                    try {
                        const salonTz = await getSalonTimezone(salonId);
                        const dateClause = period === "daily"
                            ? `AND date_trunc('day', earned_at AT TIME ZONE '${salonTz}') = date_trunc('day', NOW() AT TIME ZONE '${salonTz}')`
                            : `AND date_trunc('month', earned_at AT TIME ZONE '${salonTz}') = date_trunc('month', NOW() AT TIME ZONE '${salonTz}')`;

                        const { rows: prevRows } = await pool.query(
                            `SELECT COALESCE(SUM(revenue_amount), 0)::float AS total
                             FROM commission_earned
                             WHERE staff_id = $1 AND category = $2 AND salon_id = $3 ${dateClause}`,
                            [staff_id, category, salonId]
                        );
                        periodRevenue = revenue + parseFloat(prevRows[0]?.total ?? "0");
                    } catch (qErr) {
                        logger.warn("commissionCalculationService: period revenue query failed, using sale revenue", { staff_id, category, qErr });
                    }

                    // A sale that doesn't (yet) reach the period target still has to be
                    // REMEMBERED: the running period total above is the SUM of this
                    // table's revenue_amount, and a sale that earns nothing used to write
                    // no row at all. So Client A's ₹3,000 vanished, Client B's ₹2,000
                    // saw a day total of ₹2,000, and a ₹5,000 daily target was never
                    // reached no matter how many clients paid. Write the revenue with a
                    // ₹0 commission instead (same convention as milestone_ladder and the
                    // fully-covered case above). Replaced, not duplicated, if this sale is
                    // ever re-processed — reverseForSale clears its pending rows first.
                    const rememberBelowTarget = () => {
                        inserts.push(
                            commissionEarnedRepository.insert({
                                salon_id: salonId, staff_id, sale_id: saleId,
                                appointment_id: appointmentId ?? null, category,
                                revenue_amount: parseFloat(revenue.toFixed(2)),
                                commission_kind: rule.commission_kind,
                                commission_rate: Number(rule.default_rate),
                                commission_amount: 0,
                            })
                        );
                    };

                    // ── Check minimum period revenue threshold ──────────────────────────
                    const minRevenue = Number((rule as any).min_monthly_revenue ?? 0);
                    if (minRevenue > 0 && periodRevenue < minRevenue) {
                        logger.info("commissionCalculationService: below min threshold", {
                            staff_id, category, periodRevenue, minRevenue, period,
                        });
                        rememberBelowTarget();
                        continue;
                    }

                    // ── Try commission_slabs table first (multi-slab rules) ────────────────
                    const slabRows = await commissionSlabsRepository.listByStaffAndCategory(staff_id, category);

                    if (slabRows.length > 0) {
                        let totalCommission = 0;
                        for (const slab of slabRows) {
                            const target = Number(slab.revenue_target);
                            const value  = Number(slab.commission_value);
                            const kind   = slab.commission_kind;

                            // For revenue-target slabs: check if accumulated period revenue hits the threshold
                            if (target > 0 && periodRevenue < target) continue;

                            let slabCommission = 0;
                            if (kind === "percentage") {
                                // % of current sale's revenue
                                slabCommission = parseFloat((revenue * value / 100).toFixed(2));
                            } else if (target > 0) {
                                // Fixed: for every ₹target in current sale → ₹value
                                slabCommission = parseFloat((Math.floor(revenue / target) * value).toFixed(2));
                            } else {
                                // Flat amount — always apply (scaled by the share of the bill received)
                                slabCommission = parseFloat((value * ratio * flatShare).toFixed(2));
                            }
                            totalCommission += slabCommission;
                        }

                        if (totalCommission <= 0) { rememberBelowTarget(); continue; }

                        inserts.push(
                            commissionEarnedRepository.insert({
                                salon_id:          salonId,
                                staff_id,
                                sale_id:           saleId,
                                appointment_id:    appointmentId ?? null,
                                category,
                                revenue_amount:    parseFloat(revenue.toFixed(2)),
                                commission_kind:   slabRows[0].commission_kind,
                                commission_rate:   Number(slabRows[0].commission_value),
                                commission_amount: parseFloat(totalCommission.toFixed(2)),
                            })
                        );

                        logger.info("commissionCalculationService: slab commission earned", {
                            staff_id, saleId, category, revenue, periodRevenue, period,
                            totalCommission, slabCount: slabRows.length,
                        });

                    } else {
                        // ── Fallback to staff_commission_settings (single rule) ───────────
                        const rate          = Number(rule.default_rate);
                        const revenueTarget = Number((rule as any).revenue_target ?? 0);
                        const kind          = rule.commission_kind;

                        if (rate <= 0) continue;

                        // For revenue-target rules: check if accumulated period revenue hits the threshold
                        if (revenueTarget > 0 && periodRevenue < revenueTarget) {
                            logger.info("commissionCalculationService: period revenue below target", {
                                staff_id, category, periodRevenue, revenueTarget, period,
                            });
                            rememberBelowTarget();
                            continue;
                        }

                        let commissionAmount: number;
                        if (kind === "percentage") {
                            commissionAmount = parseFloat((revenue * rate / 100).toFixed(2));
                        } else if (revenueTarget > 0) {
                            commissionAmount = parseFloat((Math.floor(revenue / revenueTarget) * rate).toFixed(2));
                        } else {
                            commissionAmount = parseFloat((rate * ratio * flatShare).toFixed(2));
                        }

                        if (commissionAmount <= 0) continue;

                        inserts.push(
                            commissionEarnedRepository.insert({
                                salon_id:          salonId,
                                staff_id,
                                sale_id:           saleId,
                                appointment_id:    appointmentId ?? null,
                                category,
                                revenue_amount:    parseFloat(revenue.toFixed(2)),
                                commission_kind:   kind,
                                commission_rate:   rate,
                                commission_amount: commissionAmount,
                            })
                        );

                        logger.info("commissionCalculationService: legacy commission earned", {
                            staff_id, saleId, category, revenue, periodRevenue, period,
                            kind, rate, commissionAmount,
                        });
                    }

                } catch (ruleErr) {
                    logger.error("commissionCalculationService: failed to process rule", {
                        staff_id, category, saleId, error: ruleErr,
                    });
                }
            }

            await Promise.allSettled(inserts);
            logger.info("commissionCalculationService: all commissions saved", { saleId, count: inserts.length });
            // A recalculation replaces unpaid rows, including what a refund had taken back.
            if (appointmentId) await reapplyRefundCommission(appointmentId);

        } catch (err) {
            // NEVER let commission errors break the checkout flow
            logger.error("commissionCalculationService: unexpected error", { saleId, error: err });
        }
    },

    /**
     * Reverse commissions when a sale is refunded/cancelled.
     * Only cancels 'pending' (unpaid) commissions.
     */
    async reverseForSale(saleId: string): Promise<void> {
        try {
            await commissionEarnedRepository.deleteBySaleId(saleId);
            logger.info("commissionCalculationService: commissions reversed", { saleId });
        } catch (err) {
            logger.error("commissionCalculationService: reverse failed", { saleId, error: err });
        }
    },

    // Expose repository methods for the overview/payroll pages
    async getSalonSummary(
        salonId: string, month?: string, startDate?: string, endDate?: string,
        staffIds?: string[], category?: string
    ) {
        return commissionEarnedRepository.summaryBySalon(salonId, month, startDate, endDate, staffIds, category);
    },

    async getStaffEarnings(staffId: string, month?: string) {
        return commissionEarnedRepository.listByStaff(staffId, month);
    },

    async getEarnedBySalon(
        salonId: string, month?: string, startDate?: string, endDate?: string,
        staffIds?: string[], category?: string, status?: string
    ) {
        return commissionEarnedRepository.earnedBySalon(salonId, month, startDate, endDate, staffIds, category, status);
    },

    async markStaffPaid(salonId: string, staffId: string) {
        return commissionEarnedRepository.markPaid(salonId, staffId);
    },

    async settleStaffCommission(salonId: string, staffId: string, amount: number, settledBy?: string | null) {
        return commissionEarnedRepository.settlePartial(salonId, staffId, amount, settledBy);
    },

    // Payroll: settle all of a staff member's pending commission for a pay period, inside the payroll payment's own transaction.
    async settleStaffCommissionForPeriod(
        db: Parameters<typeof commissionEarnedRepository.settleForPeriod>[0],
        salonId: string, staffId: string, startDate: string, endDate: string, settledBy?: string | null
    ) {
        return commissionEarnedRepository.settleForPeriod(db, salonId, staffId, startDate, endDate, settledBy);
    },

    async getSettlementHistory(salonId: string, staffId: string, limit?: number) {
        return commissionSettlementsRepository.listByStaff(salonId, staffId, limit);
    },

    async getSalonSettlementHistory(salonId: string, limit?: number) {
        return commissionSettlementsRepository.listBySalon(salonId, limit);
    },

    async getStaffHistory(staffId: string, filters: {
        month?: string; start_date?: string; end_date?: string; status?: string; page?: number; limit?: number;
    } = {}) {
        return commissionHistoryRepository.listByStaff(staffId, filters);
    },

    async exportBySalon(salonId: string, month?: string) {
        return commissionHistoryRepository.exportBySalon(salonId, month);
    },

    async upsertSlabs(staffId: string, salonId: string, category: string, slabs: any[]) {
        return commissionSlabsRepository.replaceForStaffAndCategory(staffId, salonId, category, slabs);
    },

    async getSlabs(staffId: string, category?: string) {
        if (category) return commissionSlabsRepository.listByStaffAndCategory(staffId, category);
        return commissionSlabsRepository.listByStaff(staffId);
    },
};