import pool from "../../config/database";
import {
  MarketplaceProfile, MarketplaceLocation, MarketplaceWorkingHour,
  MarketplaceImage, MarketplaceFeature,
  UpsertEssentialsBody, UpsertAboutBody, UpsertLocationBody,
  UpsertWorkingHoursBody, AddImageBody, ReorderImagesBody,
  UpsertFeaturesBody, UpsertBookingPolicyBody, UpsertMetaPixelBody, UpsertGoogleAnalyticsBody,
} from "./marketplace.types";

// See bookings.repository.ts for why this guard exists — same unrun-migration
// scenario, this time on the admin-side essentials/booking-policy save.
const UNDEFINED_COLUMN = "42703";

// ─── Profile ──────────────────────────────────────────────────────────────────

export const marketplaceProfileRepo = {
  async findBySalonId(salonId: string): Promise<MarketplaceProfile | null> {
    const { rows } = await pool.query(
      `SELECT * FROM marketplace_profiles WHERE salon_id = $1`, [salonId]
    );
    return rows[0] || null;
  },

  async upsertEssentials(salonId: string, data: UpsertEssentialsBody): Promise<MarketplaceProfile> {
    try {
      const { rows } = await pool.query(
        `INSERT INTO marketplace_profiles
           (salon_id, display_name, tagline, website, business_phone, business_phone_country_code, business_email)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (salon_id) DO UPDATE SET
           display_name                = EXCLUDED.display_name,
           tagline                     = EXCLUDED.tagline,
           website                     = EXCLUDED.website,
           business_phone              = EXCLUDED.business_phone,
           business_phone_country_code = EXCLUDED.business_phone_country_code,
           business_email              = EXCLUDED.business_email,
           updated_at                  = NOW()
         RETURNING *`,
        [
          salonId, data.display_name,
          data.tagline                     ?? null,
          data.website                     ?? null,
          data.business_phone              ?? null,
          data.business_phone_country_code ?? null,
          data.business_email              ?? null,
        ]
      );
      return rows[0];
    } catch (err: any) {
      // Migration/add_marketplace_booking_settings_and_saved_links.sql not run
      // yet — save everything except the two columns it hasn't added.
      if (err?.code !== UNDEFINED_COLUMN) throw err;
      const { rows } = await pool.query(
        `INSERT INTO marketplace_profiles
           (salon_id, display_name, business_phone, business_phone_country_code, business_email)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (salon_id) DO UPDATE SET
           display_name                = EXCLUDED.display_name,
           business_phone              = EXCLUDED.business_phone,
           business_phone_country_code = EXCLUDED.business_phone_country_code,
           business_email              = EXCLUDED.business_email,
           updated_at                  = NOW()
         RETURNING *`,
        [
          salonId, data.display_name,
          data.business_phone              ?? null,
          data.business_phone_country_code ?? null,
          data.business_email              ?? null,
        ]
      );
      return rows[0];
    }
  },

  // Theme colour. Returns null if there is no profile row for the salon;
  // throws UNDEFINED_COLUMN through to the service if the migration hasn't run
  // (unlike the booking-policy save, silently dropping a colour the user just
  // picked would look like it saved and then vanish on refresh).
  async upsertTheme(salonId: string, themeColor: string | null): Promise<MarketplaceProfile | null> {
    const { rows } = await pool.query(
      `UPDATE marketplace_profiles SET theme_color = $1, updated_at = NOW()
       WHERE salon_id = $2 RETURNING *`,
      [themeColor, salonId]
    );
    return rows[0] || null;
  },

  // Public booking page title/subtitle. Same contract as upsertTheme: null =
  // no profile row; an unmigrated column bubbles up as 42703 to the service.
  async upsertHeadline(salonId: string, headline: string | null, subheadline: string | null): Promise<MarketplaceProfile | null> {
    const { rows } = await pool.query(
      `UPDATE marketplace_profiles
         SET booking_headline = $1, booking_subheadline = $2, updated_at = NOW()
       WHERE salon_id = $3 RETURNING *`,
      [headline, subheadline, salonId]
    );
    return rows[0] || null;
  },

  // The salon's own booking link. Same contract as upsertTheme.
  async upsertBookingUrl(salonId: string, url: string | null): Promise<MarketplaceProfile | null> {
    const { rows } = await pool.query(
      `UPDATE marketplace_profiles SET custom_booking_url = $1, updated_at = NOW()
       WHERE salon_id = $2 RETURNING *`,
      [url, salonId]
    );
    return rows[0] || null;
  },

  // Meta Pixel settings. Same contract as upsertTheme.
  async upsertMetaPixel(salonId: string, data: UpsertMetaPixelBody): Promise<MarketplaceProfile | null> {
    const { rows } = await pool.query(
      `UPDATE marketplace_profiles
         SET meta_pixel_id = $1, meta_pixel_enabled = $2, meta_pixel_require_consent = $3, updated_at = NOW()
       WHERE salon_id = $4 RETURNING *`,
      [data.meta_pixel_id, data.meta_pixel_enabled, data.meta_pixel_require_consent, salonId]
    );
    return rows[0] || null;
  },

  // Google Analytics settings. Same contract as upsertTheme.
  async upsertGoogleAnalytics(salonId: string, data: UpsertGoogleAnalyticsBody): Promise<MarketplaceProfile | null> {
    const { rows } = await pool.query(
      `UPDATE marketplace_profiles
         SET ga_measurement_id = $1, ga_enabled = $2, ga_require_consent = $3, updated_at = NOW()
       WHERE salon_id = $4 RETURNING *`,
      [data.ga_measurement_id, data.ga_enabled, data.ga_require_consent, salonId]
    );
    return rows[0] || null;
  },

  async upsertBookingPolicy(salonId: string, data: UpsertBookingPolicyBody): Promise<MarketplaceProfile | null> {
    const BASE_SET = `
           max_advance_days          = COALESCE($1, max_advance_days),
           min_notice_hours          = COALESCE($2, min_notice_hours),
           cancellation_notice_hours = COALESCE($3, cancellation_notice_hours),
           slot_interval_minutes     = COALESCE($4, slot_interval_minutes)`;
    const baseParams = [
      data.max_advance_days          ?? null,
      data.min_notice_hours          ?? null,
      data.cancellation_notice_hours ?? null,
      data.slot_interval_minutes     ?? null,
    ];

    // Written on its own, so a database without this column still saves every other setting.
    if (data.show_staff_on_booking_page !== undefined) {
      try {
        await pool.query(
          `UPDATE marketplace_profiles SET show_staff_on_booking_page = $1, updated_at = NOW() WHERE salon_id = $2`,
          [data.show_staff_on_booking_page, salonId]
        );
      } catch (err: any) {
        if (err?.code !== UNDEFINED_COLUMN) throw err;
      }
    }

    try {
      const { rows } = await pool.query(
        `UPDATE marketplace_profiles SET ${BASE_SET},
           allow_same_day_booking  = COALESCE($5::boolean, allow_same_day_booking),
           allow_multiple_services = COALESCE($6::boolean, allow_multiple_services),
           updated_at              = NOW()
         WHERE salon_id = $7 RETURNING *`,
        [...baseParams, data.allow_same_day_booking ?? null, data.allow_multiple_services ?? null, salonId]
      );
      return rows[0] || null;
    } catch (err: any) {
      if (err?.code !== UNDEFINED_COLUMN) throw err;
    }
    // allow_same_day_booking column not added yet — still save the rest rather
    // than dropping the whole Booking Settings save on the floor.
    try {
      const { rows } = await pool.query(
        `UPDATE marketplace_profiles SET ${BASE_SET}, updated_at = NOW()
         WHERE salon_id = $5 RETURNING *`,
        [...baseParams, salonId]
      );
      return rows[0] || null;
    } catch (err: any) {
      if (err?.code !== UNDEFINED_COLUMN) throw err;
      return null; // silently a no-op until the migration is run
    }
  },

  async upsertAbout(salonId: string, data: UpsertAboutBody): Promise<MarketplaceProfile> {
    // Callers always run this after _ensureProfile(), so the row already
    // exists — a straight UPDATE, not an upsert-with-a-guessed-display_name.
    //
    // The social/toggle columns arrived in a later migration, so they're written
    // in a separate statement that tolerates their absence (42703). The
    // description must save either way — a missing optional column must never
    // cost the owner the About text they just typed.
    const { rows } = await pool.query(
      `UPDATE marketplace_profiles SET venue_description = $1, updated_at = NOW()
       WHERE salon_id = $2 RETURNING *`,
      [data.venue_description, salonId]
    );

    const touchesExtras =
      data.instagram_url !== undefined || data.facebook_url !== undefined || data.about_enabled !== undefined;
    if (!touchesExtras) return rows[0];

    try {
      const { rows: extraRows } = await pool.query(
        `UPDATE marketplace_profiles SET
           instagram_url = COALESCE($1, instagram_url),
           facebook_url  = COALESCE($2, facebook_url),
           about_enabled = COALESCE($3::boolean, about_enabled),
           updated_at    = NOW()
         WHERE salon_id = $4 RETURNING *`,
        [
          data.instagram_url ?? null,
          data.facebook_url ?? null,
          data.about_enabled ?? null,
          salonId,
        ]
      );
      return extraRows[0] ?? rows[0];
    } catch (err: any) {
      if (err?.code !== UNDEFINED_COLUMN) throw err;
      return rows[0]; // columns not migrated yet — description still saved
    }
  },

  async updateLogo(salonId: string, logoUrl: string): Promise<MarketplaceProfile | null> {
    const { rows } = await pool.query(
      `UPDATE marketplace_profiles SET logo_url = $1, updated_at = NOW()
       WHERE salon_id = $2 RETURNING *`,
      [logoUrl, salonId]
    );
    return rows[0] || null;
  },

  async updateCover(salonId: string, coverUrl: string): Promise<MarketplaceProfile | null> {
    const { rows } = await pool.query(
      `UPDATE marketplace_profiles SET cover_url = $1, updated_at = NOW()
       WHERE salon_id = $2 RETURNING *`,
      [coverUrl, salonId]
    );
    return rows[0] || null;
  },

  async setPublished(salonId: string, published: boolean): Promise<MarketplaceProfile | null> {
    const { rows } = await pool.query(
      `UPDATE marketplace_profiles SET is_published = $1, updated_at = NOW()
       WHERE salon_id = $2 RETURNING *`,
      [published, salonId]
    );
    return rows[0] || null;
  },
};

