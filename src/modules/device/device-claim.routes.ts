import { Router, Request, Response, NextFunction } from "express";
import { deviceService } from "./device.service";

// Mounted inside super-admin.routes.ts, which is already behind authMiddleware + superAdminMiddleware.
// An installer issues the code for one salon and one serial number; the salon enters it to register the device.
const router = Router();

router.post("/", async (req: Request & { user?: { userId: string } }, res: Response, next: NextFunction) => {
    try {
        const data = await deviceService.issueClaimCode(String(req.body?.serial_no ?? ""), String(req.body?.salon_id ?? ""), req.user?.userId ?? "");
        return res.status(201).json({ success: true, data });
    } catch (err) { return next(err); }
});

export default router;
