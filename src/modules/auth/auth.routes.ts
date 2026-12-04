// src/modules/auth/auth.routes.ts

import { Router } from "express";
import { authController } from "./auth.controller";
import { loginRateLimitCheck } from "../../middleware/rate-limit.middleware";
import { otpSendLimit, otpVerifyLimit } from "./auth.otp-limit";
import { authMiddleware } from "../../middleware/auth.middleware";

const router = Router();

/**
 * Auth routes
 * Base: /api/v1/auth
 */
router.post("/register", authController.register);
router.post("/login", loginRateLimitCheck, authController.login);
router.post("/refresh", authController.refresh);
router.post("/logout", authController.logout);
router.post("/logout-all", authMiddleware, authController.logoutAll);
router.post("/account/delete-otp", authMiddleware, authController.sendAccountDeletionOtp);
router.delete("/account", authMiddleware, authController.deleteAccount);

// Email OTP
router.post("/send-email-otp", otpSendLimit("email"), authController.sendEmailOtp);
router.post("/verify-email-otp", otpVerifyLimit("email"), authController.verifyEmailOtp);

// Forgot Password
router.post("/forgot-password/send-otp", otpSendLimit("email"), authController.sendPasswordResetOtp);
// Both check the same code, so they share one attempt limit.
router.post("/forgot-password/verify-otp", otpVerifyLimit("password_reset"), authController.verifyPasswordResetOtp);
router.post("/forgot-password/reset", otpVerifyLimit("password_reset"), authController.resetPassword);

// Exotel Phone OTP
router.post("/send-phone-otp-exotel", otpSendLimit("phone"), authController.sendPhoneOtpExotel);
router.post("/verify-phone-otp-exotel", otpVerifyLimit("phone"), authController.verifyPhoneOtpExotel);

// Google OAuth
router.get("/google/start", authController.googleStart);
router.get("/google/callback", authController.googleCallback);
router.post("/google/exchange", authController.googleExchange);
// Mobile app: ID token from the native Google account picker (no browser).
router.post("/google/native", authController.googleNativeLogin);

export default router;
