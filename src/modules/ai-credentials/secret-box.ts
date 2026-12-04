import crypto from "crypto";
import { ENCRYPTION_KEY_VAR, encryptionKeyProblem } from "../../config/secrets";

// AES-256-GCM for secrets saved in the database (AI tokens, payment gateway, Tabby, Google and email credentials).
// The key comes only from AI_CREDENTIALS_KEY: dedicated to this, never a JWT signing secret and never a default.
// The server refuses to start without a strong one. Changing it makes saved secrets unreadable until they are
// re-encrypted with scripts/reencrypt-credentials.ts.
// Stored format: v1:<iv>:<auth tag>:<ciphertext>, all base64. A wrong key or tampered value fails closed.
const deriveKey = (secret: string): Buffer =>
    crypto.createHash("sha256").update(`salonox-ai-credentials:v1:${secret}`).digest();

const configuredSecret = (): string => {
    const problem = encryptionKeyProblem();
    if (problem) throw new Error(problem);
    return process.env[ENCRYPTION_KEY_VAR]!.trim();
};

export const secretBoxConfigured = (): boolean => encryptionKeyProblem() === null;

export function encryptWith(secret: string, plain: string): string {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", deriveKey(secret), iv);
    const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), enc.toString("base64")].join(":");
}

export function decryptWith(secret: string, stored: string): string {
    const [v, iv, tag, data] = stored.split(":");
    if (v !== "v1" || !iv || !tag || !data) throw new Error("Unrecognised secret format");
    const decipher = crypto.createDecipheriv("aes-256-gcm", deriveKey(secret), Buffer.from(iv, "base64"));
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
}

export const encryptSecret = (plain: string): string => encryptWith(configuredSecret(), plain);

export const decryptSecret = (stored: string): string => decryptWith(configuredSecret(), stored);
