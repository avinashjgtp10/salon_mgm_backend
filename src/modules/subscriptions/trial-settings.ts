// Super Admin's free trial setting (Plans > Free trial): whether new salon owners get one, and for how many days.
// Stored in platform_trial_settings (Migration/create_trial_settings.sql). With no row, or before the migration is run, the
// trial is on for 7 days. A change applies to trials that start afterwards; a running trial keeps its own end date.
import { Router, Request, Response, NextFunction } from "express";
import pool from "../../config/database";
import { AppError } from "../../middleware/error.middleware";

export const DEFAULT_TRIAL = { enabled: true, days: 7 };
export const MIN_TRIAL_DAYS = 2;
export const MAX_TRIAL_DAYS = 90;

export interface TrialSettings {
    enabled: boolean;
    days: number;
    /** False until the database update has been applied: the defaults are in use and nothing can be saved. */
    editable: boolean;
    updated_at: string | null;
}

const isMissingTable = (err: any) => err?.code === "42P01";

/** Other database errors are passed on, so that a switched-off trial is never granted just because it couldn't be read. */
export async function getTrialSettings(): Promise<TrialSettings> {
    try {
        const { rows } = await pool.query("SELECT enabled, days, updated_at FROM platform_trial_settings WHERE id = TRUE");
        const r = rows[0];
        if (!r) return { ...DEFAULT_TRIAL, editable: true, updated_at: null };
        return { enabled: r.enabled === true, days: Number(r.days), editable: true, updated_at: r.updated_at ? new Date(r.updated_at).toISOString() : null };
    } catch (err: any) {
        if (isMissingTable(err)) return { ...DEFAULT_TRIAL, editable: false, updated_at: null };
        throw err;
    }
}

export async function saveTrialSettings(body: { enabled?: unknown; days?: unknown }, userId: string | null): Promise<TrialSettings> {
    if (typeof body?.enabled !== "boolean") throw new AppError(400, "enabled must be true or false", "VALIDATION_ERROR");
    const days = body.days;
    if (typeof days !== "number" || !Number.isInteger(days) || days < MIN_TRIAL_DAYS || days > MAX_TRIAL_DAYS) {
        throw new AppError(400, `Trial days must be a whole number from ${MIN_TRIAL_DAYS} to ${MAX_TRIAL_DAYS}`, "VALIDATION_ERROR");
    }
    try {
        await pool.query(
            `INSERT INTO platform_trial_settings (id, enabled, days, updated_by, updated_at) VALUES (TRUE, $1, $2, $3, NOW())
             ON CONFLICT (id) DO UPDATE SET enabled = EXCLUDED.enabled, days = EXCLUDED.days, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
            [body.enabled, days, userId],
        );
    } catch (err: any) {
        if (isMissingTable(err)) throw new AppError(503, "The free trial can't be changed yet: the database update (create_trial_settings.sql) has not been applied.", "TRIAL_SETTINGS_NOT_MIGRATED");
        throw err;
    }
    return getTrialSettings();
}

/** How many salons are on a free trial right now. */
export async function countRunningTrials(): Promise<number> {
    const { rows } = await pool.query("SELECT COUNT(DISTINCT salon_id)::int AS n FROM subscriptions WHERE status = 'trialing' AND trial_end > NOW()");
    return Number(rows[0]?.n ?? 0);
}

// Mounted inside super-admin.routes.ts, which is already behind authMiddleware + superAdminMiddleware.
export const trialSettingsRoutes = Router();
const view = async (settings: TrialSettings) => ({ ...settings, min_days: MIN_TRIAL_DAYS, max_days: MAX_TRIAL_DAYS, running_trials: await countRunningTrials() });

trialSettingsRoutes.get("/", async (_req: Request, res: Response, next: NextFunction) => {
    try { return res.json({ success: true, data: await view(await getTrialSettings()) }); } catch (err) { return next(err); }
});

trialSettingsRoutes.put("/", async (req: any, res: Response, next: NextFunction) => {
    try { return res.json({ success: true, data: await view(await saveTrialSettings(req.body ?? {}, req.user?.userId ?? null)) }); } catch (err) { return next(err); }
});
