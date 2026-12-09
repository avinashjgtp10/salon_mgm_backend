// Turns a write request ("DELETE /api/v1/clients/<id>") into a readable activity ("Deleted client").
// Pure functions only (no database, no Express) so they can be unit tested.

export type ActivityAction = "add" | "edit" | "update" | "delete" | "login" | "logout" | "download";
export const ACTIVITY_ACTIONS: ActivityAction[] = ["add", "edit", "update", "delete", "login", "logout", "download"];

/** Module shown for sign-in / sign-out entries. */
export const ACCOUNT_MODULE = "Account";
/** Module shown for files the browser built itself (reports and exports made on screen). */
export const DOWNLOAD_MODULE = "Downloads";

interface ModuleInfo { module: string; noun: string }

// Only the API modules listed here are tracked. Anything else (auth, bot, notifications, reports...) is ignored,
// so background requests never fill the log. To track a new module, add one line.
const MODULES: Record<string, ModuleInfo> = {
  "clients": { module: "Clients", noun: "client" },
  "client-packages": { module: "Clients", noun: "client package" },
  "client-memberships": { module: "Clients", noun: "client membership" },
  "ewallet": { module: "Clients", noun: "e-wallet" },
  "reward-points": { module: "Clients", noun: "reward points" },
  "services": { module: "Catalog", noun: "service" },
  "products": { module: "Catalog", noun: "product" },
  "categories": { module: "Catalog", noun: "category" },
  "memberships": { module: "Catalog", noun: "membership" },
  "packages": { module: "Catalog", noun: "package" },
  "package-templates": { module: "Catalog", noun: "package template" },
  "digital-menu": { module: "Catalog", noun: "digital menu" },
  "appointments": { module: "Calendar", noun: "appointment" },
  "bookings": { module: "Calendar", noun: "booking" },
  "blocked-times": { module: "Calendar", noun: "blocked time" },
  "sales": { module: "Sales", noun: "sale" },
  "payments": { module: "Sales", noun: "payment" },
  "refunds": { module: "Sales", noun: "refund" },
  "inventory": { module: "Warehouse", noun: "inventory" },
  "staff": { module: "Staff", noun: "staff member" },
  "attendance": { module: "Staff", noun: "attendance" },
  "payroll": { module: "Staff", noun: "payroll" },
  "commission-rules": { module: "Staff", noun: "commission rule" },
  "cash-management": { module: "Cash Management", noun: "cash record" },
  "enquiries": { module: "Enquiries", noun: "enquiry" },
  "coupons": { module: "Marketing", noun: "coupon" },
  "campaigns": { module: "Marketing", noun: "campaign" },
  "templates": { module: "Marketing", noun: "message template" },
  "roles": { module: "Settings", noun: "role" },
  "settings": { module: "Settings", noun: "setting" },
  "salons": { module: "Settings", noun: "salon details" },
  "branches": { module: "Settings", noun: "branch" },
  "salon-branches": { module: "Settings", noun: "branch" },
  "users": { module: "Settings", noun: "user account" },
  "profile": { module: "Settings", noun: "profile" },
  "payment-methods": { module: "Settings", noun: "payment method" },
  "payment-settings": { module: "Settings", noun: "payment settings" },
};

export const ACTIVITY_MODULES = [...new Set([...Object.values(MODULES).map((m) => m.module), ACCOUNT_MODULE, DOWNLOAD_MODULE])];

// POST requests that only read, check or send something. They change no record, so they are not activities.
const IGNORED_SEGMENT = /^(search|list-view|summary-bundle|validate|check|calculate|preview|export|quote|availability|verify|otp|send[a-z-]*|resend[a-z-]*|email-summary|upload[a-z-]*|push|sync|test|read|read-all|mark-read|held-stock|lookup|dry-run)$/i;

// POST /x/:id/<verb> changes an existing record (an "update"), unlike POST /x/:id/notes which adds one.
const UPDATE_VERBS = new Set([
  "cancel", "checkout", "check-in", "check-out", "complete", "complete-checkout", "break", "end", "open", "close",
  "block", "unblock", "merge", "merge-duplicates", "activate", "deactivate", "mark", "mark-paid", "settle", "pay",
  "adjust", "undo", "consume", "restore", "reorder", "approve", "reject", "status",
]);
const DELETE_VERBS = new Set(["delete", "bulk-delete", "cancel-invite"]);

const ID_SEGMENT = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d+)$/i;

export interface ParsedActivity {
  action: ActivityAction;
  module: string;
  /** First URL segment after /api/v1, e.g. "clients". */
  resource: string;
  /** What was changed, e.g. "client" or "client note". */
  noun: string;
  /** Set for action routes such as /:id/cancel. */
  verb: string | null;
  entityId: string | null;
  /** True when the URL is exactly /<resource>/:id, so the id belongs to the resource's own table. */
  isRecordUrl: boolean;
}

const singular = (word: string) => word.replace(/-/g, " ").replace(/ies$/, "y").replace(/(ss)es$/, "$1").replace(/([^s])s$/, "$1");

