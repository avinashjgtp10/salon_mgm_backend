import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import timezone from "dayjs/plugin/timezone";
import { AppError } from "../../middleware/error.middleware";
import { getSalonTimezone } from "../../config/salonTimezone";
import { daysRemaining } from "../subscription-billing/subscription-status";
import { salonSubscriptionRepository as repo } from "./salon-subscription.repository";
import { dbDate, tierOfPlan } from "../subscription-billing/plan-tier";
import { emailService } from "../utils/email.service";
import { subscriptionInvoicesService } from "../subscription-invoices/subscription-invoices.service";
import logger from "../../config/logger";
import { PLATFORM_BILLING_CURRENCY } from "../../config/currency";
import { currencyForCountry } from "../subscription-pricing/country-currency";
import { loadBasePlans, subscriptionPricingService } from "../subscription-pricing/pricing.service";
import { cancelPendingReplacements, stopRecurring } from "../billing-issues/billing-issues";
import { chargeableCountryPrices } from "../subscription-durations/duration-country-price";
// salons.service reaches this file through subscription-checkout.service; each only uses the other inside functions, so the cycle is safe.
import { salonsService } from "../salons/salons.service";

dayjs.extend(utc);
dayjs.extend(timezone);

const DAY = 24 * 60 * 60 * 1000;
const UNITS = ["days", "months", "years"] as const;
export type ShiftUnit = (typeof UNITS)[number];

/**
 * The new end when a subscription is extended (amount > 0) or reduced (amount < 0). A day is exactly 24 hours added to the stored
 * expiry, like a mobile recharge. Months and years move the UTC calendar date and keep the time (31 Jan + 1 month = end of Feb).
 * Extending an expired subscription starts from now, so "extend by 1 day" always gives 24 hours of validity.
 */
export function shiftEnd(currentEnd: Date | null, amount: number, unit: ShiftUnit, now: Date = new Date()): Date {
    const base = currentEnd && (amount < 0 || currentEnd.getTime() > now.getTime()) ? currentEnd : now;
    if (unit === "days") return new Date(base.getTime() + amount * DAY);
    const d = new Date(base);
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + amount * (unit === "years" ? 12 : 1));
    const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(base.getUTCDate(), lastDay));
    return d;
}

function parseShift(v: unknown): { amount: number; unit: ShiftUnit } {
    const { amount, unit } = (v ?? {}) as { amount?: unknown; unit?: unknown };
    if (typeof amount !== "number" || !Number.isInteger(amount) || amount === 0 || Math.abs(amount) > 3650) {
        throw new AppError(400, "adjust.amount must be a whole number from -3650 to 3650, not 0", "VALIDATION_ERROR");
    }
    if (!UNITS.includes(unit as ShiftUnit)) throw new AppError(400, "adjust.unit must be days, months or years", "VALIDATION_ERROR");
    return { amount, unit: unit as ShiftUnit };
}

function parseDate(v: unknown, field: string): Date {
    const d = typeof v === "string" && v ? new Date(v) : null;
    if (!d || Number.isNaN(d.getTime())) {
        throw new AppError(400, `${field} must be a valid date`, "VALIDATION_ERROR");
    }
    return d;
}

