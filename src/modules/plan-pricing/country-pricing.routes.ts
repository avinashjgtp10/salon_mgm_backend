import { Router, Request, Response, NextFunction } from "express";
import { countryDurationPricingService, countryPricingService } from "./country-pricing.service";

// Mounted inside super-admin.routes.ts, which is already behind authMiddleware + superAdminMiddleware.
const router = Router();

router.get("/", async (_req: Request, res: Response, next: NextFunction) => {
    try {
        return res.json({ success: true, data: await countryPricingService.list() });
    } catch (err) { return next(err); }
});

// Per country price of each 3 / 6 / 12 month (or custom) term. "/durations" must stay above "/:country".
router.get("/durations", async (_req: Request, res: Response, next: NextFunction) => {
    try {
        return res.json({ success: true, data: await countryDurationPricingService.list() });
    } catch (err) { return next(err); }
});

router.get("/:country/durations", async (req: Request, res: Response, next: NextFunction) => {
    try {
        return res.json({ success: true, data: await countryDurationPricingService.get(req.params.country) });
    } catch (err) { return next(err); }
});

router.put("/:country/durations/:planId", async (req: Request, res: Response, next: NextFunction) => {
    try {
        if (req.body?.price === undefined) return res.status(400).json({ success: false, error: { code: "VALIDATION_ERROR", message: "price is required (null removes it)" } });
        return res.json({ success: true, data: await countryDurationPricingService.set(req.params.country, String(req.params.planId), req.body.price) });
    } catch (err) { return next(err); }
});

router.get("/:country", async (req: Request, res: Response, next: NextFunction) => {
    try {
        return res.json({ success: true, data: await countryPricingService.get(req.params.country) });
    } catch (err) { return next(err); }
});

router.put("/:country", async (req: Request, res: Response, next: NextFunction) => {
    try {
        return res.json({ success: true, data: await countryPricingService.set(req.params.country, req.body?.prices) });
    } catch (err) { return next(err); }
});

router.post("/:country/sync", async (req: Request, res: Response, next: NextFunction) => {
    try {
        return res.json({ success: true, data: await countryPricingService.sync(req.params.country) });
    } catch (err) { return next(err); }
});

export default router;
