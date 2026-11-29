// "Give plan" must bill in the owner's own currency. Only the database, the rates and the email are stand-ins: the real grant billing,
// price calculation and invoice code run.
jest.mock("../../config/database", () => ({ __esModule: true, default: { query: jest.fn(), connect: jest.fn() } }));
jest.mock("../../config/logger", () => ({ __esModule: true, default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock("../../config/puppeteer", () => ({ renderHtmlToPdf: jest.fn(async () => Buffer.from("pdf")) }));
jest.mock("../utils/email.service", () => ({ emailService: { sendSubscriptionInvoiceEmail: jest.fn(), sendPlanGrantedEmail: jest.fn() } }));
jest.mock("../salons/salons.service", () => ({ salonsService: {} }));
jest.mock("../billing-issues/billing-issues", () => ({ stopRecurring: jest.fn(), cancelPendingReplacements: jest.fn() }));
jest.mock("../subscription-pricing/billing-schema", () => ({ billingSchemaReady: jest.fn(async () => true) }));
jest.mock("../subscription-pricing/fx-rates", () => ({ getInrRates: jest.fn() }));
jest.mock("../subscription-pricing/country-price-store", () => ({ loadOverridesForCountry: jest.fn(), hasCountryPriceInCurrency: jest.fn(async () => false) }));
jest.mock("../subscription-pricing/razorpay-account", () => ({ getActiveRazorpayAccount: jest.fn(async () => ({ key: "k", mode: "test" })), currentRazorpayAccount: jest.fn(() => ({ key: "k", mode: "test" })) }));
jest.mock("../../config/razorpay", () => ({ getRazorpayCredentials: jest.fn(async () => ({ subscriptionCurrencies: "INR" })), getRazorpay: jest.fn() }));

import pool from "../../config/database";
import { emailService } from "../utils/email.service";
import { getInrRates } from "../subscription-pricing/fx-rates";
import { loadOverridesForCountry } from "../subscription-pricing/country-price-store";
import { billingSchemaReady } from "../subscription-pricing/billing-schema";
import { subscriptionInvoicesRepository as invoices } from "../subscription-invoices/subscription-invoices.repository";
import { salonSubscriptionService } from "./salon-subscription.service";

const PLAN = { id: "p1", name: "SalonOx Growth", price: "1000.00", billing_cycle: "monthly" };
let countries = { user_country: "AE" as string | null, salon_country: null as string | null };
let inserted: { sql: string; params: any[] } | null = null;

const query = async (sql: string, params: any[] = []) => {
    if (/AS user_country/.test(sql)) return { rows: [countries] };
    if (/FROM subscription_plans WHERE slug LIKE/.test(sql)) return { rows: [{ id: "p1", slug: "salonox-growth-monthly", name: PLAN.name, price: PLAN.price }] };
    if (/INSERT INTO subscription_invoices/.test(sql)) { inserted = { sql, params }; return { rows: [{ id: "inv1" }] }; }
    if (/nextval/.test(sql)) return { rows: [{ seq: 7 }] };
    if (/SELECT 1 FROM salons/.test(sql)) return { rows: [{}] };
    if (/AS salon_name\s+FROM salons sa LEFT JOIN users/.test(sql)) return { rows: [{ email: "owner@test.invalid", salon_name: "Glow" }] };
    return { rows: [] };
};

// Subtotal, GST percent, GST amount, total and (only for another currency) the currency, as written to the invoice.
const saved = () => inserted && { amounts: inserted.params.slice(6, 10), currency: /created_by, currency/.test(inserted.sql) ? inserted.params[14] : "INR (default)" };
const give = (plan = PLAN) => salonSubscriptionService.billAndEmailGrant("s1", plan, new Date("2026-12-01"), new Date("2026-12-31"));

beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(invoices, "findById").mockResolvedValue(null);
    (pool.query as jest.Mock).mockImplementation(query);
    (pool.connect as jest.Mock).mockResolvedValue({ query, release: jest.fn() });
    (getInrRates as jest.Mock).mockResolvedValue({ rates: { AED: 0.044 }, fetchedAt: new Date() });
    (loadOverridesForCountry as jest.Mock).mockResolvedValue(new Map());
    (billingSchemaReady as jest.Mock).mockResolvedValue(true);
    countries = { user_country: "AE", salon_country: null };
    inserted = null;
});

describe("Give plan invoice by country", () => {
    it("bills a UAE owner Super Admin's AED price for the UAE, without Indian GST", async () => {
        (loadOverridesForCountry as jest.Mock).mockResolvedValue(new Map([["p1", { currency: "AED", price: 99 }]]));
        await give();
        expect(saved()).toEqual({ amounts: [99, 0, 0, 99], currency: "AED" });
    });

    it("without a saved UAE price, uses the converted AED price the Billing page shows", async () => {
        await give();
        expect(saved()).toEqual({ amounts: [44, 0, 0, 44], currency: "AED" });
    });

    it("uses the salon's country when the owner's account has none", async () => {
        countries = { user_country: null, salon_country: "AE" };
        await give();
        expect(saved()?.currency).toBe("AED");
    });

    it.each([["IN"], [null]])("keeps INR + 18%% GST for country %s", async (country) => {
        countries = { user_country: country, salon_country: null };
        await give();
        expect(saved()).toEqual({ amounts: [1000, 18, 180, 1180], currency: "INR (default)" });
    });

    it("keeps the listed INR price for a custom plan, which has no country price", async () => {
        await give({ ...PLAN, id: "custom" });
        expect(saved()).toEqual({ amounts: [1000, 18, 180, 1180], currency: "INR (default)" });
    });

    it("issues no invoice when the AED price is unavailable, and still emails the owner the plan confirmation", async () => {
        (getInrRates as jest.Mock).mockResolvedValue(null);
        await give();
        expect(inserted).toBeNull();
        expect(emailService.sendPlanGrantedEmail).toHaveBeenCalledWith(expect.objectContaining({ to: "owner@test.invalid" }));
    });

    it("never stores an AED amount on a database that can only hold rupees", async () => {
        (billingSchemaReady as jest.Mock).mockResolvedValue(false);
        await give();
        expect(inserted).toBeNull();
        expect(emailService.sendPlanGrantedEmail).toHaveBeenCalled();
    });
});
