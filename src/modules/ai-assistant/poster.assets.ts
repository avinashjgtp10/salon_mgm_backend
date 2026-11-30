import axios from "axios";
import dns from "dns";
import fs from "fs";
import https from "https";
import net from "net";
import path from "path";
import sharp from "sharp";
import logger from "../../config/logger";
import { s3, BUCKET } from "../utils/avatar.upload";

// Addresses a logo URL must never reach: this machine, private networks, link-local (cloud metadata) and reserved ranges.
// BlockList also applies the IPv4 rules to IPv4-mapped IPv6 addresses (::ffff:127.0.0.1).
const blocked = new net.BlockList();
for (const [address, prefix] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.168.0.0", 16], ["224.0.0.0", 4], ["240.0.0.0", 4]] as const) {
    blocked.addSubnet(address, prefix, "ipv4");
}
for (const [address, prefix] of [["::", 128], ["::1", 128], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]] as const) {
    blocked.addSubnet(address, prefix, "ipv6");
}

export function isPublicAddress(address: string): boolean {
    const family = net.isIP(address);
    return family !== 0 && !blocked.check(address, family === 6 ? "ipv6" : "ipv4");
}

// Checks what the hostname actually resolves to, at connect time, so a public-looking name can't point inside.
const publicOnlyAgent = new https.Agent({
    lookup: ((hostname: string, options: dns.LookupOptions, callback: (...args: any[]) => void) => {
        dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
            if (err) return callback(err);
            if (!addresses.length || !addresses.every((a) => isPublicAddress(a.address))) {
                return callback(new Error("Logo host resolves to a non-public address"));
            }
            if (options.all) return callback(null, addresses);
            return callback(null, addresses[0].address, addresses[0].family);
        });
    }) as net.LookupFunction,
});

// Loads the salon logo bytes from wherever the app stores it: the S3 media proxy path,
// the local /uploads folder, or a public https URL. Returns a small PNG, or null — a missing
// or broken logo must never stop a poster from being made.
export async function loadLogo(logoUrl: string | null | undefined): Promise<Buffer | null> {
    const url = (logoUrl ?? "").trim();
    if (!url) return null;
    try {
        let raw: Buffer | null = null;

        if (url.startsWith("/api/v1/media/")) {
            const key = decodeURIComponent(url.slice("/api/v1/media/".length));
            if (!BUCKET || key.includes("..")) return null;
            const obj = await s3.getObject({ Bucket: BUCKET, Key: key }).promise();
            raw = Buffer.from(obj.Body as Buffer);
        } else if (url.startsWith("/uploads/")) {
            const file = path.basename(url);
            const full = path.join(process.cwd(), "uploads", file);
            if (fs.existsSync(full)) raw = fs.readFileSync(full);
        } else if (/^https:\/\//i.test(url)) {
            const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
            // A literal IP address skips DNS lookup, so it is checked here.
            if (net.isIP(host) && !isPublicAddress(host)) return null;
            const res = await axios.get<ArrayBuffer>(url, {
                responseType: "arraybuffer",
                timeout: 10_000,
                maxContentLength: 5 * 1024 * 1024,
                // No redirects: a redirect could point at an address these checks never saw.
                maxRedirects: 0,
                httpsAgent: publicOnlyAgent,
                proxy: false,
            });
            raw = Buffer.from(res.data);
        }

        if (!raw) return null;
        return await sharp(raw).resize(220, 220, { fit: "inside", background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
    } catch (err: any) {
        logger.warn("[ai-assistant] could not load salon logo for poster", { error: err?.message });
        return null;
    }
}