// ─── Location ─────────────────────────────────────────────────────────────────

export const marketplaceLocationRepo = {
  async findByProfileId(profileId: string): Promise<MarketplaceLocation | null> {
    const { rows } = await pool.query(
      `SELECT * FROM marketplace_locations WHERE profile_id = $1`, [profileId]
    );
    return rows[0] || null;
  },

  async upsert(profileId: string, data: UpsertLocationBody): Promise<MarketplaceLocation> {
    const { rows } = await pool.query(
      `INSERT INTO marketplace_locations
         (profile_id, address_line, city, state, country, postal_code, latitude, longitude)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (profile_id) DO UPDATE SET
         address_line = EXCLUDED.address_line,
         city         = EXCLUDED.city,
         state        = EXCLUDED.state,
         country      = EXCLUDED.country,
         postal_code  = EXCLUDED.postal_code,
         latitude     = EXCLUDED.latitude,
         longitude    = EXCLUDED.longitude,
         updated_at   = NOW()
       RETURNING *`,
      [
        profileId,
        data.address_line,
        data.city         ?? null,
        data.state        ?? null,
        data.country      ?? null,
        data.postal_code  ?? null,
        data.latitude     ?? null,
        data.longitude    ?? null,
      ]
    );
    return rows[0];
  },
};

