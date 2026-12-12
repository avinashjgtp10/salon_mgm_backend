// Pure roster rules (QA plan Phase 3).

export type Cell = { start: string | null; end: string | null; off: boolean };

export function addDays(date: string, n: number): string {
    return new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

export function weekDates(start: string): string[] {
    return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

export function weekday(date: string): number {
    return new Date(`${date}T12:00:00Z`).getUTCDay();   // 0 = Sunday
}

/** The Monday of the week that holds `date`. */
export function mondayOf(date: string): string {
    const d = weekday(date);
    return addDays(date, d === 0 ? -6 : 1 - d);
}

export function hhmm(t: string | null | undefined): string | null {
    return t ? String(t).slice(0, 5) : null;
}

/** Two cells are the same shift when both are off, or both have the same start and end. */
export function sameCell(a: Cell | null, b: Cell | null): boolean {
    const norm = (c: Cell | null): Cell => (c && !c.off && c.start && c.end ? { start: hhmm(c.start), end: hhmm(c.end), off: false } : { start: null, end: null, off: true });
    const x = norm(a), y = norm(b);
    return x.off === y.off && x.start === y.start && x.end === y.end;
}

export function isWorking(c: Cell | null): boolean {
    return !!c && !c.off && !!c.start && !!c.end;
}

/** Days where fewer people are rostered than the owner's minimum ("1 of 2", QA P3-09). Minimum 0 or unset means no check. */
export function coverWarnings(workingByDate: Record<string, number>, minByWeekday: Record<string, number>) {
    const out: Array<{ date: string; rostered: number; required: number }> = [];
    for (const [date, rostered] of Object.entries(workingByDate)) {
        const required = Number(minByWeekday[String(weekday(date))] ?? 0);
        if (required > 0 && rostered < required) out.push({ date, rostered, required });
    }
    return out.sort((a, b) => a.date.localeCompare(b.date));
}
