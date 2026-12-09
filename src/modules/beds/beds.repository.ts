import type { Pool, PoolClient } from "pg";
import pool from "../../config/database";
import type { Bed, BedListFilters, BedManualStatus, Room, Equipment, ScheduleItem, BoardBooking } from "./beds.types";

type Db = Pool | PoolClient;

// Occupied is derived: a manual status other than "available" wins, otherwise any in-progress booking.
const BED_SELECT = `
  b.id, b.salon_id, b.branch_id, br.name AS branch_name, b.room_id, r.name AS room_name,
  b.name, b.bed_type, b.is_active, b.notes, b.created_at, b.updated_at,
  CASE WHEN b.status <> 'available' THEN b.status
       WHEN EXISTS (SELECT 1 FROM bed_bookings bk WHERE bk.bed_id = b.id AND bk.in_progress) THEN 'occupied'
       ELSE 'available' END AS status,
  -- staff this bed or chair permanently belongs to
  COALESCE((SELECT json_agg(json_build_object('id', st.id, 'name', TRIM(CONCAT(st.first_name, ' ', COALESCE(st.last_name, ''))))) FROM staff st
             WHERE st.id = ANY(b.assigned_staff_ids)), '[]'::json) AS assigned_staff
  FROM beds b
  LEFT JOIN branches br ON br.id = b.branch_id
  LEFT JOIN rooms r ON r.id = b.room_id`;

// Statuses that no longer hold a bed. Matches the appointment exclusions used elsewhere.
const FREE_APPT_STATUSES = `('cancelled','no-show','deleted')`;
// A bed is held for the booking's own time, until the bill is paid. A bill paid in advance still holds the bed until
// the booking starts, otherwise a prepaid slot could be booked twice. (`a` = appointment, `k` = bed booking alias.)
const stillHeld = (k: string) => `NOT (a.status = 'paid' AND ${k}.starts_at <= NOW())`;

