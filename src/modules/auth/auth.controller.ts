import { Request, Response, NextFunction } from "express";
import { authService } from "./auth.service";
import { authRepository } from "./auth.repository";
import { AppError } from "../../middleware/error.middleware";
import { sendSuccess } from "../utils/response.util";
``
type AuthRequest = Request & { user?: { userId: string; role?: string; salonId?: string } };
import {
  recordLoginFail,
  resetLoginFails,
} from "../../middleware/rate-limit.middleware";
import logger from "../../config/logger";
import { googleStartQuerySchema } from "./auth.validator";
import { clearBrowserBinding, createLoginCode, isSameBrowser, redeemLoginCode, startBrowserBinding } from "./auth.oauth";

/** The language the caller's screen is showing (optional `language` in the body). Only used to write the e-mail in it; unknown values mean English. */
const readLanguage = (req: Request): string | undefined =>
  typeof req.body?.language === "string" ? req.body.language : undefined;

// An explicit clientType (body or X-Client-Type header) wins. Without one,
// browsers are web and native/React-Native HTTP clients are mobile.
function resolveClientType(req: Request): "mobile" | "web" {
  const explicit = String(req.body?.clientType ?? req.headers["x-client-type"] ?? "").toLowerCase();
  if (explicit === "mobile" || explicit === "web") return explicit;
  const ua = String(req.headers["user-agent"] || "");
  return /okhttp|cfnetwork|darwin|expo|react-?native/i.test(ua) ? "mobile" : "web";
}

// The code goes in the URL fragment, which browsers never send to a server, so it stays out of access logs.
function redirectToFrontend(res: Response, code: string) {
  const frontendUrl = process.env.APP_BASE_URL || process.env.FRONTEND_URL || "http://localhost:5173";
  const base = new URL(frontendUrl);
  base.pathname = "/oauth/success";
  base.hash = new URLSearchParams({ code }).toString();
  res.redirect(base.toString());
}

