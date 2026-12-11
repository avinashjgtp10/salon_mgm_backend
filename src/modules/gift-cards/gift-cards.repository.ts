import type { PoolClient } from "pg";
import pool from "../../config/database";

const SALON_TZ = `COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = g.salon_id), 'Asia/Kolkata')`;

const SELECT = `
  SELECT g.id, g.salon_id, g.code, g.amount::float8 AS amount, g.buyer_client_id,
         COALESCE(b.full_name, g.buyer_name) AS buyer_name,
         g.recipient_name, g.recipient_dial_code, g.recipient_phone, g.payment_method,
         TO_CHAR(g.expires_at, 'YYYY-MM-DD') AS expires_at,
         TO_CHAR(g.sold_at AT TIME ZONE ${SALON_TZ}, 'YYYY-MM-DD') AS sold_day,
         g.status, g.redeemed_at, g.redeemed_client_id, g.sale_id, s.invoice_number,
         g.recipient_client_id, g.collected_by_staff_id,
         NULLIF(TRIM(CONCAT_WS(' ', st.first_name, st.last_name)), '') AS collected_by_name
    FROM gift_cards g
    LEFT JOIN staff st ON st.id = g.collected_by_staff_id
    LEFT JOIN clients b ON b.id = g.buyer_client_id
    LEFT JOIN sales s ON s.id = g.sale_id`;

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
    /** The bill the card was sold on; cards sold before bills were made have none. */
    sale_id: string | null;
    invoice_number: string | null;
    /** The client the card is for; null on cards sold before this was kept. */
    recipient_client_id: string | null;
    collected_by_staff_id: string | null;
    collected_by_name: string | null;
};

export type NewGiftCard = Pick<GiftCardRow,
    "salon_id" | "code" | "amount" | "buyer_client_id" | "buyer_name" | "recipient_name" | "recipient_dial_code" | "recipient_phone" | "payment_method" | "expires_at" | "recipient_client_id" | "collected_by_staff_id">
    & { created_by: string | null };

export const giftCardsRepository = {
    /** Fails while a gift card migration is still to be run, before anything is sold. */
    async assertReady(): Promise<void> {
        await pool.query(`SELECT sale_id, recipient_client_id, collected_by_staff_id FROM gift_cards LIMIT 0`);
    },

    async linkSale(id: string, salonId: string, saleId: string): Promise<void> {
        await pool.query(`UPDATE gift_cards SET sale_id = $3 WHERE id = $1 AND salon_id = $2`, [id, salonId, saleId]);
    },

    /** Only for a sale whose bill could not be made. */
    async remove(id: string, salonId: string): Promise<void> {
        await pool.query(`DELETE FROM gift_cards WHERE id = $1 AND salon_id = $2`, [id, salonId]);
    },

    async insert(c: NewGiftCard): Promise<string> {
        const { rows } = await pool.query(
            `INSERT INTO gift_cards (salon_id, code, amount, buyer_client_id, buyer_name, recipient_name,
                                     recipient_dial_code, recipient_phone, payment_method, expires_at, created_by,
                                     recipient_client_id, collected_by_staff_id)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
            [c.salon_id, c.code, c.amount, c.buyer_client_id, c.buyer_name, c.recipient_name,
                c.recipient_dial_code, c.recipient_phone, c.payment_method, c.expires_at, c.created_by,
                c.recipient_client_id, c.collected_by_staff_id],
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

    /** Cancels an unused card and its bill together. False when the card was no longer active. */
    async cancel(id: string, salonId: string): Promise<boolean> {
        const db = await pool.connect();
        try {
            await db.query("BEGIN");
            const { rows } = await db.query(
                `UPDATE gift_cards SET status = 'cancelled', cancelled_at = NOW()
                  WHERE id = $1 AND salon_id = $2 AND status = 'active' RETURNING sale_id`,
                [id, salonId],
            );
            if (rows[0]?.sale_id) {
                await db.query(`UPDATE sales SET status = 'cancelled', updated_at = NOW() WHERE id = $1 AND salon_id = $2`, [rows[0].sale_id, salonId]);
            }
            await db.query("COMMIT");
            return rows.length > 0;
        } catch (err) {
            await db.query("ROLLBACK").catch(() => undefined);
            throw err;
        } finally {
            db.release();
        }
    },
};
