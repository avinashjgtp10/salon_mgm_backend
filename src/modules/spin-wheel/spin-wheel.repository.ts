import { PoolClient } from "pg";
import pool from "../../config/database";

type Db = Pick<PoolClient, "query">;

// Dates are read as text so a DATE never shifts a day through the server's time zone.
const CAMPAIGN_COLUMNS = `
    c.id, c.salon_id, c.name, c.slug, c.description, c.heading, c.banner_url, c.terms, c.status,
    c.start_date::text AS start_date, c.end_date::text AS end_date, c.allow_existing_clients, c.usable_from,
    c.expiry_type, c.expiry_date::text AS expiry_date, c.expiry_days, c.created_at, c.updated_at`;

const ENTRY_COLUMNS = `
    e.id, e.campaign_id, e.salon_id, e.reward_id, e.client_id, e.is_new_client, e.name, e.phone_country_code,
    e.phone_number, e.email, e.kind, e.label, e.value, e.applies_to, e.item_ids, e.item_name,
    to_jsonb(e) -> 'category_ids' AS category_ids,
    e.min_bill, e.max_discount, e.code, e.valid_from::text AS valid_from,
    e.expires_at::text AS expires_at, e.status, e.redeemed_at, e.redeemed_appointment_id, e.redeemed_amount, e.created_at`;

const toNumber = (v: unknown) => (v === null || v === undefined ? null : Number(v));

// pg returns NUMERIC as text.
const mapReward = (r: any) => ({
    ...r,
    value: Number(r.value) || 0,
    probability: Number(r.probability) || 0,
    min_bill: Number(r.min_bill) || 0,
    max_discount: toNumber(r.max_discount),
    applies_to: r.applies_to ?? "bill",
    item_ids: Array.isArray(r.item_ids) ? r.item_ids : [],
    category_ids: Array.isArray(r.category_ids) ? r.category_ids : [],
});

const mapEntry = (r: any) => ({
    ...r,
    value: Number(r.value) || 0,
    min_bill: Number(r.min_bill) || 0,
    max_discount: toNumber(r.max_discount),
    redeemed_amount: toNumber(r.redeemed_amount),
    item_ids: Array.isArray(r.item_ids) ? r.item_ids : [],
    category_ids: Array.isArray(r.category_ids) ? r.category_ids : [],
});

const REWARD_FIELDS = [
    "label", "kind", "value", "applies_to", "item_ids", "item_name", "probability", "stock",
    "min_bill", "max_discount", "color", "sort_order", "is_active", "category_ids", "image_url",
] as const;

const JSON_FIELDS = new Set(["item_ids", "category_ids"]);

const CAMPAIGN_FIELDS = [
    "name", "description", "heading", "banner_url", "terms", "start_date", "end_date", "allow_existing_clients",
    "usable_from", "expiry_type", "expiry_date", "expiry_days",
] as const;

