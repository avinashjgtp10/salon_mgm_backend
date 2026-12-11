import { Router } from "express";
import { waPurchaseTemplatesController } from "./wa-purchase-templates.controller";
import { authMiddleware } from "../../middleware/auth.middleware";
import { roleMiddleware } from "../../middleware/role.middleware";
import { requireModule } from "../../middleware/moduleLock.middleware";

const router = Router();

router.use(authMiddleware, requireModule("marketing"));
router.use(roleMiddleware("salon_owner", "admin"));

// GET /api/v1/wa-automation/purchase-templates/:salonId
router.get("/:salonId", waPurchaseTemplatesController.list);
// PATCH /api/v1/wa-automation/purchase-templates/:salonId/:eventType  body: { body_text }
router.patch("/:salonId/:eventType", waPurchaseTemplatesController.updateWording);
// POST /api/v1/wa-automation/purchase-templates/:salonId/:eventType/submit
router.post("/:salonId/:eventType/submit", waPurchaseTemplatesController.submitForApproval);
// POST /api/v1/wa-automation/purchase-templates/:salonId/:eventType/reset
router.post("/:salonId/:eventType/reset", waPurchaseTemplatesController.reset);
// POST /api/v1/wa-automation/purchase-templates/:salonId/:eventType/default-wording
router.post("/:salonId/:eventType/default-wording", waPurchaseTemplatesController.useDefaultWording);
// POST /api/v1/wa-automation/purchase-templates/:salonId/:eventType/sync
router.post("/:salonId/:eventType/sync", waPurchaseTemplatesController.syncStatus);
// POST /api/v1/wa-automation/purchase-templates/:salonId/:eventType/test-send  body: { phone }
router.post("/:salonId/:eventType/test-send", waPurchaseTemplatesController.sendTest);

export default router;
