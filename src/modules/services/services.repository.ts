import pool from "../../config/database";
import { safeColumns } from "../../config/sql-columns";
import { AppError } from "../../middleware/error.middleware";
import {
  AddOnGroup,
  AddOnGroupDetail,
  AddOnOption,
  Bundle,
  BundleDetail,
  BundleListResponse,
  BundleServiceItem,
  CreateAddOnGroupBody,
  CreateAddOnOptionBody,
  CreateBundleBody,
  CreateConsultationFormBody,
  CreateServiceBody,
  ListBundlesQuery,
  ListServicesQuery,
  Service,
  ServiceConsultationForm,
  ServiceDetail,
  ServiceListResponse,
  ServiceStaff,
  UpdateAddOnGroupBody,
  UpdateAddOnOptionBody,
  UpdateBundleBody,
  UpdateConsultationFormBody,
  UpdateServiceBody,
} from "./services.types";
import { assertServiceNameLength } from "./service-name.limit";

// Correlated subquery, spliced into every services SELECT below — returns
// each service's configured consumable recipe as a JSON array so callers
// never need a second round-trip to fetch it (services.repository.ts is the
// only place this fragment should live; don't copy it elsewhere).
const CONSUMABLES_USED_SUBQUERY = `
  COALESCE(
    (SELECT json_agg(json_build_object(
        'product_id', sc.product_id,
        'product_name', p.name,
        'qty', sc.qty,
        'unit', sc.unit,
        -- Current on-hand stock in BASE units, carried on the recipe itself.
        -- Without it the Consumable Usage panel had to look the product up in
        -- the frontend's shared products cache, which is paged and partial —
        -- so a consumable that simply wasn't in that page showed "—" and
        -- "Stock Unknown" however carefully its stock had been set up. This
        -- subquery already joins products, so it costs nothing extra.
        'stock', COALESCE(p.amount, 0),
        'bottle_size', p.bottle_size,
        'measure_unit', p.measure_unit
      ) ORDER BY sc.sort_order)
     FROM service_consumables sc
     JOIN products p ON p.id = sc.product_id
     WHERE sc.service_id = s.id),
    '[]'::json
  ) AS consumables_used
`;

// How many staff are explicitly assigned to a service. Spliced into the list
// SELECTs so the Service menu can show "4 staff" per row without the caller
// fetching each service by id (the LIST endpoint deliberately omits the full
// `staff` relation).
//
// NOTE 0 does NOT mean "nobody can perform this". No service_staff rows is how
// "every staff member, including future hires" is stored — see replaceStaff and
// the buildPayload comment in the frontend's useServiceForm. Callers must render
// 0 as "All staff", never as "0 staff".
const STAFF_COUNT_SUBQUERY = `
  (SELECT COUNT(*)::int FROM service_staff ss WHERE ss.service_id = s.id) AS staff_count
`;

// ─── Sorting ──────────────────────────────────────────────────────────────────
// What each sortable column of the Service menu orders by. The grid pages through the list on the server, so the
// order has to be decided here — sorting only the rows already on screen reorders one page, not the menu.
// Keys are the grid's column ids. Text sorts ignore case; nullable columns put the blanks last in either direction.
const SERVICE_SORTS: Record<string, string> = {
  name: "LOWER(s.name)",
  category_name: "LOWER(c.name)",
  duration: "s.duration_minutes",
  price: "s.price",
  // "All staff" is stored as ZERO assigned staff (see STAFF_COUNT_SUBQUERY), so it sorts as the largest, like it reads.
  staff_count: `CASE WHEN (SELECT COUNT(*) FROM service_staff sso WHERE sso.service_id = s.id) = 0
                     THEN 2147483647
                     ELSE (SELECT COUNT(*) FROM service_staff sso WHERE sso.service_id = s.id) END`,
  reminder_after_days: "s.reminder_after_days",
  commission_rate: "s.commission_rate",
  created_at: "s.created_at",
};