// ─── Working Hours ────────────────────────────────────────────────────────────

export const marketplaceWorkingHoursRepo = {
  async findByProfileId(profileId: string): Promise<MarketplaceWorkingHour[]> {
    const { rows } = await pool.query(
      `SELECT * FROM marketplace_working_hours
       WHERE profile_id = $1 ORDER BY day_of_week, slot_index`,
      [profileId]
    );
    return rows;
  },

  async upsertBulk(profileId: string, body: UpsertWorkingHoursBody): Promise<MarketplaceWorkingHour[]> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const dayNums = body.days.map((d) => d.day_of_week);

      await client.query(
        `DELETE FROM marketplace_working_hours
         WHERE profile_id = $1 AND day_of_week = ANY($2::int[])`,
        [profileId, dayNums]
      );

      const results: MarketplaceWorkingHour[] = [];

      for (const day of body.days) {
        if (!day.is_open) {
          const { rows } = await client.query(
            `INSERT INTO marketplace_working_hours
               (profile_id, day_of_week, is_open, open_time, close_time, slot_index)
             VALUES ($1,$2,false,NULL,NULL,0) RETURNING *`,
            [profileId, day.day_of_week]
          );
          results.push(rows[0]);
        } else {
          for (let i = 0; i < day.slots.length; i++) {
            const { rows } = await client.query(
              `INSERT INTO marketplace_working_hours
                 (profile_id, day_of_week, is_open, open_time, close_time, slot_index)
               VALUES ($1,$2,true,$3,$4,$5) RETURNING *`,
              [profileId, day.day_of_week, day.slots[i].open_time, day.slots[i].close_time, i]
            );
            results.push(rows[0]);
          }
        }
      }

      await client.query("COMMIT");
      return results;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  },
};

