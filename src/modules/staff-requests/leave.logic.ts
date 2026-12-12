// Pure rules for leave requests (QA plan Phase 2). No database access here, so they are easy to test.

export type DayPart = "full" | "first_half" | "second_half";

export const DAY_PARTS: DayPart[] = ["full", "first_half", "second_half"];

/** Days a request takes: a half day (only on a single date) is 0.5, otherwise every calendar day from start to end. */
export function requestDays(start: string, end: string, dayPart: DayPart): number {
    const s = Date.parse(`${start}T00:00:00Z`);
    const e = Date.parse(`${end}T00:00:00Z`);
    if (!Number.isFinite(s) || !Number.isFinite(e) || e < s) return 0;
    const span = Math.round((e - s) / 86_400_000) + 1;
    return dayPart !== "full" && span === 1 ? 0.5 : span;
}

export interface Balance {
    quota: number | null;   // null = no limit
    used: number;           // approved days this year
    pending: number;        // days waiting for a decision
    left: number | null;    // quota - used - pending, never below 0; null for no limit
    afterPending: boolean;  // true when part of the quota is held by pending requests
    label: string;          // "Casual · 4 left" or "2.5 left (1.5 pending)"
}

const num = (n: number) => String(Math.round(n * 10) / 10);

/** What the leave picker shows, e.g. "Casual · 4 left" or "Casual · 2.5 left (1.5 pending)". */
export function balanceFor(name: string, quota: number | null, used: number, pending: number): Balance {
    if (quota === null) {
        return { quota, used, pending, left: null, afterPending: false, label: `${name} · No limit` };
    }
    const left = Math.max(0, quota - used - pending);
    const label = pending > 0 ? `${name} · ${num(left)} left (${num(pending)} pending)` : `${name} · ${num(left)} left`;
    return { quota, used, pending, left, afterPending: pending > 0, label };
}

/**
 * How much of a new request is paid. A type with no pay (Unpaid) is all unpaid; a paid type with a quota turns whatever is
 * beyond the balance into unpaid days ("Will be unpaid", QA P2-04). The request is still sent.
 */
export function splitPaid(isPaidType: boolean, quota: number | null, used: number, pending: number, days: number): { unpaidDays: number; overQuota: boolean } {
    if (!isPaidType) return { unpaidDays: days, overQuota: false };
    if (quota === null) return { unpaidDays: 0, overQuota: false };
    const left = Math.max(0, quota - used - pending);
    const unpaid = Math.max(0, Math.round((days - left) * 10) / 10);
    return { unpaidDays: unpaid, overQuota: unpaid > 0 };
}

/** The correction window (QA P2-15): a day older than `windowDays` full days can no longer be corrected. */
export function withinCorrectionWindow(dateStr: string, todayStr: string, windowDays: number): boolean {
    const d = Date.parse(`${dateStr}T00:00:00Z`);
    const t = Date.parse(`${todayStr}T00:00:00Z`);
    if (!Number.isFinite(d) || !Number.isFinite(t)) return false;
    return Math.round((t - d) / 86_400_000) <= windowDays;
}

/** "+1 day" style marker for a correction that moves the check-out to a later calendar day than the check-in (QA P2-13). */
export function dayShift(dateStr: string, instantIso: string | null, tz: string): number {
    if (!instantIso) return 0;
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(instantIso));
    const diff = Math.round((Date.parse(`${parts}T00:00:00Z`) - Date.parse(`${dateStr}T00:00:00Z`)) / 86_400_000);
    return diff > 0 ? diff : 0;
}
