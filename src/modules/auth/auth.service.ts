
import bcrypt from "bcrypt";
import jwt, { Secret, SignOptions } from "jsonwebtoken";
import { AppError } from "../../middleware/error.middleware";
import { authRepository } from "./auth.repository";
import { issueSessionTokens, refreshExpiryDate } from "./session.util";
import { clientActivityTracker } from "../client-activity/client-activity.tracker";
import type { RegisterBody, LoginBody, ClientType, GoogleNativeLoginBody } from "./auth.types";
import { generateOtp, hashOtp, compareOtp, otpExpiry } from "../utils/otp.util";
import { emailService } from "../utils/email.service";
import { salonsRepository } from "../salons/salons.repository";
import { salonBranchesService } from "../salon-branches/salon-branches.service";
import { canSendEmail } from "../utils/notif-prefs";
import { getSalonTimezone } from "../../config/salonTimezone";
import { exotelSendSmsOtp, exotelVerifySmsOtp } from "../utils/exotel.service";
import { isRegisteredPhone } from "./auth.phone";
import logger from "../../config/logger";
import crypto from "crypto";
import axios from "axios";
import redis from "../../config/redis";
import pool from "../../config/database";
import type { GoogleOAuthProfile, GoogleStatePayload } from "./auth.types";
import { getSalonDateLocale } from "../../config/currency";
import { getGoogleOAuthConfig } from "../../config/platformIntegrations";


const ACCESS_SECRET: Secret = process.env.JWT_ACCESS_SECRET || "";
const REFRESH_SECRET: Secret = process.env.JWT_REFRESH_SECRET || "";

const accessOptions: SignOptions = {
  expiresIn: (process.env.JWT_ACCESS_EXPIRES_IN || "15m") as any,
};

function assertEnv() {
  if (!process.env.JWT_ACCESS_SECRET || !process.env.JWT_REFRESH_SECRET) {
    throw new Error("JWT secrets missing in env");
  }
}

function signAccessToken(payload: { userId: string; role: string; salonId?: string | null; sid?: string; impersonatedBy?: string }) {
  return jwt.sign(payload, ACCESS_SECRET, accessOptions);
}

function splitFullName(fullName: string) {
  const name = String(fullName || "").trim().replace(/\s+/g, " ");
  if (!name) return { first_name: "", last_name: null as string | null };

  const parts = name.split(" ");
  const first_name = parts[0];
  const last_name = parts.length > 1 ? parts.slice(1).join(" ") : null;

  return { first_name, last_name };
}

const STATE_PREFIX = "google:state:";
const STATE_TTL_SECONDS = 10 * 60;

