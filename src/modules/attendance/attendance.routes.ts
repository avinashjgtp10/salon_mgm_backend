import { Router } from "express";
import { authMiddleware } from "../../middleware/auth.middleware";
import { roleMiddleware } from "../../middleware/role.middleware";
import { requirePermission, requireAnyPermission } from "../../middleware/permission.middleware";
import { attendanceController } from "./attendance.controller";

import { isMobileStaffRequest } from "../notifications/staffNotificationScope";
const router = Router();
const ownerAdmin = roleMiddleware("salon_owner", "admin");
const ownerAdminStaff = roleMiddleware("salon_owner", "admin", "staff");
// Attendance previously had NO permission check at all (role-only). Now
// gated by the Attendance ticket's dedicated View Attendance List/View
// Attendance Rules keys — Rules (settings) covers both read and write since
// the ticket only asks for one combined permission ("can access and manage
// Attendance Rules"), not separate view/edit ones.
const viewAttendanceList = requirePermission("view_attendance_list");
const viewAttendanceRules = requirePermission("view_attendance_rules");
// Reports ticket: Attendance Report has no dedicated backend endpoint — it
// reuses this range endpoint. New report-specific key OR'd alongside the
// existing feature permission, same treatment as the other 4 no-route
// reports (see inventory.routes.ts).
const viewAttendanceListOrReport = requireAnyPermission(["view_attendance_list", "view_report_attendance_report"]);

// Settings (Attendance Rules)
router.get("/settings",    authMiddleware, ownerAdminStaff, viewAttendanceRules, attendanceController.getSettings);
router.put("/settings",    authMiddleware, ownerAdminStaff, viewAttendanceRules, attendanceController.updateSettings);

// Who is checked in today — feeds the Calendar / Quick Sale "show only
// checked-in staff" filter, so it can't sit behind the attendance permissions
// those users may not hold. Exposes only staff ids + in/out state.
router.get("/staff-presence", authMiddleware, ownerAdminStaff, attendanceController.getStaffPresence);

// Dashboard + grid
router.get("/today",       authMiddleware, ownerAdminStaff, (req, res, next) => isMobileStaffRequest(req) ? next() : viewAttendanceList(req, res, next), attendanceController.getToday);
router.get("/monthly",     authMiddleware, ownerAdminStaff, viewAttendanceList, attendanceController.getMonthly);
router.get("/range",       authMiddleware, ownerAdminStaff, viewAttendanceListOrReport, attendanceController.getRange);
router.get("/summary",     authMiddleware, ownerAdminStaff, viewAttendanceList, attendanceController.getDailySummary);
// export_csv (System) is now a global master gate, not an OR'd fallback —
// must have BOTH view_attendance_list AND the global export_csv switch on.
router.get("/export",      authMiddleware, ownerAdminStaff, viewAttendanceList, requirePermission("export_csv"), attendanceController.exportCSV);
router.get("/staff/:staffId", authMiddleware, ownerAdminStaff, viewAttendanceList, attendanceController.getForStaff);

// Check in/out — self-service, not part of this ticket's permission list;
// left role-gated only, unchanged.
router.post("/check-in",   authMiddleware, ownerAdminStaff, attendanceController.checkIn);
router.post("/check-out",  authMiddleware, ownerAdminStaff, attendanceController.checkOut);
// Manager starts/ends a break for a staff member from the web Calendar (same role gate as check-in/out).
router.post("/break",      authMiddleware, ownerAdminStaff, attendanceController.startBreak);
router.post("/break/end",  authMiddleware, ownerAdminStaff, attendanceController.endBreak);
// Owner/admin completes a check-out that was forgotten on an earlier day, so the next check-in can go ahead.
router.post("/:id/complete-checkout", authMiddleware, ownerAdmin, attendanceController.completeMissedCheckOut);

// Activity log of punches, and undoing an accidental one. Owners and admins always; a manager (staff) needs the
// "Undo Check-In / Check-Out" permission. Seeing the log needs that or the attendance list permission.
router.get("/actions",                authMiddleware, ownerAdminStaff, requireAnyPermission(["undo_attendance", "view_attendance_list"]), attendanceController.listActions);
router.post("/actions/:actionId/undo", authMiddleware, ownerAdminStaff, requirePermission("undo_attendance"), attendanceController.undoAction);

// Biometric/QR/GPS device push (device must be configured with an auth token)
router.post("/push",       authMiddleware, ownerAdminStaff, attendanceController.push);

// Manual mark / edit — not named in this ticket's permission list either;
// left role-gated only. Marking a day from scratch stays owner/admin.
router.post("/mark",       authMiddleware, ownerAdmin,      attendanceController.manualMark);
// Staff may correct their OWN check-in/check-out times from the mobile app —
// self-service, like check-in/out above. updateRecord calls assertStaffScope,
// which for a mobile staff request requires the record's staff row to belong to
// the caller, so opening the role gate does not let staff edit anyone else's.
router.patch("/:id",       authMiddleware, ownerAdminStaff, attendanceController.updateRecord);

export default router;
