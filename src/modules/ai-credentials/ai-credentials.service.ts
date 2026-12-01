import axios from "axios";
import pool from "../../config/database";
import config from "../../config/env";
import logger from "../../config/logger";
import { AppError } from "../../middleware/error.middleware";
import { isModuleLocked } from "../../middleware/moduleLock.middleware";
import { decryptSecret, encryptSecret, secretBoxConfigured } from "./secret-box";

// Per-salon Cloudflare Workers AI credentials for LUNOX. A salon WITH a row has LUNOX; a salon without one doesn't
// (buttons stay visible, clicking shows the "Upgrade your plan" popup). The token is stored encrypted. The status
// response only says whether it is set and its last 4 characters; the full token is returned solely by the Super
// Admin "reveal" route (GET /super-admin/ai-credentials/:salonId/token).

export type SalonAiCredentials = { accountId: string; apiToken: string };

export const LUNOX_LOCKED_MESSAGE = "Your plan doesn't include LUNOX. Upgrade your plan to take control of it.";
export const lunoxLockedError = () => new AppError(403, LUNOX_LOCKED_MESSAGE, "MODULE_LOCKED", { module: "lunox" });

// The plan includes LUNOX but SalonOX has not saved this salon's AI key yet: tell the owner to contact support
// (not the "Upgrade your plan" message, which is only right when the plan itself lacks LUNOX).
export const LUNOX_NOT_CONFIGURED_MESSAGE = "LUNOX AI is not configured for your account. Please contact our SalonOX team for assistance.";
export const lunoxNotConfiguredError = () => new AppError(403, LUNOX_NOT_CONFIGURED_MESSAGE, "LUNOX_NOT_CONFIGURED", { module: "lunox" });

const CACHE_TTL_MS = 60_000;
const cache = new Map<string, { creds: SalonAiCredentials | null; expiresAt: number }>();
let warnedMissingTable = false;

// Local development only: a developer's backend often shares the dev database but not the server's JWT_SECRET, so it
// can't decrypt the saved tokens. LUNOX_LOCAL_CF_ACCOUNT_ID + LUNOX_LOCAL_CF_API_TOKEN in a local .env.local (never set
// on a server, ignored when NODE_ENV=production) are used instead, without touching the shared salon_ai_credentials rows.
let warnedLocalOverride = false;
function localDevCredentials(): SalonAiCredentials | null {
    const accountId = process.env.LUNOX_LOCAL_CF_ACCOUNT_ID?.trim();
    const apiToken = process.env.LUNOX_LOCAL_CF_API_TOKEN?.trim();
    if (!accountId || !apiToken || process.env.NODE_ENV === "production") return null;
    if (!warnedLocalOverride) {
        warnedLocalOverride = true;
        logger.warn("[ai-credentials] using LUNOX_LOCAL_CF_* credentials for every salon (local development override)");
    }
    return { accountId, apiToken };
}

async function load(salonId: string): Promise<SalonAiCredentials | null> {
    const local = localDevCredentials();
    if (local) return local;
    const hit = cache.get(salonId);
    if (hit && hit.expiresAt > Date.now()) return hit.creds;

    let creds: SalonAiCredentials | null = null;
    try {
        const { rows } = await pool.query(`SELECT cf_account_id, cf_api_token_enc FROM salon_ai_credentials WHERE salon_id = $1`, [salonId]);
        if (rows[0]) {
            try {
                creds = { accountId: rows[0].cf_account_id, apiToken: decryptSecret(rows[0].cf_api_token_enc) };
            } catch (err: any) {
                // Wrong/missing master key or a damaged value: behave as "not enabled" rather than leak or crash.
                logger.error("[ai-credentials] could not decrypt a salon's AI token", { salonId, error: err?.message });
            }
        }
    } catch (err: any) {
        if (err?.code !== "42P01") throw err;
        if (!warnedMissingTable) {
            warnedMissingTable = true;
            logger.warn("salon_ai_credentials table missing — LUNOX stays locked for every salon until the migration is run");
        }
    }
    cache.set(salonId, { creds, expiresAt: Date.now() + CACHE_TTL_MS });
    return creds;
}

const invalidate = (salonId: string) => cache.delete(salonId);

/** The salon's credentials, or throws the standard "Upgrade your plan" error. */
export async function requireSalonAiCredentials(salonId: string | null | undefined): Promise<SalonAiCredentials> {
    if (!salonId || (await isModuleLocked(salonId, "lunox"))) throw lunoxLockedError();
    const creds = await load(salonId);
    if (!creds) throw lunoxNotConfiguredError();
    return creds;
}

/**
 * Where this salon stands with LUNOX, read fresh (the 60 s credentials cache is skipped) so a key Super Admin saved a
 * moment ago works on the very next click: "plan_locked" (plan lacks LUNOX), "not_configured" (plan has it, no key), "ready".
 */
export async function lunoxAccessState(salonId: string | null | undefined): Promise<"plan_locked" | "not_configured" | "ready"> {
    if (!salonId || (await isModuleLocked(salonId, "lunox"))) return "plan_locked";
    invalidate(salonId);
    return (await load(salonId)) ? "ready" : "not_configured";
}

