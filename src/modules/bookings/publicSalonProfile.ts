// What the public booking page shows about a salon besides its services: rating, reviews and opening hours.
// Only real data: a salon with none gets empty values and the page shows nothing for them.

import { reviewsRepository } from "../reviews/reviews.repository";
import { bookingsRepository } from "./bookings.repository";

const REVIEW_LIMIT = 10;
const MAX_REVIEW_LENGTH = 600;
// A table or column that an environment doesn't have yet.
const MISSING = ["42P01", "42703"];

const orWhenMissing = <T>(work: Promise<T>, fallback: T): Promise<T> =>
    work.catch((err: any) => {
        if (MISSING.includes(err?.code)) return fallback;
        throw err;
    });

/** The reviewer's first word only, and never a phone number saved as a name. */
export function publicReviewerName(name: unknown): string {
    const first = String(name ?? "").trim().split(/\s+/)[0] ?? "";
    return !first || /\d{4,}/.test(first) || first.includes("@") ? "Guest" : first;
}

export function summariseRating(breakdown: Record<number, number>) {
    let count = 0, total = 0;
    for (const [stars, n] of Object.entries(breakdown)) {
        count += n;
        total += Number(stars) * n;
    }
    return count ? { average: Math.round((total / count) * 10) / 10, count } : null;
}

export async function loadPublicProfile(salon: { id: string; marketplace_profile_id?: string | null }) {
    const [breakdown, reviews, openingHours] = await Promise.all([
        orWhenMissing(reviewsRepository.getRatingBreakdown(salon.id), {} as Record<number, number>),
        orWhenMissing(reviewsRepository.listPublic(salon.id, REVIEW_LIMIT), []),
        salon.marketplace_profile_id
            ? orWhenMissing(bookingsRepository.findOpeningHours(salon.marketplace_profile_id), [])
            : Promise.resolve([]),
    ]);
    return {
        rating: summariseRating(breakdown),
        reviews: reviews.map((r) => ({
            id: r.id,
            rating: r.rating,
            text: r.review_text.trim().slice(0, MAX_REVIEW_LENGTH),
            created_at: r.created_at,
            name: publicReviewerName(r.client_first_name),
        })),
        opening_hours: openingHours,
    };
}
