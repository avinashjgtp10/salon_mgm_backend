import logger from "../../config/logger";
import { AppError } from "../../middleware/error.middleware";
import {
  marketplaceProfileRepo, 
  marketplaceWorkingHoursRepo, marketplaceImagesRepo, marketplaceFeaturesRepo,
} from "./marketplace.repository";
import { salonsRepository } from "../salons/salons.repository";
import { bookingVisitsRepository } from "../bookings/booking-visits.repository";
import { getSalonTimezone } from "../../config/salonTimezone";
import {
  Amenity, Highlight, Value,
  MarketplaceProfile, MarketplaceProfileFull, WorkingHoursDay,
  UpsertEssentialsBody, UpsertAboutBody, 
  UpsertWorkingHoursBody, AddImageBody, ReorderImagesBody, UpsertFeaturesBody,
  UpsertBookingPolicyBody, UpsertThemeBody, UpsertPageStyleBody, UpsertHeadlineBody,
  UpsertBookingUrlBody, UpsertMetaPixelBody, UpsertGoogleAnalyticsBody, UpsertGoogleAdsBody,
} from "./marketplace.types";

import { isVideoUrl, MAX_GALLERY_PHOTOS, MAX_GALLERY_VIDEOS } from "./galleryMedia";

// ─── Helper: ensure profile exists ───────────────────────────────────────────

async function _ensureProfile(salonId: string): Promise<MarketplaceProfile> {
  const profile = await marketplaceProfileRepo.findBySalonId(salonId);
  if (!profile) throw new AppError(404, "Online booking page not found. Save its details first.", "NOT_FOUND");
  return profile;
}

// ─── Helper: group flat working hour rows into day objects ────────────────────

export function groupWorkingHours(rows: any[]): WorkingHoursDay[] {
  const map = new Map<number, WorkingHoursDay>();
  for (const r of rows) {
    if (!map.has(r.day_of_week)) {
      map.set(r.day_of_week, { day_of_week: r.day_of_week, is_open: r.is_open, slots: [] });
    }
    const day = map.get(r.day_of_week)!;
    if (r.is_open && r.open_time && r.close_time) {
      day.slots.push({ open_time: r.open_time, close_time: r.close_time });
    }
  }
  return Array.from(map.values()).sort((a, b) => a.day_of_week - b.day_of_week);
}

// ─── Full Profile ─────────────────────────────────────────────────────────────

