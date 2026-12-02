import { Router } from 'express';
import { authMiddleware } from '../../middleware/auth.middleware';
import { roleMiddleware } from '../../middleware/role.middleware';
import { requireAnyPermission, requirePermission } from '../../middleware/permission.middleware';
import { tabbyController } from './tabby.controller';

const router = Router();
const ownerAdminStaff = roleMiddleware('salon_owner', 'admin', 'staff');

// Credentials are financial setup: reading the (redacted) settings and every write
// need the Payment Gateways permissions. Only the flags-only /availability read is
// open to checkout staff, the same OR-pattern the Payment Machine settings use.
const viewSettings = requireAnyPermission(['manage_payment_gateways', 'view_settings_payment_gateways']);
const manage = requirePermission('manage_payment_gateways');
const viewAvailability = requireAnyPermission([
  'manage_payment_gateways', 'view_settings_payment_gateways', 'create_sales', 'manage_calendar',
]);

router.get('/',             authMiddleware, ownerAdminStaff, viewSettings,     tabbyController.getConfig);
router.put('/',             authMiddleware, ownerAdminStaff, manage,           tabbyController.saveConfig);
router.post('/test',        authMiddleware, ownerAdminStaff, manage,           tabbyController.testConnection);
router.post('/active',      authMiddleware, ownerAdminStaff, manage,           tabbyController.setActive);
router.get('/payments',     authMiddleware, ownerAdminStaff, viewSettings,     tabbyController.listPayments);
router.get('/availability', authMiddleware, ownerAdminStaff, viewAvailability, tabbyController.availability);

export default router;