export const salonSubscriptionService = {
    listPlans() {
        return repo.listActivePlans();
    },

    usersWithoutSalon(filters: { search?: string; payment?: string; status?: string }) {
        return repo.usersWithoutSalon(filters);
    },

    async get(salonId: string) {
        if (!salonId) throw new AppError(400, "Salon ID required", "VALIDATION_ERROR");
        if (!(await repo.salonExists(salonId))) throw new AppError(404, "Salon not found", "NOT_FOUND");
        const history = await repo.history(salonId);
        const now = new Date();
        const withState = history.map((h) => {
            // Stored timestamps have no zone and are UTC; send the expiry with its zone so every screen reads the same instant.
            const end = dbDate(h.status === "trialing" ? h.trial_end ?? h.current_period_end : h.current_period_end ?? h.trial_end);
            const live = (h.status === "active" || h.status === "trialing") && (!end || end.getTime() > now.getTime());
            return {
                ...h,
                // Basic / Advance / Growth, whichever way the plan row records it (null for a custom or test plan).
                plan_tier: tierOfPlan({ tier: h.plan_tier_col, name: h.plan_name, slug: h.plan_slug }),
                ends_at: end ? end.toISOString() : null,
                is_live: live,
                // The same count the salon's own Billing page and expiry banner show.
                days_remaining: live && end ? daysRemaining(end, now) ?? 0 : 0,
            };
        });
        // The plan the salon is on: the live one if there is one, else the newest that was really theirs (an unfinished checkout or a
        // scheduled replacement that has not started yet is not "the plan they bought").
        const current = withState.find((h) => h.is_live)
            ?? withState.find((h) => h.status !== "created" && h.status !== "authenticated")
            ?? withState[0] ?? null;
        return { current, history: withState };
    },

    // Moves the expiry of the salon's current subscription: either `adjust` ({amount, unit}) to extend or reduce it from the stored
    // expiry, or `end_date` to end it at the close of that day in the salon's timezone. A past end is allowed (it ends the
    // subscription), but must not precede the start.
    async adjustExpiry(salonId: string, body: { end_date?: unknown; adjust?: unknown }) {
        if (!salonId) throw new AppError(400, "Salon ID required", "VALIDATION_ERROR");
        const shift = body.adjust === undefined ? null : parseShift(body.adjust);
        const raw = typeof body.end_date === "string" ? body.end_date.trim() : "";
        if (!shift && (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || Number.isNaN(Date.parse(raw)))) {
            throw new AppError(400, "end_date must be a date in YYYY-MM-DD format", "VALIDATION_ERROR");
        }
        if (!(await repo.salonExists(salonId))) throw new AppError(404, "Salon not found", "NOT_FOUND");
        const fixed = shift ? null : dayjs.tz(`${raw} 23:59:59`, await getSalonTimezone(salonId)).toDate();

        const result = await repo.adjustExpiry(salonId, (currentEnd) => fixed ?? shiftEnd(currentEnd, shift!.amount, shift!.unit));
        if (result === "before_start") {
            throw new AppError(400, "The new end date must be after the subscription's start date", "VALIDATION_ERROR");
        }
        if (!result) {
            throw new AppError(409, "This salon has no active or trial subscription to adjust. Use Give plan in Salon Customization instead.", "NO_SUBSCRIPTION");
        }
        return { ends_at: dbDate(result.updated.current_period_end)?.toISOString() ?? null, previous_end: dbDate(result.previous_end)?.toISOString() ?? null };
    },

    // What a granted plan is invoiced at, by the owner's billing country. India, and a custom plan that has no country price, keep the
    // listed INR price. Any other country gets the price its Billing page shows (Super Admin's country price, else the converted one),
    // in its own currency. null = that price can't be worked out right now, so no invoice must be issued.
    async grantPrice(salonId: string, plan: { id: string; price: unknown }): Promise<{ subtotal: number; currency: string } | null> {
        const listed = { subtotal: Number(plan.price), currency: PLATFORM_BILLING_CURRENCY };
        const saved = await repo.billingCountries(salonId);
        // The same order checkout uses: the owner's country, else the salon's, else India.
        const billing = currencyForCountry(saved.user_country) ?? currencyForCountry(saved.salon_country);
        if (!billing || billing.country === "IN") return listed;
        // A duration option (3 / 6 / 12 months) can have its own price for this country: that is the amount, as a salon there would pay it.
        const own = (await chargeableCountryPrices(billing.country)).get(plan.id);
        if (own) return { subtotal: own.price, currency: own.currency };
        const base = (await loadBasePlans()).find((p) => p.id === plan.id);
        if (!base) return listed;
        const { quote } = await subscriptionPricingService.quote(base.tier, base.cycle, billing.country);
        // With no country price and no exchange rate the quote falls back to rupees, which would be the wrong bill for this owner.
        if (quote.display.currency !== billing.currency) return null;
        return { subtotal: quote.display.subtotal, currency: quote.display.currency };
    },

    // "Give plan": issue a numbered invoice for the plan (INR + GST in India, the country's own price elsewhere), recorded as
    // admin-granted; creating it emails the owner the invoice PDF. A free plan (no price) can't be invoiced, and neither can one whose
    // country price is unavailable, so then the owner gets the plain confirmation instead.
    async billAndEmailGrant(salonId: string, plan: { id: string; name: string; price: unknown; billing_cycle: string | null }, start: Date, end: Date) {
        const listPrice = Number(plan.price);
        if (Number.isFinite(listPrice) && listPrice > 0) {
            try {
                const price = await this.grantPrice(salonId, plan);
                if (!price) throw new Error("The price in the owner's currency is unavailable");
                await subscriptionInvoicesService.createManual({
                    salon_id: salonId,
                    plan_name: plan.name,
                    billing_cycle: plan.billing_cycle,
                    subtotal: price.subtotal,
                    period_start: start.toISOString().slice(0, 10),
                    period_end: end.toISOString().slice(0, 10),
                    payment_mode: "Admin Granted",
                }, null, price.currency);
                return;
            } catch (err: any) {
                logger.error("Invoice for granted plan failed", { salonId, error: err?.message });
            }
        }
        await this.emailPlanGranted(salonId, `${plan.name}${plan.billing_cycle ? ` (${plan.billing_cycle})` : ""}`, start, end);
    },

    // The no-PDF confirmation, used only when there is nothing to invoice.
    async emailPlanGranted(salonId: string, planLabel: string, start: Date, end: Date) {
        try {
            const owner = await repo.ownerContact(salonId);
            if (!owner?.email) { logger.warn("Plan granted email skipped - salon has no owner email", { salonId }); return; }
            await emailService.sendPlanGrantedEmail({ to: owner.email, salonName: owner.salon_name, planLabel, start, end });
        } catch (err: any) {
            logger.error("Plan granted email failed", { salonId, error: err?.message });
        }
    },

    // "Give plan" for an owner who has no salon yet: the salon is created first (from their registration details, never twice), then
    // the normal Give plan runs against it, so the subscription, invoice and PDF email all belong to that one salon from the start.
    async grantToUser(userId: string, body: { plan_id?: unknown; start_date?: unknown; end_date?: unknown }) {
        if (!userId) throw new AppError(400, "User ID required", "VALIDATION_ERROR");
        // Validate before creating anything, so a bad request never leaves a salon behind.
        if (typeof body.plan_id !== "string" || !body.plan_id) throw new AppError(400, "plan_id is required", "VALIDATION_ERROR");
        const start = body.start_date ? parseDate(body.start_date, "start_date") : new Date();
        const end = parseDate(body.end_date, "end_date");
        if (end.getTime() <= start.getTime()) throw new AppError(400, "end_date must be after start_date", "VALIDATION_ERROR");
        if (!(await repo.userContact(userId))) throw new AppError(404, "User not found", "NOT_FOUND");
        const plan = await repo.findPlan(body.plan_id);
        if (!plan || !plan.is_active) throw new AppError(404, "Plan not found or inactive", "NOT_FOUND");

        const salon = await salonsService.ensureForOwner(userId);
        if (!salon) throw new AppError(404, "User not found", "NOT_FOUND");
        return { salon_id: salon.id, ...(await this.grant(salon.id, body)) };
    },

    async grant(salonId: string, body: { plan_id?: unknown; start_date?: unknown; end_date?: unknown }) {
        if (!salonId) throw new AppError(400, "Salon ID required", "VALIDATION_ERROR");
        if (typeof body.plan_id !== "string" || !body.plan_id) {
            throw new AppError(400, "plan_id is required", "VALIDATION_ERROR");
        }
        const start = body.start_date ? parseDate(body.start_date, "start_date") : new Date();
        const end = parseDate(body.end_date, "end_date");
        if (end.getTime() <= start.getTime()) {
            throw new AppError(400, "end_date must be after start_date", "VALIDATION_ERROR");
        }
        if (!(await repo.salonExists(salonId))) throw new AppError(404, "Salon not found", "NOT_FOUND");
        const plan = await repo.findPlan(body.plan_id);
        if (!plan || !plan.is_active) throw new AppError(404, "Plan not found or inactive", "NOT_FOUND");

        const { replacedRazorpayIds, ...result } = await repo.grant(salonId, plan.id, start, end);
        // The granted plan replaces what the salon had: the old automatic payments must stop too, or Razorpay keeps charging for them.
        for (const rzpId of replacedRazorpayIds ?? []) await stopRecurring(rzpId, false, salonId);
        await cancelPendingReplacements(salonId);
        // Best-effort: billing/telling the owner must never fail (or delay) the grant itself.
        this.billAndEmailGrant(salonId, plan, start, end).catch(() => undefined);
        return { ...result, plan: { id: plan.id, name: plan.name } };
    },
};