export const spinWheelRepository = {
    /** The salon's services or products that are in any of these categories right now. */
    async itemIdsInCategories(salonId: string, type: "service" | "product", categoryIds: string[]): Promise<string[]> {
        const table = type === "product" ? "products" : "services";
        const { rows } = await pool.query(
            `SELECT id::text AS id FROM ${table} WHERE salon_id = $1 AND category_id::text = ANY($2::text[])`,
            [salonId, categoryIds],
        );
        return rows.map((r) => r.id);
    },

    async list(salonId: string) {
        const { rows } = await pool.query(
            `SELECT ${CAMPAIGN_COLUMNS},
                    COUNT(e.id)::int AS spins,
                    COUNT(e.id) FILTER (WHERE e.status <> 'no_prize')::int AS winners,
                    COUNT(e.id) FILTER (WHERE e.status = 'redeemed')::int AS redeemed,
                    COUNT(e.id) FILTER (WHERE e.is_new_client)::int AS new_clients
               FROM spin_campaigns c
               LEFT JOIN spin_entries e ON e.campaign_id = c.id
              WHERE c.salon_id = $1 AND c.deleted_at IS NULL
              GROUP BY c.id
              ORDER BY c.created_at DESC`,
            [salonId],
        );
        return rows;
    },

    async findById(id: string, salonId: string, db: Db = pool) {
        const { rows } = await db.query(
            `SELECT ${CAMPAIGN_COLUMNS} FROM spin_campaigns c WHERE c.id = $1 AND c.salon_id = $2 AND c.deleted_at IS NULL`,
            [id, salonId],
        );
        return rows[0] ?? null;
    },

    /** A salon runs one campaign at a time: is there a draft, or a published one that hasn't ended? */
    async hasOpenCampaign(db: Db, salonId: string, today: string, exceptId: string | null = null) {
        // Held to the end of the transaction, so two people can't both create one.
        await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`spin-campaign:${salonId}`]);
        const { rows } = await db.query(
            `SELECT 1 FROM spin_campaigns
              WHERE salon_id = $1 AND deleted_at IS NULL AND ($3::uuid IS NULL OR id <> $3)
                AND (status = 'draft' OR (status IN ('active','paused') AND end_date >= $2::date))
              LIMIT 1`,
            [salonId, today, exceptId],
        );
        return rows.length > 0;
    },

    async findBySlug(slug: string) {
        const { rows } = await pool.query(
            `SELECT ${CAMPAIGN_COLUMNS}, s.business_name, s.logo_url, s.phone AS salon_phone, s.country AS salon_country
               FROM spin_campaigns c
               JOIN salons s ON s.id = c.salon_id
              WHERE c.slug = $1 AND c.deleted_at IS NULL`,
            [slug],
        );
        return rows[0] ?? null;
    },

    async listRewards(campaignId: string, db: Db = pool) {
        const { rows } = await db.query(
            `SELECT * FROM spin_campaign_rewards WHERE campaign_id = $1 AND is_active ORDER BY sort_order, id`,
            [campaignId],
        );
        return rows.map(mapReward);
    },

    async create(db: Db, salonId: string, slug: string, userId: string, data: Record<string, any>) {
        const columns = ["salon_id", "slug", "created_by", ...CAMPAIGN_FIELDS];
        const values = [salonId, slug, userId, ...CAMPAIGN_FIELDS.map((f) => data[f])];
        const { rows } = await db.query(
            `INSERT INTO spin_campaigns (${columns.join(",")}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(",")}) RETURNING id`,
            values,
        );
        return rows[0].id as string;
    },

    async update(db: Db, id: string, salonId: string, data: Record<string, any>) {
        const sets = CAMPAIGN_FIELDS.map((f, i) => `${f} = $${i + 3}`).join(", ");
        await db.query(
            `UPDATE spin_campaigns SET ${sets}, updated_at = NOW() WHERE id = $1 AND salon_id = $2`,
            [id, salonId, ...CAMPAIGN_FIELDS.map((f) => data[f])],
        );
    },

    /** Updates the slices sent with an id, adds the new ones, and switches off any left out (kept for history). */
    async saveRewards(db: Db, campaignId: string, rewards: Record<string, any>[]) {
        const kept: string[] = [];
        for (const reward of rewards) {
            const values = REWARD_FIELDS.map((f) => (JSON_FIELDS.has(f) ? JSON.stringify(reward[f] ?? []) : reward[f]));
            if (reward.id) {
                const sets = REWARD_FIELDS.map((f, i) => `${f} = $${i + 3}`).join(", ");
                const { rowCount } = await db.query(
                    `UPDATE spin_campaign_rewards SET ${sets} WHERE id = $1 AND campaign_id = $2`,
                    [reward.id, campaignId, ...values],
                );
                if (rowCount) { kept.push(reward.id); continue; }
            }
            const columns = ["campaign_id", ...REWARD_FIELDS];
            const { rows } = await db.query(
                `INSERT INTO spin_campaign_rewards (${columns.join(",")}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(",")}) RETURNING id`,
                [campaignId, ...values],
            );
            kept.push(rows[0].id);
        }
        await db.query(
            `UPDATE spin_campaign_rewards SET is_active = FALSE WHERE campaign_id = $1 AND NOT (id = ANY($2::uuid[]))`,
            [campaignId, kept],
        );
    },

    async setStatus(id: string, salonId: string, status: string) {
        await pool.query(
            `UPDATE spin_campaigns SET status = $3, updated_at = NOW() WHERE id = $1 AND salon_id = $2`,
            [id, salonId, status],
        );
    },

    async softDelete(id: string, salonId: string) {
        await pool.query(
            `UPDATE spin_campaigns SET deleted_at = NOW(), status = 'completed', updated_at = NOW() WHERE id = $1 AND salon_id = $2`,
            [id, salonId],
        );
    },

    async analytics(campaignId: string, salonId: string, today: string) {
        const totals = await pool.query(
            `SELECT COUNT(*)::int AS spins,
                    COUNT(*) FILTER (WHERE is_new_client)::int AS new_clients,
                    COUNT(*) FILTER (WHERE status <> 'no_prize')::int AS winners,
                    COUNT(*) FILTER (WHERE status = 'redeemed')::int AS redeemed,
                    COUNT(*) FILTER (WHERE status = 'available' AND expires_at >= $3::date)::int AS unused,
                    COUNT(*) FILTER (WHERE status = 'available' AND expires_at < $3::date)::int AS expired,
                    COALESCE(SUM(redeemed_amount) FILTER (WHERE status = 'redeemed'), 0)::float AS discount_given
               FROM spin_entries WHERE campaign_id = $1 AND salon_id = $2`,
            [campaignId, salonId, today],
        );
        const revenue = await pool.query(
            `SELECT COALESCE(SUM(s.total_amount), 0)::float AS revenue
               FROM sales s
              WHERE s.salon_id = $2 AND s.appointment_id IN (
                    SELECT redeemed_appointment_id FROM spin_entries
                     WHERE campaign_id = $1 AND salon_id = $2 AND status = 'redeemed')`,
            [campaignId, salonId],
        );
        const rewards = await pool.query(
            `SELECT r.id, r.label, r.kind, r.stock, r.is_active, r.color,
                    COUNT(e.id)::int AS won,
                    COUNT(e.id) FILTER (WHERE e.status = 'redeemed')::int AS redeemed
               FROM spin_campaign_rewards r
               LEFT JOIN spin_entries e ON e.reward_id = r.id
              WHERE r.campaign_id = $1
              GROUP BY r.id
             HAVING r.is_active OR COUNT(e.id) > 0
              ORDER BY r.sort_order, r.id`,
            [campaignId],
        );
        return { ...totals.rows[0], revenue: revenue.rows[0].revenue, rewards: rewards.rows };
    },

    async listEntries(campaignId: string, salonId: string, opts: { status?: string; search?: string; limit: number; offset: number; today: string }) {
        const where = ["e.campaign_id = $1", "e.salon_id = $2"];
        const params: any[] = [campaignId, salonId];
        if (opts.status === "redeemed" || opts.status === "no_prize") {
            params.push(opts.status);
            where.push(`e.status = $${params.length}`);
        } else if (opts.status === "unused" || opts.status === "expired") {
            params.push(opts.today);
            where.push(`e.status = 'available' AND e.expires_at ${opts.status === "unused" ? ">=" : "<"} $${params.length}::date`);
        }
        if (opts.search) {
            params.push(`%${opts.search}%`);
            where.push(`(e.name ILIKE $${params.length} OR e.phone_number ILIKE $${params.length} OR e.code ILIKE $${params.length})`);
        }
        const filter = where.join(" AND ");
        const count = await pool.query(`SELECT COUNT(*)::int AS total FROM spin_entries e WHERE ${filter}`, params);
        const { rows } = await pool.query(
            `SELECT ${ENTRY_COLUMNS} FROM spin_entries e WHERE ${filter}
              ORDER BY e.created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
            [...params, opts.limit, opts.offset],
        );
        return { entries: rows.map(mapEntry), total: count.rows[0].total as number };
    },

    // ── Spinning ──────────────────────────────────────────────────────────────
    async findEntryByPhone(campaignId: string, phoneKey: string, db: Db = pool) {
        const { rows } = await db.query(
            `SELECT ${ENTRY_COLUMNS} FROM spin_entries e WHERE e.campaign_id = $1 AND e.phone_key = $2`,
            [campaignId, phoneKey],
        );
        return rows[0] ? mapEntry(rows[0]) : null;
    },

    /** Serialises spins of one campaign, so two people can't both take the last prize in stock. */
    async lockCampaign(db: Db, campaignId: string) {
        await db.query(`SELECT id FROM spin_campaigns WHERE id = $1 FOR UPDATE`, [campaignId]);
    },

    async insertEntry(db: Db, data: Record<string, any>) {
        const columns = Object.keys(data);
        const values = columns.map((c) => (JSON_FIELDS.has(c) ? JSON.stringify(data[c] ?? []) : data[c]));
        const { rows } = await db.query(
            `INSERT INTO spin_entries (${columns.join(",")}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(",")}) RETURNING id`,
            values,
        );
        if (data.reward_id) await db.query(`UPDATE spin_campaign_rewards SET won_count = won_count + 1 WHERE id = $1`, [data.reward_id]);
        return rows[0].id as string;
    },

    // ── Checkout ──────────────────────────────────────────────────────────────
    async listClientRewards(salonId: string, clientId: string, today: string) {
        const { rows } = await pool.query(
            `SELECT ${ENTRY_COLUMNS}, c.name AS campaign_name
               FROM spin_entries e JOIN spin_campaigns c ON c.id = e.campaign_id
              WHERE e.salon_id = $1 AND e.client_id = $2 AND e.status = 'available' AND e.expires_at >= $3::date
              ORDER BY e.expires_at, e.created_at`,
            [salonId, clientId, today],
        );
        return rows.map(mapEntry);
    },

    async findEntry(id: string, salonId: string) {
        const { rows } = await pool.query(`SELECT ${ENTRY_COLUMNS} FROM spin_entries e WHERE e.id = $1 AND e.salon_id = $2`, [id, salonId]);
        return rows[0] ? mapEntry(rows[0]) : null;
    },

    /** Every spin of the salon's campaigns made between two salon-local days, with the bill it was redeemed on. */
    async report(salonId: string, from: string, to: string, timeZone: string) {
        const { rows } = await pool.query(
            `SELECT ${ENTRY_COLUMNS}, c.name AS campaign_name,
                    to_char(e.created_at AT TIME ZONE $4, 'YYYY-MM-DD HH24:MI') AS spun_at,
                    to_char(e.redeemed_at AT TIME ZONE $4, 'YYYY-MM-DD HH24:MI') AS redeemed_on,
                    bill.invoice_number, bill.amount AS bill_amount
               FROM spin_entries e
               JOIN spin_campaigns c ON c.id = e.campaign_id
               LEFT JOIN LATERAL (
                    SELECT string_agg(s.invoice_number::text, ', ') AS invoice_number, SUM(s.total_amount) AS amount
                      FROM sales s
                     WHERE s.salon_id = e.salon_id AND s.appointment_id = e.redeemed_appointment_id
               ) bill ON e.redeemed_appointment_id IS NOT NULL
              WHERE e.salon_id = $1 AND (e.created_at AT TIME ZONE $4)::date BETWEEN $2::date AND $3::date
              ORDER BY e.created_at DESC
              LIMIT 20000`,
            [salonId, from, to, timeZone],
        );
        return rows.map((r) => ({ ...mapEntry(r), bill_amount: toNumber(r.bill_amount) }));
    },

    async findRedeemedForBill(appointmentId: string, salonId: string) {
        const { rows } = await pool.query(
            `SELECT ${ENTRY_COLUMNS} FROM spin_entries e WHERE e.redeemed_appointment_id = $1 AND e.salon_id = $2 AND e.status = 'redeemed'`,
            [appointmentId, salonId],
        );
        return rows[0] ? mapEntry(rows[0]) : null;
    },

    async claim(id: string, salonId: string, appointmentId: string, amount: number) {
        const { rowCount } = await pool.query(
            `UPDATE spin_entries SET status = 'redeemed', redeemed_at = NOW(), redeemed_appointment_id = $3, redeemed_amount = $4
              WHERE id = $1 AND salon_id = $2 AND status = 'available'`,
            [id, salonId, appointmentId, amount],
        );
        return !!rowCount;
    },

    async release(appointmentId: string) {
        const { rowCount } = await pool.query(
            `UPDATE spin_entries SET status = 'available', redeemed_at = NULL, redeemed_appointment_id = NULL, redeemed_amount = NULL
              WHERE redeemed_appointment_id = $1 AND status = 'redeemed'`,
            [appointmentId],
        );
        return rowCount ?? 0;
    },

    async hasPayment(appointmentId: string) {
        const { rows } = await pool.query(
            `SELECT 1 FROM payments WHERE appointment_id = $1 AND status IN ('partial','completed') LIMIT 1`,
            [appointmentId],
        );
        return rows.length > 0;
    },
};
