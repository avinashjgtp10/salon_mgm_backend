import pool from "../../config/database";
import { AppError } from "../../middleware/error.middleware";
import { getSalonTimezone } from "../../config/salonTimezone";
import { bedsRepository as repo } from "./beds.repository";
import { BED_MANUAL_STATUSES, type Actor, type BedListFilters, type BedManualStatus, type BoardBed, type BoardRoom, type BoardStatus, EQUIPMENT_CONDITIONS } from "./beds.types";

const str = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);
const bad = (m: string) => new AppError(400, m, "VALIDATION_ERROR");

export const bedsService = {
  list: (salonId: string, f: BedListFilters) => repo.list(salonId, f),

  async get(salonId: string, id: string) {
    const b = await repo.get(salonId, id);
    if (!b) throw new AppError(404, "Bed not found", "NOT_FOUND");
    return b;
  },

  // Resolve branch/room so a bed in a room always inherits that room's branch.
  async resolvePlacement(salonId: string, body: any, current?: { branch_id: string | null; room_id: string | null }) {
    let branchId: string | null = "branch_id" in body ? (body.branch_id || null) : current?.branch_id ?? null;
    const roomId: string | null = "room_id" in body ? (body.room_id || null) : current?.room_id ?? null;
    if (branchId && !(await repo.branchBelongsToSalon(branchId, salonId))) throw bad("Invalid branch");
    if (roomId) {
      const room = await repo.roomBelongsToSalon(roomId, salonId);
      if (!room) throw bad("Invalid room");
      if (room.branch_id) branchId = room.branch_id;
    }
    return { branchId, roomId };
  },

  async create(a: Actor, body: any) {
    const name = str(body.name, 100);
    if (!name) throw bad("Bed name is required");
    if (!body.room_id) throw bad("Pick a room: a bed has to be in a room");
    const { branchId, roomId } = await this.resolvePlacement(a.salonId, body);
    try {
      const id = await repo.insert({
        salonId: a.salonId, branchId, roomId, name,
        bedType: str(body.bed_type, 40) || "spa_bed",
        isActive: body.is_active !== false, notes: str(body.notes, 500) || null, userId: a.userId,
      });
      return this.get(a.salonId, id);
    } catch (e: any) {
      if (e?.code === "23505") throw new AppError(409, "A bed with this name already exists in this room", "DUPLICATE_BED");
      throw e;
    }
  },

  async update(a: Actor, id: string, body: any) {
    const cur = await this.get(a.salonId, id);
    const patch: Record<string, unknown> = {};
    if ("name" in body) { const n = str(body.name, 100); if (!n) throw bad("Bed name is required"); patch.name = n; }
    if ("bed_type" in body) patch.bed_type = str(body.bed_type, 40) || "spa_bed";
    if ("is_active" in body) patch.is_active = !!body.is_active;
    if ("notes" in body) patch.notes = str(body.notes, 500) || null;
    if ("room_id" in body && !body.room_id) throw bad("Pick a room: a bed has to be in a room");
    if ("branch_id" in body || "room_id" in body) {
      const p = await this.resolvePlacement(a.salonId, body, cur);
      patch.branch_id = p.branchId; patch.room_id = p.roomId;
    }
    if (patch.is_active === false && cur.is_active && (await repo.hasFutureBookings(a.salonId, id)))
      throw new AppError(409, "This bed has upcoming bookings. Move them before deactivating.", "BED_HAS_BOOKINGS");
    try { await repo.update(a.salonId, id, patch); }
    catch (e: any) {
      if (e?.code === "23505") throw new AppError(409, "A bed with this name already exists in this room", "DUPLICATE_BED");
      throw e;
    }
    return this.get(a.salonId, id);
  },

  async remove(a: Actor, id: string) {
    await this.get(a.salonId, id);
    if (await repo.hasFutureBookings(a.salonId, id))
      throw new AppError(409, "This bed has upcoming bookings. Move them before deleting.", "BED_HAS_BOOKINGS");
    await repo.remove(a.salonId, id);
    return { id };
  },

  async setStatus(a: Actor, id: string, body: any) {
    const to = body?.status as BedManualStatus;
    if (!BED_MANUAL_STATUSES.includes(to)) throw bad("Status must be available, cleaning or maintenance");
    const cur = await this.get(a.salonId, id);
    if (cur.status === "occupied" && to !== "available")
      throw new AppError(409, "Bed is occupied by a service in progress", "BED_OCCUPIED");
    await repo.setStatus(a.salonId, id, to, str(body.note, 300) || null, a.userId);
    return this.get(a.salonId, id);
  },

  async availability(salonId: string, q: { start?: string; end?: string; branch_id?: string; exclude_appointment_id?: string }) {
    const start = new Date(String(q.start)); const end = new Date(String(q.end));
    if (isNaN(+start) || isNaN(+end) || end <= start) throw bad("Valid start and end are required");
    return repo.availability(salonId, start, end, q.branch_id || undefined, q.exclude_appointment_id || undefined);
  },

  // Throws 409 BED_CONFLICT when the bed is taken / unusable. Used by the appointments module.
  async assertBedFree(salonId: string, bedId: string, start: Date, end: Date, excludeAppointmentId?: string, db?: any) {
    const bed = await repo.get(salonId, bedId, db);
    if (!bed) throw bad("Invalid bed");
    if (!bed.is_active) throw new AppError(409, `${bed.name} is inactive`, "BED_INACTIVE");
    if (bed.status === "maintenance") throw new AppError(409, `${bed.name} is under maintenance`, "BED_MAINTENANCE");
    if (await repo.roomUnavailable(bed.room_id, db)) throw new AppError(409, `${bed.room_name || "This room"} is unavailable`, "ROOM_UNAVAILABLE");
    const c = await repo.findConflict(salonId, bedId, start, end, excludeAppointmentId, db);
    if (c) throw new AppError(409, `${bed.name} is already booked at this time`, "BED_CONFLICT", { bed_id: bedId, appointment_id: c.appointment_id });
  },

  // rooms
  listRooms: (salonId: string, branchIds?: string[]) => repo.listRooms(salonId, branchIds),
  // Room details shared by create and edit. Returns only the fields present in the body.
  roomDetails(body: any) {
    const d: Record<string, unknown> = {};
    if ("floor" in body) d.floor = str(body.floor, 60) || null;
    if ("room_type" in body) d.room_type = str(body.room_type, 60) || null;
    if ("description" in body) d.description = str(body.description, 1000) || null;
    if ("capacity" in body) {
      const raw = body.capacity === "" || body.capacity == null ? null : Number(body.capacity);
      if (raw !== null && (!Number.isInteger(raw) || raw < 0 || raw > 999)) throw bad("Capacity must be a whole number from 0 to 999");
      d.capacity = raw;
    }
    return d;
  },
  async createRoom(a: Actor, body: any) {
    const name = str(body.name, 100); if (!name) throw bad("Room name is required");
    const branchId = body.branch_id || null;
    if (branchId && !(await repo.branchBelongsToSalon(branchId, a.salonId))) throw bad("Invalid branch");
    const d = this.roomDetails(body) as any;
    try {
      return await repo.insertRoom(a.salonId, branchId, name, { floor: d.floor ?? null, room_type: d.room_type ?? null, capacity: d.capacity ?? null, description: d.description ?? null });
    } catch (e: any) { if (e?.code === "23505") throw new AppError(409, "A room with this name already exists", "DUPLICATE_ROOM"); throw e; }
  },
  async updateRoom(a: Actor, id: string, body: any) {
    const patch: Record<string, unknown> = this.roomDetails(body);
    if ("name" in body) { patch.name = str(body.name, 100); if (!patch.name) throw bad("Room name is required"); }
    if ("is_active" in body) patch.is_active = !!body.is_active;
    // Room availability: only "unavailable" is stored. Ready / occupied come from the beds.
    if ("unavailable" in body) {
      patch.unavailable = !!body.unavailable;
      patch.unavailable_reason = body.unavailable ? (str(body.unavailable_reason, 200) || null) : null;
    }
    const r = await repo.updateRoom(a.salonId, id, patch);
    if (!r) throw new AppError(404, "Room not found", "NOT_FOUND");
    return r;
  },
  async removeRoom(a: Actor, id: string) { await repo.removeRoom(a.salonId, id); return { id }; },

  // Manual "who is on this bed": any number of staff and/or one client, all optional. Sending none clears it.
  async assign(a: Actor, id: string, body: any) {
    await this.get(a.salonId, id);
    const raw: unknown[] = Array.isArray(body.staff_ids) ? body.staff_ids : body.staff_id ? [body.staff_id] : [];
    const staffIds = [...new Set(raw.map((v) => String(v)).filter(Boolean))];
    const clientId = body.client_id ? String(body.client_id) : null;
    if (!(await repo.staffAllBelongToSalon(staffIds, a.salonId))) throw bad("Invalid staff member");
    if (clientId && !(await repo.clientBelongsToSalon(clientId, a.salonId))) throw bad("Invalid client");
    await repo.setAssignment(a.salonId, id, staffIds, clientId);
    return { id, staff_ids: staffIds, client_id: clientId };
  },
  staffOptions: (salonId: string) => repo.staffOptions(salonId),

  async requireRoom(salonId: string, roomId: string) {
    if (!(await repo.roomBelongsToSalon(roomId, salonId))) throw new AppError(404, "Room not found", "NOT_FOUND");
  },
  equipmentBody(body: any, partial: boolean) {
    const out: Record<string, unknown> = {};
    if (!partial || "name" in body) { const n = str(body.name, 120); if (!n) throw bad("Equipment name is required"); out.name = n; }
    if (!partial || "quantity" in body) {
      const q = body.quantity === undefined || body.quantity === "" ? 1 : Number(body.quantity);
      if (!Number.isInteger(q) || q < 1 || q > 9999) throw bad("Quantity must be a whole number of at least 1");
      out.quantity = q;
    }
    if (!partial || "condition" in body) {
      const c = str(body.condition, 20) || "working";
      if (!(EQUIPMENT_CONDITIONS as readonly string[]).includes(c)) throw bad("Invalid equipment condition");
      out.condition = c;
    }
    if (!partial || "installed_on" in body) {
      const d = str(body.installed_on, 10);
      if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw bad("Installed date must be YYYY-MM-DD");
      out.installed_on = d || null;
    }
    if (!partial || "notes" in body) out.notes = str(body.notes, 500) || null;
    return out;
  },
  async listEquipment(salonId: string, roomId: string) { await this.requireRoom(salonId, roomId); return repo.listEquipment(salonId, roomId); },
  async addEquipment(a: Actor, roomId: string, body: any) {
    await this.requireRoom(a.salonId, roomId);
    return repo.insertEquipment(a.salonId, roomId, this.equipmentBody(body, false) as any);
  },
  async updateEquipment(a: Actor, id: string, body: any) {
    const r = await repo.updateEquipment(a.salonId, id, this.equipmentBody(body, true));
    if (!r) throw new AppError(404, "Equipment not found", "NOT_FOUND");
    return r;
  },
  async removeEquipment(a: Actor, id: string) { await repo.removeEquipment(a.salonId, id); return { id }; },

  async roomSchedule(salonId: string, roomId: string, q: any) {
    await this.requireRoom(salonId, roomId);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(q.date ?? "")) ? String(q.date) : new Date().toISOString().slice(0, 10);
    return { date, items: await repo.roomSchedule(salonId, roomId, date, await getSalonTimezone(salonId)) };
  },

  // The Room/Bed Management board for one day: rooms with their beds, beds with no room, and the headline counts.
  async board(salonId: string, q: any, branchIds?: string[]) {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(q.date ?? "")) ? String(q.date) : new Date().toISOString().slice(0, 10);
    const tz = await getSalonTimezone(salonId);
    const [rooms, rows] = await Promise.all([repo.listRooms(salonId, branchIds), repo.board(salonId, date, tz, branchIds)]);
    const beds: BoardBed[] = rows.map((r) => {
      // A manual hold (cleaning / maintenance) wins, then a started service, then something booked, else free.
      const status: BoardStatus = r.manual === "maintenance" ? "maintenance" : r.manual === "cleaning" ? "cleaning"
        : r.in_use ? "occupied" : r.next_booking ? "reserved" : "available";
      return {
        id: r.id, name: r.name, bed_type: r.bed_type, room_id: r.room_id, status, bookings: r.bookings, next_booking: r.next_booking,
        day_bookings: r.day_bookings ?? [],
        assigned_staff: r.assigned_staff ?? [],
        assigned_client_id: r.assigned_client_id, assigned_client_name: r.assigned_client_name || null,
      };
    });
    const known = new Set(rooms.map((r) => r.id));
    // Ready unless the room was switched off, or every bed that could take a client is already in use.
    const byRoom: BoardRoom[] = rooms.filter((r) => r.is_active !== false).map((r) => {
      const mine = beds.filter((b) => b.room_id === r.id);
      const usable = mine.filter((b) => b.status !== "maintenance" && b.status !== "cleaning");
      const availability = r.unavailable ? "unavailable" : usable.length > 0 && usable.every((b) => b.status === "occupied") ? "occupied" : "ready";
      return { ...r, beds: mine, availability };
    });
    const count = (...s: BoardStatus[]) => beds.filter((b) => s.includes(b.status)).length;
    return {
      date, rooms: byRoom, unassigned: beds.filter((b) => !b.room_id || !known.has(b.room_id)),
      summary: { total: beds.length, available: count("available"), occupied: count("occupied"), reserved: count("reserved"), maintenance: count("maintenance", "cleaning") },
    };
  },
  summary: (salonId: string, branchIds?: string[]) => repo.summary(salonId, branchIds),
  async utilization(salonId: string, q: any, branchIds?: string[]) {
    const to = q.to ? new Date(q.to) : new Date();
    const from = q.from ? new Date(q.from) : new Date(to.getTime() - 30 * 86_400_000);
    if (isNaN(+from) || isNaN(+to) || to <= from) throw bad("Valid from and to are required");
    const dayMinutes = Math.min(1440, Math.max(60, Number(q.day_minutes) || 600));
    return repo.utilization(salonId, from, to, dayMinutes, branchIds);
  },
};

