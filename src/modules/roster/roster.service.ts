import pool from "../../config/database";
import type { PoolClient } from "pg";
import logger from "../../config/logger";
import { AppError } from "../../middleware/error.middleware";
import { getSalonTimezone } from "../../config/salonTimezone";
import { salonDate } from "../attendance/staffAttendance.rules";
import { runAutoAbsentSweep } from "../attendance/staffAttendance.autoAbsent";
import { notificationsService } from "../notifications/notifications.service";
import { assertMayDecide, type Caller } from "../staff-requests/staffRequests.service";
import { addDays, coverWarnings, hhmm, isWorking, mondayOf, sameCell, weekDates, type Cell } from "./roster.logic";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}$/;
const UNDEFINED = new Set(["42703", "42P01"]); // Phase 3 SQL not run yet

async function notify(salonId: string, userId: string | null, title: string, body: string, ref?: string) {
    try {
        await notificationsService.create(
            { salon_id: salonId, type: "roster", event_key: "otherUpdates", title, body, reference_id: ref, ...(userId ? { target_staff_user_id: userId } : {}) },
            { persistWhenPushDisabled: true },
        );
    } catch (error) {
        logger.warn("roster notify failed", { error });
    }
}

function mustDate(v: unknown, name: string): string {
    const t = String(v ?? "");
    if (!DATE.test(t)) throw new AppError(400, `${name} must be YYYY-MM-DD`, "VALIDATION_ERROR");
    return t;
}

const dayText = (v: unknown) => String(v instanceof Date ? v.toISOString() : v).slice(0, 10);

/** The schedule each active staff member really has on each date (a dated row beats the weekly one). null = no schedule row at all. */
async function liveCells(salonId: string, start: string, end: string, staffIds?: string[]) {
    const { rows } = await pool.query(
        `SELECT s.id::text AS staff_id, to_char(d.day, 'YYYY-MM-DD') AS date, sh.is_available, sh.start_time::text AS start_time, sh.end_time::text AS end_time
         FROM staff s CROSS JOIN generate_series($2::date, $3::date, interval '1 day') AS d(day)
         LEFT JOIN LATERAL (
           SELECT ss.is_available, ss.start_time, ss.end_time FROM staff_schedules ss
           WHERE ss.staff_id = s.id AND (ss.date = d.day::date OR (ss.date IS NULL AND ss.day_of_week = EXTRACT(DOW FROM d.day)::int))
           ORDER BY ss.date NULLS LAST LIMIT 1) sh ON true
         WHERE s.salon_id = $1 AND s.is_active = true AND ($4::uuid[] IS NULL OR s.id = ANY($4::uuid[]))`,
        [salonId, start, end, staffIds ?? null],
    );
    const map = new Map<string, Cell | null>();
    for (const r of rows) {
        map.set(`${r.staff_id}|${r.date}`, r.is_available === null ? null : { start: hhmm(r.start_time), end: hhmm(r.end_time), off: !r.is_available });
    }
    return map;
}

type DraftRow = { staff_id: string; date: string; is_off: boolean; start_time: string | null; end_time: string | null; template_id: string | null; template_name: string | null };

async function draftCells(salonId: string, start: string, end: string): Promise<DraftRow[]> {
    try {
        const { rows } = await pool.query(
            `SELECT d.staff_id::text AS staff_id, to_char(d.date, 'YYYY-MM-DD') AS date, d.is_off, d.start_time::text AS start_time, d.end_time::text AS end_time,
                    d.template_id::text AS template_id, t.name AS template_name
             FROM roster_drafts d LEFT JOIN shift_templates t ON t.id = d.template_id
             WHERE d.salon_id = $1 AND d.date BETWEEN $2::date AND $3::date`,
            [salonId, start, end],
        );
        return rows;
    } catch (e: any) {
        if (UNDEFINED.has(e?.code)) return [];
        throw e;
    }
}