/** The ORDER BY for a services list. No/unknown sort_by = newest first. `id` last so equal rows keep a fixed
 *  order — without it, paging through ties can repeat or skip rows between pages. */
const buildServiceOrderBy = (q: ListServicesQuery): string => {
  const expr = q.sort_by ? SERVICE_SORTS[q.sort_by] : undefined;
  if (!expr) return "ORDER BY s.created_at DESC, s.id";
  const dir = q.sort_order === "ASC" ? "ASC" : "DESC";
  return `ORDER BY ${expr} ${dir} NULLS LAST, s.created_at DESC, s.id`;
};

// ─── Query builders ───────────────────────────────────────────────────────────

const buildServiceWhere = (q: ListServicesQuery, salonId: string) => {
  const where: string[] = [];
  const values: unknown[] = [];

  // Always scope to salon first
  values.push(salonId);
  where.push(`s.salon_id = $${values.length}`);

  const add = (sql: string, val: unknown) => {
    values.push(val);
    where.push(sql.replace("?", `$${values.length}`));
  };

  if (q.category_id) {
    // One id, or several comma-separated (the Services filter is a multi-select
    // checklist). Compared as text so a malformed id just matches nothing
    // instead of raising a uuid cast error.
    const ids = String(q.category_id).split(",").map((x) => x.trim()).filter(Boolean);
    if (ids.length === 1) add(`s.category_id = ?`, ids[0]);
    else if (ids.length > 1) add(`s.category_id::text = ANY(?::text[])`, ids);
  }
  if (q.search) add(`LOWER(s.name) LIKE LOWER(?)`, `%${q.search}%`);
  if (q.gender_preference) {
    // One value or several comma-separated (the Gender filter is a multi-select). Unknown values are ignored.
    const genders = String(q.gender_preference).split(",").map((x) => x.trim().toLowerCase()).filter((x) => x === "unisex" || x === "female" || x === "male");
    if (genders.length > 0) add(`s.gender_preference = ANY(?::text[])`, genders);
  }
  if (q.status === "active") where.push(`s.is_active = true`);
  if (q.status === "inactive") where.push(`s.is_active = false`);
  if (q.online_booking && q.online_booking !== "all")
    where.push(`s.online_booking = ${q.online_booking === "enabled" ? "true" : "false"}`);
  if (q.commissions && q.commissions !== "all")
    where.push(`s.commission_enabled = ${q.commissions === "enabled" ? "true" : "false"}`);
  if (q.resource_requirements && q.resource_requirements !== "all")
    where.push(`s.resource_required = ${q.resource_requirements === "required" ? "true" : "false"}`);
  if (q.staff_id)
    add(`EXISTS (SELECT 1 FROM service_staff ss WHERE ss.service_id = s.id AND ss.staff_id = ?)`, q.staff_id);

  return { whereSql: where.length ? `WHERE ${where.join(" AND ")}` : "", values };
};

const buildBundleWhere = (q: ListBundlesQuery, salonId: string) => {
  const where: string[] = [];
  const values: unknown[] = [];

  // Always scope to salon first
  values.push(salonId);
  where.push(`b.salon_id = $${values.length}`);

  const add = (sql: string, val: unknown) => {
    values.push(val);
    where.push(sql.replace("?", `$${values.length}`));
  };

  if (q.category_id) add(`b.category_id = ?`, q.category_id);
  if (q.search) add(`LOWER(b.name) LIKE LOWER(?)`, `%${q.search}%`);
  if (q.status === "active") where.push(`b.is_active = true`);
  if (q.status === "inactive") where.push(`b.is_active = false`);
  if (q.online_booking && q.online_booking !== "all")
    where.push(`b.online_booking = ${q.online_booking === "enabled" ? "true" : "false"}`);
  if (q.commissions && q.commissions !== "all")
    where.push(`b.commission_enabled = ${q.commissions === "enabled" ? "true" : "false"}`);
  if (q.resource_requirements && q.resource_requirements !== "all")
    where.push(`b.resource_required = ${q.resource_requirements === "required" ? "true" : "false"}`);
  if (q.available_for && q.available_for !== "all") add(`b.available_for = ?`, q.available_for);
  if (q.team_member_id)
    add(
      `EXISTS (SELECT 1 FROM bundle_services bs2 JOIN service_staff ss ON ss.service_id = bs2.service_id WHERE bs2.bundle_id = b.id AND ss.staff_id = ?)`,
      q.team_member_id
    );

  return { whereSql: where.length ? `WHERE ${where.join(" AND ")}` : "", values };
};