// On only when the plan's "lunox" module is unlocked AND the salon has its credentials saved.
export const isLunoxEnabled = async (salonId: string | null | undefined): Promise<boolean> =>
    !!salonId && !(await isModuleLocked(salonId, "lunox")) && !!(await load(salonId));

// One tiny real call, so a typo'd account id or a token without Workers AI access is caught when it is saved.
async function verifyCredentials(accountId: string, apiToken: string): Promise<void> {
    try {
        await axios.post(
            `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/v1/chat/completions`,
            { model: config.cloudflare.textModel, messages: [{ role: "user", content: "Reply with: ok" }], max_tokens: 64 },
            { headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" }, timeout: 30_000 }
        );
    } catch (err: any) {
        const status = err?.response?.status;
        logger.warn("[ai-credentials] verification call failed", { status });
        if (status === 401 || status === 403) throw new AppError(400, "Cloudflare rejected this token. Check that it has Workers AI access for this account.", "VALIDATION_ERROR");
        if (status === 404) throw new AppError(400, "Cloudflare could not find that Account ID.", "VALIDATION_ERROR");
        if (status === 429) return; // key is valid, the free allowance is just used up right now
        throw new AppError(502, "Could not reach Cloudflare to check the key. Try again.", "UPSTREAM_ERROR");
    }
}

export const aiCredentialsService = {
    async getStatus(salonId: string) {
        if (!salonId) throw new AppError(400, "Salon ID required", "VALIDATION_ERROR");
        const salon = await pool.query(`SELECT id, business_name FROM salons WHERE id = $1`, [salonId]);
        if (!salon.rows[0]) throw new AppError(404, "Salon not found", "NOT_FOUND");
        let row: any = null;
        try {
            row = (await pool.query(`SELECT cf_account_id, token_last4, updated_at FROM salon_ai_credentials WHERE salon_id = $1`, [salonId])).rows[0];
        } catch (err: any) {
            if (err?.code !== "42P01") throw err;
        }
        return {
            salon: salon.rows[0],
            configured: !!row,
            account_id: row?.cf_account_id ?? null,
            token_last4: row?.token_last4 ?? null,
            updated_at: row?.updated_at ?? null,
            encryption_ready: secretBoxConfigured(),
        };
    },

    // Super Admin only (the route sits behind superAdminMiddleware): the saved token in clear text, so it can be shown
    // and copied in the salon page. Kept out of getStatus so the normal status response never carries it.
    async reveal(salonId: string, requestedBy: string): Promise<{ api_token: string | null }> {
        const { rows } = await pool
            .query(`SELECT cf_api_token_enc FROM salon_ai_credentials WHERE salon_id = $1`, [salonId])
            .catch((err: any) => { if (err?.code === "42P01") return { rows: [] as any[] }; throw err; });
        if (!rows[0]) return { api_token: null };
        logger.info("[ai-credentials] LUNOX token viewed by super admin", { salonId, requestedBy });
        try {
            return { api_token: decryptSecret(rows[0].cf_api_token_enc) };
        } catch {
            throw new AppError(409, "The saved token can't be read any more (the server's JWT_SECRET changed). Paste the token again and save.", "AI_TOKEN_UNREADABLE");
        }
    },

    async set(salonId: string, body: { account_id?: unknown; api_token?: unknown }, changedBy: string) {
        if (!secretBoxConfigured()) throw new AppError(503, "The server has no JWT_SECRET to encrypt keys with, so they can't be stored safely yet.", "AI_NOT_CONFIGURED");
        const accountId = String(body.account_id ?? "").trim();
        const apiToken = String(body.api_token ?? "").trim();
        if (!/^[a-f0-9]{32}$/i.test(accountId)) throw new AppError(400, "Account ID should be the 32-character id from the Cloudflare dashboard.", "VALIDATION_ERROR");
        if (apiToken.length < 20 || apiToken.length > 300 || /\s/.test(apiToken)) throw new AppError(400, "That doesn't look like a Cloudflare API token.", "VALIDATION_ERROR");
        const salon = await pool.query(`SELECT 1 FROM salons WHERE id = $1`, [salonId]);
        if (!salon.rows[0]) throw new AppError(404, "Salon not found", "NOT_FOUND");

        await verifyCredentials(accountId, apiToken);

        await pool.query(
            `INSERT INTO salon_ai_credentials (salon_id, cf_account_id, cf_api_token_enc, token_last4, updated_by, updated_at)
             VALUES ($1, $2, $3, $4, $5, NOW())
             ON CONFLICT (salon_id) DO UPDATE
               SET cf_account_id = EXCLUDED.cf_account_id, cf_api_token_enc = EXCLUDED.cf_api_token_enc,
                   token_last4 = EXCLUDED.token_last4, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
            [salonId, accountId, encryptSecret(apiToken), apiToken.slice(-4), changedBy]
        );
        invalidate(salonId);
        logger.info("[ai-credentials] LUNOX key saved for salon", { salonId, changedBy });
        return this.getStatus(salonId);
    },

    async clear(salonId: string, changedBy: string) {
        await pool.query(`DELETE FROM salon_ai_credentials WHERE salon_id = $1`, [salonId]);
        invalidate(salonId);
        logger.info("[ai-credentials] LUNOX key removed for salon", { salonId, changedBy });
        return this.getStatus(salonId);
    },
};
