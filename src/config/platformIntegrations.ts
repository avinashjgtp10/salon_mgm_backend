import config from "./env";

// Google sign-in and billing-email settings are platform-wide and come only from the server environment
// (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REDIRECT_URI, EMAIL_FROM_BILLING, SMTP_BILLING_USER, SMTP_BILLING_PASS).
// They are no longer stored in the database or edited in Super Admin.

const fromEnv = (name: string): string => process.env[name]?.trim() ?? "";

// Async so callers keep awaiting it, as they did when the values could come from the database.
export async function getGoogleOAuthConfig() {
    return {
        clientId: fromEnv("GOOGLE_CLIENT_ID"),
        clientSecret: fromEnv("GOOGLE_CLIENT_SECRET"),
        redirectUri: fromEnv("GOOGLE_REDIRECT_URI"),
    };
}

/** The From address and (optional) own login used for payment / invoice / expiry-reminder mail. */
export async function getBillingMailConfig() {
    return {
        from: fromEnv("EMAIL_FROM_BILLING") || config.smtp.billingFrom,
        user: fromEnv("SMTP_BILLING_USER"),
        pass: fromEnv("SMTP_BILLING_PASS"),
    };
}
