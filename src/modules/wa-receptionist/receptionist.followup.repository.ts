import pool from "../../config/database";
import { clientPhoneKeySql } from "../clients/clients.phone";
import type { BookingDraft } from "./receptionist.repository";

// Tables and columns come from Migration/add_wa_receptionist_followup.sql (run by hand).

export const FOLLOWUP_AFTER_HOURS = 3;
// WhatsApp only allows an ordinary message within 24 hours of the client's last one; stop an hour short of that.
export const FOLLOWUP_BEFORE_HOURS = 23;
const ONE_PER_CHAT_DAYS = 7;
const DRAFT_KEPT_DAYS = 7;

export type FollowUpCandidate = {
    salon_id: string;
    contact_phone: string;
    draft: BookingDraft;
    version: string; // the draft's updated_at, as text so no precision is lost
    reply_mode: "closed_only" | "always";
    last_inbound_wamid: string;
};

const isMissing = (err: any) => err?.code === "42P01" || err?.code === "42703";

export const followUpRepository = {
    /** Has Migration/add_wa_receptionist_followup.sql been run? */
    async ready(): Promise<boolean> {
        const { rows } = await pool.query(
            `SELECT COUNT(*)::int AS n FROM information_schema.columns
             WHERE (table_name = 'wa_receptionist_settings' AND column_name = 'followup_enabled')
                OR (table_name = 'wa_receptionist_booking_drafts' AND column_name = 'followed_up_at')`
        );
        return rows[0]?.n >= 2;
    },

    async setEnabled(salonId: string, enabled: boolean): Promise<void> {
        await pool.query(`UPDATE wa_receptionist_settings SET followup_enabled = $2 WHERE salon_id = $1`, [salonId, enabled]);
    },

    /**
     * Unfinished NEW bookings that are due one follow-up: all three switches on; the client's last message is 3 to 23
     * hours old and ours came after it; the chat isn't paused; no follow-up to this chat in 7 days; and nobody with
     * this number has had an appointment created since around the time of the chat.
     */
    async candidates(): Promise<FollowUpCandidate[]> {
        try {
            const { rows } = await pool.query(
                `SELECT d.salon_id, d.contact_phone, d.draft, d.updated_at::text AS version, s.reply_mode,
                        client_msg.wamid AS last_inbound_wamid
                 FROM wa_receptionist_booking_drafts d
                 JOIN wa_receptionist_settings s
                   ON s.salon_id = d.salon_id AND s.enabled AND s.booking_enabled AND s.followup_enabled
                 JOIN LATERAL (
                     SELECT m.sent_at, m.wamid FROM wa_messages m JOIN wa_conversations v ON v.id = m.conversation_id
                     WHERE v.salon_id = d.salon_id AND v.contact_phone = d.contact_phone AND m.direction = 'INBOUND'
                     ORDER BY m.sent_at DESC LIMIT 1
                 ) client_msg ON TRUE
                 JOIN LATERAL (
                     SELECT m.direction FROM wa_messages m JOIN wa_conversations v ON v.id = m.conversation_id
                     WHERE v.salon_id = d.salon_id AND v.contact_phone = d.contact_phone
                     ORDER BY m.sent_at DESC LIMIT 1
                 ) last_msg ON TRUE
                 WHERE d.followed_up_at IS NULL
                   AND COALESCE(d.draft->>'kind', 'new') = 'new'
                   AND d.updated_at <= NOW() - make_interval(hours => $1)
                   AND client_msg.sent_at <= NOW() - make_interval(hours => $1)
                   AND client_msg.sent_at > NOW() - make_interval(hours => $2)
                   AND last_msg.direction = 'OUTBOUND'
                   AND NOT EXISTS (SELECT 1 FROM wa_receptionist_chats c
                                   WHERE c.salon_id = d.salon_id AND c.contact_phone = d.contact_phone AND c.paused_at IS NOT NULL)
                   AND NOT EXISTS (SELECT 1 FROM wa_receptionist_replies r
                                   WHERE r.salon_id = d.salon_id AND r.contact_phone = d.contact_phone AND r.action = 'followup'
                                     AND r.created_at > NOW() - make_interval(days => $3))
                   AND NOT EXISTS (SELECT 1 FROM appointments a JOIN clients cl ON cl.id = a.client_id
                                   WHERE a.salon_id = d.salon_id AND a.status NOT IN ('cancelled', 'deleted')
                                     AND a.created_at > d.updated_at - INTERVAL '24 hours'
                                     AND ${clientPhoneKeySql("cl.phone_number")} = ${clientPhoneKeySql("d.contact_phone")})
                 ORDER BY client_msg.sent_at LIMIT 200`,
                [FOLLOWUP_AFTER_HOURS, FOLLOWUP_BEFORE_HOURS, ONE_PER_CHAT_DAYS]
            );
            return rows;
        } catch (err) {
            if (isMissing(err)) return [];
            throw err;
        }
    },

    /**
     * Takes the draft for its one follow-up; false if it changed or another server got there first. It goes back to
     * "collect", so a reply of "yes" to the follow-up can never book from an old summary, and stays usable for 30 minutes.
     */
    async claim(c: FollowUpCandidate): Promise<boolean> {
        const { rowCount } = await pool.query(
            `UPDATE wa_receptionist_booking_drafts
             SET followed_up_at = NOW(), updated_at = NOW(), draft = jsonb_set(draft, '{step}', '"collect"')
             WHERE salon_id = $1 AND contact_phone = $2 AND followed_up_at IS NULL AND updated_at = $3::timestamptz`,
            [c.salon_id, c.contact_phone, c.version]
        );
        return rowCount === 1;
    },

    async deleteOldDrafts(): Promise<void> {
        await pool
            .query(`DELETE FROM wa_receptionist_booking_drafts WHERE updated_at < NOW() - make_interval(days => $1)`, [DRAFT_KEPT_DAYS])
            .catch((err: any) => { if (!isMissing(err)) throw err; });
    },
};
