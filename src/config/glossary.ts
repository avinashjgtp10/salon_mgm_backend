import pool from "./database";
import logger from "./logger";

// ═══════════════════════════════════════════════════════════════════════════════
// "Do Not Translate": words staff and customers already know in English. A label that is one of these words, or made only
// of them (a button, menu item or heading such as "Invoice", "Appointments:", "Tax Invoice" or "Add Client"), is shown in
// English in every language. A label or sentence with any other word is translated as usual.
//
// The list is edited in Super Admin > Translation Words (platform_translation_glossary), no release needed. Until a list
// is saved there, the default below applies. "No" is left out on purpose: it is also the answer "No".
// The frontend applies the same matching rule (salon_mgm_frontend/src/utils/glossary.ts): keep the two in step.
// ═══════════════════════════════════════════════════════════════════════════════

export const DEFAULT_GLOSSARY: string[] = [
    // Brands and product names
    "SalonOX", "WhatsApp", "Google", "Instagram", "Facebook", "Google Maps", "UPI", "Paytm", "PhonePe", "GST",
    // Software words
    "Dashboard", "Login", "Logout", "Password", "OTP", "Email", "SMS", "App", "Link", "QR Code", "PDF", "Excel", "Home", "Menu",
    "Settings", "Profile", "Report", "Notification", "Reminder", "Online", "Offline", "Server", "Database", "Backup", "Sync",
    "Version", "Update", "Admin", "User", "Role", "Branch", "Franchise", "Subscription", "Plan", "Error", "Warning", "Success",
    "Calendar", "Schedule", "Time Slot", "Today", "Tomorrow",
    // Action buttons
    "Save", "Submit", "Cancel", "Delete", "Edit", "Search", "Print", "Next", "Back", "Close", "Download", "Upload", "Add", "Remove",
    "View", "Filter", "Sort", "Export", "Import",
    // Booking and customer
    "Appointment", "Booking", "Slot", "Walk-in", "Token", "Waiting List", "Booked", "Confirmed", "Pending", "Completed",
    "Cancelled", "No-show", "Reschedule", "Check-in", "Check-out", "Customer", "Client", "Feedback", "Review", "Rating",
    "Referral", "Gift Card", "Voucher",
    // Billing
    "Invoice", "Bill", "Receipt", "Estimate", "Quotation", "Payment", "Paid", "Unpaid", "Due", "Advance", "Balance", "Refund",
    "Subtotal", "Total", "Tax", "CGST", "SGST", "IGST", "HSN", "Discount", "Coupon", "Offer", "Package", "Membership",
    "Loyalty Points", "Wallet", "Cash", "Card", "Net Banking", "Credit", "Debit", "Tip", "Round Off", "Cash Register", "Day Close",
    // Staff
    "Staff", "Stylist", "Beautician", "Makeup Artist", "Therapist", "Trainer", "Receptionist", "Manager", "Owner", "Commission",
    "Incentive", "Target", "Attendance", "Shift", "Leave", "Overtime", "Salary", "Payroll",
    // Stock
    "Stock", "Inventory", "Product", "Service", "Brand", "Batch", "Expiry", "Vendor", "Supplier", "Purchase", "Low Stock",
    // Marketing
    "Campaign", "Promotion", "Festival Offer", "Combo", "Free", "Buy 1 Get 1", "Website", "Short Link",
    // Short forms and units (currency symbols are never translated, so they need no entry)
    "Rs", "%", "ml", "gm", "kg", "min", "hr", "AM", "PM", "Mr", "Mrs", "Ms", "ID", "Qty", "Mob",
];

export const MAX_TERMS = 1000;
export const MAX_TERM_LENGTH = 60;

/** How a label and a listed word are compared: any capitals, ignoring a leading "+" and a trailing ":", "…", "?", "*" and the like. */
export const normalizeTerm = (text: string): string =>
    text.toLowerCase().replace(/\s+/g, " ").replace(/^[\s+]+/, "").replace(/[\s:：—–…?!.*]+$/, "");