export const marketplaceService = {

  async getProfile(salonId: string): Promise<MarketplaceProfileFull> {
    const profile = await _ensureProfile(salonId);
    // Was also fetching location/images/amenities/highlights/values here —
    // an audit confirmed MarketplaceProfilePage.tsx never reads any of them
    // (the gallery UI uses a separate getImages call), so those 3 joins ran
    // on every profile page load for output nobody consumed.
    const hourRows = await marketplaceWorkingHoursRepo.findByProfileId(profile.id);

    return {
      ...profile,
      working_hours: groupWorkingHours(hourRows),
    };
  },

  // ── Booking page counts ─────────────────────────────────────────────────────

  async getBookingPageStats(salonId: string, from: string | null, to: string | null) {
    try {
      return await bookingVisitsRepository.stats(salonId, from, to, await getSalonTimezone(salonId));
    } catch (err: any) {
      if (err?.code === "42P01") {
        // Migration/create_booking_page_visits.sql not run on this database.
        throw new AppError(503, "Booking page results aren't available on this environment yet. Ask your admin to apply the pending update.", "FEATURE_UNAVAILABLE");
      }
      throw err;
    }
  },

  // ── Essentials ──────────────────────────────────────────────────────────────

  async upsertEssentials(salonId: string, data: UpsertEssentialsBody) {
    logger.info("marketplace.upsertEssentials", { salonId });
    return marketplaceProfileRepo.upsertEssentials(salonId, data);
  },

  // ── About ───────────────────────────────────────────────────────────────────

  async upsertAbout(salonId: string, data: UpsertAboutBody) {
    logger.info("marketplace.upsertAbout", { salonId });
    await _ensureProfile(salonId);
    return marketplaceProfileRepo.upsertAbout(salonId, data);
  },

  // ── Booking Policy ──────────────────────────────────────────────────────────

  async upsertBookingPolicy(salonId: string, data: UpsertBookingPolicyBody) {
    logger.info("marketplace.upsertBookingPolicy", { salonId });
    const profile = await _ensureProfile(salonId);
    // repo returns null (not an error) when the booking-policy migration
    // hasn't been run yet — degrade to a silent no-op rather than blocking
    // the rest of the Marketplace Profile save (essentials/hours/publish).
    const updated = await marketplaceProfileRepo.upsertBookingPolicy(salonId, data);
    return updated ?? profile;
  },

  // ── Theme colour ────────────────────────────────────────────────────────────

  async upsertTheme(salonId: string, data: UpsertThemeBody) {
    logger.info("marketplace.upsertTheme", { salonId });
    await _ensureProfile(salonId);
    try {
      const updated = await marketplaceProfileRepo.upsertTheme(salonId, data.theme_color);
      if (!updated) throw new AppError(404, "Online booking profile not found", "NOT_FOUND");
      return updated;
    } catch (err: any) {
      if (err?.code === "42703") {
        // Migration/add_marketplace_theme_color.sql not run on this database.
        throw new AppError(503, "Theme colour isn't available on this environment yet. Ask your admin to apply the pending update.", "FEATURE_UNAVAILABLE");
      }
      throw err;
    }
  },

  // ── Page style ──────────────────────────────────────────────────────────────

  async upsertPageStyle(salonId: string, data: UpsertPageStyleBody) {
    logger.info("marketplace.upsertPageStyle", { salonId });
    await _ensureProfile(salonId);
    try {
      const updated = await marketplaceProfileRepo.upsertPageStyle(salonId, data.page_style);
      if (!updated) throw new AppError(404, "Online booking profile not found", "NOT_FOUND");
      return updated;
    } catch (err: any) {
      if (err?.code === "42703") {
        // Migration/add_marketplace_page_style.sql not run on this database.
        throw new AppError(503, "Page style isn't available on this environment yet. Ask your admin to apply the pending update.", "FEATURE_UNAVAILABLE");
      }
      throw err;
    }
  },

  // ── Booking page heading ────────────────────────────────────────────────────

  async upsertHeadline(salonId: string, data: UpsertHeadlineBody) {
    logger.info("marketplace.upsertHeadline", { salonId });
    await _ensureProfile(salonId);
    try {
      const updated = await marketplaceProfileRepo.upsertHeadline(salonId, data.booking_headline, data.booking_subheadline);
      if (!updated) throw new AppError(404, "Online booking profile not found", "NOT_FOUND");
      return updated;
    } catch (err: any) {
      if (err?.code === "42703") {
        // Migration/add_marketplace_booking_headline.sql not run on this database.
        throw new AppError(503, "Editing the booking page heading isn't available on this environment yet. Ask your admin to apply the pending update.", "FEATURE_UNAVAILABLE");
      }
      throw err;
    }
  },

  // ── Own booking link ────────────────────────────────────────────────────────

  async upsertBookingUrl(salonId: string, data: UpsertBookingUrlBody) {
    logger.info("marketplace.upsertBookingUrl", { salonId });
    await _ensureProfile(salonId);
    try {
      const updated = await marketplaceProfileRepo.upsertBookingUrl(salonId, data.custom_booking_url);
      if (!updated) throw new AppError(404, "Online booking profile not found", "NOT_FOUND");
      return updated;
    } catch (err: any) {
      if (err?.code === "42703") {
        // Migration/add_marketplace_custom_booking_url.sql not run on this database.
        throw new AppError(503, "Using your own booking link isn't available on this environment yet. Ask your admin to apply the pending update.", "FEATURE_UNAVAILABLE");
      }
      throw err;
    }
  },

  // ── Meta Pixel ──────────────────────────────────────────────────────────────

  async upsertMetaPixel(salonId: string, data: UpsertMetaPixelBody) {
    logger.info("marketplace.upsertMetaPixel", { salonId, enabled: data.meta_pixel_enabled });
    await _ensureProfile(salonId);
    try {
      const updated = await marketplaceProfileRepo.upsertMetaPixel(salonId, data);
      if (!updated) throw new AppError(404, "Online booking profile not found", "NOT_FOUND");
      return updated;
    } catch (err: any) {
      if (err?.code === "42703") {
        // Migration/add_marketplace_meta_pixel.sql not run on this database.
        throw new AppError(503, "Meta Pixel tracking isn't available on this environment yet. Ask your admin to apply the pending update.", "FEATURE_UNAVAILABLE");
      }
      throw err;
    }
  },

  // ── Google Analytics ────────────────────────────────────────────────────────

  async upsertGoogleAnalytics(salonId: string, data: UpsertGoogleAnalyticsBody) {
    logger.info("marketplace.upsertGoogleAnalytics", { salonId, enabled: data.ga_enabled });
    await _ensureProfile(salonId);
    try {
      const updated = await marketplaceProfileRepo.upsertGoogleAnalytics(salonId, data);
      if (!updated) throw new AppError(404, "Online booking profile not found", "NOT_FOUND");
      return updated;
    } catch (err: any) {
      if (err?.code === "42703") {
        // Migration/add_google_analytics.sql not run on this database.
        throw new AppError(503, "Google Analytics isn't available on this environment yet. Ask your admin to apply the pending update.", "FEATURE_UNAVAILABLE");
      }
      throw err;
    }
  },

  // ── Google Ads ──────────────────────────────────────────────────────────────

  async upsertGoogleAds(salonId: string, data: UpsertGoogleAdsBody) {
    logger.info("marketplace.upsertGoogleAds", { salonId, enabled: data.google_ads_enabled });
    await _ensureProfile(salonId);
    try {
      const updated = await marketplaceProfileRepo.upsertGoogleAds(salonId, data);
      if (!updated) throw new AppError(404, "Online booking profile not found", "NOT_FOUND");
      return updated;
    } catch (err: any) {
      if (err?.code === "42703") {
        // Migration/add_google_ads.sql not run on this database.
        throw new AppError(503, "Google Ads tracking isn't available on this environment yet. Ask your admin to apply the pending update.", "FEATURE_UNAVAILABLE");
      }
      throw err;
    }
  },

  // ── Working Hours ───────────────────────────────────────────────────────────

  async getWorkingHours(salonId: string) {
    const profile = await _ensureProfile(salonId);
    const rows = await marketplaceWorkingHoursRepo.findByProfileId(profile.id);
    return groupWorkingHours(rows);
  },

  async upsertWorkingHours(salonId: string, data: UpsertWorkingHoursBody) {
    logger.info("marketplace.upsertWorkingHours", { salonId });
    const profile = await _ensureProfile(salonId);
    const rows = await marketplaceWorkingHoursRepo.upsertBulk(profile.id, data);
    return groupWorkingHours(rows);
  },

  // ── Images ──────────────────────────────────────────────────────────────────

  async getImages(salonId: string) {
    const profile = await marketplaceProfileRepo.findBySalonId(salonId);
    if (!profile) return [];
    return marketplaceImagesRepo.findByProfileId(profile.id);
  },

  async addImage(salonId: string, data: AddImageBody) {
    logger.info("marketplace.addImage", { salonId });
    // Auto-create a minimal profile if none exists so gallery works standalone
    let profile = await marketplaceProfileRepo.findBySalonId(salonId);
    if (!profile) {
      profile = await marketplaceProfileRepo.upsertEssentials(salonId, { display_name: "My Salon" });
    }

    const video = isVideoUrl(data.image_url);
    const existing = await marketplaceImagesRepo.findByProfileId(profile.id);
    const max = video ? MAX_GALLERY_VIDEOS : MAX_GALLERY_PHOTOS;
    if (existing.filter((m) => isVideoUrl(m.image_url) === video).length >= max)
      throw new AppError(400, `Maximum of ${max} ${video ? "videos" : "photos"} allowed`, "LIMIT_EXCEEDED");

    return marketplaceImagesRepo.add(profile.id, data);
  },

  async setCoverImage(salonId: string, imageId: string) {
    logger.info("marketplace.setCoverImage", { salonId, imageId });
    const profile = await _ensureProfile(salonId);
    const target = await marketplaceImagesRepo.findById(imageId, profile.id);
    if (target && isVideoUrl(target.image_url)) throw new AppError(400, "A video can't be the cover photo", "VALIDATION_ERROR");
    const updated = await marketplaceImagesRepo.setCover(imageId, profile.id);
    if (!updated) throw new AppError(404, "Image not found", "NOT_FOUND");
    return updated;
  },

  async reorderImages(salonId: string, data: ReorderImagesBody) {
    logger.info("marketplace.reorderImages", { salonId });
    const profile = await _ensureProfile(salonId);
    await marketplaceImagesRepo.reorder(profile.id, data);
    return marketplaceImagesRepo.findByProfileId(profile.id);
  },

  async deleteImage(salonId: string, imageId: string) {
    logger.info("marketplace.deleteImage", { salonId, imageId });
    const profile = await marketplaceProfileRepo.findBySalonId(salonId);
    if (!profile) throw new AppError(404, "Image not found", "NOT_FOUND");
    const deleted = await marketplaceImagesRepo.delete(imageId, profile.id);
    if (!deleted) throw new AppError(404, "Image not found", "NOT_FOUND");
  },

  // ── Features ────────────────────────────────────────────────────────────────

  async getFeatures(salonId: string) {
    const profile = await _ensureProfile(salonId);
    const rows = await marketplaceFeaturesRepo.findByProfileId(profile.id);
    return {
      amenities:  rows.filter((f) => f.feature_type === "amenity")  .map((f) => f.feature_key as Amenity),
      highlights: rows.filter((f) => f.feature_type === "highlight").map((f) => f.feature_key as Highlight),
      values:     rows.filter((f) => f.feature_type === "value")    .map((f) => f.feature_key as Value),
    };
  },

  async upsertFeatures(salonId: string, data: UpsertFeaturesBody) {
    logger.info("marketplace.upsertFeatures", { salonId });
    const profile = await _ensureProfile(salonId);
    await marketplaceFeaturesRepo.upsert(profile.id, data);
    return this.getFeatures(salonId);
  },

  // ── Logo & Cover ────────────────────────────────────────────────────────────

  async uploadLogo(salonId: string, logoUrl: string) {
    logger.info("marketplace.uploadLogo", { salonId });
    let profile = await marketplaceProfileRepo.findBySalonId(salonId);
    if (!profile) {
      profile = await marketplaceProfileRepo.upsertEssentials(salonId, { display_name: "My Salon" });
    }
    const updated = await marketplaceProfileRepo.updateLogo(salonId, logoUrl);
    if (!updated) throw new AppError(500, "Failed to save logo", "INTERNAL_ERROR");
    // Business Settings reads salons.logo_url, not the marketplace profile —
    // keep the two in sync so the logo shows up there too.
    await salonsRepository.update(salonId, { logo_url: logoUrl });
    return updated;
  },

  async uploadCover(salonId: string, coverUrl: string) {
    logger.info("marketplace.uploadCover", { salonId });
    let profile = await marketplaceProfileRepo.findBySalonId(salonId);
    if (!profile) {
      profile = await marketplaceProfileRepo.upsertEssentials(salonId, { display_name: "My Salon" });
    }
    const updated = await marketplaceProfileRepo.updateCover(salonId, coverUrl);
    if (!updated) throw new AppError(500, "Failed to save cover photo", "INTERNAL_ERROR");
    return updated;
  },

  // ── Publish ─────────────────────────────────────────────────────────────────

  async publish(salonId: string) {
    logger.info("marketplace.publish", { salonId });
    await _ensureProfile(salonId);
    const updated = await marketplaceProfileRepo.setPublished(salonId, true);
    if (!updated) throw new AppError(500, "Failed to publish", "INTERNAL_ERROR");
    return updated;
  },

  async unpublish(salonId: string) {
    logger.info("marketplace.unpublish", { salonId });
    await _ensureProfile(salonId);
    const updated = await marketplaceProfileRepo.setPublished(salonId, false);
    if (!updated) throw new AppError(500, "Failed to unpublish", "INTERNAL_ERROR");
    return updated;
  },
};