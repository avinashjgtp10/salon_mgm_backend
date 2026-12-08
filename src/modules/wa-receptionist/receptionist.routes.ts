import { NextFunction, Request, Response, Router } from "express";
import { authMiddleware } from "../../middleware/auth.middleware";
import { roleMiddleware } from "../../middleware/role.middleware";
import { requirePermission } from "../../middleware/permission.middleware";
import { requireModule } from "../../middleware/moduleLock.middleware";
import { AppError } from "../../middleware/error.middleware";
import { sendSuccess } from "../utils/response.util";
import { receptionistAdmin } from "./receptionist.admin";

type AuthRequest = Request & { user?: { userId: string; salonId?: string | null } };

// The salon always comes from the signed-in user.
const handle = (work: (ctx: { salonId: string; userId: string; req: AuthRequest }) => Promise<unknown>) =>
    async (req: AuthRequest, res: Response, next: NextFunction) => {
        try {
            if (!req.user?.salonId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
            return sendSuccess(res, 200, await work({ salonId: req.user.salonId, userId: req.user.userId, req }), "OK");
        } catch (err) {
            return next(err);
        }
    };

const router = Router();
// Turning an assistant that talks to clients on or off is for the owner / admin only.
const ownerOnly = [authMiddleware, roleMiddleware("salon_owner", "admin"), requireModule("marketing")];
const anyone = [authMiddleware, roleMiddleware("salon_owner", "admin", "staff"), requireModule("marketing")];

router.get("/settings", ownerOnly, handle(({ salonId }) => receptionistAdmin.getSettings(salonId)));
router.put("/settings", ownerOnly, handle(({ salonId, userId, req }) => receptionistAdmin.saveSettings(salonId, userId, req.body)));

// Same permissions as the Inbox: seeing a chat shows the status, replying to it allows pause / resume.
router.get("/chats/:phone", anyone, requirePermission("view_inbox"), handle(({ salonId, req }) => receptionistAdmin.getChat(salonId, String(req.params.phone))));
router.post("/chats/:phone/pause", anyone, requirePermission("reply_to_conversation"), handle(({ salonId, req }) => receptionistAdmin.pause(salonId, String(req.params.phone))));
router.post("/chats/:phone/resume", anyone, requirePermission("reply_to_conversation"), handle(({ salonId, req }) => receptionistAdmin.resume(salonId, String(req.params.phone))));

export default router;
