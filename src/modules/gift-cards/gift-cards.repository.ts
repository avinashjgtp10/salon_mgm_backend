import type { PoolClient } from "pg";
import pool from "../../config/database";

const SALON_TZ = `COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = g.salon_id), 'Asia/Kolkata')`;

const SELECT = `
  SELECT g.id, g.salon_id, g.code, g.amount::float8 AS amount, g.buyer_client_id,
         COALESCE(b.full_name, g.buyer_name) AS buyer_name,
         g.recipient_name, g.recipient_dial_code, g.recipient_phone, g.payment_method,
         TO_CHAR(g.expires_at, 'YYYY-MM-DD') AS expires_at,
         TO_CHAR(g.sold_at AT TIME ZONE ${SALON_TZ}, 'YYYY-MM-DD') AS sold_day,
         g.status, g.redeemed_at, g.redeemed_client_id
    FROM gift_cards g
    LEFT JOIN clients b ON b.id = g.buyer_client_id`;

export type GiftCardRow = {
    id: string;
    salon_id: string;
    code: string;
    amount: number;
    buyer_client_id: string | null;
    buyer_name: string | null;
    recipient_name: string;
    recipient_dial_code: string;
    recipient_phone: string;
    payment_method: string;
    expires_at: string | null;
    sold_day: string;
    status: "active" | "redeemed" | "cancelled";
    redeemed_at: string | null;
    redeemed_client_id: string | null;
};

export type NewGiftCard = Pick<GiftCardRow,
    "salon_id" | "code" | "amount" | "buyer_client_id" | "buyer_name" | "recipient_name" | "recipient_dial_code" | "recipient_phone" | "payment_method" | "expires_at">
    & { created_by: string | null };

export const giftCardsRepository = {
    async insert(c: NewGiftCard): Promise<string> {
        const { rows } = await pool.query(
            `INSERT INTO gift_cards (salon_id, code, amount, buyer_client_id, buyer_name, recipient_name,
                                     recipient_dial_code, recipient_phone, payment_method, expires_at, created_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
            [c.salon_id, c.code, c.amount, c.buyer_client_id, c.buyer_name, c.recipient_name,
                c.recipient_dial_code, c.recipient_phone, c.payment_method, c.expires_at, c.created_by],
        );
        return rows[0].id;
    },

    async list(salonId: string): Promise<GiftCardRow[]> {
        const { rows } = await pool.query(`${SELECT} WHERE g.salon_id = $1 ORDER BY g.sold_at DESC LIMIT 1000`, [salonId]);
        return rows;
    },

    async findById(id: string, salonId: string): Promise<GiftCardRow | null> {
        const { rows } = await pool.query(`${SELECT} WHERE g.id::text = $1 AND g.salon_id = $2`, [id, salonId]);
        return rows[0] ?? null;
    },

    async findByCode(code: string, salonId: string): Promise<GiftCardRow | null> {
        const { rows } = await pool.query(`${SELECT} WHERE g.salon_id = $1 AND g.code = $2`, [salonId, code]);
        return rows[0] ?? null;
    },

    /** Marks an unused, unexpired card redeemed. False when someone else got there first. */
    async claim(db: PoolClient, id: string, salonId: string, clientId: string, today: string): Promise<boolean> {
        const { rowCount } = await db.query(
            `UPDATE gift_cards SET status = 'redeemed', redeemed_at = NOW(), redeemed_client_id = $3
              WHERE id = $1 AND salon_id = $2 AND status = 'active' AND (expires_at IS NULL OR expires_at >= $4::date)`,
            [id, salonId, clientId, today],
        );
        return (rowCount ?? 0) > 0;
    },

    async cancel(id: string, salonId: string): Promise<boolean> {
        const { rowCount } = await pool.query(
            `UPDATE gift_cards SET status = 'cancelled', cancelled_at = NOW() WHERE id = $1 AND salon_id = $2 AND status = 'active'`,
            [id, salonId],
        );
        return (rowCount ?? 0) > 0;
    },
};
