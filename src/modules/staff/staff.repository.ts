import pool from "../../config/database";
import { safeColumns } from "../../config/sql-columns";
import {
    CreateStaffAddressBody,
    CreateStaffBody,
    CreateEmergencyContactBody,
    CreateStaffLeaveBody,
    Staff,
    StaffAddress,
    StaffEmergencyContact,
    StaffLeave,
    StaffListQuery,
    UpdateStaffAddressBody,
    UpdateStaffBody,
    UpdateEmergencyContactBody,
    UpdateStaffLeaveBody,
} from "./staff.types";

// ─── Staff ────────────────────────────────────────────────────────────────────

export const staffRepository = {
    /**
     * Ids of every staff member in the salon who holds the Manager tier — via
     * the Roles & Permissions role (the real permission source) or the
     * permission_level column Add/Edit Staff and Import still write.
     */
    async listManagerIds(salonId: string, excludeStaffId?: string | null): Promise<string[]> {
        const { rows } = await pool.query(
            `SELECT s.id::text AS id
               FROM staff s
               LEFT JOIN roles r ON r.id = s.role_id
              WHERE s.salon_id = $1
                AND (LOWER(r.name) = 'manager' OR LOWER(s.permission_level) = 'manager')
                AND ($2::text IS NULL OR s.id::text <> $2)`,
            [salonId, excludeStaffId ?? null],
        );
        return rows.map((r: { id: string }) => r.id);
    },

    async findById(id: string, salonId: string): Promise<Staff | null> {
        const { rows } = await pool.query(
            `SELECT * FROM staff WHERE id = $1 AND salon_id = $2`,
            [id, salonId]
        );
        return rows[0] || null;
    },

    async list(salonId: string, q: StaffListQuery): Promise<{ data: Staff[]; total: number }> {
        const {
            page = 1, limit = 50, search, invitation_status,
            employment_type, is_active, branch_id, allow_calendar_bookings,
            sort_by = "created_at", sort_order = "DESC",
        } = q;

        const ALLOWED_SORT = ["first_name", "last_name", "email", "created_at", "invitation_status", "designation", "joined_date"];
        const safeSortBy = ALLOWED_SORT.includes(sort_by) ? sort_by : "created_at";
        const safeSortOrder = sort_order === "ASC" ? "ASC" : "DESC";

        // Staff list ordering, outermost key first:
        //
        //   1. Active before inactive — ALWAYS, whichever sort is chosen. A
        //      deactivated member belongs at the bottom of the list, not
        //      interleaved by join date or name. NULL counts as active, to
        //      match StaffListPage.tsx's own `member.is_active ?? true`
        //      (the column is nullable with a `true` default).
        //   2. Manager, then Staff, then no role assigned — but only for the
        //      default "Custom order" listing. Once someone explicitly picks
        //      "Name (A-Z)" or "Started at", that key has to win inside the
        //      active group, or their chosen sort looks broken.
        //   3. The requested (or default created_at DESC) column.
        //
        // `roles` is joined by the OUTER query, after this subquery has already
        // paginated — so the tier is read here with a correlated subquery
        // rather than dragging the join inside and changing what LIMIT counts.
        const hasExplicitSort = ALLOWED_SORT.includes(q.sort_by ?? "");
        const orderBy = [
            `COALESCE(is_active, TRUE) DESC`,
            ...(hasExplicitSort ? [] : [
                `CASE (SELECT r.name FROM roles r WHERE r.id = staff.role_id)
                        WHEN 'Manager' THEN 0 WHEN 'Staff' THEN 1 ELSE 2 END`,
            ]),
            `${safeSortBy} ${safeSortOrder}`,
        ].join(", ");

        // The same ordering restated for the OUTER query, which had no ORDER BY
        // of its own and so relied on the subquery's order surviving four LEFT
        // JOIN LATERALs — something Postgres does not actually guarantee. The
        // inner ORDER BY still decides WHICH rows this page contains (it drives
        // LIMIT/OFFSET); this one makes the order they come back in
        // deterministic. Written against the joined aliases, so the role tier
        // is a plain CASE on r.name instead of a second correlated subquery.
        const outerOrderBy = [
            `COALESCE(s.is_active, TRUE) DESC`,
            ...(hasExplicitSort ? [] : [
                `CASE r.name WHEN 'Manager' THEN 0 WHEN 'Staff' THEN 1 ELSE 2 END`,
            ]),
            `s.${safeSortBy} ${safeSortOrder}`,
        ].join(", ");

        const conditions: string[] = ["salon_id = $1"];
        const values: unknown[] = [salonId];
        let idx = 2;

        if (search) {
            conditions.push(`(first_name ILIKE $${idx} OR last_name ILIKE $${idx} OR email ILIKE $${idx})`);
            values.push(`%${search}%`);
            idx++;
        }
        if (invitation_status) { conditions.push(`invitation_status = $${idx}`); values.push(invitation_status); idx++; }
        if (employment_type) { conditions.push(`employment_type = $${idx}`); values.push(employment_type); idx++; }
        if (is_active !== undefined) { conditions.push(`is_active = $${idx}`); values.push(is_active); idx++; }
        if (branch_id) { conditions.push(`branch_id = $${idx}`); values.push(branch_id); idx++; }
        if (allow_calendar_bookings !== undefined) { conditions.push(`allow_calendar_bookings = $${idx}`); values.push(allow_calendar_bookings); idx++; }

        const where = conditions.join(" AND ");
        const offset = (page - 1) * limit;

        // Pickers/filters only need who to offer — id + display name. Same
        // filters, ordering and paging as the full query, none of its joins.
        if (q.fields === "select") {
            const [{ rows: data }, { rows: countRows }] = await Promise.all([
                pool.query(
                    `SELECT id, TRIM(CONCAT(first_name, ' ', COALESCE(last_name, ''))) AS name
                       FROM staff
                      WHERE ${where}
                      ORDER BY ${orderBy}
                      LIMIT $${idx} OFFSET $${idx + 1}`,
                    [...values, limit, offset]
                ),
                pool.query(`SELECT COUNT(*)::int AS total FROM staff WHERE ${where}`, values),
            ]);
            return { data: data as unknown as Staff[], total: countRows[0].total };
        }

        // The Staff list grid: the columns it renders plus the role/override
        // joins. No schedule / blocked_times aggregates (the heaviest part of
        // the full query), and no notes, address, custom_permissions, wage or
        // other detail columns — Edit Staff and the drawer load a member by id.
        if (q.fields === "list") {
            const [{ rows: data }, { rows: countRows }] = await Promise.all([
                pool.query(
                    `SELECT s.id, s.user_id, s.staff_code, s.first_name, s.last_name, s.email,
                            s.phone, s.phone_country_code, s.avatar_url, s.calendar_color,
                            s.designation, s.is_active, s.allow_calendar_bookings,
                            s.invitation_status, s.employment_type, s.joined_date, s.created_at,
                            s.branch_id, s.role_id, s.permission_level,
                            r.name AS role_name, ov_agg.has_overrides
                       FROM (
                         SELECT * FROM staff
                          WHERE ${where}
                          ORDER BY ${orderBy}
                          LIMIT $${idx} OFFSET $${idx + 1}
                       ) s
                       LEFT JOIN roles r ON r.id = s.role_id
                       LEFT JOIN LATERAL (
                         SELECT EXISTS(SELECT 1 FROM staff_permission_overrides spo WHERE spo.staff_id = s.id) AS has_overrides
                       ) ov_agg ON true
                      ORDER BY ${outerOrderBy}`,
                    [...values, limit, offset]
                ),
                pool.query(`SELECT COUNT(*)::int AS total FROM staff WHERE ${where}`, values),
            ]);
            return { data: data as unknown as Staff[], total: countRows[0].total };
        }

        const [{ rows: data }, { rows: countRows }] = await Promise.all([
            pool.query(
                `SELECT s.*, bt_agg.blocked_times, sch_agg.schedule, r.name AS role_name, ov_agg.has_overrides
                 FROM (
                   SELECT * FROM staff
                   WHERE ${where}
                   ORDER BY ${orderBy}
                   LIMIT $${idx} OFFSET $${idx + 1}
                 ) s
                 -- The staff list's "Role" column (StaffListPage.tsx,
                 -- RolesPermissionsPage.tsx's Individual Staff tab) needs the
                 -- actual Manager/Staff tier from the Roles & Permissions
                 -- system, not the dead s.permission_level column or a
                 -- nonexistent s.role field — same join users.repository.ts's
                 -- findByIdWithStaffPermissions already uses for /users/me.
                 LEFT JOIN roles r ON r.id = s.role_id
                 -- "Custom" badge on the Individual Staff tab — must reflect
                 -- the real staff_permission_overrides table (the new
                 -- per-key sparse override system), not the legacy
                 -- custom_permissions blob column, which is unrelated once a
                 -- staff member has a role_id and is on the new resolution
                 -- path (see staffHasPermission in permission.middleware.ts).
                 LEFT JOIN LATERAL (
                   SELECT EXISTS(SELECT 1 FROM staff_permission_overrides spo WHERE spo.staff_id = s.id) AS has_overrides
                 ) ov_agg ON true
                 LEFT JOIN LATERAL (
                   SELECT COALESCE(
                     json_agg(
                       json_build_object(
                         'id',         bt.id,
                         'staff_id',   bt.staff_id,
                         'date',       to_char(bt.date,       'YYYY-MM-DD'),
                         'start_time', to_char(bt.start_time, 'HH24:MI'),
                         'end_time',   to_char(bt.end_time,   'HH24:MI'),
                         'reason',     bt.reason
                       ) ORDER BY bt.date, bt.start_time
                     ) FILTER (WHERE bt.id IS NOT NULL),
                     '[]'::json
                   ) AS blocked_times
                   FROM blocked_times bt WHERE bt.staff_id = s.id
                 ) bt_agg ON true
                 LEFT JOIN LATERAL (
                   SELECT COALESCE(
                     json_agg(
                       json_build_object(
                         'day_of_week',  ss.day_of_week,
                         -- to_char formats the DATE column directly, sidestepping the
                         -- UTC-shift bug where node-postgres/JSON serialization of a raw
                         -- Date object could land the date on the wrong calendar day.
                         'date',         to_char(ss.date, 'YYYY-MM-DD'),
                         'start_time',   to_char(ss.start_time, 'HH24:MI'),
                         'end_time',     to_char(ss.end_time,   'HH24:MI'),
                         'is_available', ss.is_available,
                         'breaks',       ss.breaks
                       ) ORDER BY ss.date NULLS LAST, ss.day_of_week
                     ) FILTER (WHERE ss.id IS NOT NULL),
                     '[]'::json
                   ) AS schedule
                   FROM staff_schedules ss WHERE ss.staff_id = s.id
                 ) sch_agg ON true
                 ORDER BY ${outerOrderBy}`,
                [...values, limit, offset]
            ),
            pool.query(`SELECT COUNT(*)::int AS total FROM staff WHERE ${where}`, values),
        ]);

        return { data, total: countRows[0].total };
    },

    async findByEmail(salonId: string, email: string): Promise<Staff | null> {
        const { rows } = await pool.query(
            `SELECT * FROM staff WHERE salon_id = $1 AND email = $2`,
            [salonId, email]
        );
        return rows[0] || null;
    },

    async findByEmails(salonId: string, emails: string[]): Promise<Map<string, Staff>> {
        if (emails.length === 0) return new Map();
        const { rows } = await pool.query(
            `SELECT * FROM staff WHERE salon_id = $1 AND email = ANY($2)`,
            [salonId, emails]
        );
        const map = new Map<string, Staff>();
        for (const row of rows) {
            if (row.email) map.set(row.email.toLowerCase(), row);
        }
        return map;
    },

    async create(
        salonId: string,
        data: CreateStaffBody,
        passwordHash?: string | null,
        activateImmediately?: boolean
    ): Promise<Staff> {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');

            // is_active means "enabled in the system", independent of whether the
            // invitation has actually been accepted yet — a newly added staff
            // member should show as Active immediately, not wait on them setting
            // up login. Only an explicit `false` here (never currently passed by
            // any caller) opts a record out of that. invitation_status is the
            // separate, correct place to track pending-vs-accepted login setup.
            const isActive = activateImmediately !== false;
            const invitationStatus = activateImmediately ? "accepted" : "pending";
            const invitationAcceptedAt = activateImmediately ? new Date() : null;

            // Per-salon sequential Staff Code (STF-00001, STF-00002, ...) — same
            // pattern as sales' invoice_number: the UPDATE...RETURNING serializes
            // on the salon's own row via Postgres row-level locking, so concurrent
            // staff creations for the same salon never read the same sequence
            // number. If the code still collides (e.g. next_staff_seq drifted
            // behind reality), bump again and retry rather than failing outright.
            let staff: Staff | undefined;
            for (let attempt = 0; ; attempt++) {
                const { rows: seqRows } = await client.query(
                    `UPDATE salons SET next_staff_seq = next_staff_seq + 1
                     WHERE id = $1 RETURNING next_staff_seq - 1 AS seq`,
                    [salonId]
                );
                const seq = seqRows[0].seq;
                const staffCode = `STF-${String(seq).padStart(5, "0")}`;

                await client.query('SAVEPOINT staff_insert_attempt');
                try {
                    const { rows } = await client.query(
                        `INSERT INTO staff (
                    salon_id, first_name, last_name, email, phone, phone_country_code,
                    additional_phone, country, calendar_color, designation,
                    staff_external_id, employment_type, branch_id, employee_code,
                      staff_code,
                      experience_years, specialization, password_hash,
                      allow_calendar_bookings,
                      is_active, invitation_status,
                      invitation_accepted_at,
                      permission_level, custom_permissions,
                      joined_date,
                      gender, address, avatar_url
                    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28)
                    RETURNING *`,
                        [
                            salonId, data.first_name, data.last_name ?? null, data.email,
                            data.phone ?? null, data.phone_country_code ?? null,
                            data.additional_phone ?? null, data.country ?? null,
                            data.calendar_color ?? "blue", data.job_title ?? null,
                            data.staff_external_id ?? null, data.employment_type ?? null,
                            data.branch_id ?? null, data.employee_code ?? null,
                            staffCode,
                            data.experience_years ?? null, data.specialization ?? [],
                            passwordHash ?? null,
                            data.allow_calendar_bookings ?? true,
                            isActive,
                            invitationStatus,
                            invitationAcceptedAt,
                            data.permission_level ?? "low",
                            data.custom_permissions ?? null,
                            data.joined_date ?? null,
                            data.gender ?? null,
                            data.address ?? null,
                            data.avatar_url ?? null,
                        ]
                    );
                    await client.query('RELEASE SAVEPOINT staff_insert_attempt');
                    staff = rows[0];
                    break;
                } catch (insertErr: any) {
                    await client.query('ROLLBACK TO SAVEPOINT staff_insert_attempt');
                    const isStaffCodeCollision = insertErr?.code === '23505'
                        && insertErr?.constraint === 'idx_staff_staff_code_salon_uq';
                    if (!isStaffCodeCollision || attempt >= 5) throw insertErr;
                    // Retry with a fresh sequence number — the loop's next
                    // iteration re-reads/re-increments next_staff_seq.
                }
            }

            await client.query('COMMIT');
            return staff!;
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
    },

    async updateDateFields(id: string, salonId: string, data: {
        joined_date?: string | null;
    }): Promise<void> {
        await pool.query(
            `UPDATE staff SET joined_date = $1 WHERE id = $2 AND salon_id = $3`,
            [data.joined_date ?? null, id, salonId]
        );
    },

    async update(id: string, salonId: string, patch: UpdateStaffBody, passwordHash?: string | null): Promise<Staff> {
        // Maps UpdateStaffBody keys to actual DB column names (job_title → designation)
        // 'password' is excluded here — handled via the passwordHash param
        const COLUMN_MAP: Record<string, string> = {
            first_name: "first_name",
            email: "email",
            last_name: "last_name",
            phone: "phone",
            phone_country_code: "phone_country_code",
            additional_phone: "additional_phone",
            country: "country",
            calendar_color: "calendar_color",
            job_title: "designation",
            staff_external_id: "staff_external_id",
            employment_type: "employment_type",
            branch_id: "branch_id",
            employee_code: "employee_code",
            experience_years: "experience_years",
            specialization: "specialization",
            allow_calendar_bookings: "allow_calendar_bookings",
            custom_permissions: "custom_permissions",
            permission_level: "permission_level",
            joined_date: "joined_date",
            gender: "gender",
            address: "address",
            avatar_url: "avatar_url",
        };

        const entries = (Object.keys(patch) as (keyof UpdateStaffBody)[])
            .filter((k) => k in COLUMN_MAP)
            .map((k) => [COLUMN_MAP[k as string], (patch as any)[k]] as [string, unknown]);

        if (passwordHash !== undefined && passwordHash !== null) {
            entries.push(["password_hash", passwordHash]);
        }

        if (entries.length === 0) {
            const { rows } = await pool.query(`SELECT * FROM staff WHERE id = $1 AND salon_id = $2`, [id, salonId]);
            return rows[0];
        }

        const setParts = entries.map(([col], i) => `${col} = $${i + 1}`);
        const values: unknown[] = entries.map(([, val]) => val);
        setParts.push(`updated_at = NOW()`);
        values.push(id, salonId);

        const { rows } = await pool.query(
            `UPDATE staff SET ${setParts.join(", ")} WHERE id = $${values.length - 1} AND salon_id = $${values.length} RETURNING *`,
            values
        );
        return rows[0];
    },

    async activateDirectly(id: string): Promise<void> {
        await pool.query(
            `UPDATE staff SET is_active = true, invitation_status = 'accepted', invitation_accepted_at = NOW(), updated_at = NOW() WHERE id = $1`,
            [id]
        );
    },

    async activate(id: string, salonId: string): Promise<boolean> {
        const { rowCount } = await pool.query(
            `UPDATE staff SET is_active = true, updated_at = NOW() WHERE id = $1 AND salon_id = $2`,
            [id, salonId]
        );
        return (rowCount ?? 0) > 0;
    },

    async deactivate(id: string, salonId: string): Promise<boolean> {
        const { rowCount } = await pool.query(
            `UPDATE staff SET is_active = false, updated_at = NOW() WHERE id = $1 AND salon_id = $2`,
            [id, salonId]
        );
        return (rowCount ?? 0) > 0;
    },

    async delete(id: string, salonId: string): Promise<boolean> {
        const { rowCount } = await pool.query(
            `DELETE FROM staff WHERE id = $1 AND salon_id = $2`,
            [id, salonId]
        );
        return (rowCount ?? 0) > 0;
    },

    // One UPDATE ... FROM (VALUES ...) rather than N round trips per staff
    // member, same pattern as the coupons bulk-create's collision check.
    // `salon_id = $N` in the WHERE is the actual tenant guard — an id for a
    // different salon (or a stale/deleted one) is just silently skipped
    // rather than erroring, since a caller reordering their own roster has no
    // way to have a foreign id in the list in the first place.
    async updateSchedulerOrder(salonId: string, staffIds: string[]): Promise<void> {
        if (staffIds.length === 0) return;
        const values = staffIds.map((_, i) => `($${i * 2 + 1}::uuid, $${i * 2 + 2}::int)`).join(", ");
        const params = staffIds.flatMap((id, i) => [id, i]);
        await pool.query(
            `UPDATE staff AS s SET scheduler_order = v.ord, updated_at = NOW()
             FROM (VALUES ${values}) AS v(id, ord)
             WHERE s.id = v.id AND s.salon_id = $${staffIds.length * 2 + 1}`,
            [...params, salonId]
        );
    },

    async exportForDownload(salonId: string, q: Omit<StaffListQuery, "page" | "limit">): Promise<Record<string, unknown>[]> {
        const {
            search, invitation_status, employment_type, is_active, branch_id,
            sort_by = "first_name", sort_order = "ASC",
        } = q;

        const ALLOWED_SORT = ["first_name", "last_name", "email", "created_at", "invitation_status", "designation"];
        const safeSortBy = ALLOWED_SORT.includes(sort_by ?? "") ? sort_by : "first_name";
        const safeSortOrder = sort_order === "DESC" ? "DESC" : "ASC";

        const conditions: string[] = ["salon_id = $1"];
        const values: unknown[] = [salonId];
        let idx = 2;

        if (search) {
            conditions.push(`(first_name ILIKE $${idx} OR last_name ILIKE $${idx} OR email ILIKE $${idx})`);
            values.push(`%${search}%`);
            idx++;
        }
        if (invitation_status) { conditions.push(`invitation_status = $${idx}`); values.push(invitation_status); idx++; }
        if (employment_type) { conditions.push(`employment_type = $${idx}`); values.push(employment_type); idx++; }
        if (is_active !== undefined) { conditions.push(`is_active = $${idx}`); values.push(is_active); idx++; }
        if (branch_id) { conditions.push(`branch_id = $${idx}`); values.push(branch_id); idx++; }

        const where = conditions.join(" AND ");

        const { rows } = await pool.query(
            `SELECT
                first_name,
                last_name,
                email,
                phone,
                phone_country_code,
                additional_phone,
                employee_code,
                designation,
                employment_type,
                is_active,
                invitation_status,
                branch_id,
                country,
                calendar_color,
                experience_years,
                specialization,
                commission_type,
                commission_value,
                joined_date,
                start_date_day,
                start_date_month,
                start_year,
                end_date_day,
                end_date_month,
                end_year,
                staff_external_id,
                notes,
                created_at
             FROM staff
             WHERE ${where}
             ORDER BY ${safeSortBy} ${safeSortOrder}`,
            values
        );
        return rows;
    },

    async linkUserToStaff(staffId: string, userId: string, firstName: string, lastName?: string): Promise<void> {
        await pool.query(
            `UPDATE staff SET user_id = $1, first_name = COALESCE($2, first_name), last_name = COALESCE($3, last_name), updated_at = NOW() WHERE id = $4`,
            [userId, firstName, lastName || null, staffId]
        );
    },
};

