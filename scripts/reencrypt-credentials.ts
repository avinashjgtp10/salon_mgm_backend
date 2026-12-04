/**
 * Moves saved credentials to the dedicated encryption key.
 *
 *   AI_CREDENTIALS_KEY       the new key (in the environment, as the server uses it)
 *   OLD_CREDENTIALS_SECRET   whatever encrypted them until now: the previous AI_CREDENTIALS_KEY,
 *                            else JWT_SECRET, else the old default that was in src/config/env.ts
 *
 *   npx ts-node --transpile-only scripts/reencrypt-credentials.ts           dry run, changes nothing
 *   npx ts-node --transpile-only scripts/reencrypt-credentials.ts --apply   saves
 *
 * Back up the database first. Prints counts only, never a key or a credential.
 */
import "../src/config/env";
import pool from "../src/config/database";
import { encryptionKeyProblem } from "../src/config/secrets";
import { reencryptSecrets } from "../src/modules/ai-credentials/reencrypt";

async function main() {
    const apply = process.argv.includes("--apply");
    const problem = encryptionKeyProblem();
    if (problem) throw new Error(problem);
    const oldSecret = process.env.OLD_CREDENTIALS_SECRET;
    if (!oldSecret) throw new Error("OLD_CREDENTIALS_SECRET is not set");

    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const results = await reencryptSecrets(client, oldSecret, process.env.AI_CREDENTIALS_KEY!.trim());
        console.table(results);
        const unreadable = results.reduce((sum, r) => sum + r.unreadable, 0);
        if (apply && !unreadable) {
            await client.query("COMMIT");
            console.log("Saved.");
        } else {
            await client.query("ROLLBACK");
            console.log(unreadable
                ? `Nothing saved: ${unreadable} value(s) can't be read with either key. Check OLD_CREDENTIALS_SECRET.`
                : "Dry run: nothing saved. Add --apply to save.");
            if (unreadable) process.exitCode = 1;
        }
    } catch (err) {
        await client.query("ROLLBACK");
        throw err;
    } finally {
        client.release();
    }
}

main()
    .catch((err) => { console.error(err.message); process.exitCode = 1; })
    .finally(() => pool.end().then(() => process.exit()));
