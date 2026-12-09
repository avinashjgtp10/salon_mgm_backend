import Razorpay from "razorpay";
import { AppError } from "../middleware/error.middleware";
import { PLATFORM_BILLING_CURRENCY } from "./currency";

// Razorpay credentials are platform-wide and come only from the server environment (RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET,
// RAZORPAY_WEBHOOK_SECRET, RAZORPAY_SUBSCRIPTION_CURRENCIES). They are no longer stored in the database or edited in Super Admin.

export type RazorpayCredentials = {
    keyId: string | null;
    keySecret: string | null;
    webhookSecret: string | null;
    /** Currencies subscriptions may be charged in ("USD,AED" or "auto"), from RAZORPAY_SUBSCRIPTION_CURRENCIES. */
    subscriptionCurrencies: string | null;
};

let client: { key: string; instance: Razorpay } | null = null;

const fromEnv = (name: string): string | null => process.env[name]?.trim() || null;

// Async so callers (and their tests) keep awaiting it, as they did when the values could come from the database.
export async function getRazorpayCredentials(): Promise<RazorpayCredentials> {
    return {
        keyId: fromEnv("RAZORPAY_KEY_ID"),
        keySecret: fromEnv("RAZORPAY_KEY_SECRET"),
        webhookSecret: fromEnv("RAZORPAY_WEBHOOK_SECRET"),
        subscriptionCurrencies: fromEnv("RAZORPAY_SUBSCRIPTION_CURRENCIES"),
    };
}

// Built lazily so the app still boots (and every non-payment feature works) when the keys aren't set.
export async function getRazorpay(): Promise<Razorpay> {
    const { keyId, keySecret } = await getRazorpayCredentials();
    if (!keyId || !keySecret) {
        throw new AppError(503, "Razorpay is not configured. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in the server environment.", "RAZORPAY_NOT_CONFIGURED");
    }
    const key = `${keyId}:${keySecret}`;
    if (!client || client.key !== key) client = { key, instance: new Razorpay({ key_id: keyId, key_secret: keySecret }) };
    return client.instance;
}

export type RazorpayPeriod = "monthly" | "yearly";

// Razorpay has no "quarterly" period: a quarter is a monthly plan billed every 3 months (interval 3).
export const razorpayBilling = (cycle: "monthly" | "quarterly" | "yearly"): { period: RazorpayPeriod; interval: number } =>
    cycle === "yearly" ? { period: "yearly", interval: 1 } : { period: "monthly", interval: cycle === "quarterly" ? 3 : 1 };

// Razorpay plans are immutable (the amount can never be edited), so every price change is a new plan.
// `amountRupees` is converted to paise here — the one place that conversion happens.
export async function createRazorpayPlan(opts: {
    name: string;
    description: string;
    period: RazorpayPeriod;
    interval: number;
    /** Amount in the plan's currency (rupees for INR), already including any tax that is to be charged. */
    amountRupees: number;
    /** ISO currency of the plan; defaults to INR. A non-INR plan only works if the merchant account is enabled for it. */
    currency?: string;
}): Promise<string> {
    try {
        const plan = await (await getRazorpay()).plans.create({
            period: opts.period,
            interval: opts.interval,
            item: {
                name: opts.name,
                description: opts.description,
                amount: Math.round(opts.amountRupees * 100),
                currency: opts.currency ?? PLATFORM_BILLING_CURRENCY,
            },
        });
        return plan.id;
    } catch (err: any) {
        if (err instanceof AppError) throw err;
        const detail = err?.error?.description ?? err?.message ?? "unknown error";
        // 424, not 502: a 502 from the origin is replaced by Cloudflare's own error page, hiding Razorpay's reason.
        throw new AppError(424, `Razorpay could not create the plan: ${detail}`, "RAZORPAY_ERROR");
    }
}