// ─── Address ──────────────────────────────────────────────────────────────────

export const staffAddressRepository = {
    async listByStaffId(staffId: string): Promise<StaffAddress[]> {
        const { rows } = await pool.query(
            `SELECT * FROM staff_addresses WHERE staff_id = $1 ORDER BY created_at DESC`, [staffId]
        );
        return rows;
    },

    async findById(id: string, staffId: string): Promise<StaffAddress | null> {
        const { rows } = await pool.query(
            `SELECT * FROM staff_addresses WHERE id = $1 AND staff_id = $2`, [id, staffId]
        );
        return rows[0] || null;
    },

    async create(staffId: string, data: CreateStaffAddressBody): Promise<StaffAddress> {
        const { rows } = await pool.query(
            `INSERT INTO staff_addresses (staff_id, address_name, address) VALUES ($1,$2,$3) RETURNING *`,
            [staffId, data.address_name, data.address]
        );
        return rows[0];
    },

    async update(id: string, staffId: string, body: UpdateStaffAddressBody): Promise<StaffAddress | null> {
        const patch = safeColumns(body, { block: ["id", "staff_id", "created_at", "updated_at"] });
        const keys = Object.keys(patch) as (keyof UpdateStaffAddressBody)[];
        if (keys.length === 0) return this.findById(id, staffId);

        const setParts: string[] = [];
        const values: unknown[] = [];
        keys.forEach((k, i) => { setParts.push(`${k} = $${i + 1}`); values.push((patch as any)[k]); });
        setParts.push(`updated_at = NOW()`);
        values.push(id, staffId);

        const { rows } = await pool.query(
            `UPDATE staff_addresses SET ${setParts.join(", ")} WHERE id = $${values.length - 1} AND staff_id = $${values.length} RETURNING *`,
            values
        );
        return rows[0] || null;
    },

    async delete(id: string, staffId: string): Promise<boolean> {
        const { rowCount } = await pool.query(
            `DELETE FROM staff_addresses WHERE id = $1 AND staff_id = $2`, [id, staffId]
        );
        return (rowCount ?? 0) > 0;
    },
};

