// src/modules/sales/sales.import.logic.ts
//
// Pure, DB-free parsing/allocation/matching logic for the Bulk Billing
// Importer (sales.import.ts) — split out specifically so it can be unit
// tested without a live Postgres connection or mocked repositories. Nothing
// in this file touches the network, the database, or any other module's
// service layer.
import { PaymentMethod } from "./sales.types";

// ─── Multi-item Service/Product cell parsing ───────────────────────────────
// A single Excel row is always exactly one Salonox invoice — but the
// Service/Product cell can list more than one item on that bill, separated
// by commas (e.g. "HAIR CUT LADIES, LOREAL SPA LADIES"). Duplicates are kept
// as separate entries, not deduped/collapsed — "Haircut, Haircut" means two
// haircut line items on the same bill, not one line item with an inferred
// quantity of 2 (the source row never actually says that).
export function parseServiceItemNames(cell: string): string[] {
    return cell
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
}

// ─── Payment method normalization ──────────────────────────────────────────
// Historical sheets record the specific UPI app the client used (Gpay,
// Google Pay, PhonePe, Paytm, BHIM) rather than the generic "UPI" bucket
// Salonox actually stores payments under — all of those are UPI as far as
// the payments ledger is concerned.
const PAYMENT_METHOD_ALIASES: Record<string, PaymentMethod> = {
    cash: "cash",
    card: "card",
    upi: "upi",
    gpay: "upi",
    "g pay": "upi",
    "google pay": "upi",
    googlepay: "upi",
    phonepe: "upi",
    "phone pe": "upi",
    paytm: "upi",
    bhim: "upi",
    "gift card": "gift_card",
    giftcard: "gift_card",
    split: "split",
    wallet: "wallet",
};

export function normalizePaymentMethod(raw: string | undefined | null): PaymentMethod | undefined {
    if (!raw) return undefined;
    return PAYMENT_METHOD_ALIASES[raw.trim().toLowerCase()];
}

// ─── Exact-total amount allocation ─────────────────────────────────────────
// Splits one row-level financial total across N line items WITHOUT ever
// inventing what each item individually cost — the source Excel gives one
// total for the whole bill, not a per-item price, so an even split (in
// whole paise, with the remainder handed to the first items) is the only
// allocation that doesn't pretend to know something the data doesn't say.
// Guarantees sum(returned) === totalPaise exactly, which is what actually
// matters: the created invoice's total must match the source row's amount
// to the paisa. The per-item split itself is only ever a display/reporting
// convenience on top of that guarantee, never a claim about real pricing.
export function allocateAmountPaise(totalPaise: number, itemCount: number): number[] {
    if (itemCount <= 0) return [];
    const base = Math.floor(totalPaise / itemCount);
    const remainder = totalPaise - base * itemCount;
    return Array.from({ length: itemCount }, (_, i) => base + (i < remainder ? 1 : 0));
}

// ─── Catalog matching ───────────────────────────────────────────────────────
// Exact, case-insensitive, whitespace-trimmed match only — no fuzzy
// matching. A caller-supplied alias map (canonical normalized name keyed by
// a normalized sheet-side spelling) is checked first so known variants
// resolve without needing perfect sheet data, but an unrecognized name is
// always a rejected row, never a guess.
export interface CatalogEntry { id: string; name: string }
export type CatalogMatch = CatalogEntry & { type: "service" | "product" };

export function normalizeItemName(name: string): string {
    return name.trim().toLowerCase().replace(/\s+/g, " ");
}

export function matchCatalogItem(
    rawName: string,
    servicesByName: Map<string, CatalogEntry>,
    productsByName: Map<string, CatalogEntry>,
    aliasMap?: Map<string, string>,
): CatalogMatch | undefined {
    const key = normalizeItemName(rawName);
    const resolvedKey = aliasMap?.get(key) ?? key;

    const service = servicesByName.get(resolvedKey);
    if (service) return { ...service, type: "service" };

    const product = productsByName.get(resolvedKey);
    if (product) return { ...product, type: "product" };

    return undefined;
}

