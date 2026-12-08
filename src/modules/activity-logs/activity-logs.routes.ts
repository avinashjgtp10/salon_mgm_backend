import { NextFunction, Request, Response, Router } from "express";
import { authMiddleware } from "../../middleware/auth.middleware";
import { roleMiddleware } from "../../middleware/role.middleware";
import { requirePermission } from "../../middleware/permission.middleware";
import { requireSalon } from "../../middleware/salon.middleware";
import { getSalonTimezone } from "../../config/salonTimezone";
import { sendSuccess } from "../utils/response.util";
import { activityLogsRepository } from "./activity-logs.repository";
import { ACTIVITY_ACTIONS, ACTIVITY_MODULES } from "./activity-logs.rules";

const router = Router();

// A file the browser built itself (reports, on-screen exports) never reaches the server, so the screen reports it here.
// Any signed-in salon user may report their own download: the export permission was already checked on screen, and
// seeing the log (below) needs a different permission.
router.post(
  "/downloads",
  authMiddleware,
  roleMiddleware("salon_owner", "admin", "staff"),
  requireSalon,
  async (req: Request & { user?: any }, res: Response, next: NextFunction) => {
    try {
      const user = req.user;
      const name = typeof req.body?.name === "string" ? req.body.name.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 80) : "";
      const format = String(req.body?.format ?? "").toLowerCase();
      if (!name || !["csv", "excel", "pdf"].includes(format)) {
        return res.status(400).json({ success: false, error: { code: "VALIDATION_ERROR", message: "name and format (csv, excel or pdf) are required" } });
      }
      if (!user.platformContext && user.impersonatedBy !== "super_admin") {
        await activityLogsRepository.recordDownload({
          salonId: String(user.salonId), userId: String(user.userId), role: user.role ?? null, name, format, ip: req.ip,
        });
      }
      return sendSuccess(res, 200, null, "Download recorded");
    } catch (err) {
      return next(err);
    }
  },
);

// Owners and admins always pass; staff need the view_activity_logs permission.
router.use(
  authMiddleware,
  roleMiddleware("salon_owner", "admin", "staff"),
  requireSalon,
  requirePermission("view_activity_logs"),
);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const date = (v: unknown) => (typeof v === "string" && DATE_RE.test(v) && !Number.isNaN(Date.parse(v)) ? v : undefined);
/** Accepts "a,b" and returns ["a","b"]. */
const list = (v: unknown) => (typeof v === "string" ? v.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 100) : []);
const int = (v: unknown, fallback: number, max: number) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? Math.min(n, max) : fallback;
};

router.get("/", async (req: Request & { user?: any }, res: Response, next: NextFunction) => {
  try {
    const salonId = String(req.user.salonId);
    const q = req.query;
    const result = await activityLogsRepository.list(salonId, await getSalonTimezone(salonId), {
      from: date(q.from),
      to: date(q.to),
      userIds: list(q.userIds),
      actions: list(q.actions),
      modules: list(q.modules),
      search: typeof q.search === "string" ? q.search.trim().slice(0, 100) : undefined,
      page: int(q.page, 1, 100_000),
      limit: int(q.limit, 20, 100),
    });
    return sendSuccess(res, 200, result, "Activity logs fetched successfully");
  } catch (err) {
    return next(err);
  }
});

router.get("/filters", async (req: Request & { user?: any }, res: Response, next: NextFunction) => {
  try {
    const users = await activityLogsRepository.users(String(req.user.salonId));
    return sendSuccess(res, 200, { users, actions: ACTIVITY_ACTIONS, modules: ACTIVITY_MODULES }, "Filters fetched successfully");
  } catch (err) {
    return next(err);
  }
});

export default router;
