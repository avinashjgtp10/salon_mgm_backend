// Redeeming a won reward at checkout. The amount is always worked out here, never taken from the browser, and travels
// down the existing coupon channel (pre-tax), so tax, invoices and reports treat it like a coupon.
import logger from "../../config/logger";
import { formatSalonMoney, getSalonMoneyFormatter } from "../../config/currency";
import { AppError } from "../../middleware/error.middleware";
import { appointmentsRepository } from "../appointments/appointments.repository";
import type { CreatePaymentBody } from "../payments/payments.types";
import { quoteReward, toBillLines, type Bill, type Quote } from "./spin-wheel.calc";
import { spinWheelRepository as repo } from "./spin-wheel.repository";
import { salonToday } from "./spin-wheel.service";

// Until the migrations are run (missing table or column), billing must keep working as if there were no spin rewards.
const ifTableExists = async <T>(work: () => Promise<T>, fallback: T): Promise<T> => {
    try {
        return await work();
    } catch (err: any) {
        if (err?.code === "42P01") return fallback;
        if (err?.code === "42703") {
            logger.warn("[spin-wheel] database is missing a column; run the Migration/add_spin_reward_*.sql files", { error: err?.message });
            return fallback;
        }
        throw err;
    }
};

const money2 = (v: number) => Math.max(0, Math.round((v + Number.EPSILON) * 100) / 100);

async function quoteEntry(salonId: string, clientId: string, entryId: string, bill: Bill): Promise<Quote & { code?: string }> {
    const entry = await repo.findEntry(entryId, salonId);
    if (!entry || entry.client_id !== clientId) return { ok: false, reason: "This reward does not belong to this client" };
    if (entry.status !== "available") return { ok: false, reason: "This reward has already been used" };
    const today = await salonToday(salonId);
    if (entry.expires_at < today) return { ok: false, reason: "This reward has expired" };
    if (entry.valid_from > today) return { ok: false, reason: "This reward can be used from the next visit" };
    const money = await getSalonMoneyFormatter(salonId);
    let rules = entry;
    if (entry.category_ids?.length && (entry.applies_to === "service" || entry.applies_to === "product")) {
        const inCategory = await repo.itemIdsInCategories(salonId, entry.applies_to, entry.category_ids);
        // An empty list would mean "any item", so an emptied category gets an id that matches nothing.
        rules = { ...entry, item_ids: inCategory.length ? inCategory : ["none"] };
    }
    return { ...quoteReward(rules, bill, (v) => money(v)), code: entry.code };
}

export const spinRedemption = {
    /** The client's rewards that are still usable now or later, for Offers & Benefits. */
    async listForClient(salonId: string, clientId: string) {
        return ifTableExists(async () => {
            const today = await salonToday(salonId);
            return (await repo.listClientRewards(salonId, clientId, today)).map((e) => ({
                id: e.id,
                campaign_name: e.campaign_name,
                label: e.label,
                kind: e.kind,
                value: e.value,
                applies_to: e.applies_to,
                item_name: e.item_name,
                min_bill: e.min_bill,
                max_discount: e.max_discount,
                code: e.code,
                valid_from: e.valid_from,
                expires_at: e.expires_at,
                usable: e.valid_from <= today,
            }));
        }, []);
    },

    /** Live preview for the bill on screen. A reward already used on this bill stays applied. */
    async preview(salonId: string, params: { appointmentId?: string; clientId?: string; entryId?: string; bill: Bill }) {
        const none = { amount: 0, code: undefined as string | undefined, locked: false, reason: undefined as string | undefined };
        return ifTableExists(async () => {
            const used = params.appointmentId ? await repo.findRedeemedForBill(params.appointmentId, salonId) : null;
            if (used) return { ...none, amount: used.redeemed_amount ?? 0, code: used.code as string, locked: true };
            if (!params.entryId || !params.clientId) return none;
            const quote = await quoteEntry(salonId, params.clientId, params.entryId, params.bill);
            return quote.ok ? { ...none, amount: quote.amount, code: quote.code } : { ...none, reason: quote.reason };
        }, none);
    },

    /**
     * Runs before a payment is recorded, under the bill's payment lock. Marks the chosen reward used on this bill and
     * rewrites the payment's discount with the server's figure. Returns an undo for a payment that then fails.
     * `machinePayment`: the client has already been charged, so a reward problem is logged instead of refusing.
     */
    async applyToPayment(body: CreatePaymentBody, machinePayment: boolean): Promise<() => Promise<void>> {
        const nothing = async () => {};
        const claimedByBrowser = Math.max(0, Number(body.spin_discount_amount) || 0);
        const appointmentId = body.appointment_id;
        if (!appointmentId || (body.payment_method || "").toLowerCase() === "package") return nothing;

        return ifTableExists(async () => {
            let used = await repo.findRedeemedForBill(appointmentId, body.salon_id);
            let amount = used?.redeemed_amount ?? 0;
            let code: string | undefined = used?.code;
            let undo = nothing;

            if (!used) {
                if (!body.spin_reward_id) return nothing;
                const refuse = (reason: string) => {
                    if (!machinePayment) throw new AppError(400, reason, "SPIN_REWARD_INVALID");
                    logger.warn("[spin-wheel] reward not applied to a machine payment", { appointmentId, reason });
                    return nothing;
                };
                if (await repo.hasPayment(appointmentId)) return refuse("A reward can only be added on the first payment of a bill");
                const appt: any = await appointmentsRepository.findById(appointmentId);
                if (!appt || appt.salon_id !== body.salon_id) return refuse("Bill not found");
                if (!body.client_id || appt.client_id !== body.client_id) return refuse("This reward does not belong to this client");
                const quote = await quoteEntry(body.salon_id, body.client_id, body.spin_reward_id, {
                    services: toBillLines(appt.services, ["service_id"]),
                    products: toBillLines(appt.product_items, ["product_id"]),
                    packages: toBillLines(appt.package_items, ["package_id"]),
                    memberships: toBillLines(appt.membership_items, ["membership_id"]),
                });
                if (!quote.ok) return refuse(quote.reason);
                if (!(await repo.claim(body.spin_reward_id, body.salon_id, appointmentId, quote.amount))) {
                    return refuse("This reward has already been used");
                }
                amount = quote.amount;
                code = quote.code;
                // Only while nothing was saved: once the payment row exists the discount is on the bill.
                undo = async () => { if (!(await repo.hasPayment(appointmentId))) await repo.release(appointmentId); };
                logger.info("[spin-wheel] reward redeemed", { appointmentId, amount, amountShown: await formatSalonMoney(body.salon_id, amount) });
            }

            const combined = Math.max(0, Number(body.discount_amount) || 0);
            const manual = body.manual_discount_amount != null ? Math.max(0, Number(body.manual_discount_amount) || 0) : combined;
            const coupon = money2(combined - manual - claimedByBrowser);
            body.manual_discount_amount = manual;
            body.discount_amount = money2(manual + coupon + amount);
            if (!body.coupon_code || coupon <= 0) body.coupon_code = code;
            return undo;
        }, nothing);
    },

    /** Gives the reward back when its bill is cancelled, deleted or fully refunded. Never throws. */
    async releaseForBill(appointmentId: string) {
        try {
            if (await repo.release(appointmentId)) logger.info("[spin-wheel] reward returned", { appointmentId });
        } catch (err: any) {
            if (err?.code !== "42P01") logger.error("[spin-wheel] could not return the reward", { appointmentId, error: err?.message });
        }
    },
};
