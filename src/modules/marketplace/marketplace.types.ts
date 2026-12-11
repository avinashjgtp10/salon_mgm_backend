// ─── Enums ────────────────────────────────────────────────────────────────────

export type Amenity =
  | "parking_available"
  | "near_public_transport"
  | "showers"
  | "lockers"
  | "bath_towels"
  | "swimming_pool"
  | "sauna";

export type Highlight =
  | "pet_friendly"
  | "adults_only"
  | "kid_friendly"
  | "wheelchair_accessible";

export type Value =
  | "organic_products_only"
  | "vegan_products_only"
  | "environmentally_friendly"
  | "lgbtq_plus"
  | "black_owned"
  | "woman_owned"
  | "asian_owned"
  | "hispanic_owned"
  | "indigenous_owned";

export type FeatureType = "amenity" | "highlight" | "value";

// ─── Marketplace Profile ──────────────────────────────────────────────────────

export type MarketplaceProfile = {
  id: string;
  salon_id: string;
  // Essentials
  display_name: string;
  website: string | null;
  business_phone: string | null;
  business_email: string | null;
  // About
  venue_description: string | null;
  // Branding
  logo_url: string | null;
  cover_url: string | null;
  // Booking policy
  max_advance_days: number;
  min_notice_hours: number;
  // Extra minutes on top of the hours; absent until add_marketplace_min_notice_minutes.sql has run.
  min_notice_minutes?: number;
  cancellation_notice_hours: number;
  slot_interval_minutes: number;
  // Theme — "#rrggbb" accent for the public booking page; null = built-in default.
  // Optional: absent until Migration/add_marketplace_theme_color.sql has run.
  theme_color?: string | null;
  // Overall look of the public booking page (one of PAGE_STYLES below); null = "luxe".
  // Optional: absent until Migration/add_marketplace_page_style.sql has run.
  page_style?: string | null;
  // Public booking page title/subtitle — optional until
  // Migration/add_marketplace_booking_headline.sql has run; null = defaults.
  booking_headline?: string | null;
  booking_subheadline?: string | null;
  // The salon's own booking link — optional until
  // Migration/add_marketplace_custom_booking_url.sql has run; null = the SalonOx link.
  custom_booking_url?: string | null;
  // Meta Pixel for the public booking page — optional until
  // Migration/add_marketplace_meta_pixel.sql has run.
  meta_pixel_id?: string | null;
  meta_pixel_enabled?: boolean;
  meta_pixel_require_consent?: boolean;
  // Google Analytics for the public booking page — optional until
  // Migration/add_google_analytics.sql has run.
  ga_measurement_id?: string | null;
  ga_enabled?: boolean;
  ga_require_consent?: boolean;
  // Google Ads booking conversion — optional until Migration/add_google_ads.sql has run.
  google_ads_tag_id?: string | null;
  google_ads_conversion_label?: string | null;
  google_ads_enabled?: boolean;
  // Status
  is_published: boolean;
  created_at: string;
  updated_at: string;
};

export type UpsertHeadlineBody = {
  /** Title on the public booking page's first step; null/empty = built-in default. */
  booking_headline: string | null;
  /** Line under the title; null/empty = built-in default. */
  booking_subheadline: string | null;
};

export type UpsertBookingUrlBody = {
  /** https link to the salon's own booking page; null = the SalonOx link. */
  custom_booking_url: string | null;
};

export type UpsertMetaPixelBody = {
  /** Digits only; null = no Pixel saved. */
  meta_pixel_id: string | null;
  meta_pixel_enabled: boolean;
  /** Ask the visitor before loading anything from Meta. */
  meta_pixel_require_consent: boolean;
};

export type UpsertGoogleAnalyticsBody = {
  /** "G-XXXXXXXXXX"; null = none saved. */
  ga_measurement_id: string | null;
  ga_enabled: boolean;
  /** Ask the visitor before loading anything from Google. */
  ga_require_consent: boolean;
};