async function leaveDays(salonId: string, start: string, end: string) {
    const { rows } = await pool.query(
        `SELECT sl.staff_id::text AS staff_id, to_char(d.day, 'YYYY-MM-DD') AS date
         FROM staff_leaves sl JOIN staff st ON st.id = sl.staff_id AND st.salon_id = $1
         CROSS JOIN LATERAL generate_series(GREATEST(sl.start_date::date, $2::date), LEAST(sl.end_date::date, $3::date), interval '1 day') AS d(day)
         WHERE sl.status = 'approved' AND sl.start_date::date <= $3::date AND sl.end_date::date >= $2::date`,
        [salonId, start, end],
    );
    return new Set<string>(rows.map((r) => `${r.staff_id}|${r.date}`));
}

export async function holidaysBetween(salonId: string, start: string, end: string) {
    try {
        const { rows } = await pool.query(
            `SELECT to_char(date, 'YYYY-MM-DD') AS date, name, is_paid FROM salon_holidays WHERE salon_id = $1 AND date BETWEEN $2::date AND $3::date ORDER BY date`,
            [salonId, start, end],
        );
        return rows as Array<{ date: string; name: string; is_paid: boolean }>;
    } catch (e: any) {
        if (UNDEFINED.has(e?.code)) return [];
        throw e;
    }
}

async function paidPeriodCovers(salonId: string, staffId: string, date: string) {
    const { rows } = await pool.query(
        `SELECT 1 FROM payroll_entries WHERE salon_id = $1 AND staff_id = $2 AND period_start::date <= $3::date AND period_end::date >= $3::date
           AND (status = 'paid' OR locked_at IS NOT NULL) LIMIT 1`,
        [salonId, staffId, date],
    );
    return rows.length > 0;
}

async function upsertLive(client: PoolClient, staffId: string, date: string, cell: Cell) {
    const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
    const working = isWorking(cell);
    await client.query(
        `INSERT INTO staff_schedules (staff_id, day_of_week, is_available, start_time, end_time, notes, breaks, date)
         VALUES ($1,$2,$3,$4,$5,NULL,'[]'::jsonb,$6::date)
         ON CONFLICT (staff_id, date) DO UPDATE SET is_available = EXCLUDED.is_available, start_time = EXCLUDED.start_time, end_time = EXCLUDED.end_time,
           breaks = '[]'::jsonb, day_of_week = EXCLUDED.day_of_week, updated_at = NOW()`,
        [staffId, dow, working, working ? cell.start : null, working ? cell.end : null, date],
    );
}

const UPSERT_DRAFT = `INSERT INTO roster_drafts (salon_id, staff_id, date, template_id, start_time, end_time, is_off, updated_by) VALUES ($1,$2,$3::date,$4,$5,$6,$7,$8)
  ON CONFLICT (staff_id, date) DO UPDATE SET template_id = EXCLUDED.template_id, start_time = EXCLUDED.start_time, end_time = EXCLUDED.end_time,
    is_off = EXCLUDED.is_off, updated_by = EXCLUDED.updated_by, updated_at = NOW()`;

