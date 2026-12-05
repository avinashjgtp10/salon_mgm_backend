// Google sign-in: no tokens in URLs, and a one-time code only works in the browser that started the sign-in.

jest.mock("rate-limiter-flexible", () => {
  const actual = jest.requireActual("rate-limiter-flexible");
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
      multi: () => {
        const steps: Array<() => [null, unknown]> = [];
        const chain = {
          get: (k: string) => { steps.push(() => [null, store.get(k) ?? null]); return chain; },
          del: (k: string) => { steps.push(() => [null, store.delete(k) ? 1 : 0]); return chain; },
          exec: async () => steps.map((step) => step()),
        };
        return chain;
      },
    },
  };
});
jest.mock("../../config/database", () => ({ __esModule: true, default: { query: jest.fn(async () => ({ rows: [] })) } }));

import express from "express";
import request from "supertest";
import { errorHandler } from "../../middleware/error.middleware";
import { authService } from "./auth.service";
import authRoutes from "./auth.routes";

const app = express();
app.use(express.json());
app.use("/api/v1/auth", authRoutes);
app.use(errorHandler);

const ACCESS = "access-token-value";
const REFRESH = "refresh-token-value";

beforeEach(() => {
  jest.restoreAllMocks();
  process.env.APP_BASE_URL = "http://localhost:5173";
  jest.spyOn(authService, "googleAuthUrl").mockImplementation(async ({ state }) => `https://accounts.google.com/x?state=${state}`);
  jest.spyOn(authService, "googleExchangeCode").mockResolvedValue({ access_token: "g", id_token: "i" });
  jest.spyOn(authService, "googleGetProfile").mockResolvedValue({} as any);
  jest.spyOn(authService, "signInWithGoogle").mockResolvedValue({ accessToken: ACCESS, refreshToken: REFRESH, isOnboardingComplete: true } as any);
});

async function start() {
  const res = await request(app).get("/api/v1/auth/google/start");
  const setCookie = String(res.headers["set-cookie"]);
  return { setCookie, cookie: setCookie.split(";")[0], state: new URL(res.headers.location).searchParams.get("state")! };
}

const callback = (state: string, cookie?: string) => {
  const req = request(app).get(`/api/v1/auth/google/callback?code=google-code&state=${state}`);
  return cookie ? req.set("Cookie", cookie) : req;
};

const exchange = (code: string, cookie?: string) => {
  const req = request(app).post("/api/v1/auth/google/exchange").send({ code });
  return cookie ? req.set("Cookie", cookie) : req;
};

async function signIn() {
  const flow = await start();
  const res = await callback(flow.state, flow.cookie);
  const url = new URL(res.headers.location);
  return { ...flow, url, code: new URLSearchParams(url.hash.slice(1)).get("code")! };
}

describe("Google sign-in hand-off", () => {
  it("sets an HttpOnly, SameSite=Lax cookie when sign-in starts", async () => {
    const { setCookie } = await start();
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
  });

  it("redirects with only a code, in the fragment", async () => {
    const { url, code } = await signIn();
    expect(url.search).toBe("");
    expect(code).toBeTruthy();
    expect(url.toString()).not.toContain(ACCESS);
    expect(url.toString()).not.toContain(REFRESH);
  });

  it("refuses a callback opened in another browser", async () => {
    const { state } = await start();
    const other = await start();
    expect((await callback(state, other.cookie)).status).toBe(400);
    expect(authService.signInWithGoogle).not.toHaveBeenCalled();
  });

  it("gives the tokens to the starting browser, once", async () => {
    const { code, cookie } = await signIn();
    const first = await exchange(code, cookie);
    expect(first.status).toBe(200);
    expect(first.body.data).toMatchObject({ accessToken: ACCESS, refreshToken: REFRESH });
    expect(first.headers["cache-control"]).toBe("no-store");
    expect((await exchange(code, cookie)).status).toBe(400);
  });

  it("refuses a code without the cookie, or with another browser's cookie", async () => {
    const one = await signIn();
    expect((await exchange(one.code)).status).toBe(400);
    const two = await signIn();
    const stranger = await start();
    const res = await exchange(two.code, stranger.cookie);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toContain(ACCESS);
  });

  it("refuses a made-up code", async () => {
    const { cookie } = await start();
    expect((await exchange("made-up", cookie)).status).toBe(400);
  });
});
