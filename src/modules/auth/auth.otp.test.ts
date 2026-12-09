// Public OTP endpoints: send and verify limits, and phone OTP only to the user's own number.

jest.mock("rate-limiter-flexible", () => {
  const actual = jest.requireActual("rate-limiter-flexible");
  // Same limiting logic, kept in memory instead of Redis.
  return { ...actual, RateLimiterRedis: class extends actual.RateLimiterMemory {} };
});
jest.mock("../../config/redis", () => {
  const store = new Map<string, string>();
  return {
    __esModule: true,
    default: {
      get: jest.fn(async (k: string) => store.get(k) ?? null),
      set: jest.fn(async (k: string, v: string) => { store.set(k, v); return "OK"; }),
      del: jest.fn(async (k: string) => { store.delete(k); return 1; }),
    },
  };
});
jest.mock("../../config/database", () => ({ __esModule: true, default: { query: jest.fn(async () => ({ rows: [] })) } }));
jest.mock("../utils/exotel.service", () => ({
  exotelSendSmsOtp: jest.fn(async () => ({ response: { data: { verification_id: "ver-1" } } })),
  exotelVerifySmsOtp: jest.fn(async () => ({ response: { status: "success" } })),
}));

import express from "express";
import request from "supertest";
import { errorHandler } from "../../middleware/error.middleware";
import { exotelSendSmsOtp, exotelVerifySmsOtp } from "../utils/exotel.service";
import { authRepository } from "./auth.repository";
import { authService } from "./auth.service";
import { isRegisteredPhone } from "./auth.phone";
import authRoutes from "./auth.routes";

const app = express();
app.set("trust proxy", 1);
app.use(express.json());
app.use("/auth", authRoutes);
app.use(errorHandler);

const post = (path: string, body: object, ip: string) => request(app).post(`/auth${path}`).set("X-Forwarded-For", ip).send(body);

const user = { id: "u1", email: "owner@example.com", phone: "9876543210", country_code: "+91" };

beforeEach(() => {
  jest.restoreAllMocks();
  (exotelSendSmsOtp as jest.Mock).mockClear();
  (exotelVerifySmsOtp as jest.Mock).mockClear();
});

describe("OTP send limits", () => {
  beforeEach(() => {
    jest.spyOn(authService, "sendEmailOtp").mockResolvedValue({ message: "ok" } as any);
    jest.spyOn(authService, "forgotPasswordSendOtp").mockResolvedValue({ message: "ok" } as any);
  });

  it("rejects a repeat send to the same email with 429, even from another IP", async () => {
    expect((await post("/send-email-otp", { email: "a@x.com" }, "10.0.0.1")).status).toBe(200);
    const again = await post("/send-email-otp", { email: " A@X.com " }, "10.0.0.2");
    expect(again.status).toBe(429);
    expect(Number(again.headers["retry-after"])).toBeGreaterThan(0);
    expect(authService.sendEmailOtp).toHaveBeenCalledTimes(1);
  });

  it("shares the email cooldown between the two e-mail send endpoints", async () => {
    await post("/send-email-otp", { email: "b@x.com" }, "10.0.1.1");
    expect((await post("/forgot-password/send-otp", { email: "b@x.com" }, "10.0.1.2")).status).toBe(429);
  });

  it("limits one IP that rotates email addresses", async () => {
    for (let i = 0; i < 5; i++) expect((await post("/send-email-otp", { email: `r${i}@x.com` }, "10.0.2.1")).status).toBe(200);
    expect((await post("/send-email-otp", { email: "r5@x.com" }, "10.0.2.1")).status).toBe(429);
  });

  it("rejects a repeat SMS to the same number for another account", async () => {
    jest.spyOn(authService, "sendPhoneOtpExotel").mockResolvedValue({ message: "ok" } as any);
    await post("/send-phone-otp-exotel", { email: "p1@x.com", phone: "+919000000001" }, "10.0.3.1");
    expect((await post("/send-phone-otp-exotel", { email: "p2@x.com", phone: "+91 90000-00001" }, "10.0.3.2")).status).toBe(429);
  });
});

describe("OTP verification limits", () => {
  it("returns 429 after five wrong password-reset codes, across verify and reset", async () => {
    jest.spyOn(authRepository, "findUserByEmail").mockResolvedValue(null as any);
    const body = { email: "v@x.com", otp: "000000", newPassword: "password123" };
    for (let i = 0; i < 5; i++) {
      const path = i % 2 ? "/forgot-password/reset" : "/forgot-password/verify-otp";
      expect((await post(path, body, `10.1.0.${i}`)).status).toBe(400);
    }
    expect((await post("/forgot-password/reset", body, "10.1.0.9")).status).toBe(429);
  });
});

describe("phone OTP ownership", () => {
  beforeEach(() => {
    jest.spyOn(authRepository, "createOtpVerification").mockResolvedValue({ id: "otp-1" } as any);
    jest.spyOn(authRepository, "findLatestOtp").mockResolvedValue({
      id: "otp-1", otp_code: "ver-1", is_used: false, expires_at: new Date(Date.now() + 60000),
    } as any);
    jest.spyOn(authRepository, "markOtpUsed").mockResolvedValue(undefined as any);
    jest.spyOn(authRepository, "markUserVerified").mockResolvedValue(undefined as any);
  });

  it("does not send to a number that isn't the user's", async () => {
    jest.spyOn(authRepository, "findUserByEmail").mockResolvedValue(user as any);
    const res = await post("/send-phone-otp-exotel", { email: user.email, phone: "+919999999999" }, "10.2.0.1");
    expect(res.status).toBe(400);
    expect(exotelSendSmsOtp).not.toHaveBeenCalled();
  });

  it("verifies the registered number", async () => {
    jest.spyOn(authRepository, "findUserByEmail").mockResolvedValue(user as any);
    await authService.sendPhoneOtpExotel(user.email, "+919876543210");
    await authService.verifyPhoneOtpExotel(user.email, "123456");
    expect(authRepository.markUserVerified).toHaveBeenCalledWith(user.id);
  });

  it("does not verify a code sent to a number the user no longer has", async () => {
    const find = jest.spyOn(authRepository, "findUserByEmail").mockResolvedValue(user as any);
    await authService.sendPhoneOtpExotel(user.email, "+919876543210");
    find.mockResolvedValue({ ...user, phone: "9123456789" } as any);
    await expect(authService.verifyPhoneOtpExotel(user.email, "123456")).rejects.toMatchObject({ code: "OTP_NOT_FOUND" });
    expect(exotelVerifySmsOtp).not.toHaveBeenCalled();
    expect(authRepository.markUserVerified).not.toHaveBeenCalled();
  });

  it("matches only the user's full international number", () => {
    expect(isRegisteredPhone(user, "+919876543210")).toBe(true);
    expect(isRegisteredPhone({ phone: "+971501234567" }, "+971501234567")).toBe(true);
    expect(isRegisteredPhone({ phone: "919876543210" }, "+919876543210")).toBe(true);
    expect(isRegisteredPhone({ phone: "0501234567", country_code: "+971" }, "+971501234567")).toBe(true);
    expect(isRegisteredPhone(user, "+449876543210")).toBe(false);
    expect(isRegisteredPhone(user, "+9876543210")).toBe(false);
    expect(isRegisteredPhone({ phone: "9876543210" }, "+9876543210")).toBe(false);
    expect(isRegisteredPhone({ phone: null }, "+919876543210")).toBe(false);
  });
});
