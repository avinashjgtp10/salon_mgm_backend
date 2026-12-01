import { Router } from "express";
import { authMiddleware } from "../../middleware/auth.middleware";
import { roleMiddleware } from "../../middleware/role.middleware";
import { requirePermission, requireAnyPermission } from "../../middleware/permission.middleware";
import { refundsController } from "./refunds.controller";
import { validateAppointmentId, validateCreateRefund, validateReportRange } from "./refunds.validator";

const router = Router();
const ownerAdminStaff = roleMiddleware("salon_owner", "admin", "staff");

router.get(
    "/report",
    authMiddleware, ownerAdminStaff, requirePermission("view_report_refunds"),
    validateReportRange, refundsController.report,
);
router.get(
    "/appointment/:appointmentId",
    authMiddleware, ownerAdminStaff, requireAnyPermission(["view_payment_details", "refund_bill"]),
    validateAppointmentId, refundsController.getForAppointment,
);
router.post(
    "/appointment/:appointmentId",
    authMiddleware, ownerAdminStaff, requirePermission("refund_bill"),
    validateAppointmentId, validateCreateRefund, refundsController.create,
);

export default router;
