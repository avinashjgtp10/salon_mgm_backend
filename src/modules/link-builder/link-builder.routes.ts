import { Router } from "express";
import { authMiddleware } from "../../middleware/auth.middleware";
import { roleMiddleware } from "../../middleware/role.middleware";
import { requireAnyPermission } from "../../middleware/permission.middleware";
import { linkBuilderController } from "./link-builder.controller";

const router = Router();

// /generate only builds a booking URL from the salon's own slug and saves nothing. The Online booking page
// calls it on load, so a role with a Marketplace permission may use it as well as one with Manage Link Builder.
router.post(
    "/generate",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    requireAnyPermission(["manage_link_builder", "manage_marketplace", "view_marketplace"]),
    linkBuilderController.generate
);

export default router;
