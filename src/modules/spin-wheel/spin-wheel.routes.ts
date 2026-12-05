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
import { uploadMiddleware } from "../../middleware/upload.middleware";
import { uploadAvatarToS3 } from "../utils/avatar.upload";
import { sendSuccess } from "../utils/response.util";
import { spinWheelPublicService } from "./spin-wheel.public.service";
import { spinRedemption } from "./spin-wheel.redemption";
import { spinWheelService } from "./spin-wheel.service";

type AuthRequest = Request & { user?: { userId: string; role?: string; salonId?: string }; file?: Express.Multer.File };

const wrap = (fn: (req: AuthRequest, res: Response) => Promise<unknown>) =>
    (req: Request, res: Response, next: NextFunction) => { fn(req as AuthRequest, res).catch(next); };

const param = (req: Request, name: string) => String(req.params[name]);

// ── Public (no login) ─────────────────────────────────────────────────────────
const limiter = (keyPrefix: string, points: number, duration: number) =>
    new RateLimiterRedis({ storeClient: redis, keyPrefix, points, duration });

// Every code sent costs money, so sending is limited per address, per number and per campaign per day.
const reads = limiter("spin_read_ip", 240, 60);
const attempts = limiter("spin_try_ip", 60, 10 * 60);
const codesByIp = limiter("spin_otp_ip", 15, 60 * 60);
const codesByPhone = limiter("spin_otp_phone", 5, 60 * 60 * 24);
const codesByCampaign = limiter("spin_otp_campaign", 500, 60 * 60 * 24);

const limit = (checks: (req: Request) => Array<[RateLimiterRedis, string]>) =>
    async (req: Request, _res: Response, next: NextFunction) => {
        try {
            for (const [rate, key] of checks(req)) await rate.consume(key);
            return next();
        } catch (rejection: any) {
            // A real Error means Redis failed; anything else is the limit being hit.
            if (rejection instanceof Error) {
                logger.error("[spin-wheel] rate limiter unavailable", { message: rejection.message });
                return next();
            }
            return next(new AppError(429, "Too many attempts. Please try again later.", "RATE_LIMITED"));
        }
    };

const ip = (req: Request) => String(req.ip || "unknown");

export const spinWheelPublicRoutes = Router();

spinWheelPublicRoutes.get("/:slug", limit((req) => [[reads, ip(req)]]), wrap(async (req, res) =>
    sendSuccess(res, 200, await spinWheelPublicService.info(param(req, "slug")), "Campaign fetched")));

spinWheelPublicRoutes.post("/:slug/otp",
    limit((req) => [
        [codesByIp, ip(req)],
        [codesByPhone, String(req.body?.phone_number ?? "").replace(/\D/g, "").slice(-10) || ip(req)],
        [codesByCampaign, param(req, "slug")],
    ]),
    wrap(async (req, res) => sendSuccess(res, 200, await spinWheelPublicService.requestOtp(param(req, "slug"), req.body), "Code sent")));

spinWheelPublicRoutes.post("/:slug/verify", limit((req) => [[attempts, ip(req)]]), wrap(async (req, res) =>
    sendSuccess(res, 200, await spinWheelPublicService.verifyOtp(param(req, "slug"), req.body), "Verified")));

spinWheelPublicRoutes.post("/:slug/spin", limit((req) => [[attempts, ip(req)]]), wrap(async (req, res) =>
    sendSuccess(res, 200, await spinWheelPublicService.spin(param(req, "slug"), req.body), "Spin recorded")));

// ── Salon side ────────────────────────────────────────────────────────────────
const router = Router();
router.use(authMiddleware, requireSalon, roleMiddleware("salon_owner", "admin", "staff"));

const salon = (req: AuthRequest) => req.user!.salonId!;

// Checkout: whoever can bill can see and redeem a client's rewards, even if Marketing is closed to them.
router.get("/client-rewards", requireAnyPermission(["create_sales", "manage_calendar"]), wrap(async (req, res) => {
    const clientId = String(req.query.clientId ?? "").trim();
    if (!clientId) throw new AppError(400, "clientId is required", "VALIDATION_ERROR");
    return sendSuccess(res, 200, await spinRedemption.listForClient(salon(req), clientId), "Rewards fetched");
}));

router.use(requireModule("marketing"), requireModule("spin_wheel"));

router.get("/report", requirePermission("view_report_spin_wheel"), wrap(async (req, res) =>
    sendSuccess(res, 200, await spinWheelService.report(salon(req), req.query), "Report fetched")));

const view = requirePermission("view_spin_wheel");
const manage = requirePermission("manage_spin_wheel");

router.post("/banner", manage, uploadMiddleware.single("banner"), wrap(async (req, res) => {
    if (!req.file) throw new AppError(400, "No image file provided", "FILE_REQUIRED");
    const url = await uploadAvatarToS3(req.file.path, `${salon(req)}-${Date.now()}`, req.file.mimetype, "spin-banners");
    return sendSuccess(res, 200, { url }, "Banner uploaded");
}));

// The salon's WhatsApp message with the code, which must be approved before a campaign goes live.
router.get("/reward-message", view, wrap(async (req, res) =>
    sendSuccess(res, 200, await spinWheelService.rewardMessage(salon(req)), "Message fetched")));

router.post("/reward-message/submit", manage, wrap(async (req, res) =>
    sendSuccess(res, 200, await spinWheelService.submitRewardMessage(salon(req)), "Sent for approval")));

router.post("/reward-message/sync", manage, wrap(async (req, res) =>
    sendSuccess(res, 200, await spinWheelService.syncRewardMessage(salon(req)), "Status checked")));

router.get("/campaigns", view, wrap(async (req, res) =>
    sendSuccess(res, 200, await spinWheelService.list(salon(req)), "Campaigns fetched")));

router.post("/campaigns", manage, wrap(async (req, res) =>
    sendSuccess(res, 201, await spinWheelService.create(salon(req), req.user!.userId, req.body), "Campaign created")));

router.get("/campaigns/:id", view, wrap(async (req, res) =>
    sendSuccess(res, 200, await spinWheelService.get(param(req, "id"), salon(req)), "Campaign fetched")));

router.patch("/campaigns/:id", manage, wrap(async (req, res) =>
    sendSuccess(res, 200, await spinWheelService.update(param(req, "id"), salon(req), req.body), "Campaign saved")));

router.patch("/campaigns/:id/status", manage, wrap(async (req, res) =>
    sendSuccess(res, 200, await spinWheelService.setStatus(param(req, "id"), salon(req), req.body?.status), "Campaign updated")));

router.delete("/campaigns/:id", manage, wrap(async (req, res) => {
    await spinWheelService.remove(param(req, "id"), salon(req));
    return sendSuccess(res, 200, null, "Campaign deleted");
}));

router.get("/campaigns/:id/analytics", view, wrap(async (req, res) =>
    sendSuccess(res, 200, await spinWheelService.analytics(param(req, "id"), salon(req)), "Results fetched")));

router.get("/campaigns/:id/entries", view, wrap(async (req, res) =>
    sendSuccess(res, 200, await spinWheelService.entries(param(req, "id"), salon(req), req.query), "Participants fetched")));

export default router;