// ─── Emergency Contact ────────────────────────────────────────────────────────

export const staffEmergencyContactRepository = {
    async listByStaffId(staffId: string): Promise<StaffEmergencyContact[]> {
        const { rows } = await pool.query(
            `SELECT * FROM staff_emergency_contacts WHERE staff_id = $1 ORDER BY created_at DESC`, [staffId]
        );
        return rows;
    },

    async findById(id: string, staffId: string): Promise<StaffEmergencyContact | null> {
        const { rows } = await pool.query(
            `SELECT * FROM staff_emergency_contacts WHERE id = $1 AND staff_id = $2`, [id, staffId]
        );
        return rows[0] || null;
    },

    async create(staffId: string, data: CreateEmergencyContactBody): Promise<StaffEmergencyContact> {
        const { rows } = await pool.query(
            `INSERT INTO staff_emergency_contacts (staff_id, full_name, relationship, email, phone_country_code, phone_number)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
            [staffId, data.full_name, data.relationship, data.email ?? null, data.phone_country_code ?? null, data.phone_number]
        );
        return rows[0];
    },

    async update(id: string, staffId: string, body: UpdateEmergencyContactBody): Promise<StaffEmergencyContact | null> {
        const patch = safeColumns(body, { block: ["id", "staff_id", "created_at", "updated_at"] });
        const keys = Object.keys(patch) as (keyof UpdateEmergencyContactBody)[];
        if (keys.length === 0) return this.findById(id, staffId);

        const setParts: string[] = [];
        const values: unknown[] = [];
        keys.forEach((k, i) => { setParts.push(`${k} = $${i + 1}`); values.push((patch as any)[k]); });
        setParts.push(`updated_at = NOW()`);
        values.push(id, staffId);

        const { rows } = await pool.query(
            `UPDATE staff_emergency_contacts SET ${setParts.join(", ")} WHERE id = $${values.length - 1} AND staff_id = $${values.length} RETURNING *`,
            values
        );
        return rows[0] || null;
    },

    async delete(id: string, staffId: string): Promise<boolean> {
        const { rowCount } = await pool.query(
            `DELETE FROM staff_emergency_contacts WHERE id = $1 AND staff_id = $2`, [id, staffId]
        );
        return (rowCount ?? 0) > 0;
    },
};

// ─── Leaves ───────────────────────────────────────────────────────────────────

export const staffLeavesRepository = {
    /**
     * Every leave of the salon's staff overlapping [from, to] (either end optional), with the staff member's name.
     * Two sources: the leaves table, and the days off set on the Scheduled Shifts page (Add Time Off / Manage Day Off), which
     * are saved as a date-specific, not-available row in staff_schedules (a "Blocked" day is not a leave). Dates are returned as
     * YYYY-MM-DD text so the viewer's timezone can never shift them a day.
     */
    async listBySalon(salonId: string, from?: string, to?: string) {
        const values: unknown[] = [salonId];
        const leaveCond: string[] = [];
        const schedCond: string[] = [];
        if (from) { values.push(from); leaveCond.push(`sl.end_date::date >= $${values.length}::date`); schedCond.push(`ss.date >= $${values.length}::date`); }
        if (to) { values.push(to); leaveCond.push(`sl.start_date::date <= $${values.length}::date`); schedCond.push(`ss.date <= $${values.length}::date`); }
        const andLeave = leaveCond.length ? " AND " + leaveCond.join(" AND ") : "";
        const andSched = schedCond.length ? " AND " + schedCond.join(" AND ") : "";
        const { rows } = await pool.query(
            `SELECT * FROM (
               SELECT sl.id::text AS id, sl.staff_id,
                      TRIM(COALESCE(st.first_name, '') || ' ' || COALESCE(st.last_name, '')) AS staff_name,
                      COALESCE(st.designation, '') AS staff_role,
                      sl.leave_type, sl.status, sl.reason,
                      to_char(sl.start_date::date, 'YYYY-MM-DD') AS start_date,
                      to_char(sl.end_date::date, 'YYYY-MM-DD') AS end_date,
                      (sl.end_date::date - sl.start_date::date + 1) AS days,
                      sl.created_at
               FROM staff_leaves sl
               JOIN staff st ON st.id = sl.staff_id
               WHERE st.salon_id = $1${andLeave}
               UNION ALL
               SELECT ss.id::text AS id, ss.staff_id,
                      TRIM(COALESCE(st.first_name, '') || ' ' || COALESCE(st.last_name, '')) AS staff_name,
                      COALESCE(st.designation, '') AS staff_role,
                      'dayoff' AS leave_type, 'approved' AS status, NULLIF(ss.notes, '') AS reason,
                      to_char(ss.date, 'YYYY-MM-DD') AS start_date,
                      to_char(ss.date, 'YYYY-MM-DD') AS end_date,
                      1 AS days,
                      ss.created_at
               FROM staff_schedules ss
               JOIN staff st ON st.id = ss.staff_id
               WHERE st.salon_id = $1 AND ss.date IS NOT NULL AND ss.is_available = false
                 AND COALESCE(ss.notes, '') <> 'Blocked'${andSched}
                 AND NOT EXISTS (
                   SELECT 1 FROM staff_leaves x
                   WHERE x.staff_id = ss.staff_id AND x.start_date::date <= ss.date AND x.end_date::date >= ss.date
                 )
             ) u
             ORDER BY u.start_date DESC, u.staff_name`,
            values
        );
        return rows;
    },

    async listByStaffId(staffId: string, from?: string, to?: string): Promise<StaffLeave[]> {
        const conditions = ["staff_id = $1"];
        const values: unknown[] = [staffId];
        let idx = 2;

        if (from) { conditions.push(`end_date >= $${idx}`); values.push(from); idx++; }
        if (to) { conditions.push(`start_date <= $${idx}`); values.push(to); idx++; }

        const { rows } = await pool.query(
            `SELECT * FROM staff_leaves WHERE ${conditions.join(" AND ")} ORDER BY start_date DESC`, values
        );
        return rows;
    },

    async findById(id: string, staffId: string): Promise<StaffLeave | null> {
        const { rows } = await pool.query(
            `SELECT * FROM staff_leaves WHERE id = $1 AND staff_id = $2`, [id, staffId]
        );
        return rows[0] || null;
    },

    async create(staffId: string, data: CreateStaffLeaveBody): Promise<StaffLeave> {
        const { rows } = await pool.query(
            `INSERT INTO staff_leaves (staff_id, start_date, end_date, leave_type, status, reason)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
            [staffId, data.start_date, data.end_date, data.leave_type, data.status ?? "pending", data.reason ?? null]
        );
        return rows[0];
    },

    async update(id: string, staffId: string, body: UpdateStaffLeaveBody): Promise<StaffLeave | null> {
        const patch = safeColumns(body, { block: ["id", "staff_id", "created_at", "updated_at"] });
        const keys = Object.keys(patch) as (keyof UpdateStaffLeaveBody)[];
        if (keys.length === 0) return this.findById(id, staffId);

        const setParts: string[] = [];
        const values: unknown[] = [];
        keys.forEach((k, i) => { setParts.push(`${k} = $${i + 1}`); values.push((patch as any)[k]); });
        values.push(id, staffId);

        const { rows } = await pool.query(
            `UPDATE staff_leaves SET ${setParts.join(", ")} WHERE id = $${values.length - 1} AND staff_id = $${values.length} RETURNING *`,
            values
        );
        return rows[0] || null;
    },

    async delete(id: string, staffId: string): Promise<boolean> {
        const { rowCount } = await pool.query(
            `DELETE FROM staff_leaves WHERE id = $1 AND staff_id = $2`, [id, staffId]
        );
        return (rowCount ?? 0) > 0;
    },
};