export type UpsertGoogleAdsBody = {
  /** "AW-123456789"; null = none saved. */
  google_ads_tag_id: string | null;
  /** Case-sensitive, as Google Ads gives it; null = none saved. */
  google_ads_conversion_label: string | null;
  google_ads_enabled: boolean;
};

export type UpsertThemeBody = {
  /** "#rrggbb", or null to go back to the default colour. */
  theme_color: string | null;
};

/**
 * The public booking page's looks. null = never picked, which the page shows as "luxe".
 * Keep in step with PAGE_STYLES in the frontend's online-booking/utils/pageStyle.ts.
 */
export const PAGE_STYLES = ["luxe", "noir", "glass", "editorial", "minimal", "signature"] as const;
export type PageStyle = (typeof PAGE_STYLES)[number];

export type UpsertPageStyleBody = {
  page_style: PageStyle | null;
};

export type UpsertEssentialsBody = {
  display_name: string;
  website?: string | null;
  business_phone?: string | null;
  business_email?: string | null;
};

export type UpsertAboutBody = {
  venue_description: string;
  instagram_url?: string | null;
  facebook_url?: string | null;
  about_enabled?: boolean;
};

export type UpsertBookingPolicyBody = {
  max_advance_days?: number;
  min_notice_hours?: number;
  min_notice_minutes?: number;
  cancellation_notice_hours?: number;
  slot_interval_minutes?: number;
  allow_same_day_booking?: boolean;
  allow_multiple_services?: boolean;
  show_staff_on_booking_page?: boolean;
};

// ─── Business Location ────────────────────────────────────────────────────────

export type MarketplaceLocation = {
  id: string;
  profile_id: string;
  address_line: string;
  city: string | null;
  state: string | null;
  country: string | null;
  postal_code: string | null;
  latitude: number | null;
  longitude: number | null;
  created_at: string;
  updated_at: string;
};

export type UpsertLocationBody = {
  address_line: string;
  city?: string | null;
  state?: string | null;
  country?: string | null;
  postal_code?: string | null;
  latitude?: number | null;
  longitude?: number | null;
};

// ─── Working Hours ────────────────────────────────────────────────────────────

export type WorkingHourSlot = {
  open_time: string;   // "10:00:00"
  close_time: string;  // "19:00:00"
};

export type WorkingHoursDay = {
  day_of_week: number; // 0=Sun, 1=Mon ... 6=Sat
  is_open: boolean;
  slots: WorkingHourSlot[];
};

export type MarketplaceWorkingHour = {
  id: string;
  profile_id: string;
  day_of_week: number;
  is_open: boolean;
  open_time: string | null;
  close_time: string | null;
  slot_index: number;
  created_at: string;
  updated_at: string;
};

export type UpsertWorkingHoursBody = {
  days: WorkingHoursDay[];
};

// ─── Venue Images ─────────────────────────────────────────────────────────────

export type MarketplaceImage = {
  id: string;
  profile_id: string;
  image_url: string;
  is_cover: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
};

export type AddImageBody = {
  image_url: string;
  is_cover?: boolean;
};

export type ReorderImagesBody = {
  image_ids: string[]; // ordered list of IDs
};

// ─── Features ─────────────────────────────────────────────────────────────────

export type MarketplaceFeature = {
  id: string;
  profile_id: string;
  feature_type: FeatureType;
  feature_key: string;
  created_at: string;
};

// Free text typed by the salon owner (e.g. "Free Wi-Fi"). The Amenity/Highlight/Value
// unions above are the legacy fixed keys still found on older rows; they're plain
// strings too, so nothing stored before is rejected or needs migrating.
export type UpsertFeaturesBody = {
  amenities?: string[];
  highlights?: string[];
  values?: string[];
};

// ─── Full Profile (aggregated) ────────────────────────────────────────────────

// location/images/amenities/highlights/values used to be fetched here too —
// an audit found MarketplaceProfilePage.tsx (the only consumer of this type)
// never reads any of them; the gallery UI hydrates from a separate getImages
// call, not profile.images. Removed rather than left unread on every profile
// page load.
export type MarketplaceProfileFull = MarketplaceProfile & {
  working_hours: WorkingHoursDay[];
};