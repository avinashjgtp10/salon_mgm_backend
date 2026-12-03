// A salon of a country with its own term price is shown and charged exactly that price in its currency; everyone else pays the
// India price plus GST in INR. The browser never sends an amount.

const state: { overrides: Map<string, { currency: string; price: number }>; payments: any[][]; orders: any[] } = { overrides: new Map(), payments: [], orders: [] };

const option = { id: "term-3m", tier: "basic", duration_label: "3 Months", duration_value: 3, duration_unit: "months", price: "2000.00", gst_percent: "18.00", gst_amount: "360.00", final_price: "2360.00", is_active: true, is_recommended: false, sort_order: 0 };

const fakeQuery = async (sql: string, params: any[] = []) => {
    const s = sql.replace(/\s+/g, " ");
    if (/information_schema\.columns/.test(s)) return { rows: [{ plan_cols: 2, pay_cols: 3, sub_cols: 1 }] };
    if (/SELECT \* FROM subscription_plans/.test(s)) return { rows: [option] };
    if (/INSERT INTO subscription_payments/.test(s)) { state.payments.push(params); return { rows: [{ id: "order-1" }] }; }
    return { rows: [] };
};

jest.mock("../../config/database", () => ({ __esModule: true, default: { query: (...a: any[]) => (fakeQuery as any)(...a) } }));
jest.mock("../../config/logger", () => ({ __esModule: true, default: { warn: jest.fn(), error: jest.fn(), info: jest.fn() } }));
jest.mock("../../config/razorpay", () => ({
    getRazorpay: async () => ({ orders: { create: async (body: any) => { state.orders.push(body); return { id: "order_RZP1" }; } } }),
    getRazorpayCredentials: async () => ({ keyId: "rzp_test", keySecret: "secret" }),
}));
jest.mock("../subscription-pricing/country-price-store", () => ({ countryPricingReady: async () => true, loadOverridesForCountry: async () => state.overrides }));
jest.mock("../subscription-pricing/pricing.service", () => ({
    exponentOf: (c: string) => (c === "JPY" ? 0 : 2), isChargeable: () => true, isCurrencyRefused: () => false,
    enabledChargeCurrenciesNow: async () => new Set(["*"]), markCurrencyRefused: jest.fn(),
}));
jest.mock("../subscription-pricing/billing-schema", () => ({ billingSchemaReady: async () => true }));
jest.mock("../salon-modules/salon-modules.service", () => ({ salonModulesService: {} }));
jest.mock("../subscription-invoices/subscription-invoices.repository", () => ({ subscriptionInvoicesRepository: {} }));
jest.mock("../subscription-invoices/subscription-invoices.service", () => ({ subscriptionInvoicesService: {} }));
jest.mock("../subscription-billing/subscription-billing.service", () => ({ loadSalonSubscriptions: async () => [], pickCurrentSubscription: () => null, subscriptionEnd: () => null }));
jest.mock("../billing-issues/billing-issues", () => ({}));
jest.mock("../billing-issues/order-reconcile", () => ({ ORDER_RECONCILE_MAX_AGE_DAYS: 7 }));

import { subscriptionDurationsService } from "./subscription-durations.service";

beforeEach(() => { state.overrides = new Map([["term-3m", { currency: "USD", price: 49 }]]); state.payments = []; state.orders = []; });

describe("country price of a duration term", () => {
    it("charges the country's own price, in its currency, without Indian GST", async () => {
        const out = await subscriptionDurationsService.createOrder("salon-1", "user-1", "term-3m", "basic", { country: "US", currency: "USD" });
        expect(state.orders[0]).toMatchObject({ amount: 4900, currency: "USD" });
        expect(out.summary).toMatchObject({ base_price: 49, gst_amount: 0, total: 49, currency: "USD" });
        expect(state.payments[0].slice(7)).toEqual([49, 0, 0, 49, "USD"]);
    });

    it("charges India's price plus GST in INR when no country is sent or the country is India", async () => {
        await subscriptionDurationsService.createOrder("salon-1", "user-1", "term-3m", "basic");
        await subscriptionDurationsService.createOrder("salon-1", "user-1", "term-3m", "basic", { country: "IN", currency: "INR" });
        for (const o of state.orders) expect(o).toMatchObject({ amount: 236000, currency: "INR" });
    });

    it("falls back to INR for a currency that can't be charged directly", async () => {
        state.overrides = new Map([["term-3m", { currency: "JPY", price: 5000 }]]);
        await subscriptionDurationsService.createOrder("salon-1", "user-1", "term-3m", "basic", { country: "JP", currency: "INR" });
        expect(state.orders[0]).toMatchObject({ amount: 236000, currency: "INR" });
    });

    it("refuses to charge a different currency from the one the screen showed", async () => {
        state.overrides = new Map();
        await expect(subscriptionDurationsService.createOrder("salon-1", "user-1", "term-3m", "basic", { country: "US", currency: "USD" })).rejects.toMatchObject({ code: "PRICE_CHANGED" });
        expect(state.orders).toHaveLength(0);
    });

    it("shows the country's price on the public list", async () => {
        const groups = await subscriptionDurationsService.listPublic("US");
        expect(groups[0].options[0].local).toEqual({ currency: "USD", price: 49, monthly_equivalent: 16.33 });
        expect((await subscriptionDurationsService.listPublic("IN"))[0].options[0].local).toBeNull();
    });
});
