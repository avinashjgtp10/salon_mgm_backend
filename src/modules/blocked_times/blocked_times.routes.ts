import { Router } from "express";
import { authMiddleware } from "../../middleware/auth.middleware";
import { roleMiddleware } from "../../middleware/role.middleware";
import { requirePermission, requireAnyPermission } from "../../middleware/permission.middleware";
import { blockedTimesController } from "./blocked_times.controller";
import { validateCreateBlockedTime, validateUpdateBlockedTime } from "./blocked_times.validator";

const router = Router();
// Same keys as the staff-scoped routes in staff.routes.ts; reads also serve the Calendar.
const manageBlockedDay = requirePermission("manage_blocked_day");
const viewBlockedTimes = requireAnyPermission(["view_scheduled_shifts", "view_calendar", "manage_blocked_day"]);

router.post(
  "/",
  authMiddleware,
  roleMiddleware("salon_owner", "admin", "staff"),
  manageBlockedDay,
  validateCreateBlockedTime,
  blockedTimesController.create
);

router.get(
  "/",
  authMiddleware,
  roleMiddleware("salon_owner", "admin", "staff"),
  viewBlockedTimes,
  blockedTimesController.list
);

router.get(
  "/:id",
  authMiddleware,
  roleMiddleware("salon_owner", "admin", "staff"),
  viewBlockedTimes,
  blockedTimesController.getById
);

router.patch(
  "/:id",
  authMiddleware,
  roleMiddleware("salon_owner", "admin", "staff"),
  manageBlockedDay,
  validateUpdateBlockedTime,
  blockedTimesController.update
);

router.delete(
  "/:id",
  authMiddleware,
  roleMiddleware("salon_owner", "admin", "staff"),
  manageBlockedDay,
  blockedTimesController.delete
);

export default router;
