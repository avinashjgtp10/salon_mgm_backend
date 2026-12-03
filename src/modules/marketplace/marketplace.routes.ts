import { Router } from "express";
import { authMiddleware } from "../../middleware/auth.middleware";
import { requireModule } from "../../middleware/moduleLock.middleware";
import { roleMiddleware } from "../../middleware/role.middleware";
import { requirePermission } from "../../middleware/permission.middleware";
import { uploadMiddleware } from "../../middleware/upload.middleware";
import { marketplaceController } from "./marketplace.controller";
import {
  validateUpsertEssentials, validateUpsertAbout,
  validateUpsertLocation, validateUpsertWorkingHours,
  validateAddImage, validateReorderImages, validateUpsertFeatures,
  validateUpsertBookingPolicy, validateSetStaffVisibility, validateUpsertTheme, validateUpsertHeadline,
  validateUpsertBookingUrl, validateUpsertMetaPixel, validateUpsertGoogleAnalytics, validateStatsRange,
} from "./marketplace.validator";

const router  = Router();
const auth    = authMiddleware;
// Previously owner/admin-only, gated by the module-wide view_booking/
// manage_booking. Online Booking Channels ticket split both into this
// channel's own view_marketplace/manage_marketplace (view_booking survives
// separately as the outer "can enter Online Booking at all" master switch —
// see usePermissions.ts; manage_booking was deleted outright since its
// entire real scope transfers 1:1 to manage_marketplace).
const ownerAdminStaff = roleMiddleware("salon_owner", "admin", "staff");
const viewMarketplace = requirePermission("view_marketplace");
const manageMarketplace = requirePermission("manage_marketplace");

router.use(authMiddleware, requireModule("online_booking"));

// ── Full profile ──────────────────────────────────────────────────────────────
router.get("/profile",          auth, ownerAdminStaff, viewMarketplace, marketplaceController.getProfile);

// ── Booking page counts ───────────────────────────────────────────────────────
router.get("/booking-page-stats", auth, ownerAdminStaff, viewMarketplace, validateStatsRange, marketplaceController.getBookingPageStats);

// ── Essentials & About ────────────────────────────────────────────────────────
router.put("/essentials",       auth, ownerAdminStaff, manageMarketplace, validateUpsertEssentials, marketplaceController.upsertEssentials);
router.put("/about",            auth, ownerAdminStaff, manageMarketplace, validateUpsertAbout,      marketplaceController.upsertAbout);
router.put("/booking-policy",   auth, ownerAdminStaff, manageMarketplace, validateUpsertBookingPolicy, marketplaceController.upsertBookingPolicy);
router.put("/google-analytics", auth, ownerAdminStaff, manageMarketplace, validateUpsertGoogleAnalytics, marketplaceController.upsertGoogleAnalytics);
router.get("/google-analytics/connection", auth, ownerAdminStaff, viewMarketplace,   marketplaceController.getGoogleAnalyticsConnection);
router.get("/google-analytics/realtime",   auth, ownerAdminStaff, viewMarketplace,   marketplaceController.getGoogleAnalyticsRealtime);
router.get("/google-analytics/report",     auth, ownerAdminStaff, viewMarketplace,   marketplaceController.getGoogleAnalyticsReport);
router.put("/google-analytics/property",   auth, ownerAdminStaff, manageMarketplace, marketplaceController.setGoogleAnalyticsProperty);
router.put("/meta-pixel",       auth, ownerAdminStaff, manageMarketplace, validateUpsertMetaPixel,       marketplaceController.upsertMetaPixel);
router.put("/theme",            auth, ownerAdminStaff, manageMarketplace, validateUpsertTheme,         marketplaceController.upsertTheme);
router.put("/headline",         auth, ownerAdminStaff, manageMarketplace, validateUpsertHeadline,      marketplaceController.upsertHeadline);
router.put("/booking-url",      auth, ownerAdminStaff, manageMarketplace, validateUpsertBookingUrl,    marketplaceController.upsertBookingUrl);

// ── Location ──────────────────────────────────────────────────────────────────
router.get("/location",         auth, ownerAdminStaff, viewMarketplace, marketplaceController.getLocation);
router.put("/location",         auth, ownerAdminStaff, manageMarketplace, validateUpsertLocation,    marketplaceController.upsertLocation);

// ── Opening Hours ─────────────────────────────────────────────────────────────
router.get("/working-hours",    auth, ownerAdminStaff, viewMarketplace, marketplaceController.getWorkingHours);
router.put("/working-hours",    auth, ownerAdminStaff, manageMarketplace, validateUpsertWorkingHours, marketplaceController.upsertWorkingHours);

// ── Venue Images ──────────────────────────────────────────────────────────────
router.get("/images",                  auth, ownerAdminStaff, viewMarketplace, marketplaceController.getImages);
router.post("/images",                 auth, ownerAdminStaff, manageMarketplace, uploadMiddleware.single("image"), validateAddImage, marketplaceController.addImage);
router.patch("/images/reorder",        auth, ownerAdminStaff, manageMarketplace, validateReorderImages,  marketplaceController.reorderImages);
router.patch("/images/:imageId/cover", auth, ownerAdminStaff, manageMarketplace, marketplaceController.setCoverImage);
router.delete("/images/:imageId",      auth, ownerAdminStaff, manageMarketplace, marketplaceController.deleteImage);

// ── Logo & Cover ─────────────────────────────────────────────────────────────
router.post("/logo",  auth, ownerAdminStaff, manageMarketplace, uploadMiddleware.single("image"), marketplaceController.uploadLogo);
router.post("/cover", auth, ownerAdminStaff, manageMarketplace, uploadMiddleware.single("image"), marketplaceController.uploadCover);

// ── Amenities & Highlights ────────────────────────────────────────────────────
router.get("/features",         auth, ownerAdminStaff, viewMarketplace, marketplaceController.getFeatures);
router.put("/features",         auth, ownerAdminStaff, manageMarketplace, validateUpsertFeatures,    marketplaceController.upsertFeatures);

// ── Staff Visibility ─────────────────────────────────────────────────────────
router.get("/staff-visibility", auth, ownerAdminStaff, viewMarketplace, marketplaceController.getStaffVisibility);
router.put("/staff-visibility", auth, ownerAdminStaff, manageMarketplace, validateSetStaffVisibility, marketplaceController.setStaffVisibility);

// ── Publish / Unpublish ───────────────────────────────────────────────────────
router.post("/publish",         auth, ownerAdminStaff, manageMarketplace, marketplaceController.publish);
router.post("/unpublish",       auth, ownerAdminStaff, manageMarketplace, marketplaceController.unpublish);

export default router;