export const authController = {

  // ================= REGISTER =================
  async register(req: Request, res: Response, next: NextFunction) {
    try {
      const body = req.body;

      logger.info("Register request received", {
        email: body?.email,
        ip: req.ip,
      });

      // ✅ Validate required fields (NEW STRUCTURE)
      if (!body?.email || !body?.password || !body?.fullName) {
        // Field names only: the body holds the password.
        logger.warn("Register validation failed", {
          requestId: (req as any).requestId,
          missingFields: ["email", "password", "fullName"].filter((field) => !body?.[field]),
        });
        throw new AppError(400, "Missing required fields", "VALIDATION_ERROR");
      }

      // ✅ Terms required
      if (body?.terms !== true) {
        throw new AppError(
          400,
          "Terms must be accepted",
          "TERMS_NOT_ACCEPTED"
        );
      }

      const user = await authService.register(body);

      logger.info("User registered successfully", { email: body.email });

      return sendSuccess(res, 201, user, "User registered successfully");
    } catch (error) {
      logger.error("Register error", { error });
      return next(error);
    }
  },

  // ================= LOGIN =================
  async login(req: Request, res: Response, next: NextFunction) {
    // `identifier` is an email OR a connected-branch username (no "@"); `email` is still accepted for older clients.
    // Kept in a variable called `email` because every limiter/log below keys on it.
    const email = String(req.body?.identifier || req.body?.email || "")
      .toLowerCase()
      .trim();
    const password = String(req.body?.password || "");
    const ip = String((req as any).ip || "");

    try {
      logger.info("Login attempt", { email, ip });

      if (!email || !password) {
        logger.warn("Login validation failed", { email });
        throw new AppError(
          400,
          "Email or username and password required",
          "VALIDATION_ERROR"
        );
      }

      const ua = String(req.headers["user-agent"] || "");
      const clientType = resolveClientType(req);

      const data = await authService.login({ email, password, clientType, ip, userAgent: ua });

      resetLoginFails(email, ip).catch(() => {/* Redis down — non-fatal */});

      logger.info("Login successful", { email, ip });

      return sendSuccess(res, 200, data, "Login successful");
    } catch (error: any) {

      // ✅ Rate limit handling
      if (
        error instanceof AppError &&
        error.code === "INVALID_CREDENTIALS"
      ) {
        logger.warn("Invalid login credentials", { email, ip });

        try {
          const r = await recordLoginFail(email, ip);
          const left = Math.max(0, 3 - r.consumedPoints);

          return next(
            new AppError(
              401,
              `Invalid credentials. Attempts left: ${left}`,
              "INVALID_CREDENTIALS"
            )
          );
        } catch (e: any) {
          if (e?.msBeforeNext) {
            logger.warn("Login rate limit exceeded", { email, ip });
            return next(
              new AppError(
                429,
                `Too many failed attempts. Try again in ${Math.ceil(
                  e.msBeforeNext / 1000
                )} seconds.`,
                "RATE_LIMIT"
              )
            );
          }
          // Redis down — return plain 401
          return next(
            new AppError(401, "Invalid credentials", "INVALID_CREDENTIALS")
          );
        }
      }

      logger.error("Login error", { error, email, ip });
      return next(error);
    }
  },

  // ================= NATIVE GOOGLE LOGIN (mobile account picker) =================
  async googleNativeLogin(req: Request, res: Response, next: NextFunction) {
    const ip = String((req as any).ip || "");
    try {
      const idToken = String(req.body?.idToken || "").trim();
      if (!idToken) {
        throw new AppError(400, "idToken required", "VALIDATION_ERROR");
      }

      const data = await authService.loginWithGoogleIdToken({
        idToken,
        clientType: resolveClientType(req),
        ip,
        userAgent: String(req.headers["user-agent"] || ""),
      });

      logger.info("Google native login successful", { email: data.user.email, ip });
      return sendSuccess(res, 200, data, "Login successful");
    } catch (error) {
      return next(error);
    }
  },

  // ================= REFRESH TOKEN =================
  async refresh(req: Request, res: Response, next: NextFunction) {
    try {
      const refreshToken = String(req.body?.refreshToken || "");

      logger.debug("Token refresh request");

      if (!refreshToken) {
        throw new AppError(
          400,
          "refreshToken required",
          "VALIDATION_ERROR"
        );
      }

      const data = await authService.refresh(refreshToken);

      logger.debug("Token refreshed successfully");

      return sendSuccess(
        res,
        200,
        data,
        "Token refreshed successfully"
      );
    } catch (error) {
      // Logged once, with requestId, by the error handler.
      return next(error);
    }
  },

  // ================= LOGOUT =================
  async logout(req: Request, res: Response, next: NextFunction) {
    try {
      const refreshToken = String(req.body?.refreshToken || "");

      logger.info("Logout request received", { ip: req.ip });

      if (!refreshToken) {
        throw new AppError(
          400,
          "refreshToken required",
          "VALIDATION_ERROR"
        );
      }

      const data = await authService.logout(refreshToken);

      logger.info("User logged out successfully");

      return sendSuccess(res, 200, data, "Logged out successfully");
    } catch (error) {
      logger.error("Logout error", { error });
      return next(error);
    }
  },

  // ================= EMAIL OTP =================
  async sendEmailOtp(req: Request, res: Response, next: NextFunction) {
    try {
      const email = String(req.body?.email || "").trim().toLowerCase();
      const data = await authService.sendEmailOtp(email, readLanguage(req));
      return sendSuccess(res, 200, data, "OTP sent");
    } catch (e) {
      return next(e);
    }
  },

  async verifyEmailOtp(req: Request, res: Response, next: NextFunction) {
    try {
      const email = String(req.body?.email || "").trim().toLowerCase();
      const otp = String(req.body?.otp || "").trim();
      const data = await authService.verifyEmailOtp(email, otp);
      return sendSuccess(res, 200, data, "Email verified");
    } catch (e) {
      return next(e);
    }
  },

  // ================= FORGOT PASSWORD =================
  async sendPasswordResetOtp(req: Request, res: Response, next: NextFunction) {
    try {
      const email = String(req.body?.email || "").trim().toLowerCase();
      const data = await authService.forgotPasswordSendOtp(email, readLanguage(req));
      return sendSuccess(res, 200, data, "Password reset request processed");
    } catch (e) {
      return next(e);
    }
  },

  async verifyPasswordResetOtp(req: Request, res: Response, next: NextFunction) {
    try {
      const email = String(req.body?.email || "").trim().toLowerCase();
      const otp = String(req.body?.otp || "").trim();
      const data = await authService.forgotPasswordVerifyOtp(email, otp);
      return sendSuccess(res, 200, data, "OTP verified");
    } catch (e) {
      return next(e);
    }
  },

  async resetPassword(req: Request, res: Response, next: NextFunction) {
    try {
      const email = String(req.body?.email || "").trim().toLowerCase();
      const otp = String(req.body?.otp || "").trim();
      const newPassword = String(req.body?.newPassword || "");
      const data = await authService.resetPassword(email, otp, newPassword, readLanguage(req));
      return sendSuccess(res, 200, data, "Password reset successfully");
    } catch (e) {
      return next(e);
    }
  },

  // ================= EXOTEL PHONE OTP =================
  async sendPhoneOtpExotel(req: Request, res: Response, next: NextFunction) {
    try {
      const email = String(req.body?.email || "").trim().toLowerCase();
      const phone = String(req.body?.phone || "").trim();
      const data = await authService.sendPhoneOtpExotel(email, phone);
      return sendSuccess(res, 200, data, "Phone OTP sent");
    } catch (e) {
      return next(e);
    }
  },

  async verifyPhoneOtpExotel(req: Request, res: Response, next: NextFunction) {
    try {
      const email = String(req.body?.email || "").trim().toLowerCase();
      const otp = String(req.body?.otp || "").trim();
      const data = await authService.verifyPhoneOtpExotel(email, otp);
      return sendSuccess(res, 200, data, "Phone verified");
    } catch (e) {
      return next(e);
    }
  },

  // ================= GOOGLE OAUTH =================

  async googleStart(req: Request, res: Response, next: NextFunction) {
    try {
      const q = googleStartQuerySchema.parse(req.query);
      const returnTo = q.returnTo;

      const { codeVerifier, codeChallenge } = authService.googleMakePkce();

      const bindingHash = startBrowserBinding(req, res);
      const state = await authService.googleCreateState({ codeVerifier, returnTo, bindingHash });

      const url = await authService.googleAuthUrl({ state, codeChallenge });
      return res.redirect(url);
    } catch (e) {
      logger.error("googleStart error", { error: e });
      next(e);
    }
  },

  async googleCallback(req: Request, res: Response, _next: NextFunction) {
    try {
      const code = String(req.query.code || "");
      const state = String(req.query.state || "");

      if (!code || !state) {
        return res.status(400).json({ message: "Missing code/state. Do not open callback directly." });
      }

      // We explicitly skip zod here so we can see real errors 
      // instead of validation errors on direct access

      const st = await authService.googleConsumeState(state);
      if (!st?.codeVerifier) {
        return res.status(400).json({ message: "Invalid/expired state. Try logging in again." });
      }

      // The callback must arrive in the browser that started the sign-in.
      if (!isSameBrowser(req, st.bindingHash)) {
        logger.warn("Google callback refused: not the browser that started the sign-in");
        return res.status(400).json({ message: "This sign-in was started elsewhere or has expired. Try logging in again." });
      }

      const tokens = await authService.googleExchangeCode(code, st.codeVerifier);
      const profile = await authService.googleGetProfile(tokens.access_token);

      const { accessToken, refreshToken, isOnboardingComplete } = await authService.signInWithGoogle(profile);

      const loginCode = await createLoginCode({ accessToken, refreshToken, isOnboardingComplete, returnTo: st.returnTo }, st.bindingHash!);
      return redirectToFrontend(res, loginCode);
    } catch (err: any) {
      logger.error("GOOGLE CALLBACK ERROR:", err?.response?.data || err?.message || err);
      // Only our own messages (e.g. "account deactivated") are shown; other details stay in the log.
      if (err instanceof AppError) return res.status(err.statusCode).json({ message: err.message });
      return res.status(500).json({ message: "Google callback failed" });
    }
  },

  // POST /api/v1/auth/google/exchange { code } — swaps the one-time code from the redirect for the session tokens.
  async googleExchange(req: Request, res: Response, next: NextFunction) {
    try {
      const session = await redeemLoginCode(req, String(req.body?.code || ""));
      if (!session) throw new AppError(400, "This sign-in link is invalid or has expired. Please sign in again.", "OAUTH_CODE_INVALID");
      clearBrowserBinding(req, res);
      res.setHeader("Cache-Control", "no-store");
      return sendSuccess(res, 200, session, "Signed in");
    } catch (e) {
      return next(e);
    }
  },

  // POST /api/v1/auth/logout-all — revoke all refresh tokens for the user
  async logoutAll(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const userId = req.user?.userId;
      if (!userId) throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
      await authRepository.deleteAllRefreshTokensForUser(userId);
      sendSuccess(res, 200, null, "Signed out of all devices");
    } catch (err) {
      next(err);
    }
  },

  // POST /api/v1/auth/account/delete-otp — e-mail the signed-in user a code that confirms deleting their account
  async sendAccountDeletionOtp(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const userId = req.user?.userId;
      if (!userId) throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
      const data = await authService.sendAccountDeletionOtp(userId);
      sendSuccess(res, 200, data, "Code sent");
    } catch (err) {
      next(err);
    }
  },

  // DELETE /api/v1/auth/account { otp } — soft-delete the account, only with the e-mailed code
  async deleteAccount(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const userId = req.user?.userId;
      if (!userId) throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
      await authService.deleteAccountWithOtp(userId, req.body?.otp);
      sendSuccess(res, 200, null, "Your account has been deleted.");
    } catch (err) {
      next(err);
    }
  },
};
