// Google sign-in hand-off to the web app. Tokens never travel in a URL: the callback gives the browser a short-lived,
// single-use code, and only the browser that started the sign-in (it holds the cookie) can swap it for tokens.
import crypto from "crypto";
import type { Request, Response } from "express";
import redis from "../../config/redis";

const COOKIE = "sx_oauth";
const COOKIE_PATH = "/api/v1"; // covers /auth and its /oauth alias
const BINDING_TTL_SECONDS = 10 * 60;
const CODE_TTL_SECONDS = 60;

const random = () => crypto.randomBytes(32).toString("base64url");
const sha256 = (value: string) => crypto.createHash("sha256").update(value).digest("base64url");
const codeKey = (code: string) => `oauth:code:${sha256(code)}`; // the code itself is never stored

export type OAuthSession = { accessToken: string; refreshToken: string; isOnboardingComplete: boolean; returnTo?: string };

const cookieOptions = (req: Request) => ({
  httpOnly: true,
  sameSite: "lax" as const, // still sent on the redirect back from Google
  secure: req.secure,
  path: COOKIE_PATH,
});

function readCookie(req: Request): string {
  const found = String(req.headers.cookie || "").split(";").map((c) => c.trim()).find((c) => c.startsWith(`${COOKIE}=`));
  return found ? found.slice(COOKIE.length + 1) : "";
}

/** Gives this browser a secret cookie and returns its hash, to be kept with the OAuth state. */
export function startBrowserBinding(req: Request, res: Response): string {
  const secret = random();
  res.cookie(COOKIE, secret, { ...cookieOptions(req), maxAge: BINDING_TTL_SECONDS * 1000 });
  return sha256(secret);
}

export function isSameBrowser(req: Request, bindingHash: string | undefined): boolean {
  const secret = readCookie(req);
  if (!secret || !bindingHash) return false;
  const actual = Buffer.from(sha256(secret));
  const expected = Buffer.from(bindingHash);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

export const clearBrowserBinding = (req: Request, res: Response) => res.clearCookie(COOKIE, cookieOptions(req));

export async function createLoginCode(session: OAuthSession, bindingHash: string): Promise<string> {
  const code = random();
  await redis.set(codeKey(code), JSON.stringify({ session, bindingHash }), "EX", CODE_TTL_SECONDS);
  return code;
}

/** The session behind `code`, once. Null when the code is unknown, expired, already used or from another browser. */
export async function redeemLoginCode(req: Request, code: string): Promise<OAuthSession | null> {
  if (!code) return null;
  // Read and delete in one transaction, so two requests can't both get it.
  const result = await redis.multi().get(codeKey(code)).del(codeKey(code)).exec();
  const raw = result?.[0]?.[1] as string | null | undefined;
  if (!raw) return null;
  const { session, bindingHash } = JSON.parse(raw) as { session: OAuthSession; bindingHash: string };
  return isSameBrowser(req, bindingHash) ? session : null;
}