// A blank Staff cell doesn't get silently assigned to a random real staff
// member — it's routed to this single, clearly-labeled placeholder (created
// once via the same name-only staff auto-create as any other unmatched
// staff name, then reused for every subsequent blank-staff row), so
// commission/history is attributable to "this bill's staff wasn't recorded"
// rather than disappearing or landing on the wrong person.
export const MISSING_STAFF_PLACEHOLDER_NAME = "Unknown / Imported Staff";

// ─── Cell parsing ───────────────────────────────────────────────────────────
export const INVALID_DATE = "__invalid__";
// Excel-serial-day epoch: day 0 = 1899-12-30 (Excel's own, off-by-two-days
// "1900 leap year bug" included, matching how Excel/xlsx itself counts).
const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 30);
// Workbooks saved with the old Mac "1904 date system" count from 1 Jan 1904.
const DATE_1904_OFFSET_DAYS = 1462;

// A date that does not exist ("31-02-2025", month 25) is invalid, never rolled over into the next month.
function calendarDate(y: number, m: number, d: number): string {
    const t = new Date(Date.UTC(y, m - 1, d));
    if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return INVALID_DATE;
    return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

// Excel date cells arrive as their serial number and are converted with UTC arithmetic only. (Letting the xlsx library build
// Date objects put every date one day early on an India-time server.) Text dates are DD-MM-YYYY, DD/MM/YYYY or YYYY-MM-DD.
export function parseDateCell(value: unknown, date1904 = false): string | undefined {
    if (value == null || value === "") return undefined;
    // Sanity-bounded to roughly 1950-2150 so a stray number in the Date column reports as invalid rather than being misread.
    if (typeof value === "number") {
        const serial = value + (date1904 ? DATE_1904_OFFSET_DAYS : 0);
        if (!Number.isFinite(serial) || serial <= 18300 || serial >= 91300) return INVALID_DATE;
        const d = new Date(EXCEL_EPOCH_MS + Math.floor(serial) * 86400000);
        return calendarDate(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
    }
    const str = String(value).trim();
    if (!str) return undefined;
    let m = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (m) return calendarDate(Number(m[1]), Number(m[2]), Number(m[3]));
    m = str.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
    if (m) return calendarDate(Number(m[3]), Number(m[2]), Number(m[1]));
    return INVALID_DATE;
}

// A money cell. Blank (or "-") is undefined; anything that is not clearly a number is NaN so the row fails instead of being
// imported with a wrong figure ("1,200" used to be read as 1). Thousands separators (1,200 / 1,00,000) and a currency mark
// are accepted; a decimal comma ("12,50") is not guessed at.
export function parseAmountCell(raw: unknown): number | undefined {
    if (raw == null) return undefined;
    if (typeof raw === "number") return raw;
    let str = String(raw).trim();
    if (str === "" || str === "-") return undefined;
    str = str.replace(/^(₹|rs\.?|inr|aed|dhs\.?|dh|\$)\s*/i, "").replace(/\s*(₹|inr|aed|dhs|dh|\/-)$/i, "");
    if (/^-?\d{1,3}(,\d{2,3})*,\d{3}(\.\d+)?$/.test(str)) str = str.replace(/,/g, "");
    return /^-?(\d+(\.\d*)?|\.\d+)$/.test(str) ? Number(str) : NaN;
}

// The database could not be reached: nothing is wrong with the row, so the import stops there and can be continued.
export function isConnectionError(err: any): boolean {
    const code = String(err?.code ?? "");
    if (/^(08\w{3}|57P0[123]|53300)$/.test(code)) return true;
    if (["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "ENOTFOUND", "EPIPE"].includes(code)) return true;
    return /timeout exceeded when trying to connect|connection terminated|connection timeout|encountered a connection error/i
        .test(String(err?.message ?? ""));
}
