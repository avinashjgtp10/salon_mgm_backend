import pool from "../../config/database";
import type { BlockedTime, CreateBlockedTimeBody, UpdateBlockedTimeBody, BlockedTimeFilters } from "./blocked_times.types";
import type { ShiftRow } from "./blocked_times.shift";

// The only columns PATCH may write. Keys come from the request body, so anything
// else (salon_id, or SQL smuggled in as a key) must never reach the query.
const UPDATABLE_COLUMNS: (keyof UpdateBlockedTimeBody)[] = ["staff_id", "date", "start_time", "end_time", "reason"];

export const blockedTimesRepository = {

  /** True when the id is a staff member of this salon. */
  async isSalonStaff(staffId: string, salonId: string): Promise<boolean> {
    const { rows } = await pool.query(`SELECT 1 FROM staff WHERE id = $1 AND salon_id = $2`, [staffId, salonId]);
    return rows.length > 0;
  },

  /** The staff member's schedule rows that apply to a date: the one for that exact date first, then the weekly one. */
  async findShiftRows(staffId: string, date: string): Promise<ShiftRow[]> {
    const { rows } = await pool.query<ShiftRow>(
      `SELECT is_available, to_char(start_time, 'HH24:MI') AS start_time, to_char(end_time, 'HH24:MI') AS end_time
         FROM staff_schedules
        WHERE staff_id = $1 AND (date = $2::date OR (date IS NULL AND day_of_week = $3))
        ORDER BY date NULLS LAST`,
      [staffId, date, new Date(`${date}T00:00:00Z`).getUTCDay()]
    );
    return rows;
  },

  async findById(id: string, salonId: string): Promise<BlockedTime | null> {
    const { rows } = await pool.query<BlockedTime>(
      `SELECT * FROM blocked_times WHERE id = $1 AND salon_id = $2`,
      [id, salonId]
    );
    return rows[0] || null;
  },

  async list(filters: BlockedTimeFilters): Promise<BlockedTime[]> {
    const conditions: string[] = [];
    const values: any[] = [];
    let idx = 1;

    if (filters.salon_id) {
      conditions.push(`salon_id = $${idx}`);
      values.push(filters.salon_id); idx++;
    }
    if (filters.staff_id) {
      conditions.push(`staff_id = $${idx}`);
      values.push(filters.staff_id); idx++;
    }
    if (filters.date) {
      conditions.push(`date = $${idx}::date`);
      values.push(filters.date); idx++;
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const { rows } = await pool.query<BlockedTime>(
      `SELECT * FROM blocked_times ${where} ORDER BY date ASC, start_time ASC`,
      values
    );
    return rows;
  },

  /**
   * Returns true if [newStart, newEnd) overlaps any existing block for the same staff on the same date.
   * Used by the appointments service to reject bookings on blocked slots.
   */
  async hasOverlap(params: {
    staffId: string;
    date: string;
    startTime: string;
    endTime: string;
    excludeId?: string;
  }): Promise<BlockedTime | null> {
    const { staffId, date, startTime, endTime, excludeId } = params;
    const query = `
      SELECT * FROM blocked_times
      WHERE staff_id = $1
        AND date = $2::date
        AND start_time < $4::time
        AND end_time   > $3::time
        ${excludeId ? "AND id != $5" : ""}
      LIMIT 1
    `;
    const values: any[] = [staffId, date, startTime, endTime];
    if (excludeId) values.push(excludeId);
    const { rows } = await pool.query<BlockedTime>(query, values);
    return rows[0] || null;
  },

  async create(data: CreateBlockedTimeBody, createdBy: string): Promise<BlockedTime> {
    const { rows } = await pool.query<BlockedTime>(
      `INSERT INTO blocked_times (salon_id, staff_id, date, start_time, end_time, reason, created_by)
       VALUES ($1, $2, $3::date, $4::time, $5::time, $6, $7)
       RETURNING *`,
      [
        data.salon_id,
        data.staff_id,
        data.date,
        data.start_time,
        data.end_time,
        data.reason ?? null,
        createdBy,
      ]
    );
    return rows[0];
  },

  async update(id: string, salonId: string, patch: UpdateBlockedTimeBody): Promise<BlockedTime | null> {
    const TIME_FIELDS = new Set(["start_time", "end_time"]);
    const DATE_FIELDS = new Set(["date"]);

    const keys = UPDATABLE_COLUMNS.filter((k) => patch[k] !== undefined);
    if (keys.length === 0) return this.findById(id, salonId);

    const setParts: string[] = [];
    const values: any[] = [];

    keys.forEach((k) => {
      const i = values.length + 1;
      const val = (patch as any)[k];
      if (TIME_FIELDS.has(k as string)) {
        setParts.push(`${String(k)} = $${i}::time`);
      } else if (DATE_FIELDS.has(k as string)) {
        setParts.push(`${String(k)} = $${i}::date`);
      } else {
        setParts.push(`${String(k)} = $${i}`);
      }
      values.push(val);
    });

    setParts.push(`updated_at = NOW()`);
    values.push(id, salonId);

    const { rows } = await pool.query<BlockedTime>(
      `UPDATE blocked_times SET ${setParts.join(", ")} WHERE id = $${values.length - 1} AND salon_id = $${values.length} RETURNING *`,
      values
    );
    return rows[0] || null;
  },

  async deleteById(id: string, salonId: string): Promise<BlockedTime | null> {
    const { rows } = await pool.query<BlockedTime>(
      `DELETE FROM blocked_times WHERE id = $1 AND salon_id = $2 RETURNING *`,
      [id, salonId]
    );
    return rows[0] || null;
  },
};
