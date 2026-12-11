import { Router, Request, Response, NextFunction } from "express";
import { authMiddleware } from "../../middleware/auth.middleware";
import { roleMiddleware } from "../../middleware/role.middleware";
import { requirePermission } from "../../middleware/permission.middleware";
import { AppError } from "../../middleware/error.middleware";
import { sendSuccess } from "../utils/response.util";
import { homeServiceTrackingService as s } from "./home-service-tracking.service";
import type { Actor } from "./home-service-tracking.types";

/**
 * Live staff location for Home Service bookings.
 *
 * Mounted at /api/v1/home-service-tracking. Two endpoints:
 *   POST /:appointmentId   the assigned staff member's phone sends a position
 *   GET  /:appointmentId   an owner, admin or permitted manager watches
 *
 * The write is deliberately NOT behind a permission key: the service accepts a
 * ping only from the staff member the booking is assigned to, and a key on top
 * of that would let an owner lock a staff member out of a booking they have
 * been told to travel to. The read is behind view_home_service_tracking
 * (Migration/create_home_service_staff_tracking.sql), which owners and admins
 * bypass as they do every other salon-wide read.
 */
const router = Router();

type R = Request & { user?: { userId: string; salonId?: string | null; role?: string } };

const actor = (req: R): Actor => {
  if (!req.user?.userId) throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
  if (!req.user.salonId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
  return { userId: req.user.userId, salonId: req.user.salonId, role: String(req.user.role ?? "") };
};

const h =
  (status: number, msg: string, fn: (req: R) => Promise<unknown>) =>
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      return sendSuccess(res, status, await fn(req as R), msg);
    } catch (e) {
      return next(e);
    }
  };

const guard = [authMiddleware, roleMiddleware("salon_owner", "admin", "staff")];

router.post(
  "/:appointmentId",
  ...guard,
  h(201, "Location recorded", (r) => s.record(actor(r), String(r.params.appointmentId), r.body ?? {})),
);

router.get(
  "/:appointmentId",
  ...guard,
  requirePermission("view_home_service_tracking"),
  h(200, "Live location fetched", (r) => s.live(actor(r), String(r.params.appointmentId))),
);

export default router;
