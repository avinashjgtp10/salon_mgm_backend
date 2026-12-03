import { Router, Request, Response, NextFunction } from "express";
import pool from "../../config/database";
import { gaReports } from "./ga-report";
import { AppError } from "../../middleware/error.middleware";

// SalonOx's own Google Analytics Measurement ID (platform_analytics_settings). The ID is public: the app needs it
// before anyone signs in. Writing it is mounted inside super-admin.routes.ts, behind auth + superAdmin.
const UNDEFINED_TABLE = "42P01";

async function read(): Promise<{ ga_measurement_id: string | null }> {
    try {
        const { rows } = await pool.query(`SELECT ga_measurement_id FROM platform_analytics_settings WHERE id = TRUE`);
        return { ga_measurement_id: rows[0]?.ga_measurement_id ?? null };
    } catch (err: any) {
        if (err?.code === UNDEFINED_TABLE) return { ga_measurement_id: null };
        throw err;
    }
}

export const platformAnalyticsPublicRoutes = Router();
platformAnalyticsPublicRoutes.get("/", async (_req: Request, res: Response, next: NextFunction) => {
    try { return res.json({ success: true, data: await read() }); } catch (err) { return next(err); }
});

export const platformAnalyticsAdminRoutes = Router();
platformAnalyticsAdminRoutes.get("/reporting", async (_req: Request, res: Response, next: NextFunction) => {
    try { return res.json({ success: true, data: await gaReports.platformSettings() }); } catch (err) { return next(err); }
});
platformAnalyticsAdminRoutes.put("/reporting", async (req: Request & { user?: { userId: string } }, res: Response, next: NextFunction) => {
    try { return res.json({ success: true, data: await gaReports.setPlatformSettings(req.body ?? {}, req.user?.userId ?? null) }); } catch (err) { return next(err); }
});
platformAnalyticsAdminRoutes.get("/realtime", async (_req: Request, res: Response, next: NextFunction) => {
    try { return res.json({ success: true, data: await gaReports.platformRealtime() }); } catch (err) { return next(err); }
});
platformAnalyticsAdminRoutes.get("/report",async (req: Request, res: Response, next: NextFunction) => {
    try { return res.json({ success: true, data: await gaReports.forPlatform(req.query.days) }); } catch (err) { return next(err); }
});
platformAnalyticsAdminRoutes.put("/", async (req: Request & { user?: { userId: string } }, res: Response, next: NextFunction) => {
    try {
        const raw = req.body?.ga_measurement_id;
        if (raw !== null && typeof raw !== "string") throw new AppError(400, "ga_measurement_id must be text", "VALIDATION_ERROR");
        const id = (raw ?? "").trim().toUpperCase() || null;
        if (id && !/^G-[A-Z0-9]{4,16}$/.test(id)) throw new AppError(400, "Enter only the Measurement ID, which looks like G-XXXXXXXXXX", "VALIDATION_ERROR");
        try {
            await pool.query(
                `INSERT INTO platform_analytics_settings (id, ga_measurement_id, updated_by, updated_at) VALUES (TRUE, $1, $2, NOW())
                 ON CONFLICT (id) DO UPDATE SET ga_measurement_id = $1, updated_by = $2, updated_at = NOW()`,
                [id, req.user?.userId ?? null]
            );
        } catch (err: any) {
            if (err?.code === UNDEFINED_TABLE) throw new AppError(503, "Run Migration/add_google_analytics.sql first.", "FEATURE_UNAVAILABLE");
            throw err;
        }
        return res.json({ success: true, data: { ga_measurement_id: id } });
    } catch (err) { return next(err); }
});
