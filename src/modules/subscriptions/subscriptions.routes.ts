import { Router } from "express"
import { subscriptionsController } from "./subscriptions.controller"
import { authMiddleware } from "../../middleware/auth.middleware"
import { validateStartTrial } from "./subscriptions.validator"
import { planPricingService } from "../plan-pricing/plan-pricing.service"
import { subscriptionPricingService } from "../subscription-pricing/pricing.service"
import { subscriptionCheckoutService } from "./subscription-checkout.service"
import { subscriptionPlanChangeService } from "./subscription-plan-change.service"
import { subscriptionInvoicesService } from "../subscription-invoices/subscription-invoices.service"
import { getSalonId } from "../utils/salon.util"
import { AppError } from "../../middleware/error.middleware"
import { requireModule } from "../../middleware/moduleLock.middleware"
import logger from "../../config/logger"
import { subscriptionBillingService } from "../subscription-billing/subscription-billing.service"
import { subscriptionUpgradeService } from "../subscription-upgrade/subscription-upgrade.service"
import { subscriptionDurationsService } from "../subscription-durations/subscription-durations.service"
import { salonsService } from "../salons/salons.service"
import { subscriptionsService } from "./subscriptions.service"
import { subscriptionBillingActions } from "./subscription-cancel.service"
import { assertSalonAccess, canAccessSalon } from "../../middleware/salon-access"
import { getTrialSettings } from "./trial-settings"

const router = Router()

// A missed or misconfigured Razorpay webhook must not leave a paid account inactive: before answering a "do I have a plan?" question,
// ask Razorpay about the caller's own unfinished checkouts. Uses the caller's own user and salon (never the URL's), and never throws.
const reconcileCaller = async (req: any) => {
    const userId = req.user?.userId
    if (!userId) return
    let salonId: string | null = null
    try {
        salonId = await getSalonId(req)
    } catch { /* no salon yet (still onboarding): the user's own checkouts are still reconciled */ }
    await subscriptionCheckoutService.reconcilePending(userId, salonId)
}

// Public: whether a free trial is offered and for how many days, so no page promises something the server won't give.
router.get("/trial-offer", async (_req, res, next) => {
    try {
        res.set("Cache-Control", "no-store")
        const { enabled, days } = await getTrialSettings()
        res.json({ success: true, data: { enabled, days } })
    } catch (err) { next(err) }
})

// ─── Plans ────────────────────────────────────────────────────
router.get("/plans", subscriptionsController.listPlans)
router.get("/plans/:id", subscriptionsController.getPlan)

// Public: Basic / Advance / Growth with their monthly + yearly amounts (set by Super Admin on the Plans page).
router.get("/catalog", async (_req, res, next) => {
    try {
        res.json({ success: true, data: await planPricingService.catalog() })
    } catch (err) { next(err) }
})

// Public: the active duration options (3 / 6 / 12 months or custom) of every plan, with base price, GST and the final price.
// ?country=US adds each option's own price for that country (`local`), where Super Admin saved one.
router.get("/duration-options", async (req, res, next) => {
    try {
        // Never cached: a price, GST or active-status change in Super Admin must show on the website on the next load.
        res.set("Cache-Control", "no-store")
        res.json({ success: true, data: await subscriptionDurationsService.listPublic(req.query.country) })
    } catch (err) { next(err) }
})

// Public: every plan and billing cycle priced for one country (?country=US), calculated on the server with the landing page's own
// rules (INR price x live rate; India + GST). Used by the plan screens; checkout recalculates the amount itself.
router.get("/pricing", async (req, res, next) => {
    try {
        res.json({ success: true, data: await subscriptionPricingService.quoteAll(typeof req.query.country === "string" ? req.query.country : undefined) })
    } catch (err) { next(err) }
})

// Owner/admin starts paying for a plan: creates the Razorpay subscription and returns its hosted payment page.
router.post("/checkout", authMiddleware, async (req, res, next) => {
    try {
        const user = (req as any).user as { userId: string; role?: string } | undefined
        if (!user?.userId) throw new AppError(401, "Unauthorized", "UNAUTHORIZED")
        // Right after registration there is no salon yet (onboarding creates it): that is allowed, the subscription
        // then belongs to the user and is attached to the salon when it is created. Once a salon exists, only its
        // owner/admin can change the plan.
        let salonId: string | null = null
        try {
            salonId = await getSalonId(req)
        } catch (err) {
            if (!(err instanceof AppError && err.code === "NO_SALON_CONTEXT")) throw err
        }
        if (salonId && user.role !== "salon_owner" && user.role !== "admin") {
            throw new AppError(403, "Only the salon owner can change the plan", "FORBIDDEN")
        }
        const data = await subscriptionCheckoutService.createCheckout(salonId, user.userId, req.body?.tier, req.body?.cycle, req.body?.country, req.body?.consent_token)
        res.status(201).json({ success: true, data })
    } catch (err) { next(err) }
})