/** A word and the singulars it may be the plural of: "Invoices", "Taxes", "Salaries". */
function withSingulars(w: string): string[] {
    const out = [w];
    if (w.endsWith("ies")) out.push(w.slice(0, -3) + "y");
    if (/(ch|sh|s|x)es$/.test(w)) out.push(w.slice(0, -2));
    if (w.endsWith("s")) out.push(w.slice(0, -1));
    return out;
}

/** Trimmed, without blanks or repeats (capitals ignored). */
export function cleanTerms(list: string[]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of list) {
        const term = raw.replace(/\s+/g, " ").trim();
        const key = normalizeTerm(term);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push(term);
    }
    return out;
}

let active = new Set(DEFAULT_GLOSSARY.map(normalizeTerm));

export function applyGlossary(terms: string[]): void {
    active = new Set(terms.map(normalizeTerm).filter(Boolean));
}

/** True when exactly this word is on the list in use. */
export const isActiveTerm = (term: string): boolean => active.has(normalizeTerm(term));

const isListed = (w: string): boolean => withSingulars(w).some((x) => active.has(x));

// Beyond this a text is a sentence, not a label.
const MAX_LABEL_WORDS = 8;

/** True when the words split entirely into listed words and phrases: "Tax Invoice", "Add Gift Card", "Cash / Card". */
function madeOfListed(words: string[]): boolean {
    // reachable[n]: the first n words are covered
    const reachable = [true];
    for (let end = 1; end <= words.length; end++) {
        reachable[end] = false;
        for (let start = end - 1; start >= 0 && !reachable[end]; start--) {
            reachable[end] = reachable[start] && isListed(words.slice(start, end).join(" "));
        }
    }
    return reachable[words.length];
}

/** True when this English label is a listed word, or made only of listed words, so it must not be translated. */
export function keepsEnglish(english: string): boolean {
    const w = normalizeTerm(english);
    if (!w) return false;
    if (isListed(w)) return true;
    const words = w.split(/[\s&/+,]+/).filter(Boolean);
    return words.length > 0 && words.length <= MAX_LABEL_WORDS && madeOfListed(words);
}

// ── The saved list ─────────────────────────────────────────────────────────────

export interface Glossary { terms: string[]; customised: boolean; updated_at: string | null }

const defaults = (): Glossary => ({ terms: DEFAULT_GLOSSARY, customised: false, updated_at: null });

export async function readGlossary(): Promise<Glossary> {
    try {
        const row = (await pool.query(`SELECT terms, updated_at FROM platform_translation_glossary WHERE id = TRUE`)).rows[0];
        if (!row || !Array.isArray(row.terms)) return defaults();
        return { terms: row.terms, customised: true, updated_at: new Date(row.updated_at).toISOString() };
    } catch (err: any) {
        if (err?.code === "42P01") return defaults(); // table not created yet
        throw err;
    }
}

export async function saveGlossary(terms: string[], userId: string): Promise<Glossary> {
    await pool.query(
        `INSERT INTO platform_translation_glossary (id, terms, updated_by, updated_at) VALUES (TRUE, $1::jsonb, $2, NOW())
         ON CONFLICT (id) DO UPDATE SET terms = EXCLUDED.terms, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
        [JSON.stringify(terms), userId],
    );
    applyGlossary(terms);
    return readGlossary();
}

export async function resetGlossary(): Promise<Glossary> {
    await pool.query(`DELETE FROM platform_translation_glossary WHERE id = TRUE`);
    applyGlossary(DEFAULT_GLOSSARY);
    return defaults();
}

async function refreshGlossary(): Promise<void> {
    try {
        applyGlossary((await readGlossary()).terms);
    } catch (err: any) {
        logger.warn(`Translation word list could not be read; keeping the current one: ${err?.message}`);
    }
}

/** Loads the saved list at start-up and re-reads it every minute, so a change also reaches other server instances. */
export function startGlossaryRefresh(everyMs = 60_000): void {
    void refreshGlossary();
    setInterval(() => void refreshGlossary(), everyMs).unref();
}
