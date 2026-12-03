// Matches many phone numbers to a salon's clients in one query, for bulk imports. One search request per number made a
// large file send hundreds of requests.
import pool from "../../config/database";
import { AppError } from "../../middleware/error.middleware";
import { clientPhoneKey, clientPhoneKeySql } from "./clients.phone";

export const MAX_LOOKUP_PHONES = 500;

export interface PhoneMatch {
    key: string;
    id: string;
    name: string;
}

export async function lookupClientsByPhones(salonId: string, phones: unknown): Promise<PhoneMatch[]> {
    if (!Array.isArray(phones) || phones.length === 0)
        throw new AppError(400, "phones must be a non-empty list", "VALIDATION_ERROR");
    if (phones.length > MAX_LOOKUP_PHONES)
        throw new AppError(400, `Send at most ${MAX_LOOKUP_PHONES} phone numbers at a time`, "VALIDATION_ERROR");

    const keys = Array.from(new Set(phones.map(clientPhoneKey).filter(Boolean)));
    if (keys.length === 0) return [];

    // Same visibility as the client search: blocked and inactive clients are never matched.
    const { rows } = await pool.query(
        `SELECT id, first_name, last_name, full_name, phone_number, ${clientPhoneKeySql()} AS phone_key
         FROM clients
         WHERE salon_id = $1 AND is_active = true AND is_blocked = false
           AND ${clientPhoneKeySql()} = ANY($2::text[])
         ORDER BY full_name ASC, id ASC`,
        [salonId, keys],
    );

    // When two clients share a number, prefer the one stored without a prefix, then the first by name.
    const best = new Map<string, any>();
    for (const row of rows) {
        const current = best.get(row.phone_key);
        const exact = String(row.phone_number ?? "").startsWith(row.phone_key);
        if (!current || (exact && !String(current.phone_number ?? "").startsWith(row.phone_key))) best.set(row.phone_key, row);
    }

    return Array.from(best, ([key, row]) => ({
        key,
        id: String(row.id),
        name: `${row.first_name ?? ""} ${row.last_name ?? ""}`.trim() || row.full_name || "",
    }));
}
