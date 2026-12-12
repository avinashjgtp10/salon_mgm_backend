import { Router } from "express";
import { authMiddleware } from "../../middleware/auth.middleware";
import { roleMiddleware } from "../../middleware/role.middleware";
import { requireMobileStaff } from "./mobileStaff.middleware";
import { mobileStaffController } from "./mobileStaff.controller";
import { mobileRequestsController as req } from "../staff-requests/staffRequests.controller";
import { mobileRosterController as roster } from "../roster/roster.controller";

// Dedicated API for staff using the SalonOX mobile app, mounted at
// /api/v1/mobile/staff. Access: valid JWT → staff role → the caller's own
// active staff record (requireMobileStaff). Role permissions are not consulted
// because every route is scoped to the caller's own data. Client headers such
// as X-Salonox-Client play no part in authorization here.
const router = Router();

router.use(authMiddleware, roleMiddleware("staff"), requireMobileStaff);

router.get("/me", mobileStaffController.me);
router.get("/me/calendar-access", mobileStaffController.calendarAccess);
router.get("/me/product-audit-access", mobileStaffController.productAuditAccess);
router.get("/me/addresses", mobileStaffController.addresses);
router.get("/me/emergency-contacts", mobileStaffController.emergencyContacts);

router.get("/appointments", mobileStaffController.appointments);
router.get("/appointments/:id", mobileStaffController.appointmentById);

router.get("/schedule", mobileStaffController.schedule);

router.get("/revenue", mobileStaffController.revenue);

router.get("/attendance", mobileStaffController.attendance);
router.post("/attendance/check-in", mobileStaffController.checkIn);
router.post("/attendance/break", mobileStaffController.startBreak);
router.post("/attendance/check-out", mobileStaffController.checkOut);
router.post("/attendance/bulk-check-out", mobileStaffController.bulkCheckOut);

// Self-service: leave requests and attendance corrections (QA plan Phase 2)
router.get("/leave-types", req.leaveTypes);
router.get("/leaves", req.myLeaves);
router.post("/leaves", req.requestLeave);
router.post("/leaves/:id/cancel", req.cancelLeave);
router.get("/corrections", req.myCorrections);
router.post("/corrections", req.requestCorrection);
router.post("/corrections/:id/cancel", req.cancelCorrection);
router.get("/swaps", roster.openSwaps);
router.post("/swaps", roster.offerSwap);
router.post("/swaps/:id/accept", roster.acceptSwap);
router.get("/payslips", req.payslips);
router.get("/payslips/:id/pdf", req.payslipPdf);

router.get("/notifications", mobileStaffController.notifications);
router.get("/notifications/unread-count", mobileStaffController.unreadNotificationCount);
router.patch("/notifications/read-all", mobileStaffController.markAllNotificationsRead);
router.patch("/notifications/:id/read", mobileStaffController.markNotificationRead);

export default router;
