import { Router, Request, Response, NextFunction } from 'express';
import { authMiddleware } from '../../middleware/auth.middleware';
import { roleMiddleware } from '../../middleware/role.middleware';
import { requirePermission } from '../../middleware/permission.middleware';
import { couponsController } from './coupons.controller';
import { couponMessage } from './coupons.message';
import { requireSalon } from '../../middleware/salon.middleware';
import { sendSuccess } from '../utils/response.util';

const router = Router();
// Previously any staff had full CRUD with zero permission check — closed
// via view_coupons/manage_coupons.
const ownerAdminStaff = roleMiddleware('salon_owner', 'admin', 'staff');
const viewCoupons = requirePermission('view_coupons');
const manageCoupons = requirePermission('manage_coupons');

// Validate stays open to any authenticated user — it's a read-only "is this
// code valid" check used at checkout, not a management action.
router.post('/validate', authMiddleware, couponsController.validate);

// ---------------- MANAGEMENT (Settings → Coupons) ----------------
// This salon's own coupons (never the global salon_id IS NULL ones). Used to
// be GET /mine; it took over GET / when that was renamed, replacing the old
// unused "active + global" list handler that lived here.
router.get('/', authMiddleware, ownerAdminStaff, viewCoupons, couponsController.listOwn);
router.post('/', authMiddleware, ownerAdminStaff, manageCoupons, couponsController.create);
router.post('/bulk', authMiddleware, ownerAdminStaff, manageCoupons, couponsController.createBulk);
router.patch('/:id', authMiddleware, ownerAdminStaff, manageCoupons, couponsController.update);
router.delete('/batch/:batchId', authMiddleware, ownerAdminStaff, manageCoupons, couponsController.removeBatch);
router.delete('/:id', authMiddleware, ownerAdminStaff, manageCoupons, couponsController.remove);

// The default WhatsApp message that carries a coupon code.
const message = (work: (salonId: string) => Promise<unknown>, done: string) =>
    (req: Request, res: Response, next: NextFunction) => {
        work((req as Request & { user: { salonId: string } }).user.salonId)
            .then((result) => sendSuccess(res, 200, result, done))
            .catch(next);
    };
const managed = [authMiddleware, requireSalon, ownerAdminStaff, manageCoupons];

router.get('/message', authMiddleware, requireSalon, ownerAdminStaff, viewCoupons, message(couponMessage.status, 'Message fetched'));
router.post('/message/submit', ...managed, message(couponMessage.submit, 'Sent for approval'));
router.post('/message/sync', ...managed, message(couponMessage.sync, 'Status checked'));
router.post('/message/template', ...managed, message(couponMessage.campaignTemplate, 'Template ready'));

export default router;
