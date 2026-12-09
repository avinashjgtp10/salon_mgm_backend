export type Salon = {
    id: string;
    owner_id: string;
    business_name: string;
    business_type: string | null;
    slug: string | null;
    description: string | null;
    logo_url: string | null;
    banner_url: string | null;
    email: string | null;
    phone: string | null;
    /** Extra business numbers besides `phone` (the primary one); digits only. */
    additional_phones?: string[];
    website_url: string | null;
    google_review_url: string | null;
    gst_number: string | null;
    pan_number: string | null;
    is_verified: boolean;
    is_active: boolean;
    onboarding_completed: boolean;
    address: string | null;
    address_line2: string | null;
    city: string | null;
    state: string | null;
    country: string | null;
    pincode: string | null;
    timezone: string | null;
    currency: string | null;
    /** The language the salon's screens, booking page, receipts and messages are shown in (src/config/language.ts). */
    language: string | null;
    business_category: string | null;
    gst_registration_type: string | null;
    /**
     * The salon's position, from the Google place the owner picked.
     *
     * Read back as strings: NUMERIC always arrives as text from
     * node-postgres, and these are read through to_jsonb so they stay
     * readable before Migration/add_salon_coordinates.sql is applied. Parse
     * with toCoordinate (attendance.distance.ts) before doing arithmetic.
     */
    latitude: string | null;
    longitude: string | null;
    place_id: string | null;
    created_at: string;
    updated_at: string;
};

export type CreateSalonBody = {
    business_name: string;
    business_type?: string;
    slug?: string;
    description?: string;
    logo_url?: string;
    banner_url?: string;
    email?: string;
    phone?: string;
    additional_phones?: string[];
    website_url?: string;
    google_review_url?: string;
    gst_number?: string;
    pan_number?: string;
    address?: string;
    address_line2?: string;
    city?: string;
    state?: string;
    country?: string;
    pincode?: string;
    timezone?: string;
    currency?: string;
    language?: string;
    business_category?: string;
    gst_registration_type?: string;
    // Where the salon is, as picked from the Google place autocomplete. The
    // mobile app has been sending all three since that picker shipped; until
    // Migration/add_salon_coordinates.sql they had nowhere to go. The stored
    // position is what an attendance punch is measured against.
    latitude?: number;
    longitude?: number;
    place_id?: string;
};

export type UpdateSalonBody = Partial<CreateSalonBody> & {
    is_active?: boolean;
    onboarding_completed?: boolean;
};
