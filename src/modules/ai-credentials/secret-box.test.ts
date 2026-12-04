// Saved credentials are encrypted with AI_CREDENTIALS_KEY, or JWT_SECRET without it. With neither the server starts with a warning.

import { assertRequiredSecrets, encryptionKeyProblem } from "../../config/secrets";
import { decryptSecret, decryptWith, encryptSecret, encryptWith, secretBoxConfigured } from "./secret-box";
import { reencryptSecrets } from "./reencrypt";

const KEY = "q7Rk2mZp9sXv4TnB8wLc1HfJ6dGa3YuE";
const env = (over: Record<string, string | undefined> = {}) =>
    ({ JWT_ACCESS_SECRET: "access", JWT_REFRESH_SECRET: "refresh", AI_CREDENTIALS_KEY: KEY, ...over });

describe("startup secrets", () => {
    const warningFor = (over: Record<string, string | undefined>) => {
        const warn = jest.fn();
        assertRequiredSecrets(env(over), warn);
        return warn;
    };

    it("accepts a strong dedicated key without a warning", () => {
        expect(warningFor({})).not.toHaveBeenCalled();
    });

    it.each([
        ["absent", undefined],
        ["blank", "   "],
        ["too short", "abc123XYZ"],
        ["a repeated character", "a".repeat(40)],
        ["a placeholder", "your-encryption-key-goes-here-1234567890"],
    ])("starts with a warning when the encryption key is %s", (_label, key) => {
        expect(warningFor({ AI_CREDENTIALS_KEY: key })).toHaveBeenCalledWith(expect.stringContaining("AI_CREDENTIALS_KEY"));
    });

    it.each(["JWT_ACCESS_SECRET", "JWT_REFRESH_SECRET", "JWT_SECRET"])("rejects an encryption key that reuses %s", (name) => {
        expect(encryptionKeyProblem(env({ [name]: KEY }))).toContain(name);
    });

    it("fails when a JWT signing secret is missing", () => {
        expect(() => assertRequiredSecrets(env({ JWT_ACCESS_SECRET: undefined }))).toThrow(/JWT_ACCESS_SECRET/);
    });

    it("never puts the key in the warning", () => {
        expect(warningFor({ AI_CREDENTIALS_KEY: "short-secret" })).not.toHaveBeenCalledWith(expect.stringContaining("short-secret"));
    });
});

describe("secret box", () => {
    const saved = { ...process.env };
    afterEach(() => { process.env = { ...saved }; });

    it("encrypts with the configured key", () => {
        process.env.AI_CREDENTIALS_KEY = KEY;
        const stored = encryptSecret("cf-token");
        expect(stored).not.toContain("cf-token");
        expect(decryptWith(KEY, stored)).toBe("cf-token");
        expect(decryptSecret(stored)).toBe("cf-token");
    });

    it("without the key, uses JWT_SECRET and reads values saved with it", () => {
        delete process.env.AI_CREDENTIALS_KEY;
        process.env.JWT_SECRET = "an-older-jwt-secret";
        expect(secretBoxConfigured()).toBe(true);
        expect(decryptSecret(encryptWith("an-older-jwt-secret", "cf-token"))).toBe("cf-token");
    });

    it.each([undefined, "short", "your-secret-key"])("encrypts nothing without the key when JWT_SECRET is %s", (jwt) => {
        delete process.env.AI_CREDENTIALS_KEY;
        if (jwt) process.env.JWT_SECRET = jwt; else delete process.env.JWT_SECRET;
        expect(secretBoxConfigured()).toBe(false);
        expect(() => encryptSecret("cf-token")).toThrow(/AI_CREDENTIALS_KEY/);
    });

    it("does not fall back when the key is set but weak", () => {
        process.env.AI_CREDENTIALS_KEY = "short";
        process.env.JWT_SECRET = "an-older-jwt-secret";
        expect(secretBoxConfigured()).toBe(false);
    });
});

describe("reencryptSecrets", () => {
    const run = async (values: string[]) => {
        const writes: string[] = [];
        const query = jest.fn(async (sql: string, params?: any[]) => {
            if (sql.includes("to_regclass")) return { rows: [{ name: params![0] === "salon_ai_credentials" ? params![0] : null }] };
            if (sql.startsWith("SELECT ctid")) return { rows: values.map((value, i) => ({ row_id: `(0,${i + 1})`, value })) };
            writes.push(params![0]);
            return { rows: [] };
        });
        const [result] = await reencryptSecrets({ query } as any, "old-secret", KEY);
        return { result, writes };
    };

    it("moves old values to the new key and leaves the rest alone", async () => {
        const { result, writes } = await run([encryptWith("old-secret", "token-1"), encryptWith(KEY, "token-2"), encryptWith("someone-else", "token-3")]);
        expect(result).toMatchObject({ moved: 1, alreadyNew: 1, unreadable: 1 });
        expect(writes.map((v) => decryptWith(KEY, v))).toEqual(["token-1"]);
    });
});
