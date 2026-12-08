// ============================================================
// SalonOx — WhatsApp Automation Routes
// ============================================================

import { Router } from 'express'
import { whatsappAutomationController } from './whatsapp-automation.controller'
import { authMiddleware } from '../../middleware/auth.middleware'
import { roleMiddleware } from '../../middleware/role.middleware'
import { requirePermission, requireAnyPermission } from '../../middleware/permission.middleware'
import { requireModule } from '../../middleware/moduleLock.middleware'

const router = Router()

router.use(authMiddleware)

// Previously these two routes had NO role check at all — any authenticated
// user could reach them (weaker than the sibling Marketing/Campaigns module,
// which over-restricted the other way by excluding staff entirely). Added
// the standard salon role gate plus real permission checks.
const ownerAdminStaff = [roleMiddleware('salon_owner', 'admin', 'staff'), requireModule('marketing')]
const viewAutomation = requirePermission('view_wa_automation')
// view_wa_automation/manage_wa_automation have no catalog row (an older,
// pre-existing gap — see the Marketing permissions ticket's notes) so there
// is no toggle anywhere for an owner to ever grant them. The Templates
// page's Trigger Templates tab reads/writes this same salon-settings
// endpoint for its per-event WhatsApp toggle, so it needs its own
// view_templates/edit_template OR-fallback the same as the Automation Logs
// page's own key — otherwise a staff member with View/Edit Template has no
// way to use half of the Templates page they were explicitly granted.
const viewAutomationOrTemplates = requireAnyPermission(['view_wa_automation', 'view_templates'])
const manageAutomationOrTemplates = requireAnyPermission(['manage_wa_automation', 'edit_template'])

// ── Message Logs ──────────────────────────────────────────────────────────────
// GET /api/v1/wa-automation/logs/:salonId?eventType=&status=&clientId=&page=&limit=
router.get('/logs/:salonId', ownerAdminStaff, viewAutomation, whatsappAutomationController.getLogs)

// ── Per-Salon Settings ────────────────────────────────────────────────────────
// GET /api/v1/wa-automation/settings/:salonId
router.get('/settings/:salonId', ownerAdminStaff, viewAutomationOrTemplates, whatsappAutomationController.getSalonSettings)
// PUT /api/v1/wa-automation/settings/:salonId  body: { event_type, is_active }
router.put('/settings/:salonId', ownerAdminStaff, manageAutomationOrTemplates, whatsappAutomationController.updateSalonSetting)

// ── Manual Job Trigger (Admin Only) ──────────────────────────────────────────
// POST /api/v1/wa-automation/run-job/:jobName
// jobName: scheduled-due-tick
// (package/membership expiry, appointment reminders and birthday
// moved to Scheduled Templates — see
// wa-scheduled-messages.routes.ts for their own list/action endpoints)
router.post('/run-job/:jobName', roleMiddleware('admin'), whatsappAutomationController.runJob)

export default router
