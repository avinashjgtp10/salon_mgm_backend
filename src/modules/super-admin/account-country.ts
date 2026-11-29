// The country of an account made by Super Admin. Subscription billing prices an account by users.country, so a value
// that pricing doesn't know is refused here instead of being billed as India without anyone noticing.
import { AppError } from "../../middleware/error.middleware";
import { currencyForCountry } from "../subscription-pricing/country-currency";

/** Returns what to save. Both are null when no country was sent (an older screen), which keeps the previous behaviour. */
export function accountCountry(country: unknown, dialCode: unknown): { country: string | null; countryCode: string | null } {
    const code = String(country ?? "").trim();
    const dial = String(dialCode ?? "").trim();
    if (!code) return { country: null, countryCode: null };

    const found = currencyForCountry(code);
    if (!found) throw new AppError(400, "Select a valid country", "VALIDATION_ERROR");
    if (dial && !/^\+\d{1,4}$/.test(dial)) throw new AppError(400, "Select a valid country code", "VALIDATION_ERROR");
    return { country: found.country, countryCode: dial || null };
}
