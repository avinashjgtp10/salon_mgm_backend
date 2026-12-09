// Undo of an accidental check-in or check-out.
//
// Every punch is written to attendance_action_log with the day's record as it was just before and just after. Undo puts
// the "before" values back on the SAME record (or removes the record if the punch created it), so a day never gets a
// second row, and the status and hours that payroll reads are exactly what they were. Nothing is guessed: if anything
// changed since the punch, or the day has been paid, the undo is refused.
import pool from "../../config/database";
import logger from "../../config/logger";
import { AppError } from "../../middleware/error.middleware";

export type PunchAction = "check_in" | "check_out";
export type PunchSource = "web" | "app" | "device" | "previous_checkout";

/** The columns of an attendance row, exactly as the database holds them. */
export type Snapshot = Record<string, any>;

export interface LoggedAction {
    id: string; salon_id: string; staff_id: string; attendance_id: string; date: string; action: PunchAction;
    after_state: Snapshot; before_state: Snapshot | null; breaks_changed: boolean; undone_at: string | Date | null;
}

// 42P01 / 42703: the database update (add_attendance_undo.sql) hasn't been applied.
const notMigrated = (err: any) => err?.code === "42P01" || err?.code === "42703";
const unavailable = () => new AppError(503, "Undo isn't available yet: the database update (add_attendance_undo.sql) has not been applied.", "FEATURE_UNAVAILABLE");

type Db = { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> };

const SNAPSHOT = "SELECT to_jsonb(a) AS row FROM attendance a WHERE a.salon_id = $1 AND a.staff_id = $2 AND a.date = $3::date";

/** The day's record as it is now, or null. Never throws: reading it must not be able to stop a punch. */
export async function snapshotDay(salonId: string, staffId: string, date: string, db: Db = pool): Promise<Snapshot | null | undefined> {
    try {
        const { rows } = await db.query(SNAPSHOT, [salonId, staffId, date]);
        return rows[0]?.row ?? null;
    } catch (err: any) {
        logger.warn("attendance.undo: could not read the record before a punch", { salonId, staffId, date, error: err?.message });
        return undefined; // unknown: this punch won't be logged, so it won't be offered for undo
    }
}

/** Writes the punch to the activity log, after it is saved. Never throws: the punch has already happened. */
export async function logPunch(p: {
    salonId: string; staffId: string; date: string; action: PunchAction; source: PunchSource; userId?: string | null;
    before: Snapshot | null | undefined; breaksChanged?: boolean;
}): Promise<void> {
    if (p.before === undefined) return;
    try {
        await pool.query(
            `INSERT INTO attendance_action_log (salon_id, staff_id, attendance_id, date, action, source, performed_by, before_state, after_state, breaks_changed)
             SELECT $1, $2, a.id, a.date, $4, $5, $6, $7::jsonb, to_jsonb(a), $8
             FROM attendance a WHERE a.salon_id = $1 AND a.staff_id = $2 AND a.date = $3::date`,
            [p.salonId, p.staffId, p.date, p.action, p.source, p.userId ?? null, p.before ? JSON.stringify(p.before) : null, p.breaksChanged === true],
        );
    } catch (err: any) {
        if (!notMigrated(err)) logger.error("attendance.undo: the punch was saved but could not be logged", { salonId: p.salonId, staffId: p.staffId, action: p.action, error: err?.message });
    }
}

const sameInstant = (a: unknown, b: unknown) => (!a && !b) || (!!a && !!b && new Date(a as string).getTime() === new Date(b as string).getTime());