export const rosterService = {
    // ── Shift templates (QA P3-03) ─────────────────────────────────────────
    async templates(salonId: string) {
        try {
            const { rows } = await pool.query(
                `SELECT id, name, to_char(start_time, 'HH24:MI') AS start_time, to_char(end_time, 'HH24:MI') AS end_time, break_minutes
                 FROM shift_templates WHERE salon_id = $1 AND is_active = true ORDER BY start_time, name`,
                [salonId],
            );
            return rows;
        } catch (e: any) {
            if (UNDEFINED.has(e?.code)) return [];   // Phase 3 SQL not run yet: the week still loads, with no templates
            throw e;
        }
    },

    async createTemplate(salonId: string, body: any) {
        const name = String(body?.name ?? "").trim();
        const start = String(body?.start_time ?? "");
        const end = String(body?.end_time ?? "");
        const brk = Math.max(0, Math.min(480, Number(body?.break_minutes ?? 0) || 0));
        if (!name) throw new AppError(400, "name is required", "VALIDATION_ERROR");
        if (!TIME.test(start) || !TIME.test(end)) throw new AppError(400, "start_time and end_time must be HH:MM", "VALIDATION_ERROR");
        if (start === end) throw new AppError(400, "A shift must have a length", "VALIDATION_ERROR");
        try {
            const { rows } = await pool.query(
                `INSERT INTO shift_templates (salon_id, name, start_time, end_time, break_minutes) VALUES ($1,$2,$3,$4,$5)
                 RETURNING id, name, to_char(start_time, 'HH24:MI') AS start_time, to_char(end_time, 'HH24:MI') AS end_time, break_minutes`,
                [salonId, name.slice(0, 60), start, end, brk],
            );
            return rows[0];
        } catch (e: any) {
            if (e?.code === "23505") throw new AppError(409, "A template with this name already exists", "DUPLICATE");
            throw e;
        }
    },

    async deleteTemplate(salonId: string, id: string) {
        const { rowCount } = await pool.query(`UPDATE shift_templates SET is_active = false WHERE id = $1 AND salon_id = $2`, [id, salonId]);
        if (!rowCount) throw new AppError(404, "Template not found", "NOT_FOUND");
    },

    // ── The week grid ──────────────────────────────────────────────────────
    async getWeek(salonId: string, weekStartIn: string) {
        const weekStart = mondayOf(mustDate(weekStartIn, "week_start"));
        const days = weekDates(weekStart);
        const [live, drafts, leaves, holidays, settings, staffRes] = await Promise.all([
            liveCells(salonId, days[0], days[6]),
            draftCells(salonId, days[0], days[6]),
            leaveDays(salonId, days[0], days[6]),
            holidaysBetween(salonId, days[0], days[6]),
            this.settings(salonId),
            pool.query(
                `SELECT id::text AS id, TRIM(CONCAT(first_name, ' ', COALESCE(last_name, ''))) AS name, COALESCE(designation, '') AS role
                 FROM staff WHERE salon_id = $1 AND is_active = true ORDER BY first_name, last_name`,
                [salonId],
            ),
        ]);
        const draftMap = new Map(drafts.map((d) => [`${d.staff_id}|${d.date}`, d]));
        const working: Record<string, number> = Object.fromEntries(days.map((d) => [d, 0]));
        const staff = staffRes.rows.map((s: any) => ({
            ...s,
            cells: days.map((date) => {
                const key = `${s.id}|${date}`;
                const d = draftMap.get(key);
                const l = live.get(key) ?? null;
                const eff: Cell | null = d ? { start: hhmm(d.start_time), end: hhmm(d.end_time), off: d.is_off } : l;
                const onLeave = leaves.has(key);
                if (!onLeave && isWorking(eff)) working[date] += 1;
                return {
                    date, start: eff?.start ?? null, end: eff?.end ?? null, has_shift: isWorking(eff), off: !isWorking(eff),
                    template_name: d?.template_name ?? null, draft: !!d, leave: onLeave,
                };
            }),
        }));
        return {
            week_start: weekStart, days, staff, has_draft: drafts.length > 0, draft_count: drafts.length, holidays,
            min_cover: settings.min_cover, warnings: coverWarnings(working, settings.min_cover),
        };
    },

    /** Put a template, a week off, or "clear" on many staff and many dates in one action (QA P3-04). Writes drafts only. */
    async assign(caller: Caller, body: any) {
        const staffIds: string[] = Array.isArray(body?.staff_ids) ? body.staff_ids.map(String) : [];
        const dates: string[] = (Array.isArray(body?.dates) ? body.dates : []).map((d: unknown) => mustDate(d, "dates"));
        if (!staffIds.length || !dates.length) throw new AppError(400, "staff_ids and dates are required", "VALIDATION_ERROR");
        if (staffIds.length * dates.length > 500) throw new AppError(400, "Too many cells in one action", "VALIDATION_ERROR");
        const mode: "template" | "off" | "clear" = body?.clear ? "clear" : body?.off ? "off" : "template";
        let tpl: any = null;
        if (mode === "template") {
            const { rows } = await pool.query(
                `SELECT id, to_char(start_time, 'HH24:MI') AS start_time, to_char(end_time, 'HH24:MI') AS end_time FROM shift_templates WHERE id = $1 AND salon_id = $2 AND is_active = true`,
                [String(body?.template_id ?? ""), caller.salonId],
            ).catch(() => ({ rows: [] as any[] }));
            tpl = rows[0];
            if (!tpl) throw new AppError(400, "Pick a shift template", "VALIDATION_ERROR");
        }
        const { rows: valid } = await pool.query(`SELECT id::text AS id FROM staff WHERE salon_id = $1 AND is_active = true AND id = ANY($2::uuid[])`, [caller.salonId, staffIds]);
        const ok = new Set<string>(valid.map((r) => r.id));
        const sorted = [...dates].sort();
        const leaves = await leaveDays(caller.salonId, sorted[0], sorted[sorted.length - 1]);
        const today = salonDate(new Date(), await getSalonTimezone(caller.salonId));
        let written = 0;
        const skipped: Array<{ staff_id: string; date: string; reason: string }> = [];
        for (const staffId of staffIds) {
            if (!ok.has(staffId)) { skipped.push({ staff_id: staffId, date: "", reason: "unknown staff" }); continue; }
            for (const date of dates) {
                if (mode !== "clear" && leaves.has(`${staffId}|${date}`)) { skipped.push({ staff_id: staffId, date, reason: "on approved leave" }); continue; }
                if (date < today && (await paidPeriodCovers(caller.salonId, staffId, date))) { skipped.push({ staff_id: staffId, date, reason: "paid payroll period" }); continue; }
                if (mode === "clear") {
                    await pool.query(`DELETE FROM roster_drafts WHERE staff_id = $1 AND date = $2::date`, [staffId, date]);
                } else {
                    await pool.query(UPSERT_DRAFT, [
                        caller.salonId, staffId, date, mode === "template" ? tpl.id : null,
                        mode === "template" ? tpl.start_time : null, mode === "template" ? tpl.end_time : null, mode === "off", caller.userId,
                    ]);
                }
                written++;
            }
        }
        return { written, skipped };
    },

    /** Copy the previous week (as planned, drafts included) onto the target week. Approved leaves stay as Leave (QA P3-05). */
    async copyWeek(caller: Caller, body: any) {
        const target = mondayOf(mustDate(body?.target_week_start, "target_week_start"));
        const source = body?.source_week_start ? mondayOf(mustDate(body.source_week_start, "source_week_start")) : addDays(target, -7);
        const srcDays = weekDates(source);
        const dstDays = weekDates(target);
        const [live, drafts, leaves] = await Promise.all([
            liveCells(caller.salonId, source, srcDays[6]),
            draftCells(caller.salonId, source, srcDays[6]),
            leaveDays(caller.salonId, target, dstDays[6]),
        ]);
        const dmap = new Map(drafts.map((d) => [`${d.staff_id}|${d.date}`, d]));
        const { rows: staff } = await pool.query(`SELECT id::text AS id FROM staff WHERE salon_id = $1 AND is_active = true`, [caller.salonId]);
        const today = salonDate(new Date(), await getSalonTimezone(caller.salonId));
        let copied = 0;
        let keptAsLeave = 0;
        for (const s of staff) {
            for (let i = 0; i < 7; i++) {
                const from = `${s.id}|${srcDays[i]}`;
                const toDate = dstDays[i];
                if (leaves.has(`${s.id}|${toDate}`)) { keptAsLeave++; continue; }
                if (toDate < today && (await paidPeriodCovers(caller.salonId, s.id, toDate))) continue;
                const d = dmap.get(from);
                const cell: Cell | null = d ? { start: hhmm(d.start_time), end: hhmm(d.end_time), off: d.is_off } : (live.get(from) ?? null);
                if (!cell) continue;
                const working = isWorking(cell);
                await pool.query(UPSERT_DRAFT, [
                    caller.salonId, s.id, toDate, working ? d?.template_id ?? null : null,
                    working ? cell.start : null, working ? cell.end : null, !working, caller.userId,
                ]);
                copied++;
            }
        }
        return { copied, kept_as_leave: keptAsLeave };
    },

    async discard(salonId: string, weekStartIn?: string) {
        if (weekStartIn) {
            const ws = mondayOf(mustDate(weekStartIn, "week_start"));
            await pool.query(`DELETE FROM roster_drafts WHERE salon_id = $1 AND date BETWEEN $2::date AND $3::date`, [salonId, ws, addDays(ws, 6)]);
        } else {
            await pool.query(`DELETE FROM roster_drafts WHERE salon_id = $1`, [salonId]);
        }
    },

    /** Publish: drafts become the live schedule and each changed staff member gets exactly one notice (QA P3-06, P3-07). */
    async publish(caller: Caller, weekStartIn?: string) {
        const params: unknown[] = [caller.salonId];
        let range = "";
        if (weekStartIn) {
            const ws = mondayOf(mustDate(weekStartIn, "week_start"));
            params.push(ws, addDays(ws, 6));
            range = " AND d.date BETWEEN $2::date AND $3::date";
        }
        const { rows: drafts } = await pool.query(
            `SELECT d.id, d.staff_id::text AS staff_id, to_char(d.date, 'YYYY-MM-DD') AS date, d.is_off, d.start_time::text AS start_time, d.end_time::text AS end_time, s.user_id::text AS user_id
             FROM roster_drafts d JOIN staff s ON s.id = d.staff_id WHERE d.salon_id = $1${range} ORDER BY d.date`,
            params,
        );
        if (!drafts.length) return { published: 0, changed: 0, notified: 0 };
        const dates = drafts.map((d) => d.date).sort();
        const live = await liveCells(caller.salonId, dates[0], dates[dates.length - 1]);
        const changedByStaff = new Map<string, { user_id: string | null; dates: string[] }>();
        const changed: Array<{ staff_id: string; date: string }> = [];
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            for (const d of drafts) {
                const cell: Cell = { start: hhmm(d.start_time), end: hhmm(d.end_time), off: d.is_off };
                const before = live.get(`${d.staff_id}|${d.date}`) ?? null;
                if (sameCell(before, cell)) continue;
                await upsertLive(client, d.staff_id, d.date, cell);
                const e: { user_id: string | null; dates: string[] } = changedByStaff.get(d.staff_id) ?? { user_id: d.user_id, dates: [] };
                e.dates.push(d.date);
                changedByStaff.set(d.staff_id, e);
                changed.push({ staff_id: d.staff_id, date: d.date });
            }
            await client.query(`DELETE FROM roster_drafts WHERE id = ANY($1::uuid[])`, [drafts.map((d) => d.id)]);
            await client.query("COMMIT");
        } catch (e) {
            await client.query("ROLLBACK");
            throw e;
        } finally {
            client.release();
        }

        // A changed past day is recalculated (QA P3-10): an auto-made Absent row on a day that is no longer a working day is removed, and a
        // day that became a working day with no punch turns Absent when the sweep runs.
        const today = salonDate(new Date(), await getSalonTimezone(caller.salonId));
        const past = changed.filter((c) => c.date <= today);
        for (const c of past) {
            const cell = (await liveCells(caller.salonId, c.date, c.date, [c.staff_id])).get(`${c.staff_id}|${c.date}`) ?? null;
            if (!isWorking(cell)) {
                await pool.query(
                    `DELETE FROM attendance WHERE salon_id = $1 AND staff_id = $2 AND date = $3::date AND check_in IS NULL AND note LIKE 'Auto-marked absent%'`,
                    [caller.salonId, c.staff_id, c.date],
                );
            }
        }
        if (past.length) void runAutoAbsentSweep().catch((error) => logger.warn("sweep after publish failed", { error }));

        for (const [, v] of changedByStaff) {
            await notify(caller.salonId, v.user_id, "Your roster changed", `${v.dates.length} day${v.dates.length === 1 ? "" : "s"} in your schedule ${v.dates.length === 1 ? "was" : "were"} updated.`);
        }
        return { published: drafts.length, changed: changed.length, notified: changedByStaff.size };
    },

    // ── Settings, wizard, holidays ─────────────────────────────────────────
    async settings(salonId: string): Promise<{ min_cover: Record<string, number>; wizard_step: number; wizard_done: number; wizard_status: string }> {
        const fallback = { min_cover: {}, wizard_step: 1, wizard_done: 0, wizard_status: "not_started" };
        try {
            const { rows } = await pool.query(`SELECT min_cover, wizard_step, wizard_done, wizard_status FROM roster_settings WHERE salon_id = $1`, [salonId]);
            return rows[0] ?? fallback;
        } catch (e: any) {
            if (UNDEFINED.has(e?.code)) return fallback;
            throw e;
        }
    },

    async saveSettings(salonId: string, body: any) {
        const cur = await this.settings(salonId);
        let minCover = cur.min_cover;
        if (body?.min_cover && typeof body.min_cover === "object") {
            minCover = {};
            for (const [k, v] of Object.entries(body.min_cover)) {
                if (/^[0-6]$/.test(k) && Number(v) >= 0 && Number(v) <= 50) minCover[k] = Math.floor(Number(v));
            }
        }
        const step = body?.wizard_step !== undefined ? Math.max(1, Math.min(5, Math.floor(Number(body.wizard_step)) || 1)) : cur.wizard_step;
        const done = body?.wizard_done !== undefined ? Math.max(0, Math.min(5, Math.floor(Number(body.wizard_done)) || 0)) : cur.wizard_done;
        const status = ["not_started", "in_progress", "skipped", "completed"].includes(body?.wizard_status) ? body.wizard_status : cur.wizard_status;
        await pool.query(
            `INSERT INTO roster_settings (salon_id, min_cover, wizard_step, wizard_done, wizard_status) VALUES ($1,$2::jsonb,$3,$4,$5)
             ON CONFLICT (salon_id) DO UPDATE SET min_cover = EXCLUDED.min_cover, wizard_step = EXCLUDED.wizard_step, wizard_done = EXCLUDED.wizard_done,
               wizard_status = EXCLUDED.wizard_status, updated_at = NOW()`,
            [salonId, JSON.stringify(minCover), step, done, status],
        );
        return this.settings(salonId);
    },

    /** Setup wizard state: progress for the dashboard card ("2 of 5 done") plus what the salon already has, so nothing is retyped (QA P3-01, P3-02). */
    async wizard(salonId: string) {
        const st = await this.settings(salonId);
        let hours: any[] = [];
        try {
            hours = (await pool.query(
                `SELECT wh.day_of_week, wh.is_open, to_char(wh.open_time, 'HH24:MI') AS open_time, to_char(wh.close_time, 'HH24:MI') AS close_time
                 FROM marketplace_profiles mp JOIN marketplace_working_hours wh ON wh.profile_id = mp.id
                 WHERE mp.salon_id = $1 AND wh.slot_index = 0 ORDER BY wh.day_of_week`,
                [salonId],
            )).rows;
        } catch (e: any) {
            if (!UNDEFINED.has(e?.code)) throw e;
        }
        const { rows: weekly } = await pool.query(
            `SELECT ss.staff_id::text AS staff_id, TRIM(CONCAT(s.first_name, ' ', COALESCE(s.last_name, ''))) AS staff_name, ss.day_of_week, ss.is_available,
                    to_char(ss.start_time, 'HH24:MI') AS start_time, to_char(ss.end_time, 'HH24:MI') AS end_time
             FROM staff_schedules ss JOIN staff s ON s.id = ss.staff_id
             WHERE s.salon_id = $1 AND s.is_active = true AND ss.date IS NULL ORDER BY s.first_name, ss.day_of_week`,
            [salonId],
        );
        const templates = await this.templates(salonId).catch(() => []);
        const finished = st.wizard_status === "completed";
        return {
            status: st.wizard_status, step: st.wizard_step, done: st.wizard_done, total: 5,
            card: finished ? null : `${st.wizard_done} of 5 done`,
            resume_at: finished ? null : st.wizard_step,
            steps: ["Working hours", "Shift templates", "Weekly pattern", "Minimum cover", "Holidays and publish"],
            prefill: { working_hours: hours, weekly_schedules: weekly, templates, min_cover: st.min_cover },
        };
    },

    async holidays(salonId: string, year?: number) {
        const y = year ?? new Date().getUTCFullYear();
        return holidaysBetween(salonId, `${y}-01-01`, `${y}-12-31`);
    },

    async addHoliday(salonId: string, body: any) {
        const date = mustDate(body?.date, "date");
        const name = String(body?.name ?? "").trim();
        if (!name) throw new AppError(400, "name is required", "VALIDATION_ERROR");
        const { rows } = await pool.query(
            `INSERT INTO salon_holidays (salon_id, date, name, is_paid) VALUES ($1,$2::date,$3,$4)
             ON CONFLICT (salon_id, date) DO UPDATE SET name = EXCLUDED.name, is_paid = EXCLUDED.is_paid
             RETURNING id, to_char(date, 'YYYY-MM-DD') AS date, name, is_paid`,
            [salonId, date, name.slice(0, 80), body?.is_paid !== false],
        );
        // A holiday is not an absence: an auto-made Absent row for that day is removed.
        await pool.query(`DELETE FROM attendance WHERE salon_id = $1 AND date = $2::date AND check_in IS NULL AND note LIKE 'Auto-marked absent%'`, [salonId, date]);
        return rows[0];
    },

    async deleteHoliday(salonId: string, id: string) {
        const { rowCount } = await pool.query(`DELETE FROM salon_holidays WHERE id = $1 AND salon_id = $2`, [id, salonId]);
        if (!rowCount) throw new AppError(404, "Holiday not found", "NOT_FOUND");
    },

    // ── Shift swap (QA P3-15) ──────────────────────────────────────────────
    async offerSwap(salonId: string, staffId: string, body: any) {
        const date = mustDate(body?.date, "date");
        const mine = (await liveCells(salonId, date, date, [staffId])).get(`${staffId}|${date}`) ?? null;
        if (!isWorking(mine)) throw new AppError(400, "You have no shift on that day to offer", "VALIDATION_ERROR");
        const swapDate = body?.swap_date ? mustDate(body.swap_date, "swap_date") : null;
        const { rows } = await pool.query(
            `INSERT INTO shift_swaps (salon_id, offered_by, date, swap_date, note) VALUES ($1,$2,$3::date,$4,$5) RETURNING *`,
            [salonId, staffId, date, swapDate, body?.note ? String(body.note).slice(0, 255) : null],
        );
        return rows[0];
    },

    async openSwaps(salonId: string, staffId: string) {
        const { rows } = await pool.query(
            `SELECT w.id, to_char(w.date, 'YYYY-MM-DD') AS date, to_char(w.swap_date, 'YYYY-MM-DD') AS swap_date, w.note, w.status,
                    TRIM(CONCAT(s.first_name, ' ', COALESCE(s.last_name, ''))) AS offered_by_name
             FROM shift_swaps w JOIN staff s ON s.id = w.offered_by
             WHERE w.salon_id = $1 AND w.status = 'offered' AND w.offered_by <> $2 AND w.date >= CURRENT_DATE ORDER BY w.date`,
            [salonId, staffId],
        );
        return rows;
    },

    async acceptSwap(salonId: string, staffId: string, id: string) {
        const { rows } = await pool.query(`SELECT * FROM shift_swaps WHERE id = $1 AND salon_id = $2`, [id, salonId]);
        const w = rows[0];
        if (!w) throw new AppError(404, "Swap not found", "NOT_FOUND");
        if (w.status !== "offered") throw new AppError(409, "This swap is no longer open", "INVALID_STATE");
        if (String(w.offered_by) === staffId) throw new AppError(400, "You cannot accept your own offer", "VALIDATION_ERROR");
        const date = dayText(w.date);
        const taker = (await liveCells(salonId, date, date, [staffId])).get(`${staffId}|${date}`) ?? null;
        if (isWorking(taker)) throw new AppError(409, "You already work on that day", "VALIDATION_ERROR");
        await pool.query(`UPDATE shift_swaps SET status = 'accepted', accepted_by = $2 WHERE id = $1`, [id, staffId]);
        await notify(salonId, null, "Shift swap waiting", "A shift swap is waiting for your approval.", id);
        return { id, status: "accepted" };
    },

    async pendingSwaps(salonId: string) {
        const { rows } = await pool.query(
            `SELECT w.id, to_char(w.date, 'YYYY-MM-DD') AS date, to_char(w.swap_date, 'YYYY-MM-DD') AS swap_date, w.offered_by::text AS offered_by, w.accepted_by::text AS accepted_by,
                    TRIM(CONCAT(a.first_name, ' ', COALESCE(a.last_name, ''))) AS offered_by_name, TRIM(CONCAT(b.first_name, ' ', COALESCE(b.last_name, ''))) AS accepted_by_name
             FROM shift_swaps w JOIN staff a ON a.id = w.offered_by JOIN staff b ON b.id = w.accepted_by
             WHERE w.salon_id = $1 AND w.status = 'accepted' ORDER BY w.date`,
            [salonId],
        );
        return rows;
    },

    async decideSwap(caller: Caller, id: string, decision: "approve" | "reject") {
        const { rows } = await pool.query(
            `SELECT w.*, a.user_id::text AS a_user, b.user_id::text AS b_user FROM shift_swaps w
             JOIN staff a ON a.id = w.offered_by LEFT JOIN staff b ON b.id = w.accepted_by WHERE w.id = $1 AND w.salon_id = $2`,
            [id, caller.salonId],
        );
        const w = rows[0];
        if (!w) throw new AppError(404, "Swap not found", "NOT_FOUND");
        if (w.status !== "accepted") throw new AppError(409, "This swap is not waiting for approval", "INVALID_STATE");
        await assertMayDecide(caller, String(w.offered_by));
        if (decision === "reject") {
            await pool.query(`UPDATE shift_swaps SET status = 'rejected', decided_by = $2, decided_at = NOW() WHERE id = $1`, [id, caller.userId]);
            await notify(caller.salonId, w.a_user, "Shift swap declined", "Your shift swap was not approved.", id);
            await notify(caller.salonId, w.b_user, "Shift swap declined", "The shift swap was not approved.", id);
            return { id, status: "rejected" };
        }
        const date = dayText(w.date);
        const swapDate = w.swap_date ? dayText(w.swap_date) : null;
        const cells = await liveCells(caller.salonId, date, swapDate ?? date, [String(w.offered_by), String(w.accepted_by)]);
        const offeredCell = cells.get(`${w.offered_by}|${date}`) ?? null;
        const off: Cell = { start: null, end: null, off: true };
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            await upsertLive(client, String(w.accepted_by), date, offeredCell ?? off);
            await upsertLive(client, String(w.offered_by), date, off);
            if (swapDate) {
                const back = cells.get(`${w.accepted_by}|${swapDate}`) ?? null;
                await upsertLive(client, String(w.offered_by), swapDate, back ?? off);
                await upsertLive(client, String(w.accepted_by), swapDate, off);
            }
            await client.query(`UPDATE shift_swaps SET status = 'approved', decided_by = $2, decided_at = NOW() WHERE id = $1`, [id, caller.userId]);
            await client.query("COMMIT");
        } catch (e) {
            await client.query("ROLLBACK");
            throw e;
        } finally {
            client.release();
        }
        await notify(caller.salonId, w.a_user, "Shift swap approved", `Your shift on ${date} was swapped.`, id);
        await notify(caller.salonId, w.b_user, "Shift swap approved", `You now work on ${date}.`, id);
        return { id, status: "approved" };
    },
};
