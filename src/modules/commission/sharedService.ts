// One service done by several staff: the line is split between the main staff member and everyone in
// co_staff_ids, by the percentages in staff_shares, or equally when none were typed. Commission and refunds both use this.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Extra staff on a line, without the main one, repeats or anything that isn't an id. */
export function coStaffOf(line: { staff_id?: string | null; co_staff_ids?: unknown }): string[] {
    const ids: unknown[] = Array.isArray(line.co_staff_ids) ? line.co_staff_ids : [];
    return Array.from(new Set(ids.filter((id): id is string => typeof id === "string" && UUID.test(id))))
        .filter((id) => id !== line.staff_id);
}

/** Everyone sharing a line, main first. Empty when nobody is assigned. */
export function lineStaff(line: { staff_id?: string | null; co_staff_ids?: unknown }, fallbackStaffId?: string | null): string[] {
    const main = line.staff_id || fallbackStaffId;
    return main ? [main, ...coStaffOf({ staff_id: main, co_staff_ids: line.co_staff_ids })] : [];
}

/**
 * The percentages typed for a shared line ({ staffId: percent }), in the order of `staffIds`. Null (so the line is
 * split equally) unless they name exactly these people, each above 0, and add up to 100.
 */
export function percentsFor(shares: unknown, staffIds: string[]): number[] | null {
    if (!shares || typeof shares !== "object" || Array.isArray(shares) || staffIds.length < 2) return null;
    const byId = shares as Record<string, unknown>;
    if (Object.keys(byId).length !== staffIds.length) return null;
    const percents = staffIds.map((id) => Number(byId[id]));
    if (percents.some((p) => !(p > 0))) return null;
    // Weighted shares from merged refund lines carry long decimals, hence the tolerance.
    return Math.abs(percents.reduce((sum, p) => sum + p, 0) - 100) < 0.005 ? percents : null;
}

/** Parts by percentage to 2 decimals that add up to `amount`; the first (main staff) takes any odd paisa. */
export function splitByPercents(amount: number, percents: number[]): number[] {
    if (percents.length <= 1) return [amount];
    const paise = Math.round(amount * 100);
    const others = percents.slice(1).map((p) => Math.trunc(Math.round(paise * p * 10000) / 1000000));
    return [paise - others.reduce((sum, v) => sum + v, 0), ...others].map((v) => v / 100);
}

/** What each of `staffIds` gets of an amount on this line. */
export function splitForStaff(amount: number, line: { staff_shares?: unknown }, staffIds: string[]): number[] {
    const percents = percentsFor(line.staff_shares, staffIds);
    return percents ? splitByPercents(amount, percents) : splitEvenly(amount, staffIds.length);
}

/** Equal parts to 2 decimals that add up to `amount`; the first (main staff) takes any odd paisa. */
export function splitEvenly(amount: number, parts: number): number[] {
    if (parts <= 1) return [amount];
    const paise = Math.round(amount * 100);
    const each = Math.trunc(paise / parts);
    return Array.from({ length: parts }, (_, i) => (i === 0 ? paise - each * (parts - 1) : each) / 100);
}
