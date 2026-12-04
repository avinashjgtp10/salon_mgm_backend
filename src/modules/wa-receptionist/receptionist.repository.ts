import pool from "../../config/database";
import { clientPhoneKeySql } from "../clients/clients.phone";
import type { HoursSlot } from "./receptionist.rules";

// Tables live in Migration/add_wa_receptionist.sql — run by hand, never auto-created.

export type ReceptionistSettings = { enabled: boolean; reply_mode: "closed_only" | "always"; booking_enabled?: boolean; followup_enabled?: boolean; faq?: string | null };

/** A booking, or a change to one, that the client is part-way through. `staffId` null or missing = any available stylist. */
export type BookingDraft = {
    step: "collect" | "confirm";
    kind?: "new" | "cancel" | "reschedule"; // missing = new
    appointmentId?: string; // the client's booking being cancelled or moved
    currentAt?: string; // its start time when the client was shown it
    choices?: string[]; // numbered list the client was asked to pick from
    serviceChoices?: string[]; // service ids in the numbered list of services the client was shown
    serviceMisses?: number; // times in a row nothing in the catalogue matched
    asking?: "stylist" | "details" | "address"; // the question just asked, so a short answer is understood
    home?: boolean; // a Home Service: home services and prices only
    homeAddress?: string; // typed by the client, never written by the model
    timeAsked?: boolean; // the time was asked on its own or free times were shown, so don't ask for it again
    period?: DayPart | "any";
    serviceId?: string;
    date?: string; // YYYY-MM-DD, salon-local
    time?: string; // "2:30 PM", exactly as the availability list writes it
    staffId?: string | null;
    clientName?: string;
};
export type DayPart = "morning" | "afternoon" | "evening";
const DRAFT_MINUTES = 30;
export type PauseReason = "staff" | "complaint" | "payment" | "human" | "handoff" | "limit" | "stop";
export type ChatState = { paused: boolean; pause_reason?: PauseReason | null; manual_resume_only: boolean; quiet_expired: boolean; introduced: boolean };
export type Claim = { status: "claimed"; id: string } | { status: "duplicate" | "chat_limit" | "salon_limit" };

