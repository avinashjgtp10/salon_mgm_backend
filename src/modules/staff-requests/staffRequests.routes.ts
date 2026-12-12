import { Router } from "express";
import { authMiddleware } from "../../middleware/auth.middleware";
import { roleMiddleware } from "../../middleware/role.middleware";
import { requireAnyPermission } from "../../middleware/permission.middleware";
import { staffRequestsController as c } from "./staffRequests.controller";

// Owner / manager inbox for leave requests and attendance corrections, mounted at /api/v1/staff-requests.
// Branch scope for managers is applied inside the service (own branch only, never their own requests).
const router = Router();
const ownerAdminStaff = roleMiddleware("salon_owner", "admin", "staff");
const manage = requireAnyPermission(["add_time_off", "edit_attendance"]);
const view = requireAnyPermission(["add_time_off", "edit_attendance", "view_scheduled_shifts", "view_attendance_list"]);

router.get("/leave-types", authMiddleware, ownerAdminStaff, view, c.leaveTypes);
router.get("/balances/:staffId", authMiddleware, ownerAdminStaff, view, c.balances);
router.get("/inbox", authMiddleware, ownerAdminStaff, manage, c.inbox);
router.get("/reassign", authMiddleware, ownerAdminStaff, manage, c.needsReassigning);
router.post("/flags/:id/dismiss", authMiddleware, ownerAdminStaff, manage, c.dismissFlag);
router.post("/reassign/:id/done", authMiddleware, ownerAdminStaff, manage, c.resolveReassign);
router.get("/payroll-checklist", authMiddleware, roleMiddleware("salon_owner", "admin"), c.payrollChecklist);
router.post("/staff/:staffId/leaves", authMiddleware, ownerAdminStaff, manage, c.addLeave);
router.post("/leaves/:id/approve", authMiddleware, ownerAdminStaff, manage, c.approveLeave);
router.post("/leaves/:id/reject", authMiddleware, ownerAdminStaff, manage, c.rejectLeave);
router.post("/corrections/bulk-approve", authMiddleware, ownerAdminStaff, manage, c.bulkApprove);
router.post("/corrections/:id/approve", authMiddleware, ownerAdminStaff, manage, c.approveCorrection);
router.post("/corrections/:id/reject", authMiddleware, ownerAdminStaff, manage, c.rejectCorrection);

export default router;
