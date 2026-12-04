// No password or secret may reach the application logs.

jest.mock("./database", () => ({ __esModule: true, default: { query: jest.fn(async () => ({ rows: [] })) } }));
jest.mock("./redis", () => ({ __esModule: true, default: {} }));
jest.mock("rate-limiter-flexible", () => {
  const actual = jest.requireActual("rate-limiter-flexible");
  return { ...actual, RateLimiterRedis: class extends actual.RateLimiterMemory {} };
});

import express from "express";
import request from "supertest";
import Transport from "winston-transport";
import logger from "./logger";
import { REDACTED, cleanLine, redact } from "./log-redaction";
import { errorHandler } from "../middleware/error.middleware";
import authRoutes from "../modules/auth/auth.routes";

// Each captured entry is the exact line a transport writes.
const lines: string[] = [];
class Capture extends Transport {
  log(info: any, done: () => void) {
    lines.push(String(info[Symbol.for("message")]));
    done();
  }
}

const SECRET = "Sup3r-Secret-Pw!";

const app = express();
app.use(express.json());
app.use("/auth", authRoutes);
app.use(errorHandler);

beforeAll(() => {
  logger.clear();
  logger.add(new Capture());
});
beforeEach(() => (lines.length = 0));

describe("failed registration", () => {
  it("logs the missing field names and no body values", async () => {
    const res = await request(app).post("/auth/register").send({ email: "new@x.com", password: SECRET, token: "tok-123456" });
    expect(res.status).toBe(400);
    const all = lines.join("\n");
    expect(all).toContain('"missingFields":["fullName"]');
    expect(all).not.toContain(SECRET);
    expect(all).not.toContain("tok-123456");
  });

  it("does not quote an unreadable body", async () => {
    const res = await request(app).post("/auth/register").set("Content-Type", "application/json").send(`{"password": ${SECRET}}`);
    expect(res.status).toBe(400);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join("\n")).not.toContain("Sup3r");
  });
});

describe("logger redaction", () => {
  it("removes secrets by key, at any depth, without changing the caller's object", () => {
    const body = { user: { newPassword: SECRET, refresh_token: "r-1" }, headers: { Authorization: "x1", cookie: "c1" }, otp: 123456 };
    logger.warn("nested", { body });
    for (const value of [SECRET, "r-1", "x1", "c1", "123456"]) expect(lines[0]).not.toContain(value);
    expect(body.user.newPassword).toBe(SECRET);
  });

  it("removes secrets inside strings and errors", () => {
    const error = Object.assign(new Error("request failed"), { config: { data: JSON.stringify({ password: SECRET }) } });
    logger.error("call failed Bearer abc123def456ghi", { error });
    logger.info("url", { url: "/oauth/success?token=abc123xyz&x=1", db: "postgres://app:hunter22@db:5432/s" });
    const all = lines.join("\n");
    for (const value of [SECRET, "abc123def456ghi", "abc123xyz", "hunter22"]) expect(all).not.toContain(value);
    expect(all).toContain("request failed");
  });

  it("removes a token quoted in a database error", () => {
    logger.error("Login error", { error: { detail: "Key (token)=(abc.def-987654) already exists." } });
    expect(lines[0]).not.toContain("abc.def-987654");
    expect(lines[0]).toContain("already exists");
  });

  it("keeps ordinary fields", () => {
    const safe = { email: "a@x.com", totalTokens: 42, keySecret: true, pincode: "411001", code: "VALIDATION_ERROR" };
    expect(redact(safe)).toEqual(safe);
    expect(redact({ keySecret: "abc" })).toEqual({ keySecret: REDACTED });
  });
});

describe("historical log purge", () => {
  it("removes the password from an old entry and leaves clean lines alone", () => {
    const old = JSON.stringify({ body: { email: "a@x.com", password: SECRET }, message: "Register validation failed" });
    expect(cleanLine(old)).not.toContain(SECRET);
    expect(cleanLine(old)).toContain("a@x.com");
    const clean = '{"message":"Server running on port 3000"}';
    expect(cleanLine(clean)).toBe(clean);
    expect(cleanLine(cleanLine(old))).toBe(cleanLine(old));
  });
});
