// Secrets checked at startup. Nothing here has a default: a value written in source code
// is not a secret.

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

/**
 * The secret that encrypts saved credentials: AI_CREDENTIALS_KEY when set (it must be strong), otherwise the
 * server's JWT_SECRET, as before the dedicated key existed. `problem` says why neither can be used.
 */
export function encryptionSecret(env: Env = process.env): { secret: string } | { problem: string } {
    const dedicated = env[ENCRYPTION_KEY_VAR]?.trim();
    if (dedicated) {
        const problem = encryptionKeyProblem(env);
        return problem ? { problem } : { secret: dedicated };
    }
    // Used untrimmed, exactly as it was when existing values were saved.
    const jwt = env.JWT_SECRET;
    if (jwt && jwt.trim().length >= 8 && !/^(your|change|replace|example)/i.test(jwt)) return { secret: jwt };
    return { problem: `${ENCRYPTION_KEY_VAR} is not set and there is no usable JWT_SECRET` };
}

/**
 * Throws, listing every problem, when the server is missing a JWT signing secret. With nothing to encrypt credentials
 * it only logs a warning: the server runs, and anything that saves or reads a saved credential fails.
 */
export function assertRequiredSecrets(env: Env = process.env, warn: (message: string) => void = console.warn): void {
    const problems = ["JWT_ACCESS_SECRET", "JWT_REFRESH_SECRET"]
        .filter((name) => !env[name]?.trim())
        .map((name) => `${name} is not set`);
    if (problems.length) throw new Error(`Cannot start: ${problems.join("; ")}`);
    const encryption = encryptionSecret(env);
    if ("problem" in encryption) warn(`WARNING: ${encryption.problem}. Saved payment, AI, Google and email credentials can't be saved or read until this is fixed (generate a key with: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))")`);
}