export const bedsRepository = {
  async branchBelongsToSalon(branchId: string, salonId: string, db: Db = pool) {
    const { rows } = await db.query(`SELECT 1 FROM branches WHERE id = $1 AND salon_id = $2`, [branchId, salonId]);
    return rows.length > 0;
  },
  async roomBelongsToSalon(roomId: string, salonId: string, db: Db = pool) {
    const { rows } = await db.query(`SELECT branch_id FROM rooms WHERE id = $1 AND salon_id = $2`, [roomId, salonId]);
    return rows[0] ? { branch_id: rows[0].branch_id as string | null } : null;
  },

  // ── beds ──────────────────────────────────────────────────────────────────
  async list(salonId: string, f: BedListFilters): Promise<Bed[]> {
    const params: unknown[] = [salonId];
    const where = [`b.salon_id = $1`];
    if (f.search) { params.push(`%${f.search}%`); where.push(`(b.name ILIKE $${params.length} OR r.name ILIKE $${params.length})`); }
    if (f.bed_type?.length) { params.push(f.bed_type); where.push(`b.bed_type = ANY($${params.length}::text[])`); }
    if (f.branch_id?.length) { params.push(f.branch_id); where.push(`b.branch_id = ANY($${params.length}::uuid[])`); }
    if (f.room_id?.length) { params.push(f.room_id); where.push(`b.room_id = ANY($${params.length}::uuid[])`); }
    if (typeof f.is_active === "boolean") { params.push(f.is_active); where.push(`b.is_active = $${params.length}`); }
    const sql = `SELECT ${BED_SELECT} WHERE ${where.join(" AND ")} ORDER BY br.name NULLS FIRST, r.name NULLS FIRST, b.name`;
    const { rows } = await pool.query(sql, params);
    // Status is derived, so filter after the CASE rather than in SQL.
    return f.status?.length ? rows.filter((r) => f.status!.includes(r.status)) : rows;
  },

  async get(salonId: string, id: string, db: Db = pool): Promise<Bed | null> {
    const { rows } = await db.query(`SELECT ${BED_SELECT} WHERE b.salon_id = $1 AND b.id = $2`, [salonId, id]);
    return rows[0] ?? null;
  },

  async insert(v: { salonId: string; branchId: string | null; roomId: string | null; name: string; bedType: string; isActive: boolean; notes: string | null; userId: string }) {
    const { rows } = await pool.query(
      `INSERT INTO beds (salon_id, branch_id, room_id, name, bed_type, is_active, notes, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [v.salonId, v.branchId, v.roomId, v.name, v.bedType, v.isActive, v.notes, v.userId],
    );
    return rows[0].id as string;
  },

  async update(salonId: string, id: string, patch: Record<string, unknown>) {
    const allowed = ["branch_id", "room_id", "name", "bed_type", "is_active", "notes"];
    const sets: string[] = [];
    const params: unknown[] = [salonId, id];
    for (const k of allowed) {
      if (k in patch) { params.push(patch[k]); sets.push(`${k} = $${params.length}`); }
    }
    if (!sets.length) return;
    await pool.query(`UPDATE beds SET ${sets.join(", ")}, updated_at = NOW() WHERE salon_id = $1 AND id = $2`, params);
  },

  async remove(salonId: string, id: string) {
    await pool.query(`DELETE FROM beds WHERE salon_id = $1 AND id = $2`, [salonId, id]);
  },

  async hasFutureBookings(salonId: string, id: string): Promise<boolean> {
    const { rows } = await pool.query(
      `SELECT 1 FROM bed_bookings bb JOIN appointments a ON a.id = bb.appointment_id
        WHERE bb.salon_id = $1 AND bb.bed_id = $2 AND bb.ends_at > NOW()
          AND a.status NOT IN ${FREE_APPT_STATUSES} LIMIT 1`,
      [salonId, id],
    );
    return rows.length > 0;
  },

  async setStatus(salonId: string, id: string, to: BedManualStatus, note: string | null, userId: string) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query(`SELECT status FROM beds WHERE salon_id = $1 AND id = $2 FOR UPDATE`, [salonId, id]);
      if (!rows[0]) { await client.query("ROLLBACK"); return false; }
      if (rows[0].status !== to) {
        await client.query(`UPDATE beds SET status = $3, updated_at = NOW() WHERE salon_id = $1 AND id = $2`, [salonId, id, to]);
        await client.query(
          `INSERT INTO bed_status_log (salon_id, bed_id, from_status, to_status, note, changed_by) VALUES ($1,$2,$3,$4,$5,$6)`,
          [salonId, id, rows[0].status, to, note, userId],
        );
      }
      await client.query("COMMIT");
      return true;
    } catch (e) { await client.query("ROLLBACK"); throw e; }
    finally { client.release(); }
  },

  // ── availability / conflicts (also used by the appointments module) ──────
  // Active, non-maintenance beds with no overlapping live booking in [start, end).
  async availability(salonId: string, start: Date, end: Date, branchId?: string, excludeAppointmentId?: string): Promise<Bed[]> {
    const params: unknown[] = [salonId, start.toISOString(), end.toISOString()];
    let extra = "";
    if (branchId) { params.push(branchId); extra += ` AND b.branch_id = $${params.length}`; }
    let excl = "";
    if (excludeAppointmentId) { params.push(excludeAppointmentId); excl = ` AND bb.appointment_id <> $${params.length}`; }
    const sql = `SELECT ${BED_SELECT}
      WHERE b.salon_id = $1 AND b.is_active AND b.status <> 'maintenance'${extra}
        AND NOT EXISTS (SELECT 1 FROM rooms rr WHERE rr.id = b.room_id AND rr.unavailable)
        AND NOT EXISTS (
          SELECT 1 FROM bed_bookings bb JOIN appointments a ON a.id = bb.appointment_id
           WHERE bb.bed_id = b.id AND bb.starts_at < $3::timestamptz AND bb.ends_at > $2::timestamptz
             AND a.status NOT IN ${FREE_APPT_STATUSES} AND ${stillHeld("bb")}${excl})
      ORDER BY b.name`;
    const { rows } = await pool.query(sql, params);
    return rows;
  },

  async findConflict(salonId: string, bedId: string, start: Date, end: Date, excludeAppointmentId?: string, db: Db = pool) {
    const params: unknown[] = [salonId, bedId, start.toISOString(), end.toISOString()];
    let excl = "";
    if (excludeAppointmentId) { params.push(excludeAppointmentId); excl = ` AND bb.appointment_id <> $${params.length}`; }
    const { rows } = await db.query(
      `SELECT bb.appointment_id, bb.starts_at, bb.ends_at
         FROM bed_bookings bb JOIN appointments a ON a.id = bb.appointment_id
        WHERE bb.salon_id = $1 AND bb.bed_id = $2 AND bb.starts_at < $4::timestamptz AND bb.ends_at > $3::timestamptz
          AND a.status NOT IN ${FREE_APPT_STATUSES} AND ${stillHeld("bb")}${excl} LIMIT 1`,
      params,
    );
    return rows[0] ?? null;
  },

  // ── rooms ─────────────────────────────────────────────────────────────────
  async listRooms(salonId: string, branchIds?: string[]): Promise<Room[]> {
    const params: unknown[] = [salonId];
    let where = `r.salon_id = $1`;
    if (branchIds?.length) { params.push(branchIds); where += ` AND r.branch_id = ANY($2::uuid[])`; }
    const { rows } = await pool.query(
      `SELECT r.*, br.name AS branch_name, (SELECT COUNT(*)::int FROM beds b WHERE b.room_id = r.id) AS bed_count,
              (SELECT COUNT(*)::int FROM room_equipment e WHERE e.room_id = r.id) AS equipment_count
         FROM rooms r LEFT JOIN branches br ON br.id = r.branch_id WHERE ${where} ORDER BY r.name`,
      params,
    );
    return rows;
  },
  async insertRoom(salonId: string, branchId: string | null, name: string, d: { floor: string | null; room_type: string | null; capacity: number | null; description: string | null }) {
    const { rows } = await pool.query(
      `INSERT INTO rooms (salon_id, branch_id, name, floor, room_type, capacity, description) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [salonId, branchId, name, d.floor, d.room_type, d.capacity, d.description]);
    return rows[0] as Room;
  },
  async updateRoom(salonId: string, id: string, patch: Record<string, unknown>) {
    const allowed = ["name", "floor", "room_type", "capacity", "description", "unavailable", "unavailable_reason", "is_active"];
    const sets: string[] = []; const params: unknown[] = [salonId, id];
    for (const k of allowed) if (k in patch) { params.push(patch[k]); sets.push(`${k} = $${params.length}`); }
    if (!sets.length) return null;
    const { rows } = await pool.query(`UPDATE rooms SET ${sets.join(", ")}, updated_at = NOW() WHERE salon_id = $1 AND id = $2 RETURNING *`, params);
    return (rows[0] as Room) ?? null;
  },
  async roomUnavailable(roomId: string | null, db: Db = pool): Promise<boolean> {
    if (!roomId) return false;
    const { rows } = await db.query(`SELECT unavailable FROM rooms WHERE id = $1`, [roomId]);
    return !!rows[0]?.unavailable;
  },
  async removeRoom(salonId: string, id: string) {
    await pool.query(`DELETE FROM rooms WHERE salon_id = $1 AND id = $2`, [salonId, id]);
  },

  // One row per active bed with what is on it that day (salon time zone). Occupied only counts for today: a started,
  // not-yet-completed service. Reserved = a live booking still to come that day (or any booking on another day).
  async board(salonId: string, date: string, tz: string, branchIds?: string[]) {
    const params: unknown[] = [salonId, date, tz];
    let br = "";
    if (branchIds?.length) { params.push(branchIds); br = ` AND b.branch_id = ANY($${params.length}::uuid[])`; }
    const { rows } = await pool.query(
      `WITH win AS (
         SELECT ($2::date)::timestamp AT TIME ZONE $3 AS s, ($2::date + 1)::timestamp AT TIME ZONE $3 AS e,
                ($2::date = (NOW() AT TIME ZONE $3)::date) AS today
       )
       SELECT b.id, b.name, b.bed_type, b.room_id, b.status AS manual,
              COALESCE((SELECT json_agg(json_build_object('id', st.id, 'name', TRIM(CONCAT(st.first_name, ' ', COALESCE(st.last_name, ''))))
                                  ORDER BY st.first_name, st.last_name)
                          FROM staff st WHERE st.id = ANY(b.assigned_staff_ids)), '[]'::json) AS assigned_staff,
              b.assigned_client_id, TRIM(CONCAT(cl.first_name, ' ', COALESCE(cl.last_name, ''))) AS assigned_client_name,
              (win.today AND EXISTS (SELECT 1 FROM bed_bookings k JOIN appointments a ON a.id = k.appointment_id
                WHERE k.bed_id = b.id AND k.in_progress AND k.ends_at > NOW() AND a.status NOT IN ${FREE_APPT_STATUSES} AND ${stillHeld("k")})) AS in_use,
              (SELECT COUNT(*)::int FROM bed_bookings k JOIN appointments a ON a.id = k.appointment_id
                WHERE k.bed_id = b.id AND k.starts_at < win.e AND k.ends_at > win.s AND k.completed_at IS NULL
                  AND a.status NOT IN ${FREE_APPT_STATUSES}) AS bookings,
              (SELECT MIN(k.starts_at) FROM bed_bookings k JOIN appointments a ON a.id = k.appointment_id
                WHERE k.bed_id = b.id AND k.starts_at < win.e AND k.ends_at > CASE WHEN win.today THEN NOW() ELSE win.s END
                  AND k.completed_at IS NULL AND NOT k.in_progress AND a.status NOT IN ${FREE_APPT_STATUSES} AND ${stillHeld("k")}) AS next_booking,
              -- the day's bookings on this bed, for the hover card
              COALESCE((SELECT json_agg(json_build_object(
                          'id', k.id, 'appointment_id', a.id, 'starts_at', k.starts_at, 'ends_at', k.ends_at, 'in_progress', k.in_progress,
                          'client_name', NULLIF(TRIM(CONCAT(c.first_name, ' ', COALESCE(c.last_name, ''))), ''),
                          'client_phone', c.phone_number,
                          'service_name', svc.value->>'name', 'price', svc.value->>'price',
                          'staff_names', (SELECT string_agg(TRIM(CONCAT(st.first_name, ' ', COALESCE(st.last_name, ''))), ', ')
                                            FROM staff st
                                           WHERE st.salon_id = a.salon_id
                                             AND (st.id::text = COALESCE(svc.value->>'staff_id', a.staff_id::text)
                                              OR COALESCE(svc.value->'co_staff_ids', '[]'::jsonb) ? st.id::text))
                        ) ORDER BY k.starts_at)
                          FROM bed_bookings k
                          JOIN appointments a ON a.id = k.appointment_id
                          LEFT JOIN clients c ON c.id = a.client_id
                          LEFT JOIN LATERAL (
                            SELECT x AS value FROM jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) x WHERE x->>'id' = k.service_row_id LIMIT 1
                          ) svc ON TRUE
                         WHERE k.bed_id = b.id AND k.starts_at < win.e AND k.ends_at > CASE WHEN win.today THEN NOW() ELSE win.s END
                           AND k.completed_at IS NULL AND a.status NOT IN ${FREE_APPT_STATUSES} AND ${stillHeld("k")}), '[]'::json) AS day_bookings
         FROM beds b CROSS JOIN win
         LEFT JOIN clients cl ON cl.id = b.assigned_client_id
        WHERE b.salon_id = $1 AND b.is_active${br}
        ORDER BY b.name`,
      params,
    );
    return rows as Array<{ id: string; name: string; bed_type: string; room_id: string | null; manual: string; in_use: boolean; bookings: number; next_booking: string | null;
      assigned_staff: Array<{ id: string; name: string }>; assigned_client_id: string | null; assigned_client_name: string | null;
      day_bookings: BoardBooking[] }>;
  },

  // ── manual assignment on a bed ────────────────────────────────────────────
  // True only if every id is a staff member of this salon.
  async staffAllBelongToSalon(staffIds: string[], salonId: string) {
    if (!staffIds.length) return true;
    const { rows } = await pool.query(`SELECT COUNT(*)::int AS n FROM staff WHERE id = ANY($1::uuid[]) AND salon_id = $2`, [staffIds, salonId]);
    return rows[0].n === staffIds.length;
  },
  async clientBelongsToSalon(clientId: string, salonId: string) {
    const { rows } = await pool.query(`SELECT 1 FROM clients WHERE id = $1 AND salon_id = $2`, [clientId, salonId]);
    return rows.length > 0;
  },
  async setAssignment(salonId: string, id: string, staffIds: string[], clientId: string | null) {
    await pool.query(
      `UPDATE beds SET assigned_staff_ids = $3::uuid[], assigned_client_id = $4,
              assigned_at = CASE WHEN cardinality($3::uuid[]) = 0 AND $4::uuid IS NULL THEN NULL ELSE NOW() END, updated_at = NOW()
        WHERE salon_id = $1 AND id = $2`, [salonId, id, staffIds, clientId]);
  },
  async staffOptions(salonId: string) {
    const { rows } = await pool.query(
      `SELECT id, TRIM(CONCAT(first_name, ' ', COALESCE(last_name, ''))) AS name FROM staff
        WHERE salon_id = $1 AND COALESCE(is_active, TRUE) ORDER BY first_name, last_name`, [salonId]);
    return rows as Array<{ id: string; name: string }>;
  },

  // ── equipment ─────────────────────────────────────────────────────────────
  async listEquipment(salonId: string, roomId: string): Promise<Equipment[]> {
    const { rows } = await pool.query(
      `SELECT id, room_id, name, quantity, condition, to_char(installed_on, 'YYYY-MM-DD') AS installed_on, notes
         FROM room_equipment WHERE salon_id = $1 AND room_id = $2 ORDER BY name`, [salonId, roomId]);
    return rows;
  },
  async insertEquipment(salonId: string, roomId: string, v: { name: string; quantity: number; condition: string; installed_on: string | null; notes: string | null }) {
    const { rows } = await pool.query(
      `INSERT INTO room_equipment (salon_id, room_id, name, quantity, condition, installed_on, notes) VALUES ($1,$2,$3,$4,$5,$6,$7)
        RETURNING id, room_id, name, quantity, condition, to_char(installed_on, 'YYYY-MM-DD') AS installed_on, notes`,
      [salonId, roomId, v.name, v.quantity, v.condition, v.installed_on, v.notes]);
    return rows[0] as Equipment;
  },
  async updateEquipment(salonId: string, id: string, patch: Record<string, unknown>) {
    const allowed = ["name", "quantity", "condition", "installed_on", "notes"];
    const sets: string[] = []; const params: unknown[] = [salonId, id];
    for (const k of allowed) if (k in patch) { params.push(patch[k]); sets.push(`${k} = $${params.length}`); }
    if (!sets.length) return null;
    const { rows } = await pool.query(
      `UPDATE room_equipment SET ${sets.join(", ")}, updated_at = NOW() WHERE salon_id = $1 AND id = $2
        RETURNING id, room_id, name, quantity, condition, to_char(installed_on, 'YYYY-MM-DD') AS installed_on, notes`, params);
    return (rows[0] as Equipment) ?? null;
  },
  async removeEquipment(salonId: string, id: string) {
    await pool.query(`DELETE FROM room_equipment WHERE salon_id = $1 AND id = $2`, [salonId, id]);
  },

  // ── room schedule: every bed booking in the room on one day (salon time zone) ──
  async roomSchedule(salonId: string, roomId: string, date: string, tz: string): Promise<ScheduleItem[]> {
    const { rows } = await pool.query(
      `WITH win AS (SELECT ($3::date)::timestamp AT TIME ZONE $4 AS s, ($3::date + 1)::timestamp AT TIME ZONE $4 AS e)
       SELECT k.id, k.starts_at, k.ends_at, k.in_progress, k.completed_at, b.id AS bed_id, b.name AS bed_name,
              a.id AS appointment_id, a.status AS appointment_status,
              NULLIF(TRIM(CONCAT(c.first_name, ' ', COALESCE(c.last_name, ''))), '') AS client_name,
              svc.value->>'name' AS service_name,
              COALESCE(NULLIF(svc.value->>'staff_name', ''), NULLIF(TRIM(CONCAT(st.first_name, ' ', COALESCE(st.last_name, ''))), '')) AS staff_name
         FROM bed_bookings k
         JOIN beds b ON b.id = k.bed_id
         JOIN appointments a ON a.id = k.appointment_id
         LEFT JOIN clients c ON c.id = a.client_id
         LEFT JOIN staff st ON st.id = a.staff_id
         LEFT JOIN LATERAL (
           SELECT x AS value FROM jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) x WHERE x->>'id' = k.service_row_id LIMIT 1
         ) svc ON TRUE
         CROSS JOIN win
        WHERE k.salon_id = $1 AND b.room_id = $2 AND k.starts_at < win.e AND k.ends_at > win.s
          AND a.status NOT IN ${FREE_APPT_STATUSES}
        ORDER BY k.starts_at, b.name`, [salonId, roomId, date, tz]);
    return rows;
  },

  // ── reports ───────────────────────────────────────────────────────────────
  async summary(salonId: string, branchIds?: string[]) {
    const beds = await this.list(salonId, { branch_id: branchIds, is_active: true });
    const count = (s: string) => beds.filter((b) => b.status === s).length;
    return {
      total: beds.length,
      available: count("available"),
      occupied: count("occupied"),
      cleaning: count("cleaning"),
      maintenance: count("maintenance"),
    };
  },

  // Booked minutes per bed in [from, to). Utilization % is computed against `dayMinutes` of
  // working time per day (the caller supplies it; branch timings are not consulted here).
  async utilization(salonId: string, from: Date, to: Date, dayMinutes: number, branchIds?: string[]) {
    const params: unknown[] = [salonId, from.toISOString(), to.toISOString()];
    let br = "";
    if (branchIds?.length) { params.push(branchIds); br = ` AND b.branch_id = ANY($${params.length}::uuid[])`; }
    const { rows } = await pool.query(
      `SELECT b.id AS bed_id, b.name, b.bed_type, r.name AS room_name, br.name AS branch_name,
              COUNT(bb.id)::int AS bookings,
              COALESCE(SUM(EXTRACT(EPOCH FROM (LEAST(bb.ends_at, $3::timestamptz) - GREATEST(bb.starts_at, $2::timestamptz))) / 60), 0)::int AS booked_minutes
         FROM beds b
         LEFT JOIN rooms r ON r.id = b.room_id
         LEFT JOIN branches br ON br.id = b.branch_id
         LEFT JOIN bed_bookings bb ON bb.bed_id = b.id AND bb.starts_at < $3::timestamptz AND bb.ends_at > $2::timestamptz
           AND EXISTS (SELECT 1 FROM appointments a WHERE a.id = bb.appointment_id AND a.status NOT IN ${FREE_APPT_STATUSES})
        WHERE b.salon_id = $1 AND b.is_active${br}
        GROUP BY b.id, b.name, b.bed_type, r.name, br.name ORDER BY b.name`,
      params,
    );
    const days = Math.max(1, Math.ceil((to.getTime() - from.getTime()) / 86_400_000));
    const available = days * dayMinutes;
    return rows.map((r) => ({ ...r, available_minutes: available, utilization_pct: Math.min(100, Math.round((r.booked_minutes / available) * 1000) / 10) }));
  },
};
