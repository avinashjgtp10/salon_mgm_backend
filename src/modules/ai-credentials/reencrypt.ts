import type { PoolClient } from "pg";
import { decryptWith, encryptWith } from "./secret-box";

/** Every column written with secret-box. Add new ones here, or a key change will strand them. */
export const ENCRYPTED_COLUMNS: [table: string, column: string][] = [
    ["salon_ai_credentials", "cf_api_token_enc"],
    ["platform_razorpay_settings", "key_secret_enc"],
    ["platform_razorpay_settings", "webhook_secret_enc"],
    ["platform_integration_settings", "google_client_secret_enc"],
    ["platform_integration_settings", "billing_smtp_pass_enc"],
    ["platform_analytics_settings", "ga_service_key_enc"],
    ["payment_gateway_configs", "encrypted_secret_key"],
    ["payment_gateway_configs", "encrypted_webhook_secret"],
];

export type ReencryptResult = { column: string; moved: number; alreadyNew: number; unreadable: number };

const canRead = (secret: string, value: string): string | null => {
    try { return decryptWith(secret, value); } catch { return null; }
};

/**
 * Rewrites saved secrets from the old key to the new one, inside the caller's transaction.
 * Safe to run again: values already on the new key are left alone. Values neither key can
 * read are counted and left untouched.
 */
export async function reencryptSecrets(db: Pick<PoolClient, "query">, oldSecret: string, newSecret: string): Promise<ReencryptResult[]> {
    const results: ReencryptResult[] = [];
    for (const [table, column] of ENCRYPTED_COLUMNS) {
        // A feature whose migration hasn't run on this database has nothing to move
        const { rows: [exists] } = await db.query(`SELECT to_regclass($1) AS name`, [table]);
        if (!exists?.name) continue;

        const result: ReencryptResult = { column: `${table}.${column}`, moved: 0, alreadyNew: 0, unreadable: 0 };
        const { rows } = await db.query(`SELECT ctid::text AS row_id, ${column} AS value FROM ${table} WHERE ${column} IS NOT NULL FOR UPDATE`);
        for (const row of rows) {
            if (canRead(newSecret, row.value) !== null) { result.alreadyNew++; continue; }
            const plain = canRead(oldSecret, row.value);
            if (plain === null) { result.unreadable++; continue; }
            await db.query(`UPDATE ${table} SET ${column} = $1 WHERE ctid = $2::tid`, [encryptWith(newSecret, plain), row.row_id]);
            result.moved++;
        }
        results.push(result);
    }
    return results;
}