// ─── Images ───────────────────────────────────────────────────────────────────

export const marketplaceImagesRepo = {
  async findByProfileId(profileId: string): Promise<MarketplaceImage[]> {
    const { rows } = await pool.query(
      `SELECT * FROM marketplace_images
       WHERE profile_id = $1 ORDER BY sort_order, created_at`,
      [profileId]
    );
    return rows;
  },

  async findById(id: string, profileId: string): Promise<MarketplaceImage | null> {
    const { rows } = await pool.query(
      `SELECT * FROM marketplace_images WHERE id = $1 AND profile_id = $2`, [id, profileId]
    );
    return rows[0] || null;
  },

  async count(profileId: string): Promise<number> {
    const { rows } = await pool.query(
      `SELECT COUNT(*)::int AS total FROM marketplace_images WHERE profile_id = $1`, [profileId]
    );
    return rows[0].total;
  },

  async add(profileId: string, data: AddImageBody): Promise<MarketplaceImage> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      // If marking as cover, unset existing cover
      if (data.is_cover) {
        await client.query(
          `UPDATE marketplace_images SET is_cover = false WHERE profile_id = $1`, [profileId]
        );
      }

      // Get next sort_order
      const { rows: countRows } = await client.query(
        `SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order
         FROM marketplace_images WHERE profile_id = $1`,
        [profileId]
      );
      const sortOrder = countRows[0].next_order;

      const { rows } = await client.query(
        `INSERT INTO marketplace_images (profile_id, image_url, is_cover, sort_order)
         VALUES ($1,$2,$3,$4) RETURNING *`,
        [profileId, data.image_url, data.is_cover ?? false, sortOrder]
      );

      await client.query("COMMIT");
      return rows[0];
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  },

  async setCover(id: string, profileId: string): Promise<MarketplaceImage | null> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `UPDATE marketplace_images SET is_cover = false WHERE profile_id = $1`, [profileId]
      );
      const { rows } = await client.query(
        `UPDATE marketplace_images SET is_cover = true, updated_at = NOW()
         WHERE id = $1 AND profile_id = $2 RETURNING *`,
        [id, profileId]
      );
      await client.query("COMMIT");
      return rows[0] || null;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  },

  async reorder(profileId: string, data: ReorderImagesBody): Promise<void> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      for (let i = 0; i < data.image_ids.length; i++) {
        await client.query(
          `UPDATE marketplace_images SET sort_order = $1, updated_at = NOW()
           WHERE id = $2 AND profile_id = $3`,
          [i, data.image_ids[i], profileId]
        );
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  },

  async delete(id: string, profileId: string): Promise<boolean> {
    const { rowCount } = await pool.query(
      `DELETE FROM marketplace_images WHERE id = $1 AND profile_id = $2`, [id, profileId]
    );
    return (rowCount ?? 0) > 0;
  },
};

