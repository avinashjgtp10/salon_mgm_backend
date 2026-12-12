import { Router } from "express";
import { authMiddleware } from "../../middleware/auth.middleware";
import { roleMiddleware } from "../../middleware/role.middleware";
import { requireAnyPermission } from "../../middleware/permission.middleware";
import { rosterController as c } from "./roster.controller";

// Roster planning, mounted at /api/v1/roster. Everything an owner needs to plan a week: templates, draft grid, copy, publish,
// holidays, minimum cover and the setup wizard. Shift swaps are approved here and offered / accepted from the staff app.
const router = Router();
const ownerAdminStaff = roleMiddleware("salon_owner", "admin", "staff");
const view = requireAnyPermission(["view_scheduled_shifts"]);
const edit = requireAnyPermission(["add_working_hours", "edit_working_hours", "manage_day_off", "copy_schedule"]);

router.get("/week", authMiddleware, ownerAdminStaff, view, c.week);
router.get("/templates", authMiddleware, ownerAdminStaff, view, c.templates);
router.post("/templates", authMiddleware, ownerAdminStaff, edit, c.createTemplate);
router.delete("/templates/:id", authMiddleware, ownerAdminStaff, edit, c.deleteTemplate);
router.post("/assign", authMiddleware, ownerAdminStaff, edit, c.assign);
router.post("/copy-week", authMiddleware, ownerAdminStaff, edit, c.copyWeek);
router.post("/discard", authMiddleware, ownerAdminStaff, edit, c.discard);
router.post("/publish", authMiddleware, ownerAdminStaff, edit, c.publish);
router.get("/settings", authMiddleware, ownerAdminStaff, view, c.settings);
router.put("/settings", authMiddleware, ownerAdminStaff, edit, c.saveSettings);
router.get("/wizard", authMiddleware, ownerAdminStaff, view, c.wizard);
router.get("/holidays", authMiddleware, ownerAdminStaff, view, c.holidays);
router.post("/holidays", authMiddleware, ownerAdminStaff, edit, c.addHoliday);
router.delete("/holidays/:id", authMiddleware, ownerAdminStaff, edit, c.deleteHoliday);
router.get("/swaps", authMiddleware, ownerAdminStaff, edit, c.pendingSwaps);
router.post("/swaps/:id/approve", authMiddleware, ownerAdminStaff, edit, c.approveSwap);
router.post("/swaps/:id/reject", authMiddleware, ownerAdminStaff, edit, c.rejectSwap);

export default router;