/** Why this action can't be undone now, or null when it can. The list on screen and the undo itself use this one rule. */
export function undoBlock(
    entry: Pick<LoggedAction, "action" | "after_state" | "breaks_changed" | "undone_at">,
    now: { current: Snapshot | null; hasLaterAction: boolean; breakCount: number; payrollPaid: boolean },
): { code: string; message: string } | null {
    const block = (code: string, message: string) => ({ code, message });
    if (entry.undone_at) return block("ALREADY_UNDONE", "This action has already been undone.");
    if (now.hasLaterAction) return block("UNDO_LATER_FIRST", "Undo the later action for this day first.");
    const { current } = now;
    if (!current) return block("CHANGED_SINCE", "This attendance record no longer exists.");
    const after = entry.after_state;
    if (!sameInstant(current.check_in, after.check_in) || !sameInstant(current.check_out, after.check_out) || current.status !== after.status) {
        return block("CHANGED_SINCE", "This attendance record was changed after this action, so it can't be undone. Edit the record instead.");
    }
    if (entry.action === "check_in" && current.check_out) return block("UNDO_LATER_FIRST", "Undo the check-out first.");
    if (entry.action === "check_in" && now.breakCount > 0) return block("HAS_BREAKS", "A break was recorded after this check-in, so it can't be undone.");
    if (entry.breaks_changed) return block("BREAKS_CHANGED", "This check-out also changed a break, so it can't be undone. Edit the record instead.");
    if (now.payrollPaid) return block("PAYROLL_PAID", "Salary for this day has already been paid, so its attendance can't be changed.");
    return null;
}

const PAID = `SELECT 1 FROM payroll_entries WHERE salon_id = $1 AND staff_id = $2 AND status = 'paid' AND $3::date BETWEEN period_start AND period_end LIMIT 1`;

/** What an undo must know about the day, read together. `lock` holds the record until the undo is saved. */
async function dayFacts(db: Db, entry: LoggedAction & { performed_order?: unknown }, lock: boolean) {
    const [current, later, breaks, paid] = [
        await db.query(`SELECT to_jsonb(a) AS row FROM attendance a WHERE a.id = $1 AND a.salon_id = $2${lock ? " FOR UPDATE" : ""}`, [entry.attendance_id, entry.salon_id]),
        // "Later" is judged by the database's own clock, compared inside the database so no precision is lost.
        await db.query(
            `SELECT 1 FROM attendance_action_log l, attendance_action_log me
             WHERE me.id = $1 AND l.salon_id = me.salon_id AND l.staff_id = me.staff_id AND l.date = me.date
               AND l.id <> me.id AND l.undone_at IS NULL AND l.performed_at > me.performed_at LIMIT 1`, [entry.id]),
        await db.query("SELECT COUNT(*)::int AS n FROM attendance_breaks WHERE attendance_id = $1", [entry.attendance_id]),
        await db.query(PAID, [entry.salon_id, entry.staff_id, entry.date]),
    ];
    return { current: (current.rows[0]?.row ?? null) as Snapshot | null, hasLaterAction: later.rows.length > 0, breakCount: Number(breaks.rows[0]?.n ?? 0), payrollPaid: paid.rows.length > 0 };
}

const PERSON = (alias: string) => `NULLIF(TRIM(CONCAT(${alias}.first_name, ' ', COALESCE(${alias}.last_name, ''))), '')`;