// ─── Features ─────────────────────────────────────────────────────────────────

export const marketplaceFeaturesRepo = {
  async findByProfileId(profileId: string): Promise<MarketplaceFeature[]> {
    const { rows } = await pool.query(
      `SELECT * FROM marketplace_features
       WHERE profile_id = $1 ORDER BY feature_type, feature_key`,
      [profileId]
    );
    return rows;
  },

  async upsert(profileId: string, data: UpsertFeaturesBody): Promise<MarketplaceFeature[]> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const typesToReplace: string[] = [];
      if (data.amenities  !== undefined) typesToReplace.push("amenity");
      if (data.highlights !== undefined) typesToReplace.push("highlight");
      if (data.values     !== undefined) typesToReplace.push("value");

      if (typesToReplace.length > 0) {
        await client.query(
          `DELETE FROM marketplace_features
           WHERE profile_id = $1 AND feature_type = ANY($2::text[])`,
          [profileId, typesToReplace]
        );
      }

      const toInsert = [
        ...(data.amenities  ?? []).map((k) => ({ type: "amenity",   key: k })),
        ...(data.highlights ?? []).map((k) => ({ type: "highlight", key: k })),
        ...(data.values     ?? []).map((k) => ({ type: "value",     key: k })),
      ];

      // ON CONFLICT DO NOTHING — two overlapping upsertFeatures calls for the
      // same profile (e.g. a double-clicked Save button with no frontend
      // guard) can each pass the DELETE above before either INSERTs, then
      // race on the (profile_id, feature_type, feature_key) unique
      // constraint. A plain INSERT surfaced that race as a 409 instead of
      // both calls converging on the same end state, which is what a caller
      // asking to upsert the same feature list twice actually wants.
      const results: MarketplaceFeature[] = [];
      for (const item of toInsert) {
        const { rows } = await client.query(
          `INSERT INTO marketplace_features (profile_id, feature_type, feature_key)
           VALUES ($1,$2,$3)
           ON CONFLICT (profile_id, feature_type, feature_key) DO UPDATE SET feature_key = EXCLUDED.feature_key
           RETURNING *`,
          [profileId, item.type, item.key]
        );
        results.push(rows[0]);
      }

      await client.query("COMMIT");
      return results;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  },
};

// ─── Staff Visibility ─────────────────────────────────────────────────────────
// A per-staff "Show in Online Booking" toggle, edited from Marketplace
// Profile — lives on the `staff` table itself (not a marketplace_* table)
// since it's fundamentally a staff attribute, same as allow_calendar_bookings
// (a separate, independent flag for the internal Calendar).

export const marketplaceStaffVisibilityRepo = {
  async listActive(salonId: string): Promise<{ id: string; first_name: string; last_name: string | null; show_in_online_booking: boolean }[]> {
    const { rows } = await pool.query(
      `SELECT id, first_name, last_name, show_in_online_booking
       FROM staff
       WHERE salon_id = $1 AND is_active = true
       ORDER BY first_name ASC, last_name ASC`,
      [salonId]
    );
    return rows;
  },

  async setVisibility(salonId: string, staffId: string, visible: boolean): Promise<void> {
    await pool.query(
      `UPDATE staff SET show_in_online_booking = $1 WHERE id = $2 AND salon_id = $3`,
      [visible, staffId, salonId]
    );
  },
};