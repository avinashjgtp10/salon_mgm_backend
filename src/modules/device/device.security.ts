// What a biometric machine can prove about itself. ZKTeco/ESSL push firmware can't sign
// requests or send custom headers, so a punch is trusted only from an address on the
// device's own allow-list. A serial number alone proves nothing: it is printed on the box.

import crypto from "crypto";
import { BlockList, isIP } from "net";
import { AppError } from "../../middleware/error.middleware";

const MAX_ENTRIES = 10;
// Wider ranges than these would stop being an allow-list
const MIN_PREFIX = { ipv4: 16, ipv6: 48 };

export const normalizeIp = (ip: string): string => ip.trim().replace(/^::ffff:(?=\d+\.)/i, "");

const family = (ip: string): "ipv4" | "ipv6" | null => (isIP(ip) === 4 ? "ipv4" : isIP(ip) === 6 ? "ipv6" : null);

function parseEntry(entry: string): { address: string; type: "ipv4" | "ipv6"; prefix: number | null } | null {
    const [raw, bits, extra] = entry.trim().split("/");
    const address = normalizeIp(raw ?? "");
    const type = family(address);
    if (!type || extra !== undefined) return null;
    if (bits === undefined) return { address, type, prefix: null };
    const prefix = Number(bits);
    if (!/^\d+$/.test(bits) || prefix < MIN_PREFIX[type] || prefix > (type === "ipv4" ? 32 : 128)) return null;
    return { address, type, prefix };
}

export function isIpAllowed(ip: string, allowed: string[] | null | undefined): boolean {
    const address = normalizeIp(ip);
    const type = family(address);
    if (!type) return false;
    const list = new BlockList();
    for (const entry of allowed ?? []) {
        const parsed = parseEntry(entry);
        if (!parsed) continue;
        if (parsed.prefix === null) list.addAddress(parsed.address, parsed.type);
        else list.addSubnet(parsed.address, parsed.prefix, parsed.type);
    }
    return list.check(address, type);
}

/** The cleaned allow-list from a request body, or a 400 naming the bad entry. */
export function parseAllowedIps(value: unknown): string[] {
    if (!Array.isArray(value) || value.length > MAX_ENTRIES)
        throw new AppError(400, `allowed_ips must be a list of up to ${MAX_ENTRIES} addresses`, "VALIDATION_ERROR");
    return value.map((entry) => {
        const parsed = typeof entry === "string" ? parseEntry(entry) : null;
        if (!parsed) throw new AppError(400, `"${String(entry)}" is not an allowed IP address or range`, "VALIDATION_ERROR");
        return parsed.prefix === null ? parsed.address : `${parsed.address}/${parsed.prefix}`;
    });
}

// No 0/O or 1/I: installers read these out
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export const newClaimCode = (): string => Array.from({ length: 8 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join("");

export const hashClaimCode = (code: string): string =>
    crypto.createHash("sha256").update(code.replace(/[\s-]/g, "").toUpperCase()).digest("hex");
