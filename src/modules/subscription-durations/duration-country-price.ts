import { PLATFORM_BILLING_CURRENCY } from "../../config/currency";
import { currencyForCountry } from "../subscription-pricing/country-currency";
import { loadOverridesForCountry, type CountryOverride } from "../subscription-pricing/country-price-store";
import { enabledChargeCurrenciesNow, exponentOf, isChargeable, isCurrencyRefused } from "../subscription-pricing/pricing.service";
import { billingSchemaReady } from "../subscription-pricing/billing-schema";

// Super Admin's own price of a 3 / 6 / 12 month (or custom) term for one country. A term is a subscription_plans row, so its country
// price is an ordinary country_plan_prices row for that plan id. A term with no price for a country keeps the India (INR + GST) price.

/** Why Razorpay can't take a one-time payment in this currency right now, or null when it can. */
export async function whyNotChargeable(currency: string): Promise<string | null> {
    if (currency === PLATFORM_BILLING_CURRENCY) return null;
    if (exponentOf(currency) !== 2) return `${currency} can't be charged directly, so salons here see and pay the India price in INR.`;
    if (isCurrencyRefused(currency) || !isChargeable(await enabledChargeCurrenciesNow(), currency)) {
        return `${currency} isn't available for payments right now, so salons here see and pay the India price in INR.`;
    }
    // Without the currency columns a foreign payment would be recorded and invoiced as rupees.
    if (!(await billingSchemaReady())) return "The country billing database update is missing, so salons here see and pay the India price in INR.";
    return null;
}

/** The prices salons of this country are shown AND charged, by term (subscription_plans.id). Empty for India or when none apply. */
export async function chargeableCountryPrices(country: unknown): Promise<Map<string, CountryOverride>> {
    const found = currencyForCountry(typeof country === "string" ? country : null);
    if (!found || found.country === "IN") return new Map();
    const saved = await loadOverridesForCountry(found.country);
    if (!saved.size || (await whyNotChargeable(found.currency))) return new Map();
    return new Map([...saved].filter(([, v]) => v.currency === found.currency));
}