// A plan change for a subscription billed in a currency other than INR: starts a NEW subscription when the current period ends. The first call
// answers 409 PLAN_CHANGE_CONFIRMATION_REQUIRED with what will happen and a signed token; the confirmed call (with that token) creates it.
router.post("/plan-change", authMiddleware, async (req, res, next) => {
    try {
        const user = (req as any).user as { userId: string; role?: string } | undefined
        if (!user?.userId) throw new AppError(401, "Unauthorized", "UNAUTHORIZED")
        if (user.role !== "salon_owner" && user.role !== "admin") throw new AppError(403, "Only the salon owner can change the plan", "FORBIDDEN")
        const data = await subscriptionPlanChangeService.schedule(await getSalonId(req), user.userId, req.body?.tier, req.body?.cycle, req.body?.confirmation_token)
        res.status(201).json({ success: true, data })
    } catch (err) { next(err) }
})

// Has the signed-in user paid for a plan? (polled by the post-registration plan page while they pay on Razorpay)
router.get("/my-status", authMiddleware, async (req, res, next) => {
    try {
        const user = (req as any).user as { userId: string } | undefined
        if (!user?.userId) throw new AppError(401, "Unauthorized", "UNAUTHORIZED")
        await reconcileCaller(req)
        res.json({ success: true, data: await subscriptionCheckoutService.paymentStatus(user.userId) })
    } catch (err) { next(err) }
})

// The salon's own subscription invoices (owner/admin only) and their PDFs. Always scoped to the caller's salon.
const ownerOnly = (req: any) => {
    const role = req.user?.role
    if (role !== "salon_owner" && role !== "admin") throw new AppError(403, "Only the salon owner can view invoices", "FORBIDDEN")
}
router.get("/invoices", authMiddleware, requireModule("billing_history"), async (req, res, next) => {
    try {
        ownerOnly(req)
        res.json({ success: true, data: await subscriptionInvoicesService.listForSalon(await getSalonId(req)) })
    } catch (err) { next(err) }
})
router.get("/invoices/:id/pdf", authMiddleware, requireModule("billing_history"), async (req, res, next) => {
    try {
        ownerOnly(req)
        const { pdf, filename } = await subscriptionInvoicesService.renderPdf(String(req.params.id), await getSalonId(req))
        res.setHeader("Content-Type", "application/pdf")
        res.setHeader("Content-Disposition", `inline; filename="${filename}"`)
        res.send(pdf)
    } catch (err) { next(err) }
})

// Billing & Plans: the salon's real current subscription (from its own rows + verified payments), its history, and upgrades.
// Every route is scoped to the caller's own salon; the salon id is never taken from the request.
const billingRoute = (fn: (salonId: string, req: any) => Promise<unknown>) => async (req: any, res: any, next: any) => {
    try {
        ownerOnly(req)
        res.json({ success: true, data: await fn(await getSalonId(req), req) })
    } catch (err) { next(err) }
}
router.get("/current", authMiddleware, requireModule("billing_plans"), billingRoute(async (salonId, req) => {
    await subscriptionCheckoutService.reconcilePending(req.user.userId, salonId)
    return subscriptionBillingService.getCurrent(salonId)
}))
router.get("/billing-history", authMiddleware, requireModule("billing_history"), billingRoute((salonId) => subscriptionBillingService.getHistory(salonId)))
router.post("/upgrade/quote", authMiddleware, billingRoute((salonId, req) => subscriptionUpgradeService.quote(salonId, req.user.userId, req.body?.tier, req.body?.cycle, req.body?.country)))
router.post("/upgrade/initiate", authMiddleware, billingRoute((salonId, req) => subscriptionUpgradeService.initiate(salonId, req.user.userId, req.body?.tier, req.body?.cycle, req.body?.country, req.body?.expected_currency)))
router.post("/upgrade/:id/verify", authMiddleware, billingRoute((salonId, req) => subscriptionUpgradeService.verify(salonId, String(req.params.id), req.body ?? {}, req.user.userId)))
router.post("/upgrade/:id/cancel", authMiddleware, billingRoute((salonId, req) => subscriptionUpgradeService.cancel(salonId, String(req.params.id))))