// ── Appointment integration ─────────────────────────────────────────────────
// A service row holds its bed for its own window (the start_time/end_time the form sends per row).
// A row without a usable window (older clients, API callers) falls back to the whole appointment.
type BedRow = { id?: string; bed_id?: string | null; start_time?: string; end_time?: string; status?: string };
const apptWindow = (scheduledAt: string | Date, durationMin: number) => {
  const start = new Date(scheduledAt);
  return { start, end: new Date(start.getTime() + Math.max(1, Number(durationMin) || 0) * 60_000) };
};
const rowWindow = (r: BedRow, fallback: { start: Date; end: Date }) => {
  const s = r.start_time ? new Date(r.start_time) : null;
  const e = r.end_time ? new Date(r.end_time) : null;
  return s && e && !isNaN(+s) && !isNaN(+e) && e > s ? { start: s, end: e } : fallback;
};

export const bedsAppointments = {
  // Throws 409 BED_CONFLICT / BED_INACTIVE / BED_MAINTENANCE before anything is written.
  async validate(salonId: string, services: BedRow[] | undefined, scheduledAt: string | Date, durationMin: number, excludeAppointmentId?: string) {
    const fb = apptWindow(scheduledAt, durationMin);
    for (const r of (services ?? []).filter((s) => s.bed_id)) {
      const w = rowWindow(r, fb);
      await bedsService.assertBedFree(salonId, r.bed_id as string, w.start, w.end, excludeAppointmentId);
    }
  },

  // Rewrites this appointment's bed_bookings from its service rows (idempotent).
  // Re-checks inside a per-bed advisory lock so two simultaneous saves can't both win.
  async sync(salonId: string, appt: { id: string; services?: any[]; scheduled_at: string | Date; duration_minutes: number }) {
    const rows = (appt.services ?? []).filter((s) => s?.bed_id && s?.id);
    const fb = apptWindow(appt.scheduled_at, appt.duration_minutes);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      for (const bedId of [...new Set(rows.map((r) => r.bed_id as string))].sort()) {
        await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`bed:${bedId}`]);
      }
      for (const r of rows) {
        const w = rowWindow(r, fb);
        await bedsService.assertBedFree(salonId, r.bed_id, w.start, w.end, appt.id, client);
      }
      // Keep in-progress/completed flags for rows that survive the rewrite.
      const { rows: old } = await client.query(`SELECT service_row_id, in_progress, completed_at FROM bed_bookings WHERE appointment_id = $1`, [appt.id]);
      const prev = new Map(old.map((o: any) => [o.service_row_id, o]));
      await client.query(`DELETE FROM bed_bookings WHERE appointment_id = $1`, [appt.id]);
      for (const r of rows) {
        const p: any = prev.get(r.id);
        const w = rowWindow(r, fb);
        const done = r.status === "completed";
        await client.query(
          `INSERT INTO bed_bookings (salon_id, bed_id, appointment_id, service_row_id, starts_at, ends_at, in_progress, completed_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (appointment_id, service_row_id) DO NOTHING`,
          [salonId, r.bed_id, appt.id, r.id, w.start.toISOString(), w.end.toISOString(),
           done ? false : (r.status === "in_progress" || !!p?.in_progress), done ? (p?.completed_at ?? new Date().toISOString()) : null],
        );
      }
      await client.query("COMMIT");
    } catch (e) { await client.query("ROLLBACK"); throw e; }
    finally { client.release(); }
  },

  // Service started → bed Occupied; completed → bed free again. No-op for rows without a bed.
  async setProgress(appointmentId: string, serviceRowId: string, status: "in_progress" | "completed") {
    await pool.query(
      `UPDATE bed_bookings SET in_progress = $3, completed_at = CASE WHEN $3 THEN NULL ELSE NOW() END
        WHERE appointment_id = $1 AND service_row_id = $2`,
      [appointmentId, serviceRowId, status === "in_progress"],
    );
  },
};
