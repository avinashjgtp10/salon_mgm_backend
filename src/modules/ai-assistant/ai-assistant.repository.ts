import { PoolClient } from "pg";
import pool from "../../config/database";

// "Today" starts at midnight in the salon's own time zone ($2), not the database's.
const IMAGES_TODAY_SQL = `SELECT COUNT(*)::int AS n FROM ai_usage
     WHERE salon_id = $1 AND kind = 'image'
       AND created_at >= (date_trunc('day', NOW() AT TIME ZONE $2) AT TIME ZONE $2)`;

// Counting and recording happen in one transaction under a per-key lock, so requests that arrive together
// can't all read the same count and all get through.
async function withUsageLock<T>(lockKey: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [lockKey]);
        const result = await work(client);
        await client.query("COMMIT");
        return result;
    } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw err;
    } finally {
        client.release();
    }
}

// Table lives in Migration/add_ai_assistant.sql — run by hand, never auto-created.
// Row kinds: 'request' = one LUNOX request (the per-minute limit), 'image' = one poster (the daily cap),
// 'chat' = one model call with its token count (a record only; a request can make several).
export const aiAssistantRepository = {
    async logUsage(p: { salonId: string; userId: string; kind: "chat"; model: string; tokens: number }) {
        await pool.query(
            `INSERT INTO ai_usage (salon_id, user_id, kind, model, tokens) VALUES ($1, $2, $3, $4, $5)`,
            [p.salonId, p.userId, p.kind, p.model, p.tokens]
        );
    },

    /** Records one request if the user is under the per-minute limit. False = over the limit, nothing recorded. */
    async reserveRequest(salonId: string, userId: string, limitPerMinute: number): Promise<boolean> {
        return withUsageLock(`ai-request:${userId}`, async (client) => {
            const { rows } = await client.query(
                `SELECT COUNT(*)::int AS n FROM ai_usage
                 WHERE user_id = $1 AND kind = 'request' AND created_at > clock_timestamp() - INTERVAL '1 minute'`,
                [userId]
            );
            if (rows[0].n >= limitPerMinute) return false;
            await client.query(
                `INSERT INTO ai_usage (salon_id, user_id, kind, model, tokens) VALUES ($1, $2, 'request', 'request', 0)`,
                [salonId, userId]
            );
            return true;
        });
    },

    /** Takes up to `wanted` of today's poster slots before generating. An empty `ids` means the daily cap is used up. */
    async reserveImages(p: { salonId: string; userId: string; timezone: string; model: string; limit: number; wanted: number }): Promise<{ usedBefore: number; ids: string[] }> {
        return withUsageLock(`ai-image:${p.salonId}`, async (client) => {
            const { rows } = await client.query(IMAGES_TODAY_SQL, [p.salonId, p.timezone]);
            const usedBefore: number = rows[0].n;
            const granted = Math.max(0, Math.min(p.wanted, p.limit - usedBefore));
            const ids: string[] = [];
            for (let i = 0; i < granted; i++) {
                const inserted = await client.query(
                    `INSERT INTO ai_usage (salon_id, user_id, kind, model, tokens) VALUES ($1, $2, 'image', $3, 0) RETURNING id`,
                    [p.salonId, p.userId, p.model]
                );
                ids.push(inserted.rows[0].id);
            }
            return { usedBefore, ids };
        });
    },

    /** Gives back slots whose poster was never made. */
    async releaseImages(ids: string[]): Promise<void> {
        if (ids.length === 0) return;
        await pool.query(`DELETE FROM ai_usage WHERE id = ANY($1::uuid[])`, [ids]);
    },

    async imagesToday(salonId: string, timezone: string): Promise<number> {
        const { rows } = await pool.query(IMAGES_TODAY_SQL, [salonId, timezone]);
        return rows[0].n;
    },

    async insertAsset(p: { salonId: string; userId: string; brief: string; format: string; imageUrl: string; copy: unknown }): Promise<string> {
        const { rows } = await pool.query(
            `INSERT INTO ai_generated_assets (salon_id, user_id, brief, format, image_url, copy)
             VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
            [p.salonId, p.userId, p.brief, p.format, p.imageUrl, JSON.stringify(p.copy)]
        );
        return rows[0].id;
    },

    async listAssets(salonId: string, limit = 10) {
        const { rows } = await pool.query(
            `SELECT id, brief, format, image_url, copy, created_at FROM ai_generated_assets
             WHERE salon_id = $1 ORDER BY created_at DESC LIMIT $2`,
            [salonId, limit]
        );
        return rows;
    },
};
