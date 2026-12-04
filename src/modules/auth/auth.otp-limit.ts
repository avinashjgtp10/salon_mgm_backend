import type { NextFunction, Request, Response } from "express";
import { RateLimiterRedis, RateLimiterRes } from "rate-limiter-flexible";
import redis from "../../config/redis";
import logger from "../../config/logger";
import { AppError } from "../../middleware/error.middleware";

// Limits for the public (no login) OTP endpoints. Every request counts, so parallel requests can't slip past a limit.
// Unlike the login limiter these fail CLOSED: with no Redis there is no limit, and a six-digit code could be guessed.

const MINUTE = 60;
const DAY = 24 * 60 * MINUTE;

const limiter = (keyPrefix: string, points: number, duration: number) =>
  new RateLimiterRedis({ storeClient: redis, keyPrefix, points, duration });

const send = {
  // The IP limits are looser than the rest: a whole salon can share one address.
  ipBurst: limiter("otp_send_ip_burst", 5, MINUTE),
  ipDaily: limiter("otp_send_ip_day", 50, DAY),
  emailCooldown: limiter("otp_send_email_cooldown", 1, MINUTE),
  emailDaily: limiter("otp_send_email_day", 10, DAY),
  phoneCooldown: limiter("otp_send_phone_cooldown", 1, MINUTE),
  phoneDaily: limiter("otp_send_phone_day", 5, DAY),
};

const verify = {
  ipWindow: limiter("otp_verify_ip_window", 30, 15 * MINUTE),
  ipDaily: limiter("otp_verify_ip_day", 200, DAY),
  emailWindow: limiter("otp_verify_email_window", 5, 15 * MINUTE),
  emailDaily: limiter("otp_verify_email_day", 20, DAY),
};

export type OtpChannel = "email" | "phone";
export type OtpPurpose = "email" | "password_reset" | "phone";

const emailOf = (req: Request) => String(req.body?.email || "").trim().toLowerCase();
const phoneOf = (req: Request) => String(req.body?.phone || "").replace(/\D/g, "");
const ipOf = (req: Request) => String(req.ip || "unknown");

// Checked in order, stopping at the first limit hit, so a blocked caller doesn't use up the allowances after it.
async function consume(res: Response, checks: Array<[RateLimiterRedis, string]>) {
  for (const [rule, key] of checks) {
    if (!key) continue; // a missing field is rejected by the endpoint itself
    try {
      await rule.consume(key);
    } catch (err) {
      if (!(err instanceof RateLimiterRes)) {
        logger.error("[otpLimit] Rate limit store unavailable", { error: (err as Error)?.message });
        throw new AppError(503, "Verification is temporarily unavailable. Please try again shortly.", "SERVICE_UNAVAILABLE");
      }
      const seconds = Math.max(1, Math.ceil(err.msBeforeNext / 1000));
      res.setHeader("Retry-After", String(seconds));
      const wait = seconds < 120 ? `${seconds} seconds` : seconds < 7200 ? `${Math.ceil(seconds / 60)} minutes` : `${Math.ceil(seconds / 3600)} hours`;
      throw new AppError(429, `Too many attempts. Try again in ${wait}.`, "RATE_LIMIT");
    }
  }
}

export const otpSendLimit = (channel: OtpChannel) => async (req: Request, res: Response, next: NextFunction) => {
  try {
    const ip = ipOf(req);
    const email = emailOf(req) && `${channel}:${emailOf(req)}`;
    const phone = channel === "phone" ? phoneOf(req) : "";
    await consume(res, [
      [send.ipBurst, ip],
      [send.emailCooldown, email],
      [send.phoneCooldown, phone],
      [send.ipDaily, ip],
      [send.emailDaily, email],
      [send.phoneDaily, phone],
    ]);
    return next();
  } catch (err) {
    return next(err);
  }
};

export const otpVerifyLimit = (purpose: OtpPurpose) => async (req: Request, res: Response, next: NextFunction) => {
  try {
    const ip = ipOf(req);
    const email = emailOf(req) && `${purpose}:${emailOf(req)}`;
    await consume(res, [
      [verify.ipWindow, ip],
      [verify.emailWindow, email],
      [verify.ipDaily, ip],
      [verify.emailDaily, email],
    ]);
    // A correct code clears the short window, so earlier typos don't block the next step. Daily counts stay.
    res.on("finish", () => {
      if (res.statusCode < 300 && email) void verify.emailWindow.delete(email).catch(() => undefined);
    });
    return next();
  } catch (err) {
    return next(err);
  }
};