export const attendanceUndoService = {
    /** The activity log for one day, newest first, each line saying whether it can be undone now. */
    async listDay(salonId: string, date: string) {
        let rows: any[];
        try {
            ({ rows } = await pool.query(
                `SELECT l.id, l.salon_id, l.staff_id, l.attendance_id, l.date::text AS date, l.action, l.source, l.performed_at, l.undone_at,
                        l.before_state, l.after_state, l.breaks_changed,
                        ${PERSON("st")} AS staff_name, ${PERSON("p")} AS performed_by_name, ${PERSON("u")} AS undone_by_name
                 FROM attendance_action_log l
                 JOIN staff st ON st.id = l.staff_id
                 LEFT JOIN users p ON p.id = l.performed_by
                 LEFT JOIN users u ON u.id = l.undone_by
                 WHERE l.salon_id = $1 AND l.date = $2::date
                 ORDER BY l.performed_at DESC`,
                [salonId, date],
            ));
        } catch (err: any) {
            if (notMigrated(err)) return { available: false, actions: [] };
            throw err;
        }

        const actions = [];
        for (const row of rows) {
            const block = undoBlock(row, row.undone_at ? { current: null, hasLaterAction: false, breakCount: 0, payrollPaid: false } : await dayFacts(pool, row, false));
            actions.push({
                id: row.id as string, staff_id: row.staff_id as string, staff_name: (row.staff_name ?? "") as string, date: row.date as string,
                action: row.action as PunchAction, source: row.source as PunchSource,
                punch_time: (row.action === "check_in" ? row.after_state.check_in : row.after_state.check_out) ?? null,
                performed_at: row.performed_at, performed_by_name: row.performed_by_name ?? null,
                undone_at: row.undone_at ?? null, undone_by_name: row.undone_by_name ?? null,
                undoable: !block,
                // Only worth explaining for the action someone would try to undo: not undone, and nothing later on top of it.
                blocked_reason: block && !row.undone_at && block.code !== "UNDO_LATER_FIRST" ? block.message : null,
            });
        }
        return { available: true, actions };
    },

    /** Puts the day back to how it was before this action. All or nothing, and safe to repeat. */
    async undo(salonId: string, actionId: string, userId: string) {
        if (!/^[0-9a-f-]{36}$/i.test(actionId)) throw new AppError(404, "Attendance action not found", "NOT_FOUND");
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            const { rows } = await client.query(
                `SELECT id, salon_id, staff_id, attendance_id, date::text AS date, action, before_state, after_state, breaks_changed, undone_at
                 FROM attendance_action_log WHERE id = $1 AND salon_id = $2 FOR UPDATE`, [actionId, salonId]);
            const entry = rows[0] as LoggedAction | undefined;
            if (!entry) throw new AppError(404, "Attendance action not found", "NOT_FOUND");
            // The same lock the staff app takes while punching, so a punch and an undo can't run over each other.
            await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`${salonId}:${entry.staff_id}`]);

            const block = undoBlock(entry, await dayFacts(client, entry, true));
            if (block) throw new AppError(409, block.message, block.code);

            await client.query("SELECT set_config('salonox.attendance_undo', 'on', TRUE)"); // lasts until COMMIT
            const before = entry.before_state;
            if (!before) {
                await client.query("DELETE FROM attendance WHERE id = $1 AND salon_id = $2", [entry.attendance_id, salonId]);
            } else {
                // Only the columns that this punch writes are put back.
                const columns = entry.action === "check_in"
                    ? ["check_in", "check_in_location", "status", "source", "note", "hours_worked", "scheduled_start", "scheduled_end"]
                    : ["check_out", "check_out_location", "status", "note", "hours_worked"];
                // jsonb_populate_record turns the saved JSON back into the table's own column types.
                await client.query(
                    `UPDATE attendance a SET (${columns.join(", ")}, updated_at) =
                        (SELECT ${columns.map((c) => `r.${c}`).join(", ")}, NOW() FROM jsonb_populate_record(NULL::attendance, $3::jsonb) r)
                     WHERE a.id = $1 AND a.salon_id = $2`,
                    [entry.attendance_id, salonId, JSON.stringify(before)]);
            }
            await client.query("UPDATE attendance_action_log SET undone_by = $2, undone_at = clock_timestamp() WHERE id = $1", [entry.id, userId]);
            await client.query("COMMIT");
            logger.info("attendance.undo", { salonId, staffId: entry.staff_id, date: entry.date, action: entry.action, actionId, userId });
            return { staff_id: entry.staff_id, date: entry.date, action: entry.action, record_removed: !before };
        } catch (err: any) {
            try { await client.query("ROLLBACK"); } catch { /* already rolled back */ }
            if (notMigrated(err)) throw unavailable();
            throw err;
        } finally {
            client.release();
        }
    },
};