function base64url(buf: Buffer) {
  return buf
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function randomString(bytes = 32) {
  return base64url(crypto.randomBytes(bytes));
}

function sha256Base64Url(input: string) {
  const hash = crypto.createHash("sha256").update(input).digest();
  return base64url(hash);
}

/** Gives a salon owner their free trial if they never had a plan or trial. Never stops the sign-in. */
async function startTrialAtSignIn(salonId: string, userId: string): Promise<void> {
  const { startRegistrationTrial } = require("../subscriptions/registration-trial") as typeof import("../subscriptions/registration-trial");
  await startRegistrationTrial(salonId, userId);
}

/**
 * Everything a successful sign-in does once the user is known to be allowed in
 * (password checked, or Google token verified): salon-active check, last-login,
 * single-session tokens, the owner's staff-login email, and the response body.
 * Shared by email/password login and native Google login so both behave alike.
 */
async function completeLogin(
  user: any,
  email: string,
  opts: { clientType?: ClientType; ip?: string | null; userAgent?: string | null },
  logLabel: string,
) {
  const salonId = await authRepository.findSalonIdByUserId(user.id);

  // Mirrors the user.is_active check each caller makes first, but for the salon itself —
  // Super Admin's "Deactivate" action on a salon (super-admin.repository.ts
  // setSalonStatus) only ever flipped salons.is_active; nothing previously
  // consulted that flag at login, so a deactivated salon's owner/staff
  // could still sign in and use the app normally.
  if (salonId) {
    const salon = await salonsRepository.findById(salonId);
    if (salon && salon.is_active === false) {
      logger.warn(`${logLabel} Salon is inactive`, { email, userId: user.id, salonId });
      throw new AppError(403, "Your account is deactivated. Kindly contact the Salonox team.", "SALON_INACTIVE");
    }
  }

  await authRepository.updateLastLogin(user.id);
  if (salonId && user.role === "salon_owner") await startTrialAtSignIn(salonId, user.id);
  // Informational only — see findStaffRoleNameByUserId's own comment for
  // why this must never replace user.role in the token or response below.
  const staffRoleName = await authRepository.findStaffRoleNameByUserId(user.id);
  // Single login per account: this ends the user's other sessions (so the
  // previous device is signed out on its next request). Impersonation
  // sessions are not affected by this call starting, and are ended by it.
  const { accessToken, refreshToken } = await issueSessionTokens({
    userId: user.id, role: user.role, salonId, kickOthers: true, clientType: opts.clientType,
    meta: { ip: opts.ip ?? null, userAgent: opts.userAgent ?? null },
  });

  logger.info(`${logLabel} Login successful`, { email, userId: user.id, role: user.role, salonId });

  // ── Email: Staff Login alert (to salon owner) ─────────────────────────────
  const STAFF_ROLES = ["staff", "manager", "receptionist", "stylist", "therapist", "technician"];
  if (salonId && STAFF_ROLES.includes(user.role)) {
    ;(async () => {
      try {
        const ownerEmail = await salonsRepository.findOwnerEmailById(salonId);
        if (!ownerEmail) { return; }
        const allowed = await canSendEmail(salonId, "staffLogin");
        if (!allowed) { return; }
        const salon = await salonsRepository.findById(salonId);
        const staffName = [user.first_name, user.last_name].filter(Boolean).join(" ") || email;
        const loginTime = new Date().toLocaleString(await getSalonDateLocale(salonId), { timeZone: await getSalonTimezone(salonId), dateStyle: "medium", timeStyle: "short" });
        await emailService.sendStaffLoginEmail({
          to:         ownerEmail,
          salonId,
          salonName:  salon?.business_name ?? "your salon",
          staffName,
          staffEmail: email,
          loginTime,
        });
      } catch (err: any) { console.error("[EMAIL DEBUG] staffLogin FAILED:", err?.message, err); }
    })();
  }

  return {
    accessToken,
    refreshToken,
    isOnboardingComplete: user.is_onboarding_complete ?? false,
    user: {
      id: user.id,
      email: user.email,
      role: user.role,
      // The staff member's assigned role NAME from Roles & Permissions
      // (e.g. "Manager", "Staff") — null for owner/admin/client, and for
      // staff who haven't been assigned a role yet. This is what the
      // frontend should use to show/label "Manager" after login; `role`
      // above stays the fixed authorization enum and is never "manager".
      roleName: staffRoleName,
      first_name: user.first_name,
      last_name: user.last_name,
      salonId,
      custom_permissions: user.custom_permissions ?? null,
    },
  };
}

/**
 * Verifies a Google ID token from the mobile app's native account picker with
 * Google's tokeninfo endpoint (signature, expiry and issuer are checked by
 * Google), then checks it was issued for one of our client IDs and that the
 * email is verified.
 */
async function verifyGoogleIdToken(idToken: string): Promise<GoogleOAuthProfile> {
  const allowedAudiences = String(process.env.GOOGLE_NATIVE_CLIENT_IDS || "")
    .split(",").map((value) => value.trim()).filter(Boolean);
  if (!allowedAudiences.length) {
    throw new AppError(503, "Google sign-in is not configured", "GOOGLE_NOT_CONFIGURED");
  }

  let info: Record<string, unknown>;
  try {
    const res = await axios.get("https://oauth2.googleapis.com/tokeninfo", { params: { id_token: idToken }, timeout: 8000 });
    info = res.data ?? {};
  } catch (err: any) {
    // 4xx from Google = the token itself is bad; anything else = Google unreachable.
    if (err?.response?.status && err.response.status < 500) {
      throw new AppError(401, "Invalid Google token", "GOOGLE_TOKEN_INVALID");
    }
    logger.error("[authService.verifyGoogleIdToken] tokeninfo unreachable", { error: err?.message });
    throw new AppError(503, "Could not verify Google sign-in", "GOOGLE_UNAVAILABLE");
  }

  const issuerOk = info.iss === "accounts.google.com" || info.iss === "https://accounts.google.com";
  const notExpired = Number(info.exp) * 1000 > Date.now();
  if (!issuerOk || !notExpired || !allowedAudiences.includes(String(info.aud))) {
    throw new AppError(401, "Invalid Google token", "GOOGLE_TOKEN_INVALID");
  }
  if (String(info.email_verified) !== "true" || !info.email) {
    throw new AppError(401, "Google account email is not verified", "GOOGLE_EMAIL_UNVERIFIED");
  }

  return {
    provider: "google",
    providerUserId: String(info.sub),
    email: String(info.email).trim().toLowerCase(),
    fullName: typeof info.name === "string" ? info.name : null,
    avatarUrl: typeof info.picture === "string" ? info.picture : null,
    emailVerified: true,
  };
}

export const authService = {
  async register(body: RegisterBody) {
    logger.info("[authService.register] Start", { email: body?.email });
    assertEnv();

    const email = String(body.email || "").trim().toLowerCase();
    if (!email) throw new AppError(400, "Email is required", "VALIDATION_ERROR");
    if (!body.password) throw new AppError(400, "Password is required", "VALIDATION_ERROR");
    if (!body.fullName?.trim()) throw new AppError(400, "Full name is required", "VALIDATION_ERROR");

    if (body.terms !== true) {
      logger.warn("[authService.register] Terms not accepted", { email });
      throw new AppError(400, "Terms must be accepted", "TERMS_NOT_ACCEPTED");
    }

    const existing = await authRepository.findUserByEmail(email);
    if (existing) {
      logger.warn("[authService.register] Email already exists", { email });
      throw new AppError(409, "Email already exists", "EMAIL_EXISTS");
    }

    const { first_name, last_name } = splitFullName(body.fullName);
    const password_hash = await bcrypt.hash(body.password, 10);
    const role = body.businessName?.trim() ? "salon_owner" : "client";

    logger.info("[authService.register] Creating user", { email, role });

    const user = await authRepository.createUser({
      email,
      phone: body.phone?.trim() ? body.phone.trim() : null,
      password_hash,
      first_name,
      last_name,
      role,
      business_name: body.businessName?.trim() ? body.businessName.trim() : null,
      address: body.address?.trim() ? body.address.trim() : null,
      country: body.country?.trim() ? body.country.trim() : null,
      country_code: body.countryCode?.trim() ? body.countryCode.trim() : null,
    } as any);

    // A salon owner gets their salon row now (name/address/country from the registration), so a plan paid for right after
    // sign-up is already tied to a salon: the tax invoice is created and emailed the moment Razorpay confirms the payment.
    // Onboarding later fills this salon in (salonsService.create updates an unfinished one). Best effort: if it fails here,
    // it is created when the payment arrives or when onboarding finishes, as before.
    if (role === "salon_owner") {
      try {
        // Loaded here, not at the top, so auth.service and the salons/subscriptions modules can't import each other in a loop.
        const { salonsService } = require("../salons/salons.service") as typeof import("../salons/salons.service");
        const salon = await salonsService.ensureForOwner(user.id);
        // 7 days free with every tool, so a new salon is never blocked for not having paid yet.
        const { startRegistrationTrial } = require("../subscriptions/registration-trial") as typeof import("../subscriptions/registration-trial");
        if (salon) await startRegistrationTrial(salon.id, user.id);
      } catch (err: any) {
        logger.error("[authService.register] Could not create the salon at registration", { userId: user.id, error: err?.message });
      }
    }

    const salonId = await authRepository.findSalonIdByUserId(user.id);
    const { accessToken, refreshToken } = await issueSessionTokens({
      userId: user.id, role: user.role, salonId, kickOthers: true,
    });

    logger.info("[authService.register] User created successfully", { email, userId: user?.id, role, salonId });

    const fullName = [user.first_name, user.last_name].filter(Boolean).join(" ");
    const salonName = body.businessName?.trim() || fullName;
    emailService.sendWelcomeEmail({ to: email, fullName, salonName, language: body.language, salonId })
      .then(() => logger.info("[authService.register] Welcome email sent successfully", { email }))
      .catch((err: any) => {
        logger.error("[authService.register] Failed to send welcome email", { email, error: err?.message, stack: err?.stack });
      });

    return {
      accessToken,
      refreshToken,
      isOnboardingComplete: false,
      user: {
        id: user.id,
        email: user.email,
        role: user.role,
        first_name: user.first_name,
        last_name: user.last_name,
        salonId,
      },
    };
  },

  async login(body: LoginBody) {
    logger.debug("[authService.login] Start", { email: body?.email });
    assertEnv();

    let email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");

    // Not an email: the shared branch-login username from Settings > Migration > Connected Branches. It belongs to a
    // `branch_owner` user whose sign-in email nobody types, so map the username to it and let the normal path below do the
    // password check and session. An unknown username fails exactly like a wrong password.
    if (!email.includes("@")) {
      const branchEmail = await salonBranchesService.resolveLoginEmail(email, password);
      if (!branchEmail) throw new AppError(401, "Invalid credentials", "INVALID_CREDENTIALS");
      email = branchEmail;
    }

    const user = await authRepository.findUserByEmail(email);
    if (!user) {
      logger.warn("[authService.login] User not found", { email });
      throw new AppError(401, "Invalid credentials", "INVALID_CREDENTIALS");
    }

    if (user.is_active === false) {
      logger.warn("[authService.login] User is inactive", { email, userId: user.id });
      throw new AppError(403, "User is inactive", "USER_INACTIVE");
    }

    const ok = await bcrypt.compare(password, user.password_hash);
    if (!ok) {
      logger.warn("[authService.login] Wrong password", { email });
      throw new AppError(401, "Invalid credentials", "INVALID_CREDENTIALS");
    }

    return completeLogin(user, email, { clientType: body.clientType, ip: body.ip, userAgent: body.userAgent }, "[authService.login]");
  },

  /**
   * Native Google sign-in (mobile account picker). Never creates an account:
   * an email that isn't registered gets 404 NOT_REGISTERED so the app can offer
   * web registration. A registered user's Google identity is linked on first use.
   */
  async loginWithGoogleIdToken(body: GoogleNativeLoginBody) {
    assertEnv();
    const profile = await verifyGoogleIdToken(body.idToken);

    const user =
      (await authRepository.findGoogleIdentity(profile.providerUserId)) ??
      (profile.email ? await authRepository.findUserByEmail(profile.email) : null);

    if (!user) {
      logger.warn("[authService.loginWithGoogleIdToken] Email not registered", { email: profile.email });
      throw new AppError(404, "No SalonOX account is registered with this email", "NOT_REGISTERED", { email: profile.email });
    }
    if (user.is_active === false) {
      logger.warn("[authService.loginWithGoogleIdToken] User is inactive", { email: user.email, userId: user.id });
      throw new AppError(403, "User is inactive", "USER_INACTIVE");
    }

    await authRepository.attachGoogleIdentity(user.id, profile);

    return completeLogin(
      user,
      String(user.email || profile.email || "").toLowerCase(),
      { clientType: body.clientType, ip: body.ip, userAgent: body.userAgent },
      "[authService.loginWithGoogleIdToken]",
    );
  },

  async refresh(refreshToken: string) {
    logger.debug("[authService.refresh] Token refresh requested");
    assertEnv();

    const saved = await authRepository.findRefreshToken(refreshToken);
    if (!saved) {
      logger.warn("[authService.refresh] Refresh token not found in DB");
      throw new AppError(401, "Invalid refresh token", "INVALID_REFRESH");
    }

    if (new Date(saved.expires_at).getTime() < Date.now()) {
      logger.warn("[authService.refresh] Refresh token expired", { userId: saved.user_id });
      await authRepository.deleteRefreshToken(refreshToken);
      throw new AppError(401, "Refresh token expired", "REFRESH_EXPIRED");
    }

    let decoded: any;
    try {
      decoded = jwt.verify(refreshToken, REFRESH_SECRET);
    } catch (jwtErr: any) {
      logger.error("[authService.refresh] JWT verify failed", { error: jwtErr.message });
      throw new AppError(401, "Invalid refresh token", "INVALID_REFRESH");
    }

    const userId = decoded.userId as string;

    const user = await authRepository.findUserById(userId);
    if (!user) {
      logger.warn("[authService.refresh] User not found for token", { userId });
      throw new AppError(401, "User not found", "USER_NOT_FOUND");
    }

    if (user.is_active === false) {
      logger.warn("[authService.refresh] User is inactive", { userId });
      throw new AppError(403, "User is inactive", "USER_INACTIVE");
    }

    const salonId = await authRepository.findSalonIdByUserId(user.id);

    // Mirrors the same check in login() above — a salon deactivated after
    // the user's last login must not let a still-valid refresh token keep
    // minting fresh access tokens for it. Without this, revoking a salon's
    // access only blocked new logins; anyone already holding a refresh token
    // could silently keep working indefinitely.
    if (salonId) {
      const salon = await salonsRepository.findById(salonId);
      if (salon && salon.is_active === false) {
        logger.warn("[authService.refresh] Salon is inactive", { userId, salonId });
        throw new AppError(403, "Your account is deactivated. Kindly contact the Salonox team.", "SALON_INACTIVE");
      }
    }

    // Carry the session forward: `saved.id` is this login's session row, so
    // the refreshed token stays tied to it (and dies with it if a newer login
    // ends this session) — including impersonation sessions, which have their
    // own row.
    // Sliding window: using the app keeps the session alive; only a stretch
    // of SESSION_IDLE_DAYS with no refresh ends it.
    await authRepository.extendRefreshToken(String(saved.id), refreshExpiryDate());

    // A Super Admin's "login as" session stays marked as one after refreshing (the Activity Log leaves it out).
    const newAccessToken = signAccessToken({
      userId: user.id, role: user.role, salonId, sid: String(saved.id),
      ...(decoded.impersonatedBy === "super_admin" ? { impersonatedBy: "super_admin" } : {}),
    });
    logger.debug("[authService.refresh] New access token issued", { userId, salonId });
    return { accessToken: newAccessToken };
  },

  async logout(refreshToken: string) {
    logger.info("[authService.logout] Logout requested");
    // Read the session before deleting it so the logout is attributed to the right account + platform.
    const session = await authRepository.findRefreshToken(refreshToken).catch(() => null);
    await authRepository.deleteRefreshToken(refreshToken);
    if (session?.user_id) {
      void clientActivityTracker.recordLogout({ userId: String(session.user_id), platform: session.client_type === "mobile" ? "app" : "web" });
    }
    logger.debug("[authService.logout] Refresh token deleted");
    return { message: "Logged out" };
  },

  // ================= EMAIL OTP =================

  // Redis key for pre-registration OTP (user doesn't exist yet)
  _preRegOtpKey(email: string) {
    return `otp:email:${email}`;
  },

  async sendEmailOtp(emailRaw: string, language?: string | null) {
    const email = String(emailRaw || "").trim().toLowerCase();
    logger.info("[authService.sendEmailOtp] Start", { email });

    if (!email) throw new AppError(400, "Email is required", "VALIDATION_ERROR");

    const otp = generateOtp();
    const otpHash = await hashOtp(otp);

    const user = await authRepository.findUserByEmail(email);

    if (user) {
      // Existing user: store OTP in the DB (original flow)
      logger.info("[authService.sendEmailOtp] Existing user — saving OTP to DB", { userId: user.id });
      await authRepository.createOtpVerification({
        user_id: user.id,
        otp_code: otpHash,
        purpose: "email_verification",
        expires_at: otpExpiry(10),
      });
    } else {
      // Pre-registration: store OTP hash in Redis keyed by email (10 min TTL)
      logger.info("[authService.sendEmailOtp] Pre-registration — saving OTP to Redis", { email });
      await redis.set(this._preRegOtpKey(email), otpHash, "EX", 10 * 60);
    }

    logger.info("[authService.sendEmailOtp] Sending OTP email", { email });
    try {
      await emailService.sendOtpEmail(email, otp, { language, salonId: user ? await authRepository.findSalonIdByUserId(user.id) : null });
      logger.info("[authService.sendEmailOtp] Email sent successfully", { email });
    } catch (emailErr: any) {
      logger.error("[authService.sendEmailOtp] Failed to send email", {
        email,
        error: emailErr?.message,
        stack: emailErr?.stack,
      });
      throw new AppError(500, "Failed to send OTP email", "EMAIL_SEND_FAILED");
    }

    return { message: "OTP sent to email" };
  },

  async verifyEmailOtp(emailRaw: string, otpRaw: string) {
    const email = String(emailRaw || "").trim().toLowerCase();
    const otp = String(otpRaw || "").trim();
    logger.info("[authService.verifyEmailOtp] Start", { email });

    if (!email || !otp) throw new AppError(400, "Email and OTP required", "VALIDATION_ERROR");

    const user = await authRepository.findUserByEmail(email);

    if (!user) {
      // Pre-registration flow: verify against Redis
      logger.info("[authService.verifyEmailOtp] Pre-registration — checking OTP from Redis", { email });
      const storedHash = await redis.get(this._preRegOtpKey(email));
      if (!storedHash) {
        logger.warn("[authService.verifyEmailOtp] Redis OTP not found or expired", { email });
        throw new AppError(400, "OTP not found or expired", "OTP_NOT_FOUND");
      }

      const ok = await compareOtp(otp, storedHash);
      if (!ok) {
        logger.warn("[authService.verifyEmailOtp] OTP mismatch (pre-registration)", { email });
        throw new AppError(400, "Invalid OTP", "OTP_INVALID");
      }

      // Mark it used by deleting from Redis
      await redis.del(this._preRegOtpKey(email));
      // Store a verified marker so register endpoint can confirm email was verified
      await redis.set(`otp:email:verified:${email}`, "1", "EX", 30 * 60);

      logger.info("[authService.verifyEmailOtp] Pre-registration email verified", { email });
      return { message: "Email verified successfully", success: true };
    }

    // Existing user: check DB (original flow)
    const latest = await authRepository.findLatestOtp(user.id, "email_verification");
    if (!latest) {
      logger.warn("[authService.verifyEmailOtp] No OTP record found", { userId: user.id });
      throw new AppError(400, "OTP not found", "OTP_NOT_FOUND");
    }

    if (latest.is_used) {
      logger.warn("[authService.verifyEmailOtp] OTP already used", { userId: user.id, otpId: latest.id });
      throw new AppError(400, "OTP already used", "OTP_USED");
    }

    if (new Date(latest.expires_at).getTime() < Date.now()) {
      logger.warn("[authService.verifyEmailOtp] OTP expired", { userId: user.id, expiresAt: latest.expires_at });
      throw new AppError(400, "OTP expired", "OTP_EXPIRED");
    }

    const ok = await compareOtp(otp, latest.otp_code);
    if (!ok) {
      logger.warn("[authService.verifyEmailOtp] OTP mismatch", { userId: user.id });
      throw new AppError(400, "Invalid OTP", "OTP_INVALID");
    }

    await authRepository.markOtpUsed(latest.id);
    await authRepository.markUserVerified(user.id);
    // Keep the same short-lived, email-bound proof used by the
    // pre-registration flow so public flows (such as demo requests) can
    // enforce that this specific OTP verification just occurred.
    await redis.set(`otp:email:verified:${email}`, "1", "EX", 30 * 60);

    logger.info("[authService.verifyEmailOtp] Email verified successfully", { email, userId: user.id });
    return { message: "Email verified successfully", success: true };
  },

  // ================= DELETE MY ACCOUNT =================
  // A signed-in user confirms deletion with a code e-mailed to the address on their account. The code lives in Redis
  // (hashed, 10 min), so it needs no table; wrong guesses are capped so it can't be brute-forced.
  _deleteOtpKey(userId: string) { return `otp:account-delete:${userId}`; },

  async sendAccountDeletionOtp(userId: string) {
    const user = await authRepository.findUserById(userId);
    if (!user || user.deleted_at) throw new AppError(404, "Account not found", "USER_NOT_FOUND");

    // 30 s between sends so the button can't be used to flood an inbox.
    const fresh = await redis.set(`${this._deleteOtpKey(userId)}:cooldown`, "1", "EX", 30, "NX");
    if (!fresh) throw new AppError(429, "Please wait a few seconds before asking for another code.", "OTP_COOLDOWN");

    const otp = generateOtp();
    await redis.set(this._deleteOtpKey(userId), await hashOtp(otp), "EX", 10 * 60);
    await redis.del(`${this._deleteOtpKey(userId)}:tries`);
    try {
      await emailService.sendAccountDeletionOtpEmail(user.email, otp, 10);
    } catch (emailErr: any) {
      logger.error("[authService.sendAccountDeletionOtp] Failed to send email", { userId, error: emailErr?.message });
      await redis.del(this._deleteOtpKey(userId), `${this._deleteOtpKey(userId)}:cooldown`);
      throw new AppError(500, "Failed to send the code. Please try again.", "EMAIL_SEND_FAILED");
    }
    return { email: user.email };
  },

  /** Checks the e-mailed code and, only if it is right, soft-deletes the account and ends every session. */
  async deleteAccountWithOtp(userId: string, otpRaw: string) {
    const otp = String(otpRaw || "").trim();
    if (!otp) throw new AppError(400, "Enter the code we e-mailed you.", "VALIDATION_ERROR");

    const key = this._deleteOtpKey(userId);
    const tries = await redis.incr(`${key}:tries`);
    if (tries === 1) await redis.expire(`${key}:tries`, 10 * 60);
    if (tries > 5) {
      await redis.del(key);
      throw new AppError(429, "Too many wrong codes. Ask for a new code.", "OTP_LOCKED");
    }

    const stored = await redis.get(key);
    if (!stored) throw new AppError(400, "Code expired. Ask for a new code.", "OTP_EXPIRED");
    if (!(await compareOtp(otp, stored))) throw new AppError(400, "That code is not correct.", "OTP_INVALID");

    await redis.del(key, `${key}:tries`, `${key}:cooldown`);
    await authRepository.deleteAllRefreshTokensForUser(userId);
    await pool.query(`UPDATE users SET deleted_at = NOW(), updated_at = NOW() WHERE id = $1`, [userId]);
    logger.info("[authService.deleteAccountWithOtp] Account deletion confirmed", { userId });
  },

  // ================= FORGOT PASSWORD =================
  async forgotPasswordSendOtp(emailRaw: string, language?: string | null) {
    const email = String(emailRaw || "").trim().toLowerCase();
    logger.info("[authService.forgotPasswordSendOtp] Start", { email });

    if (!email) throw new AppError(400, "Email is required", "VALIDATION_ERROR");

    const user = await authRepository.findUserByEmail(email);
    if (!user) {
      logger.warn("[authService.forgotPasswordSendOtp] User not found", { email });
      throw new AppError(404, "Email does not exist", "USER_NOT_FOUND");
    }

    const otp = generateOtp();
    const otpHash = await hashOtp(otp);

    await authRepository.createOtpVerification({
      user_id: user.id,
      otp_code: otpHash,
      purpose: "password_reset",
      expires_at: otpExpiry(10),
    });

    logger.info("[authService.forgotPasswordSendOtp] Sending password reset OTP", { email });
    try {
      await emailService.sendPasswordResetOtpEmail(email, otp, { language, salonId: await authRepository.findSalonIdByUserId(user.id) });
      logger.info("[authService.forgotPasswordSendOtp] Email sent successfully", { email });
    } catch (emailErr: any) {
      logger.error("[authService.forgotPasswordSendOtp] Failed to send email", {
        email,
        error: emailErr?.message,
      });
      throw new AppError(500, "Failed to send reset email", "EMAIL_SEND_FAILED");
    }

    return { message: "If an account exists, an OTP has been sent." };
  },

  async forgotPasswordVerifyOtp(emailRaw: string, otpRaw: string) {
    const email = String(emailRaw || "").trim().toLowerCase();
    const otp = String(otpRaw || "").trim();
    logger.info("[authService.forgotPasswordVerifyOtp] Start", { email });

    if (!email || !otp) throw new AppError(400, "Email and OTP required", "VALIDATION_ERROR");

    const user = await authRepository.findUserByEmail(email);
    if (!user) {
      throw new AppError(400, "Invalid OTP", "OTP_INVALID");
    }

    const latest = await authRepository.findLatestOtp(user.id, "password_reset");
    if (!latest) {
      throw new AppError(400, "OTP not found", "OTP_NOT_FOUND");
    }

    if (latest.is_used) {
      throw new AppError(400, "OTP already used", "OTP_USED");
    }

    if (new Date(latest.expires_at).getTime() < Date.now()) {
      throw new AppError(400, "OTP expired", "OTP_EXPIRED");
    }

    const ok = await compareOtp(otp, latest.otp_code);
    if (!ok) {
      throw new AppError(400, "Invalid OTP", "OTP_INVALID");
    }

    return { message: "OTP is valid", success: true };
  },

  async resetPassword(emailRaw: string, otpRaw: string, newPasswordRaw: string, language?: string | null) {
    const email = String(emailRaw || "").trim().toLowerCase();
    const otp = String(otpRaw || "").trim();
    const newPassword = String(newPasswordRaw || "");
    
    logger.info("[authService.resetPassword] Start", { email });

    if (!email || !otp || !newPassword) {
      throw new AppError(400, "Email, OTP, and new password are required", "VALIDATION_ERROR");
    }

    if (newPassword.length < 8) {
      throw new AppError(400, "Password must be at least 8 characters", "VALIDATION_ERROR");
    }

    const user = await authRepository.findUserByEmail(email);
    if (!user) {
      throw new AppError(400, "Invalid OTP", "OTP_INVALID");
    }

    const latest = await authRepository.findLatestOtp(user.id, "password_reset");
    if (!latest || latest.is_used || new Date(latest.expires_at).getTime() < Date.now()) {
      throw new AppError(400, "OTP invalid or expired", "OTP_INVALID");
    }

    const ok = await compareOtp(otp, latest.otp_code);
    if (!ok) {
      throw new AppError(400, "Invalid OTP", "OTP_INVALID");
    }

    const passwordHash = await bcrypt.hash(newPassword, 10);
    
    await authRepository.updatePassword(user.id, passwordHash);
    await authRepository.markOtpUsed(latest.id);

    // Log out of all sessions for security
    await authRepository.deleteAllRefreshTokensForUser(user.id);

    // Send confirmation email (non-blocking — failure must not break the reset)
    const fullName = [user.first_name, user.last_name].filter(Boolean).join(" ") || email;
    const resetSalonId = await authRepository.findSalonIdByUserId(user.id).catch(() => null);
    emailService.sendPasswordResetConfirmationEmail({
      to: email,
      fullName,
      resetAt: new Date(),
      language,
      salonId: resetSalonId,
    }).catch((err: any) => {
      logger.error("[authService.resetPassword] Failed to send confirmation email", {
        email,
        error: err?.message,
      });
    });

    logger.info("[authService.resetPassword] Password reset successfully", { email, userId: user.id });
    return { message: "Password reset successful" };
  },

  // ================= EXOTEL PHONE OTP =================
  async sendPhoneOtpExotel(emailRaw: string, phoneRaw: string) {
    const email = String(emailRaw || "").trim().toLowerCase();
    const phone = String(phoneRaw || "").trim();
    logger.info("[authService.sendPhoneOtpExotel] Start", { email, phone });

    if (!email || !phone) throw new AppError(400, "Email and phone required", "VALIDATION_ERROR");
    if (!phone.startsWith("+")) throw new AppError(400, "Phone must be E.164 format (+91...)", "VALIDATION_ERROR");

    const user = await authRepository.findUserByEmail(email);
    if (!user) {
      logger.warn("[authService.sendPhoneOtpExotel] User not found", { email });
      throw new AppError(404, "User not found", "USER_NOT_FOUND");
    }

    if (!isRegisteredPhone(user, phone)) {
      logger.warn("[authService.sendPhoneOtpExotel] Phone is not the one registered to this user", { userId: user.id });
      throw new AppError(400, "Use the phone number registered to this account", "PHONE_MISMATCH");
    }

    logger.info("[authService.sendPhoneOtpExotel] Calling Exotel API", { phone, userId: user.id });
    let exotelResp: any;
    try {
      exotelResp = await exotelSendSmsOtp(phone);
      logger.info("[authService.sendPhoneOtpExotel] Exotel API response", { resp: JSON.stringify(exotelResp) });
    } catch (exoErr: any) {
      logger.error("[authService.sendPhoneOtpExotel] Exotel API call failed", {
        phone,
        userId: user.id,
        error: exoErr?.message,
        statusCode: exoErr?.statusCode,
        code: exoErr?.code,
      });
      throw new AppError(
        exoErr?.statusCode || 502,
        exoErr?.message || "Exotel API error",
        "EXOTEL_ERROR"
      );
    }

    const verificationId =
      exotelResp?.response?.data?.verification_id ||
      exotelResp?.data?.verification_id ||
      exotelResp?.verification_id;

    if (!verificationId) {
      logger.error("[authService.sendPhoneOtpExotel] verification_id missing in Exotel response", {
        resp: JSON.stringify(exotelResp),
      });
      throw new AppError(500, "Exotel verification_id missing", "EXOTEL_ERROR");
    }

    logger.info("[authService.sendPhoneOtpExotel] Saving verificationId to DB", { verificationId, userId: user.id });
    const saved = await authRepository.createOtpVerification({
      user_id: user.id,
      otp_code: String(verificationId),
      purpose: "phone_verification_exotel",
      expires_at: otpExpiry(10),
    });
    // Remember which number this code went to, so verifying can confirm it is still the user's number.
    await redis.set(`otp:phone:sent-to:${saved.id}`, phone.replace(/\D/g, ""), "EX", 10 * 60);

    logger.info("[authService.sendPhoneOtpExotel] Done", { email, verificationId });
    return { message: "OTP sent to phone", verificationId };
  },

  async verifyPhoneOtpExotel(emailRaw: string, otpRaw: string) {
    const email = String(emailRaw || "").trim().toLowerCase();
    const otp = String(otpRaw || "").trim();
    logger.info("[authService.verifyPhoneOtpExotel] Start", { email });

    if (!email || !otp) throw new AppError(400, "Email and OTP required", "VALIDATION_ERROR");

    const user = await authRepository.findUserByEmail(email);
    if (!user) {
      logger.warn("[authService.verifyPhoneOtpExotel] User not found", { email });
      throw new AppError(404, "User not found", "USER_NOT_FOUND");
    }

    const latest = await authRepository.findLatestOtp(user.id, "phone_verification_exotel");
    if (!latest) {
      logger.warn("[authService.verifyPhoneOtpExotel] No OTP record found", { userId: user.id });
      throw new AppError(400, "OTP request not found", "OTP_NOT_FOUND");
    }

    if (latest.is_used) {
      logger.warn("[authService.verifyPhoneOtpExotel] OTP already used", { userId: user.id });
      throw new AppError(400, "OTP already used", "OTP_USED");
    }

    if (new Date(latest.expires_at).getTime() < Date.now()) {
      logger.warn("[authService.verifyPhoneOtpExotel] OTP expired", { userId: user.id, expiresAt: latest.expires_at });
      throw new AppError(400, "OTP expired", "OTP_EXPIRED");
    }

    const sentTo = await redis.get(`otp:phone:sent-to:${latest.id}`);
    if (!sentTo || !isRegisteredPhone(user, `+${sentTo}`)) {
      logger.warn("[authService.verifyPhoneOtpExotel] Code was not sent to the registered phone", { userId: user.id });
      throw new AppError(400, "OTP request not found", "OTP_NOT_FOUND");
    }

    const verificationId = String(latest.otp_code);
    logger.info("[authService.verifyPhoneOtpExotel] Calling Exotel verify API", { verificationId });

    let verifyResp: any;
    try {
      verifyResp = await exotelVerifySmsOtp(verificationId, otp);
      logger.info("[authService.verifyPhoneOtpExotel] Exotel verify response", { resp: JSON.stringify(verifyResp) });
    } catch (exoErr: any) {
      logger.error("[authService.verifyPhoneOtpExotel] Exotel verify API failed", {
        verificationId,
        userId: user.id,
        error: exoErr?.message,
        statusCode: exoErr?.statusCode,
      });
      throw new AppError(
        exoErr?.statusCode || 502,
        exoErr?.message || "Exotel verify failed",
        "EXOTEL_ERROR"
      );
    }

    const verified =
      verifyResp?.response?.status === "success" ||
      verifyResp?.response?.data?.status === "success" ||
      verifyResp?.status === "success";

    if (!verified) {
      logger.warn("[authService.verifyPhoneOtpExotel] OTP invalid or not verified", {
        userId: user.id,
        verifyResp: JSON.stringify(verifyResp),
      });
      throw new AppError(400, "Invalid OTP", "OTP_INVALID");
    }

    await authRepository.markOtpUsed(latest.id);
    await authRepository.markUserVerified(user.id);

    logger.info("[authService.verifyPhoneOtpExotel] Phone verified successfully", { email, userId: user.id });
    return { message: "Phone verified successfully" };
  },

  // ================= GOOGLE OAUTH =================

  async googleCreateState(payload: Omit<GoogleStatePayload, "createdAt">) {
    const state = randomString(24);
    const full: GoogleStatePayload = { ...payload, createdAt: Date.now() };
    const key = `${STATE_PREFIX}${state}`;
    await redis.set(key, JSON.stringify(full), "EX", STATE_TTL_SECONDS);
    return state;
  },

  async googleConsumeState(state: string) {
    const key = `${STATE_PREFIX}${state}`;
    const raw = await redis.get(key);
    if (!raw) return null;
    await redis.del(key);
    return JSON.parse(raw) as GoogleStatePayload;
  },

  // Credentials come from Super Admin settings (database) first, then the GOOGLE_* environment variables.
  async googleAuthUrl(params: { state: string; codeChallenge: string }) {
    const g = await getGoogleOAuthConfig();
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.searchParams.set("client_id", g.clientId);
    url.searchParams.set("redirect_uri", g.redirectUri);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", "openid email profile");
    url.searchParams.set("state", params.state);

    url.searchParams.set("code_challenge", params.codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");

    url.searchParams.set("access_type", "offline");
    url.searchParams.set("prompt", "consent");
    return url.toString();
  },

  async googleExchangeCode(code: string, codeVerifier: string) {
    const g = await getGoogleOAuthConfig();
    const res = await axios.post(
      "https://oauth2.googleapis.com/token",
      new URLSearchParams({
        code,
        client_id: g.clientId,
        client_secret: g.clientSecret,
        redirect_uri: g.redirectUri,
        grant_type: "authorization_code",
        code_verifier: codeVerifier,
      }).toString(),
      { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
    );

    return res.data as { access_token: string; id_token: string };
  },

  async googleGetProfile(accessToken: string): Promise<GoogleOAuthProfile> {
    const userRes = await axios.get("https://www.googleapis.com/oauth2/v3/userinfo", {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    const u = userRes.data;
    return {
      provider: "google",
      providerUserId: String(u.sub),
      email: u.email ?? null,
      fullName: u.name ?? null,
      avatarUrl: u.picture ?? null,
      emailVerified: !!u.email_verified,
    };
  },

  async signInWithGoogle(profile: GoogleOAuthProfile) {
    const existing = await authRepository.findGoogleIdentity(profile.providerUserId);
    let user: any;

    if (existing?.id) {
      user = await authRepository.updateUserBasics(existing.id, profile);
    } else if (profile.email) {
      const byEmail = await authRepository.findUserByEmail(profile.email);
      if (byEmail) {
        user = await authRepository.updateUserBasics(byEmail.id, profile);
        await authRepository.attachGoogleIdentity(user.id, profile);
      } else {
        user = await authRepository.createUserFromGoogle(profile);
        await authRepository.attachGoogleIdentity(user.id, profile);
      }
    } else {
      user = await authRepository.createUserFromGoogle(profile);
      await authRepository.attachGoogleIdentity(user.id, profile);
    }

    const salonId = await authRepository.findSalonIdByUserId(user.id);
    if (salonId && user.role === "salon_owner" && user.is_active !== false) await startTrialAtSignIn(salonId, user.id);
    const { accessToken, refreshToken } = await issueSessionTokens({
      userId: user.id, role: user.role, salonId, kickOthers: true,
    });

    return { user, accessToken, refreshToken, salonId, isOnboardingComplete: user.is_onboarding_complete ?? false };
  },

  googleMakePkce() {
    const codeVerifier = randomString(32);
    const codeChallenge = sha256Base64Url(codeVerifier);
    return { codeVerifier, codeChallenge };
  },
};

