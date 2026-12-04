// Secrets the server cannot run safely without. Nothing here has a default: a value
// written in source code is not a secret.

type Env = Record<string, string | undefined>;

export const ENCRYPTION_KEY_VAR = "AI_CREDENTIALS_KEY";
const MIN_KEY_LENGTH = 32;
const MIN_DISTINCT_CHARS = 10;
const SIGNING_SECRETS = ["JWT_ACCESS_SECRET", "JWT_REFRESH_SECRET", "JWT_SECRET", "REFRESH_TOKEN_SECRET"];

/** Why the key that encrypts saved credentials can't be used, or null when it can. Never includes the value. */
export function encryptionKeyProblem(env: Env = process.env): string | null {
    const key = env[ENCRYPTION_KEY_VAR]?.trim();
    if (!key) return `${ENCRYPTION_KEY_VAR} is not set`;
    if (key.length < MIN_KEY_LENGTH) return `${ENCRYPTION_KEY_VAR} must be at least ${MIN_KEY_LENGTH} characters`;
    if (new Set(key).size < MIN_DISTINCT_CHARS || /^(your|change|replace|example)/i.test(key))
        return `${ENCRYPTION_KEY_VAR} looks like a placeholder; use a randomly generated value`;
    const shared = SIGNING_SECRETS.find((name) => env[name]?.trim() === key);
    if (shared) return `${ENCRYPTION_KEY_VAR} must not be the same as ${shared}`;
    return null;
}

/** Throws, listing every problem, when the server is missing a required secret. */
export function assertRequiredSecrets(env: Env = process.env): void {
    const problems = ["JWT_ACCESS_SECRET", "JWT_REFRESH_SECRET"]
        .filter((name) => !env[name]?.trim())
        .map((name) => `${name} is not set`);
    const key = encryptionKeyProblem(env);
    if (key) problems.push(`${key} (generate one with: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))")`);
    if (problems.length) throw new Error(`Cannot start: ${problems.join("; ")}`);
}
