// One service done by several staff: the line is split equally between the main
// staff member and everyone in co_staff_ids. Commission and refunds both use this.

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

/** Equal parts to 2 decimals that add up to `amount`; the first (main staff) takes any odd paisa. */
export function splitEvenly(amount: number, parts: number): number[] {
    if (parts <= 1) return [amount];
    const paise = Math.round(amount * 100);
    const each = Math.trunc(paise / parts);
    return Array.from({ length: parts }, (_, i) => (i === 0 ? paise - each * (parts - 1) : each) / 100);
}