/** Returns null when the request should not be logged. */
export function parseActivity(method: string, url: string): ParsedActivity | null {
  const verbMethod = method.toUpperCase();
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(verbMethod)) return null;

  const path = url.split("?")[0];
  const match = /^\/api\/v\d+\/([a-z0-9_-]+)(\/.*)?$/i.exec(path);
  if (!match) return null;
  const resource = match[1].toLowerCase();
  const info = MODULES[resource];
  if (!info) return null;

  const segments = (match[2] ?? "").split("/").filter(Boolean).map((s) => s.toLowerCase());
  if (segments.some((s) => IGNORED_SEGMENT.test(s))) return null;

  const entityId = segments.find((s) => ID_SEGMENT.test(s)) ?? null;
  const words = segments.filter((s) => !ID_SEGMENT.test(s));
  const last = words[words.length - 1] ?? null;
  const endsWithWord = segments.length > 0 && !ID_SEGMENT.test(segments[segments.length - 1]);

  let action: ActivityAction;
  let verb: string | null = null;
  let sub: string | null = null;

  if (last && DELETE_VERBS.has(last)) {
    action = "delete";
    verb = last;
  } else if (last && UPDATE_VERBS.has(last)) {
    action = verbMethod === "DELETE" ? "delete" : "update";
    verb = last;
  } else {
    sub = last && last !== "import" && last !== "bulk" ? last : null;
    verb = last === "import" || last === "bulk" ? last : null;
    if (verbMethod === "DELETE") action = "delete";
    else if (verbMethod === "POST") action = "add";
    // PUT/PATCH on a record is an edit; on a named part of it (/:id/role) it is an update.
    else action = endsWithWord ? "update" : "edit";
  }

  return {
    action,
    module: info.module,
    resource,
    noun: sub ? `${info.noun} ${singular(sub)}` : info.noun,
    verb,
    entityId,
    isRecordUrl: segments.length === 1 && entityId === segments[0],
  };
}

const PAST: Record<ActivityAction, string> = {
  add: "Added", edit: "Edited", update: "Updated", delete: "Deleted", login: "Signed in", logout: "Signed out", download: "Downloaded",
};

/** A file download: GET /<module>/export, /<module>/export/csv, /<module>/download/pdf, /<id>/receipt-pdf ... */
const DOWNLOAD_SEGMENT = /^(export|download|csv|excel|xlsx|pdf|[a-z]+-(pdf|csv|excel|xlsx))$/;
const FILE_TYPES: Record<string, string> = { csv: "CSV", excel: "Excel", xlsx: "Excel", pdf: "PDF" };

export function parseDownload(method: string, url: string): ParsedActivity | null {
  if (method.toUpperCase() !== "GET") return null;
  const match = /^\/api\/v\d+\/([a-z0-9_-]+)(\/.*)?$/i.exec(url.split("?")[0]);
  if (!match) return null;
  const info = MODULES[match[1].toLowerCase()];
  if (!info) return null;
  const segments = (match[2] ?? "").split("/").filter(Boolean).map((s) => s.toLowerCase());
  const words = segments.filter((s) => !ID_SEGMENT.test(s));
  if (!words.some((s) => DOWNLOAD_SEGMENT.test(s))) return null;
  // The type is in the path (/export/csv) or in the query (/export?format=excel).
  const queryFormat = /[?&]format=([a-z]+)/i.exec(url)?.[1]?.toLowerCase();
  const format = words.map((w) => FILE_TYPES[w.replace(/^.*-/, "")] ?? FILE_TYPES[w]).find(Boolean) ?? (queryFormat ? FILE_TYPES[queryFormat] : null) ?? null;
  return {
    action: "download", module: info.module, resource: match[1].toLowerCase(), noun: info.noun,
    verb: format, entityId: segments.find((s) => ID_SEGMENT.test(s)) ?? null, isRecordUrl: false,
  };
}

export function buildDescription(parsed: ParsedActivity, label: string | null): string {
  if (parsed.action === "download") return `Downloaded ${parsed.noun} file${parsed.verb ? ` (${parsed.verb})` : ""}`;
  // Permission and role changes read as what they are, not as a generic update.
  const changed = /\bpermission/.test(parsed.noun) ? "permissions" : /\brole$/.test(parsed.noun) && parsed.resource === "staff" ? "role" : null;
  if (changed) {
    const target = parsed.noun.replace(/\s+(permissions?|role)$/, "");
    return `Changed ${changed} of ${target}${label ? ` "${label}"` : ""}${parsed.verb ? ` (${parsed.verb.replace(/-/g, " ")})` : ""}`;
  }
  let text = `${PAST[parsed.action]} ${parsed.noun}`;
  if (label) text += ` "${label}"`;
  if (parsed.verb) text += ` (${parsed.verb.replace(/-/g, " ")})`;
  return text;
}

/**
 * Writes an address in IPv4 form where one exists: "::1" (this machine) becomes "127.0.0.1", and "::ffff:1.2.3.4"
 * (IPv4 seen through an IPv6 socket) becomes "1.2.3.4". A genuine IPv6 address has no IPv4 equivalent and is kept.
 */
export function toIPv4(ip: string | null | undefined): string | null {
  if (!ip) return null;
  if (ip === "::1") return "127.0.0.1";
  return ip.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, "").slice(0, 64);
}

/**
 * A human name for the record, taken from a request or response body. Only name-like fields are read:
 * never copy the whole body into the log, it can hold passwords, phone numbers or payment details.
 */
export function labelFrom(source: unknown): string | null {
  if (!source || typeof source !== "object" || Array.isArray(source)) return null;
  const s = source as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const label =
    text(s.full_name) ||
    [text(s.first_name), text(s.last_name)].filter(Boolean).join(" ") ||
    text(s.name) ||
    text(s.title) ||
    text(s.code);
  return label ? label.slice(0, 120) : null;
}