export const receptionistRepository = {
    /** null when the salon has no row, or the migration hasn't been run yet. */
    async getSettings(salonId: string): Promise<ReceptionistSettings | null> {
        try {
            // SELECT *: booking_enabled only exists once the stage-2 migration has run.
            const { rows } = await pool.query(`SELECT * FROM wa_receptionist_settings WHERE salon_id = $1`, [salonId]);
            return rows[0] ?? null;
        } catch (err: any) {
            if (err?.code === "42P01") return null;
            throw err;
        }
    },

    /** `migrated: false` = Migration/add_wa_receptionist.sql hasn't been run on this database. */
    async settingsOverview(salonId: string): Promise<{ migrated: boolean } & ReceptionistSettings> {
        const off: ReceptionistSettings = { enabled: false, reply_mode: "closed_only", booking_enabled: false };
        try {
            const { rows } = await pool.query(`SELECT * FROM wa_receptionist_settings WHERE salon_id = $1`, [salonId]);
            const row = rows[0];
            return { migrated: true, ...(row ? { enabled: row.enabled, reply_mode: row.reply_mode, booking_enabled: row.booking_enabled === true, followup_enabled: row.followup_enabled === true, faq: row.faq ?? "" } : off) };
        } catch (err: any) {
            if (err?.code === "42P01") return { migrated: false, ...off };
            throw err;
        }
    },

    async saveSettings(salonId: string, settings: ReceptionistSettings, userId: string): Promise<void> {
        await pool.query(
            `INSERT INTO wa_receptionist_settings (salon_id, enabled, reply_mode, updated_by, updated_at) VALUES ($1, $2, $3, $4, NOW())
             ON CONFLICT (salon_id) DO UPDATE SET enabled = EXCLUDED.enabled, reply_mode = EXCLUDED.reply_mode,
               updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
            [salonId, settings.enabled, settings.reply_mode, userId]
        );
        if (await this.bookingDraftsReady()) {
            await pool.query(`UPDATE wa_receptionist_settings SET booking_enabled = $2 WHERE salon_id = $1`, [salonId, settings.booking_enabled === true]);
        }
    },

    /** Every active service, small rows only: the receptionist picks the ones that matter to a question. */
    async catalogue(salonId: string): Promise<Array<{ name: string; price: unknown; price_type: string | null; duration: unknown; category_name: string | null }>> {
        const { rows } = await pool.query(
            `SELECT s.name, s.price, s.price_type, s.duration_minutes AS duration, c.name AS category_name
             FROM services s LEFT JOIN service_categories c ON c.id = s.category_id
             WHERE s.salon_id = $1 AND s.is_active = true ORDER BY s.name`,
            [salonId]
        );
        return rows;
    },

    // Only what a client may be told. Cost prices, stock and staff contact or pay details are never read.
    /** Products the salon sells and shows to clients, at the retail price. */
    async retailProducts(salonId: string): Promise<Array<{ name: string; price: unknown }>> {
        const { rows } = await pool.query(
            `SELECT name, retail_price AS price FROM products
             WHERE salon_id = $1 AND is_active = true AND retail_sales_enabled = true AND is_public IS NOT FALSE
             ORDER BY name`,
            [salonId]
        );
        return rows;
    },

    /** The packages on the salon's Packages screen. */
    async packagesForSale(salonId: string): Promise<Array<{ name: string; base_price: unknown; discount: unknown; gst_percentage: unknown; expiry_days: number | null; never_expires: boolean; includes: string | null }>> {
        const { rows } = await pool.query(
            `SELECT t.name, t.base_price, t.discount, t.gst_percentage, t.expiry_days, t.never_expires,
                    (SELECT string_agg(s.service_name || ' x' || s.total_sessions, ', ') FROM package_template_services s WHERE s.template_id = t.id) AS includes
             FROM package_templates t WHERE t.salon_id = $1 ORDER BY t.name`,
            [salonId]
        );
        return rows;
    },

    async membershipPlans(salonId: string): Promise<Array<{ name: string; price: unknown; valid_for: string | null }>> {
        const { rows } = await pool.query(`SELECT name, price, valid_for FROM memberships WHERE salon_id = $1 ORDER BY name`, [salonId]);
        return rows;
    },

    // ─── Salon FAQ ────────────────────────────────────────────────────────────
    /** Has Migration/add_wa_receptionist_faq.sql been run? */
    async faqReady(): Promise<boolean> {
        const { rows } = await pool.query(
            `SELECT 1 FROM information_schema.columns
             WHERE table_schema = current_schema() AND table_name = 'wa_receptionist_settings' AND column_name = 'faq'`
        );
        return rows.length > 0;
    },

    /** The salon's settings row must already exist: call after saveSettings. */
    async saveFaq(salonId: string, faq: string): Promise<void> {
        await pool.query(`UPDATE wa_receptionist_settings SET faq = $2 WHERE salon_id = $1`, [salonId, faq || null]);
    },

    // ─── Booking in chat ──────────────────────────────────────────────────────
    /** Has Migration/add_wa_receptionist_booking.sql been run? */
    async bookingDraftsReady(): Promise<boolean> {
        const { rows } = await pool.query(`SELECT to_regclass('wa_receptionist_booking_drafts') IS NOT NULL AS ready`);
        return rows[0]?.ready === true;
    },

    async getBookingDraft(salonId: string, phone: string): Promise<BookingDraft | null> {
        const { rows } = await pool.query(
            `SELECT draft FROM wa_receptionist_booking_drafts
             WHERE salon_id = $1 AND contact_phone = $2 AND updated_at > NOW() - make_interval(mins => $3)`,
            [salonId, phone, DRAFT_MINUTES]
        );
        return rows[0]?.draft ?? null;
    },

    async saveBookingDraft(salonId: string, phone: string, draft: BookingDraft): Promise<void> {
        await pool.query(
            `INSERT INTO wa_receptionist_booking_drafts (salon_id, contact_phone, draft, updated_at) VALUES ($1, $2, $3, NOW())
             ON CONFLICT (salon_id, contact_phone) DO UPDATE SET draft = EXCLUDED.draft, updated_at = NOW()`,
            [salonId, phone, JSON.stringify(draft)]
        );
    },

    /** Removes and returns a draft waiting for YES. Only one caller can get it, so one YES makes at most one booking. */
    async takeConfirmedDraft(salonId: string, phone: string): Promise<BookingDraft | null> {
        const { rows } = await pool.query(
            `DELETE FROM wa_receptionist_booking_drafts
             WHERE salon_id = $1 AND contact_phone = $2 AND draft->>'step' = 'confirm' AND updated_at > NOW() - make_interval(mins => $3)
             RETURNING draft`,
            [salonId, phone, DRAFT_MINUTES]
        );
        return rows[0]?.draft ?? null;
    },

    async clearBookingDraft(salonId: string, phone: string): Promise<void> {
        await pool.query(`DELETE FROM wa_receptionist_booking_drafts WHERE salon_id = $1 AND contact_phone = $2`, [salonId, phone]);
    },

    /** This client's bookings that haven't started yet, soonest first. */
    async upcomingAppointments(salonId: string, clientId: string): Promise<Array<{ id: string; scheduled_at: Date; title: string | null; staff_name: string | null }>> {
        const { rows } = await pool.query(
            `SELECT a.id, a.scheduled_at, a.title, NULLIF(TRIM(CONCAT_WS(' ', st.first_name, st.last_name)), '') AS staff_name
             FROM appointments a LEFT JOIN staff st ON st.id = a.staff_id
             WHERE a.salon_id = $1 AND a.client_id = $2 AND a.status = 'booked' AND a.deleted_at IS NULL AND a.scheduled_at > NOW()
             ORDER BY a.scheduled_at LIMIT 6`,
            [salonId, clientId]
        );
        return rows;
    },

    /** Every active client of this salon whose number is the same person's (see clientPhoneKey). */
    async clientsByPhoneKey(salonId: string, phoneKey: string): Promise<Array<{ id: string; first_name: string | null; last_name: string | null; phone_number: string | null; phone_country_code: string | null; is_blocked: boolean | null }>> {
        const { rows } = await pool.query(
            `SELECT id, first_name, last_name, phone_number, phone_country_code, is_blocked FROM clients
             WHERE salon_id = $1 AND is_active = true AND ${clientPhoneKeySql()} = $2 LIMIT 2`,
            [salonId, phoneKey]
        );
        return rows;
    },

    async getChat(salonId: string, phone: string): Promise<ChatState> {
        const { rows } = await pool.query(
            `SELECT paused_at IS NOT NULL AS paused, pause_reason, manual_resume_only,
                    last_activity_at < NOW() - INTERVAL '24 hours' AS quiet_expired,
                    introduced_at IS NOT NULL AS introduced
             FROM wa_receptionist_chats WHERE salon_id = $1 AND contact_phone = $2`,
            [salonId, phone]
        );
        return rows[0] ?? { paused: false, manual_resume_only: false, quiet_expired: false, introduced: false };
    },

    async touchChat(salonId: string, phone: string): Promise<void> {
        await pool.query(`UPDATE wa_receptionist_chats SET last_activity_at = NOW() WHERE salon_id = $1 AND contact_phone = $2`, [salonId, phone]);
    },

    // A pause that already needs a person to resume it stays that way (and keeps its reason) when paused again.
    async pauseChat(salonId: string, phone: string, reason: PauseReason, manualResumeOnly: boolean): Promise<void> {
        await pool.query(
            `INSERT INTO wa_receptionist_chats AS c (salon_id, contact_phone, paused_at, pause_reason, manual_resume_only, last_activity_at)
             VALUES ($1, $2, NOW(), $3, $4, NOW())
             ON CONFLICT (salon_id, contact_phone) DO UPDATE SET
               paused_at = NOW(), last_activity_at = NOW(),
               pause_reason = CASE WHEN c.paused_at IS NOT NULL AND c.manual_resume_only THEN c.pause_reason ELSE EXCLUDED.pause_reason END,
               manual_resume_only = (c.paused_at IS NOT NULL AND c.manual_resume_only) OR EXCLUDED.manual_resume_only`,
            [salonId, phone, reason, manualResumeOnly]
        );
        // A person has taken over: a half-made booking must not be completed by a later "yes".
        await this.clearBookingDraft(salonId, phone).catch((err: any) => {
            if (err?.code !== "42P01") throw err;
        });
    },

    async resumeChat(salonId: string, phone: string): Promise<void> {
        await pool.query(
            `UPDATE wa_receptionist_chats SET paused_at = NULL, pause_reason = NULL, manual_resume_only = FALSE, last_activity_at = NOW()
             WHERE salon_id = $1 AND contact_phone = $2`,
            [salonId, phone]
        );
    },

    async markIntroduced(salonId: string, phone: string): Promise<void> {
        await pool.query(
            `INSERT INTO wa_receptionist_chats (salon_id, contact_phone, introduced_at) VALUES ($1, $2, NOW())
             ON CONFLICT (salon_id, contact_phone) DO UPDATE SET introduced_at = COALESCE(wa_receptionist_chats.introduced_at, NOW())`,
            [salonId, phone]
        );
    },

    // Takes this client message for one reply, if the limits allow. Under a per-salon lock so messages that arrive
    // together can't all slip past a limit; the unique key stops a second server answering the same message.
    async claimReply(p: { salonId: string; phone: string; wamid: string; perChatPerHour: number; perSalonPerDay: number }): Promise<Claim> {
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`wa-receptionist:${p.salonId}`]);
            const { rows } = await client.query(
                `SELECT COUNT(*) FILTER (WHERE contact_phone = $2 AND created_at > clock_timestamp() - INTERVAL '1 hour')::int AS chat,
                        COUNT(*)::int AS salon
                 FROM wa_receptionist_replies
                 WHERE salon_id = $1 AND created_at > clock_timestamp() - INTERVAL '24 hours' AND action <> 'skipped'`,
                [p.salonId, p.phone]
            );
            let claim: Claim;
            if (rows[0].salon >= p.perSalonPerDay) claim = { status: "salon_limit" };
            else if (rows[0].chat >= p.perChatPerHour) claim = { status: "chat_limit" };
            else {
                const inserted = await client.query(
                    `INSERT INTO wa_receptionist_replies (salon_id, contact_phone, inbound_wamid) VALUES ($1, $2, $3)
                     ON CONFLICT (salon_id, inbound_wamid) DO NOTHING RETURNING id`,
                    [p.salonId, p.phone, p.wamid]
                );
                claim = inserted.rows[0] ? { status: "claimed", id: inserted.rows[0].id } : { status: "duplicate" };
            }
            await client.query("COMMIT");
            return claim;
        } catch (err) {
            await client.query("ROLLBACK").catch(() => undefined);
            throw err;
        } finally {
            client.release();
        }
    },

    async finishReply(id: string, action: "reply" | "booking_form" | "booking_step" | "booked" | "changed" | "followup" | "handoff" | "skipped" | "failed"): Promise<void> {
        await pool.query(`UPDATE wa_receptionist_replies SET action = $2 WHERE id = $1`, [id, action]);
    },

    /** The last messages of ONE chat, oldest first. */
    async recentMessages(salonId: string, phone: string, limit: number): Promise<Array<{ direction: "INBOUND" | "OUTBOUND"; body: string | null; wamid: string | null }>> {
        const { rows } = await pool.query(
            `SELECT m.direction, m.body, m.wamid FROM wa_messages m JOIN wa_conversations c ON c.id = m.conversation_id
             WHERE c.salon_id = $1 AND c.contact_phone = $2 ORDER BY m.sent_at DESC LIMIT $3`,
            [salonId, phone, limit]
        );
        return rows.reverse();
    },

    /** The hours saved in Settings > Business Hours. */
    async weeklyHours(salonId: string): Promise<HoursSlot[]> {
        const { rows } = await pool.query(
            `SELECT wh.day_of_week, wh.is_open, wh.open_time::text AS open_time, wh.close_time::text AS close_time
             FROM marketplace_profiles mp JOIN marketplace_working_hours wh ON wh.profile_id = mp.id
             WHERE mp.salon_id = $1 ORDER BY wh.day_of_week, wh.slot_index`,
            [salonId]
        );
        return rows;
    },

    async bookingFormSentRecently(salonId: string, phone: string, withinMinutes: number): Promise<boolean> {
        const { rows } = await pool.query(
            `SELECT 1 FROM wa_messages m JOIN wa_conversations c ON c.id = m.conversation_id
             WHERE c.salon_id = $1 AND c.contact_phone = $2 AND m.direction = 'OUTBOUND'
               AND m.body = '📋 Booking form sent' AND m.sent_at > NOW() - make_interval(mins => $3) LIMIT 1`,
            [salonId, phone, withinMinutes]
        );
        return rows.length > 0;
    },
};