// ─── Services ─────────────────────────────────────────────────────────────────

export const servicesRepository = {
  async findDuplicate(
    name: string,
    duration: number,
    price: number,
    salonId: string,
    excludeId?: string
  ): Promise<Service | null> {
    const values: unknown[] = [name.trim(), duration, price, salonId];
    let sql = `SELECT * FROM services WHERE LOWER(TRIM(name)) = LOWER($1) AND duration_minutes = $2 AND price = $3 AND salon_id = $4`;
    if (excludeId) {
      values.push(excludeId);
      sql += ` AND id != $5`;
    }
    const { rows } = await pool.query(sql, values);
    return rows[0] || null;
  },

  async findById(id: string, salonId: string): Promise<Service | null> {
    const { rows } = await pool.query(
      `SELECT s.*, s.duration_minutes AS duration, c.name AS category_name,
              ${STAFF_COUNT_SUBQUERY}, ${CONSUMABLES_USED_SUBQUERY}
       FROM services s
       LEFT JOIN service_categories c ON c.id = s.category_id
       WHERE s.id = $1 AND s.salon_id = $2`,
      [id, salonId]
    );
    return rows[0] || null;
  },

  async list(query: ListServicesQuery, salonId: string): Promise<ServiceListResponse> {
    const page = Math.max(1, Number(query.page ?? 1));
    const limit = Math.min(200, Math.max(1, Number(query.limit ?? 20)));
    const offset = (page - 1) * limit;
    const { whereSql, values } = buildServiceWhere(query, salonId);

    const countRes = await pool.query(
      `SELECT COUNT(*)::int AS total FROM services s ${whereSql}`,
      values
    );
    const total: number = countRes.rows[0]?.total ?? 0;

    const dataRes = await pool.query(
      `SELECT s.*, s.duration_minutes AS duration, c.name AS category_name,
              ${STAFF_COUNT_SUBQUERY}, ${CONSUMABLES_USED_SUBQUERY}
       FROM services s
       LEFT JOIN service_categories c ON c.id = s.category_id
       ${whereSql}
       ${buildServiceOrderBy(query)}
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, limit, offset]
    );

    return {
      data: dataRes.rows,
      pagination: { total, page, limit, total_pages: Math.max(1, Math.ceil(total / limit)) },
    };
  },

  async listAll(query: ListServicesQuery, salonId: string): Promise<Service[]> {
    const { whereSql, values } = buildServiceWhere(query, salonId);
    const { rows } = await pool.query(
      `SELECT s.*, s.duration_minutes AS duration, c.name AS category_name,
              ${STAFF_COUNT_SUBQUERY}, ${CONSUMABLES_USED_SUBQUERY}
       FROM services s
       LEFT JOIN service_categories c ON c.id = s.category_id
       ${whereSql}
       ${buildServiceOrderBy(query)}`,
      values
    );
    return rows;
  },

  async create(data: CreateServiceBody, salonId: string): Promise<Service> {
    // The HTTP validator already checks this; it is repeated here because the services import and the package-template import call
    // this method directly, and a name over the VARCHAR(255) column would otherwise surface as a raw database error on that row.
    assertServiceNameLength(data.name);
    // servicesService.create() already runs an optimistic findDuplicate()
    // check before calling this — fast path, good UX for the common case.
    // But that's a plain SELECT-then-INSERT with nothing serializing it: two
    // near-simultaneous requests for the exact same (salon, name, duration,
    // price) — a rapid double-click beating React's disabled-state re-render,
    // a client-side network retry, or a stray duplicate submit — can both
    // pass that check before either has committed, creating two identical
    // rows. A DB-level UNIQUE index would close this too, but 158 existing
    // duplicate groups already live in production data (checked directly),
    // so adding one now would fail to apply and would also retroactively
    // forbid a pattern this salon's own historical data shows was tolerated.
    // A transaction-scoped Postgres advisory lock, keyed on the same dedupe
    // fields, serializes concurrent creates without touching schema or any
    // existing row: the second request blocks until the first's transaction
    // commits or rolls back, then its own re-check inside the lock correctly
    // sees the just-inserted row and rejects as a duplicate instead of
    // creating a second one. pg_advisory_xact_lock auto-releases at
    // COMMIT/ROLLBACK, so no manual unlock is needed.
    const dedupeKey = `service|${salonId}|${data.name.trim().toLowerCase()}|${data.duration ?? 60}|${data.price ?? 0}`;

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [dedupeKey]);

      const { rows: existing } = await client.query(
        `SELECT id FROM services WHERE LOWER(TRIM(name)) = LOWER($1) AND duration_minutes = $2 AND price = $3 AND salon_id = $4`,
        [data.name.trim(), data.duration ?? 60, data.price ?? 0, salonId]
      );
      if (existing[0]) {
        await client.query("ROLLBACK");
        throw new AppError(400, "A service with the same name, duration, and price already exists.", "DUPLICATE_SERVICE");
      }

      // is_active is written explicitly rather than left to the column
      // default: the form has an Active checkbox, and relying on DEFAULT TRUE
      // meant creating a service as inactive silently did nothing.
      const { rows } = await client.query(
        `INSERT INTO services (
          salon_id, name, category_id, treatment_type, description,
          price_type, price, duration_minutes,
          online_booking, commission_enabled, resource_required, is_active,
          commission_rate, commission_kind, reminder_after_days, gender_preference,
          home_service_enabled, home_service_price, home_service_travel_minutes, price_options
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
        RETURNING *, duration_minutes AS duration`,
        [
          salonId,
          data.name,
          data.category_id,
          data.treatment_type ?? null,
          data.description ?? null,
          data.price_type ?? "fixed",
          data.price ?? 0,
          data.duration ?? 60,
          data.online_booking ?? true,
          data.commission_enabled ?? false,
          data.resource_required ?? false,
          data.is_active ?? true,
          // NULL = no per-service override; the service earns under the staff's
          // commission rules, which is the behaviour every existing service has.
          data.commission_rate ?? null,
          data.commission_kind ?? null,
          data.reminder_after_days ?? null,
          data.gender_preference ?? "unisex",
          data.home_service_enabled ?? false,
          data.home_service_price ?? null,
          data.home_service_travel_minutes ?? null,
          // JSON text: pg would send a JS array as a Postgres array, which a JSONB column rejects.
          JSON.stringify(data.price_options ?? []),
        ]
      );
      await client.query("COMMIT");
      return rows[0];
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  },

  async update(id: string, patch: UpdateServiceBody, salonId: string): Promise<Service> {
    // Only these columns actually exist in the services table.
    // Any extra fields sent by the client (all_members, padding_before,
    // discounted_price, image_url, etc.) are silently ignored so a dynamic
    // SET clause never references non-existent columns.
    const ALLOWED: ReadonlySet<string> = new Set([
      "name", "category_id", "treatment_type", "description",
      "price_type", "price", "duration_minutes", "is_active",
      "online_booking", "commission_enabled", "resource_required",
      // Explicit null is copied through (the loop below only skips undefined),
      // so sending both as null clears a per-service commission override.
      "commission_rate", "commission_kind",
      // Explicit null clears a configured reminder the same way.
      "reminder_after_days",
      "gender_preference",
      // Explicit nulls clear the price and travel time when Home Service is turned off.
      "home_service_enabled", "home_service_price", "home_service_travel_minutes",
      "price_options",
    ]);

    const raw = patch as Record<string, unknown>;
    assertServiceNameLength(raw.name); // see create(): the column is VARCHAR(255)
    const normalized: Record<string, unknown> = {};

    // duration → duration_minutes
    if (raw.duration !== undefined) normalized.duration_minutes = raw.duration;

    // Copy only whitelisted columns (skips staff_ids, team_member_ids,
    // all_members, padding_before, padding_after, image_url, etc.)
    for (const key of ALLOWED) {
      if (key !== "duration_minutes" && raw[key] !== undefined) {
        normalized[key] = raw[key];
      }
    }
    if (normalized.price_options !== undefined) normalized.price_options = JSON.stringify(normalized.price_options);

    const keys = Object.keys(normalized);
    if (!keys.length) {
      const { rows } = await pool.query(
        `SELECT s.*, s.duration_minutes AS duration, c.name AS category_name
         FROM services s
         LEFT JOIN service_categories c ON c.id = s.category_id
         WHERE s.id = $1 AND s.salon_id = $2`,
        [id, salonId]
      );
      return rows[0];
    }

    const setParts = keys.map((k, i) => `${k} = $${i + 1}`);
    const values: unknown[] = keys.map((k) => normalized[k]);
    setParts.push(`updated_at = NOW()`);
    values.push(id);
    values.push(salonId);

    const { rows } = await pool.query(
      `UPDATE services SET ${setParts.join(", ")}
       WHERE id = $${values.length - 1} AND salon_id = $${values.length}
       RETURNING *, duration_minutes AS duration`,
      values
    );
    return rows[0];
  },

  async delete(id: string, salonId: string): Promise<void> {
    await pool.query(`DELETE FROM services WHERE id = $1 AND salon_id = $2`, [id, salonId]);
  },

  async replaceStaff(serviceId: string, staffIds: string[]): Promise<void> {
    await pool.query(`DELETE FROM service_staff WHERE service_id = $1`, [serviceId]);
    if (!staffIds.length) return;
    const values: unknown[] = [];
    const rowsSql: string[] = [];
    staffIds.forEach((sId, i) => {
      values.push(serviceId, sId);
      rowsSql.push(`($${i * 2 + 1}, $${i * 2 + 2})`);
    });
    await pool.query(
      `INSERT INTO service_staff (service_id, staff_id) VALUES ${rowsSql.join(", ")}`,
      values
    );
  },

  async replaceConsumables(serviceId: string, items: { product_id: string; qty: number; unit?: string }[]): Promise<void> {
    await pool.query(`DELETE FROM service_consumables WHERE service_id = $1`, [serviceId]);
    if (!items.length) return;
    const values: unknown[] = [];
    const rowsSql: string[] = [];
    items.forEach((item, i) => {
      values.push(serviceId, item.product_id, item.qty, item.unit ?? null, i);
      const base = i * 5;
      rowsSql.push(`($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5})`);
    });
    await pool.query(
      `INSERT INTO service_consumables (service_id, product_id, qty, unit, sort_order) VALUES ${rowsSql.join(", ")}`,
      values
    );
  },

  async getStaff(serviceId: string): Promise<ServiceStaff[]> {
    const { rows } = await pool.query(
      `SELECT st.id AS staff_id, CONCAT(st.first_name, ' ', st.last_name) AS name
       FROM service_staff ss
       JOIN staff st ON st.id = ss.staff_id
       WHERE ss.service_id = $1
       ORDER BY st.first_name ASC`,
      [serviceId]
    );
    return rows;
  },

  async listAddOnGroupsWithOptions(serviceId: string): Promise<AddOnGroupDetail[]> {
    const groupsRes = await pool.query(
      `SELECT * FROM service_add_on_groups WHERE service_id = $1 ORDER BY created_at ASC`,
      [serviceId]
    );
    const groups: AddOnGroup[] = groupsRes.rows;
    if (!groups.length) return [];

    const optRes = await pool.query(
      `SELECT * FROM service_add_on_options WHERE add_on_group_id = ANY($1::uuid[]) ORDER BY created_at ASC`,
      [groups.map((g) => g.id)]
    );

    const byGroup: Record<string, AddOnOption[]> = {};
    for (const o of optRes.rows as AddOnOption[]) {
      byGroup[o.add_on_group_id] = byGroup[o.add_on_group_id] || [];
      byGroup[o.add_on_group_id].push(o);
    }
    return groups.map((g) => ({ ...g, options: byGroup[g.id] || [] }));
  },

  async createAddOnGroup(serviceId: string, data: CreateAddOnGroupBody): Promise<AddOnGroup> {
    const { rows } = await pool.query(
      `INSERT INTO service_add_on_groups
        (service_id, name, prompt_to_client, min_quantity, max_quantity, allow_multiple_same)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [serviceId, data.name, data.prompt_to_client ?? "Select an option", data.min_quantity ?? null, data.max_quantity ?? null, data.allow_multiple_same ?? false]
    );
    return rows[0];
  },

  async updateAddOnGroup(groupId: string, body: UpdateAddOnGroupBody): Promise<AddOnGroup> {
    const patch = safeColumns(body, { block: ["id", "service_id", "created_at", "updated_at"] });
    const keys = Object.keys(patch) as (keyof UpdateAddOnGroupBody)[];
    if (!keys.length) {
      const { rows } = await pool.query(`SELECT * FROM service_add_on_groups WHERE id = $1`, [groupId]);
      return rows[0];
    }
    const setParts = keys.map((k, i) => `${k} = $${i + 1}`);
    const values: unknown[] = keys.map((k) => patch[k]);
    setParts.push(`updated_at = NOW()`);
    values.push(groupId);
    const { rows } = await pool.query(
      `UPDATE service_add_on_groups SET ${setParts.join(", ")} WHERE id = $${values.length} RETURNING *`,
      values
    );
    return rows[0];
  },

  async deleteAddOnGroup(groupId: string): Promise<void> {
    await pool.query(`DELETE FROM service_add_on_groups WHERE id = $1`, [groupId]);
  },

  async createAddOnOption(groupId: string, data: CreateAddOnOptionBody): Promise<AddOnOption> {
    const { rows } = await pool.query(
      `INSERT INTO service_add_on_options (add_on_group_id, name, description, additional_price, additional_duration)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [groupId, data.name, data.description ?? null, data.additional_price ?? 0, data.additional_duration ?? 0]
    );
    return rows[0];
  },

  async updateAddOnOption(optionId: string, body: UpdateAddOnOptionBody): Promise<AddOnOption> {
    const patch = safeColumns(body, { block: ["id", "add_on_group_id", "created_at", "updated_at"] });
    const keys = Object.keys(patch) as (keyof UpdateAddOnOptionBody)[];
    if (!keys.length) {
      const { rows } = await pool.query(`SELECT * FROM service_add_on_options WHERE id = $1`, [optionId]);
      return rows[0];
    }
    const setParts = keys.map((k, i) => `${k} = $${i + 1}`);
    const values: unknown[] = keys.map((k) => patch[k]);
    setParts.push(`updated_at = NOW()`);
    values.push(optionId);
    const { rows } = await pool.query(
      `UPDATE service_add_on_options SET ${setParts.join(", ")} WHERE id = $${values.length} RETURNING *`,
      values
    );
    return rows[0];
  },

  async deleteAddOnOption(optionId: string): Promise<void> {
    await pool.query(`DELETE FROM service_add_on_options WHERE id = $1`, [optionId]);
  },

  async listConsultationForms(serviceId: string): Promise<ServiceConsultationForm[]> {
    const { rows } = await pool.query(
      `SELECT id, service_id, name, is_selected, field_values AS values, created_at, updated_at
       FROM service_consultation_forms
       WHERE service_id = $1
       ORDER BY created_at ASC`,
      [serviceId]
    );
    return rows;
  },

  async createConsultationForm(serviceId: string, data: CreateConsultationFormBody): Promise<ServiceConsultationForm> {
    const { rows } = await pool.query(
      `INSERT INTO service_consultation_forms (service_id, name)
       VALUES ($1,$2)
       RETURNING id, service_id, name, is_selected, field_values AS values, created_at, updated_at`,
      [serviceId, data.name]
    );
    return rows[0];
  },

  async updateConsultationForm(formId: string, patch: UpdateConsultationFormBody): Promise<ServiceConsultationForm> {
    // Map camelCase-ish request keys to actual column names (values → field_values).
    const COLUMN: Record<string, string> = { name: "name", is_selected: "is_selected", values: "field_values" };
    const keys = (Object.keys(patch) as (keyof UpdateConsultationFormBody)[]).filter((k) => k in COLUMN);

    if (!keys.length) {
      const { rows } = await pool.query(
        `SELECT id, service_id, name, is_selected, field_values AS values, created_at, updated_at
         FROM service_consultation_forms WHERE id = $1`,
        [formId]
      );
      return rows[0];
    }

    const setParts = keys.map((k, i) => `${COLUMN[k]} = $${i + 1}`);
    const values: unknown[] = keys.map((k) =>
      k === "values" ? JSON.stringify(patch[k] ?? null) : patch[k],
    );
    setParts.push(`updated_at = NOW()`);
    values.push(formId);

    const { rows } = await pool.query(
      `UPDATE service_consultation_forms SET ${setParts.join(", ")}
       WHERE id = $${values.length}
       RETURNING id, service_id, name, is_selected, field_values AS values, created_at, updated_at`,
      values
    );
    return rows[0];
  },

  async deleteConsultationForm(formId: string): Promise<void> {
    await pool.query(`DELETE FROM service_consultation_forms WHERE id = $1`, [formId]);
  },

  async getDetailById(serviceId: string, salonId: string): Promise<ServiceDetail | null> {
    const svc = await this.findById(serviceId, salonId);
    if (!svc) return null;

    let staff: ServiceStaff[] = [];
    let add_on_groups: AddOnGroupDetail[] = [];
    let consultation_forms: ServiceConsultationForm[] = [];
    try {
      [staff, add_on_groups, consultation_forms] = await Promise.all([
        this.getStaff(serviceId),
        this.listAddOnGroupsWithOptions(serviceId),
        this.listConsultationForms(serviceId),
      ]);
    } catch {
      // Secondary tables may not exist yet; return base service data
    }

    return { ...svc, staff, add_on_groups, consultation_forms };
  },
};

// ─── Bundles ──────────────────────────────────────────────────────────────────

export const bundlesRepository = {
  async findById(id: string, salonId: string): Promise<Bundle | null> {
    const { rows } = await pool.query(
      `SELECT b.*, c.name AS category_name
       FROM bundles b
       LEFT JOIN service_categories c ON c.id = b.category_id
       WHERE b.id = $1 AND b.salon_id = $2`,
      [id, salonId]
    );
    return rows[0] || null;
  },

  async list(query: ListBundlesQuery, salonId: string): Promise<BundleListResponse> {
    const page = Math.max(1, Number(query.page ?? 1));
    const limit = Math.min(200, Math.max(1, Number(query.limit ?? 20)));
    const offset = (page - 1) * limit;
    const { whereSql, values } = buildBundleWhere(query, salonId);

    const countRes = await pool.query(`SELECT COUNT(*)::int AS total FROM bundles b ${whereSql}`, values);
    const total: number = countRes.rows[0]?.total ?? 0;

    const dataRes = await pool.query(
      `SELECT b.*, c.name AS category_name
       FROM bundles b
       LEFT JOIN service_categories c ON c.id = b.category_id
       ${whereSql}
       ORDER BY b.created_at DESC
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, limit, offset]
    );

    return {
      data: dataRes.rows,
      pagination: { total, page, limit, total_pages: Math.max(1, Math.ceil(total / limit)) },
    };
  },

  async listAll(query: ListBundlesQuery, salonId: string): Promise<Bundle[]> {
    const { whereSql, values } = buildBundleWhere(query, salonId);
    const { rows } = await pool.query(
      `SELECT b.*, c.name AS category_name
       FROM bundles b
       LEFT JOIN service_categories c ON c.id = b.category_id
       ${whereSql}
       ORDER BY b.created_at DESC`,
      values
    );
    return rows;
  },

  async create(data: CreateBundleBody, salonId: string): Promise<Bundle> {
    const { rows } = await pool.query(
      `INSERT INTO bundles (
        salon_id, name, category_id, description,
        schedule_type, price_type, retail_price,
        online_booking, commission_enabled, resource_required, available_for
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [
        salonId,
        data.name,
        data.category_id,
        data.description ?? null,
        data.schedule_type ?? "sequence",
        data.price_type ?? "service_pricing",
        data.retail_price ?? 0,
        data.online_booking ?? true,
        data.commission_enabled ?? false,
        data.resource_required ?? false,
        data.available_for ?? "all",
      ]
    );
    return rows[0];
  },

  async update(id: string, patch: UpdateBundleBody, salonId: string): Promise<Bundle> {
    const normalized: Record<string, unknown> = safeColumns(patch, { block: ["id", "salon_id", "service_ids", "created_at", "updated_at"] });

    const keys = Object.keys(normalized);
    if (!keys.length) {
      const { rows } = await pool.query(
        `SELECT b.*, c.name AS category_name FROM bundles b LEFT JOIN service_categories c ON c.id = b.category_id WHERE b.id = $1 AND b.salon_id = $2`,
        [id, salonId]
      );
      return rows[0];
    }

    const setParts = keys.map((k, i) => `${k} = $${i + 1}`);
    const values: unknown[] = keys.map((k) => normalized[k]);
    setParts.push(`updated_at = NOW()`);
    values.push(id);
    values.push(salonId);

    const { rows } = await pool.query(
      `UPDATE bundles SET ${setParts.join(", ")} WHERE id = $${values.length - 1} AND salon_id = $${values.length} RETURNING *`,
      values
    );
    return rows[0];
  },

  async delete(id: string, salonId: string): Promise<void> {
    await pool.query(`DELETE FROM bundles WHERE id = $1 AND salon_id = $2`, [id, salonId]);
  },

  async replaceServices(bundleId: string, serviceIds: string[]): Promise<void> {
    await pool.query(`DELETE FROM bundle_services WHERE bundle_id = $1`, [bundleId]);
    if (!serviceIds.length) return;
    const values: unknown[] = [];
    const rowsSql: string[] = [];
    serviceIds.forEach((sId, i) => {
      values.push(bundleId, sId, i + 1);
      rowsSql.push(`($${i * 3 + 1}, $${i * 3 + 2}, $${i * 3 + 3})`);
    });
    await pool.query(
      `INSERT INTO bundle_services (bundle_id, service_id, sort_order) VALUES ${rowsSql.join(", ")}`,
      values
    );
  },

  async getBundleServices(bundleId: string): Promise<BundleServiceItem[]> {
    const { rows } = await pool.query(
      `SELECT s.id AS service_id, s.name, s.price, s.duration_minutes AS duration,
              s.price_type, bs.sort_order
       FROM bundle_services bs
       JOIN services s ON s.id = bs.service_id
       WHERE bs.bundle_id = $1
       ORDER BY bs.sort_order ASC`,
      [bundleId]
    );
    return rows;
  },

  async getDetailById(bundleId: string, salonId: string): Promise<BundleDetail | null> {
    const bundle = await this.findById(bundleId, salonId);
    if (!bundle) return null;
    const services = await this.getBundleServices(bundleId);
    return { ...bundle, services };
  },
};