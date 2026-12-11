import { Router, Request, Response, NextFunction } from "express";
import { RateLimiterRedis } from "rate-limiter-flexible";
import redis from "../../config/redis";
import logger from "../../config/logger";
import { authMiddleware } from "../../middleware/auth.middleware";
import { AppError } from "../../middleware/error.middleware";
import { requireModule } from "../../middleware/moduleLock.middleware";
import { requireAnyPermission, requirePermission } from "../../middleware/permission.middleware";
import { roleMiddleware } from "../../middleware/role.middleware";
import { requireSalon } from "../../middleware/salon.middleware";
import { sendSuccess } from "../utils/response.util";
import { giftCardsService } from "./gift-cards.service";

type AuthRequest = Request & { user?: { userId: string; role?: string; salonId?: string } };

const wrap = (fn: (req: AuthRequest, res: Response) => Promise<unknown>) =>
    (req: Request, res: Response, next: NextFunction) => { fn(req as AuthRequest, res).catch(next); };

const param = (req: Request, name: string) => String(req.params[name]);

// Stops codes being guessed at the counter.
const tries = new RateLimiterRedis({ storeClient: redis, keyPrefix: "gift_redeem_user", points: 20, duration: 10 * 60 });

async function limitTries(req: Request, _res: Response, next: NextFunction) {
    try {
        await tries.consume(String((req as AuthRequest).user?.userId ?? req.ip));
        return next();
    } catch (rejection: any) {
        // A real Error means Redis failed; anything else is the limit being hit.
        if (rejection instanceof Error) {
            logger.error("[gift-cards] rate limiter unavailable", { message: rejection.message });
            return next();
        }
        return next(new AppError(429, "Too many attempts. Please try again later.", "RATE_LIMITED"));
    }
}

const router = Router();
router.use(authMiddleware, requireSalon, roleMiddleware("salon_owner", "admin", "staff"));

const salon = (req: AuthRequest) => req.user!.salonId!;

// Checkout: whoever can bill can redeem a code, even if the Gift Cards page is closed to them.
router.post("/redeem", requireAnyPermission(["create_sales", "manage_calendar"]), limitTries, wrap(async (req, res) =>
    sendSuccess(res, 200, await giftCardsService.redeemCode(req.body?.code, req.body?.clientId, salon(req), req.user!.userId), "Gift card redeemed")));

router.use(requireModule("gift_cards"));

const view = requirePermission("view_gift_cards");
const manage = requirePermission("manage_gift_cards");

// The salon's WhatsApp message with the code, which must be approved before codes can be sent.
router.get("/message", view, wrap(async (req, res) =>
    sendSuccess(res, 200, await giftCardsService.message(salon(req)), "Message fetched")));

router.post("/message/submit", manage, wrap(async (req, res) =>
    sendSuccess(res, 200, await giftCardsService.submitMessage(salon(req)), "Sent for approval")));

router.post("/message/sync", manage, wrap(async (req, res) =>
    sendSuccess(res, 200, await giftCardsService.syncMessage(salon(req)), "Status checked")));

router.get("/recipient", manage, wrap(async (req, res) =>
    sendSuccess(res, 200, await giftCardsService.recipient(salon(req), req.query.dial, req.query.phone), "Recipient checked")));

router.get("/", view, wrap(async (req, res) =>
    sendSuccess(res, 200, await giftCardsService.list(salon(req)), "Gift cards fetched")));

router.post("/", manage, wrap(async (req, res) =>
    sendSuccess(res, 201, await giftCardsService.sell(salon(req), req.user!.userId, req.body), "Gift card sold")));

router.post("/:id/send", manage, wrap(async (req, res) =>
    sendSuccess(res, 200, await giftCardsService.send(param(req, "id"), salon(req)), "Message processed")));

router.post("/:id/cancel", manage, wrap(async (req, res) => {
    await giftCardsService.cancel(param(req, "id"), salon(req));
    return sendSuccess(res, 200, null, "Gift card cancelled");
}));

router.post("/:id/redeem", manage, wrap(async (req, res) =>
    sendSuccess(res, 200, await giftCardsService.redeemToRecipient(param(req, "id"), salon(req), req.user!.userId), "Gift card redeemed")));

export default router;