// Prepaid duration purchases (Razorpay Orders + Checkout). Owner/admin of the caller's own salon only; the salon id and the amount are never
// taken from the request: the server reads the option's price from the database.
router.get("/duration-current", authMiddleware, billingRoute((salonId) => subscriptionDurationsService.currentSnapshot(salonId)))
router.get("/duration-orders", authMiddleware, billingRoute((salonId) => subscriptionDurationsService.listForSalon(salonId)))
// A visitor who signed up from the website pays before onboarding has created their salon. A duration term belongs to a
// salon, so it is created here from the registration details (the same ensureForOwner used when a signup payment arrives);
// onboarding then fills it in.
router.post("/duration-orders", authMiddleware, async (req: any, res, next) => {
    try {
        ownerOnly(req)
        let salonId: string
        try {
            salonId = await getSalonId(req)
        } catch (err) {
            if (!(err instanceof AppError && err.code === "NO_SALON_CONTEXT")) throw err
            const salon = await salonsService.ensureForOwner(req.user.userId)
            if (!salon) throw err
            salonId = salon.id
        }
        res.json({ success: true, data: await subscriptionDurationsService.createOrder(salonId, req.user.userId, req.body?.option_id, req.body?.plan, { country: req.body?.country, currency: req.body?.currency }) })
    } catch (err) { next(err) }
})
router.post("/duration-orders/:id/verify", authMiddleware, billingRoute((salonId, req) => subscriptionDurationsService.verify(salonId, String(req.params.id), req.body ?? {})))
router.post("/duration-orders/:id/cancel", authMiddleware, billingRoute((salonId, req) => subscriptionDurationsService.cancel(salonId, String(req.params.id))))

// Razorpay -> us. Public (no auth); authenticity comes from the HMAC signature over the raw body.
router.post("/webhook", async (req, res) => {
    const raw = (req as any).rawBody as Buffer | undefined
    if (!(await subscriptionCheckoutService.verifySignature(raw, req.get("x-razorpay-signature")))) {
        logger.warn("Razorpay webhook rejected: invalid or missing signature", {
            requestId: (req as any).requestId,
            hasSignature: Boolean(req.get("x-razorpay-signature")),
            hasRawBody: Boolean(raw),
        })
        res.status(400).json({ success: false, error: { message: "Invalid signature" } })
        return
    }
    try {
        const result = await subscriptionCheckoutService.handleWebhook(req.body)
        logger.info("Razorpay webhook processed", { event: req.body?.event, result })
        res.json({ success: true, result })
    } catch (err: any) {
        logger.error("Razorpay webhook failed", { event: req.body?.event, error: err?.message })
        res.status(500).json({ success: false, error: { message: "Webhook processing failed" } })   // non-2xx => Razorpay retries
    }
})

// A salon or subscription id in the URL or body proves nothing: every route below checks that the caller may use that salon.
const salonGuard = (salonIdOf: (req: any) => unknown, opts: { ownerOnly?: boolean } = {}) => async (req: any, _res: any, next: any) => {
    try {
        await assertSalonAccess(req.user, salonIdOf(req), opts)
        next()
    } catch (err) { next(err) }
}
// By subscription id. Someone else's subscription answers "not found", so ids can't be probed. A subscription bought before
// the salon existed belongs to the user who bought it.
const subscriptionGuard = (opts: { ownerOnly?: boolean } = {}) => async (req: any, _res: any, next: any) => {
    try {
        const sub: any = await subscriptionsService.getSubscription(String(req.params.id))
        const mine = Boolean(sub.user_id) && sub.user_id === req.user?.userId
        if (!mine && !(await canAccessSalon(req.user, sub.salon_id, opts))) throw new AppError(404, "Subscription not found", "NOT_FOUND")
        next()
    } catch (err) { next(err) }
}

// ─── Trial ────────────────────────────────────────────────────
router.post("/trial", authMiddleware, validateStartTrial, salonGuard((req) => req.body.salon_id, { ownerOnly: true }), subscriptionsController.startTrial)
router.get("/trial/:salonId", authMiddleware, salonGuard((req) => req.params.salonId), subscriptionsController.getTrialStatus)

// Owner stops automatic renewal. The plan stays active until the end of the period already paid for.
router.post("/cancel-renewal", authMiddleware, billingRoute((salonId) => subscriptionBillingActions.cancelRenewal(salonId)))

// ─── Subscriptions (read-only) ────────────────────────────────
router.get("/salon/:salonId", authMiddleware, salonGuard((req) => req.params.salonId), async (req, res, next) => {
    await reconcileCaller(req)   // this is the call the app's subscription wall is decided on
    return subscriptionsController.getSubscriptionsBySalon(req, res, next)
})
router.get("/:id", authMiddleware, subscriptionGuard(), subscriptionsController.getSubscription)
router.get("/:id/payments", authMiddleware, subscriptionGuard({ ownerOnly: true }), subscriptionsController.getPayments)

export default router
