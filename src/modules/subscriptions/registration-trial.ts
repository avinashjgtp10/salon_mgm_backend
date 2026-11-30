// The free trial a new salon gets: every tool, no payment, for the number of days Super Admin has set (7 unless changed). It is an ordinary `subscriptions` row with
// status 'trialing', so the app's existing rules apply to it: the salon is open while it runs, buying or being given a plan
// replaces it, and when it ends the salon is asked to choose a plan.
import type { PoolClient } from "pg";
import pool from "../../config/database";
import logger from "../../config/logger";
import { getTrialSettings } from "./trial-settings";

// The plan the trial is recorded against: the one with every tool. Nothing is charged for it.
export const TRIAL_PLAN_SLUG = "salonox-growth-monthly";

const DAY = 24 * 60 * 60 * 1000;

/**
 * Starts the trial and returns when it ends, or null when none was started. It is given only while Super Admin has the trial
 * switched on, and only to an owner who has never had a plan or trial on any salon (an unfinished checkout doesn't count),
 * so calling this again is safe: at registration, at salon setup and at login.
 * Never throws: a problem here must not stop someone creating their account or signing in.
 */
export async function startRegistrationTrial(salonId: string, userId: string, now: Date = new Date()): Promise<Date | null> {
    let client: PoolClient | null = null;
    try {
        const settings = await getTrialSettings();
        if (!settings.enabled) return null;
        const end = new Date(now.getTime() + settings.days * DAY);
        client = await pool.connect();
        await client.query("BEGIN");
        // One at a time per owner, so two requests together can't start two trials.
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`registration-trial:${userId}`]);
        // current_period_end is set as well as trial_end: an open row without an end date counts as never expiring.
        const { rows } = await client.query(
            `INSERT INTO subscriptions
                (salon_id, user_id, plan_id, status, is_trial, trial_start, trial_end, current_period_start, current_period_end)
             SELECT $1::uuid, $2::uuid, p.id, 'trialing', TRUE, $3::timestamp, $4::timestamp, $3::timestamp, $4::timestamp
             FROM subscription_plans p
             WHERE p.slug = $5 AND p.is_active = TRUE
               AND NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.salon_id = $1::uuid AND s.status NOT IN ('created', 'authenticated'))
               AND NOT EXISTS (SELECT 1 FROM subscriptions s LEFT JOIN salons sa ON sa.id = s.salon_id
                               WHERE (s.user_id = $2::uuid OR sa.owner_id = $2::uuid)
                                 AND (s.is_trial = TRUE OR s.status NOT IN ('created', 'authenticated')))
             LIMIT 1
             RETURNING id`,
            [salonId, userId, now.toISOString(), end.toISOString(), TRIAL_PLAN_SLUG],
        );
        await client.query("COMMIT");
        if (!rows[0]) {
            logger.debug("free trial not started: the salon or owner already had a plan or trial, or the trial plan is not active", { salonId, userId });
            return null;
        }
        logger.info("free trial started", { salonId, userId, days: settings.days });
        return end;
    } catch (err: any) {
        await client?.query("ROLLBACK").catch(() => undefined);
        logger.error("registration trial could not be started", { salonId, userId, error: err?.message });
        return null;
    } finally {
        client?.release();
    }
}
