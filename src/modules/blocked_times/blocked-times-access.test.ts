// Blocked times must stay inside the caller's salon, and only manage_blocked_day may change them.

jest.mock("../../config/database", () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock("../../config/logger", () => ({ __esModule: true, default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock("../../middleware/auth.middleware", () => ({
  authMiddleware: (req: any, _res: any, next: any) => {
    req.user = JSON.parse(req.headers["x-test-user"]);
    next();
  },
}));

import express from "express";
import request from "supertest";
import pool from "../../config/database";
import router from "./blocked_times.routes";

const mockQuery = pool.query as jest.Mock;
const ID = "11111111-1111-1111-1111-111111111111";
const STAFF = "22222222-2222-2222-2222-222222222222";
const ROW = { id: ID, salon_id: "salon-a", staff_id: STAFF, date: "2026-12-04", start_time: "10:00", end_time: "11:00" };

const app = express();
app.use(express.json());
app.use("/blocked-times", router);
app.use((err: any, _req: any, res: any, _next: any) => res.status(err.statusCode ?? 500).json({ message: err.message }));

const ownerA = { userId: "owner-a", role: "salon_owner", salonId: "salon-a" };
const ownerB = { userId: "owner-b", role: "salon_owner", salonId: "salon-b" };

// ROW and STAFF belong to salon-a. `granted` lists the permissions a staff caller holds.
let granted: string[] = [];
beforeEach(() => {
  granted = [];
  mockQuery.mockReset();
  mockQuery.mockImplementation(async (sql: string, params: any[]) => {
    if (sql.includes("role_id FROM staff")) return { rows: [{ id: `staff-${params[0]}`, role_id: `role-${params[0]}` }] };
    if (sql.includes("FROM staff_permission_overrides")) return { rows: [] };
    if (sql.includes("FROM role_permissions")) return { rows: granted.map((permission_key) => ({ permission_key, allowed: true })) };
    if (sql.includes("mobile_calendar_access")) return { rows: [] };
    if (sql.includes("staff_id = $1")) return { rows: [] }; // overlap check
    return { rows: params.includes("salon-a") ? [ROW] : [] };
  });
});

const call = (method: "get" | "post" | "patch" | "delete", url: string, user: object, body?: object) =>
  request(app)[method](url).set("x-test-user", JSON.stringify(user)).send(body);

const writes = () => mockQuery.mock.calls.filter(([sql]) => /^\s*(UPDATE|INSERT|DELETE)/.test(sql));
const newBlock = { salon_id: STAFF, staff_id: STAFF, date: "2026-12-04", start_time: "10:00", end_time: "11:00" };

describe("blocked time access", () => {
  it.each(["get", "patch", "delete"] as const)("%s on another salon's record returns 404", async (method) => {
    const res = await call(method, `/blocked-times/${ID}`, ownerB, { reason: "x" });
    expect(res.status).toBe(404);
    // A delete runs, but scoped to the caller's salon, so it matches no row
    for (const [sql, params] of writes()) {
      expect(sql).toContain("salon_id = $2");
      expect(params).toEqual([ID, "salon-b"]);
    }
  });

  it("rejects blocking another salon's staff member", async () => {
    const res = await call("post", "/blocked-times", ownerB, newBlock);
    expect(res.status).toBe(404);
    expect(writes()).toEqual([]);
  });

  it.each(["post", "patch", "delete"] as const)("staff without manage_blocked_day cannot %s", async (method) => {
    granted = ["view_calendar"];
    const user = { userId: `viewer-${method}`, role: "staff", salonId: "salon-a" };
    const res = await call(method, method === "post" ? "/blocked-times" : `/blocked-times/${ID}`, user, newBlock);
    expect(res.status).toBe(403);
    expect(writes()).toEqual([]);
  });

  it("staff with manage_blocked_day can create, update and delete in their own salon", async () => {
    granted = ["manage_blocked_day"];
    const user = { userId: "manager", role: "staff", salonId: "salon-a" };
    expect((await call("post", "/blocked-times", user, newBlock)).status).toBe(201);
    expect((await call("patch", `/blocked-times/${ID}`, user, { reason: "Lunch" })).status).toBe(200);
    expect((await call("delete", `/blocked-times/${ID}`, user)).status).toBe(200);
  });

  it("ignores salon_id and unknown keys in the update body", async () => {
    const res = await call("patch", `/blocked-times/${ID}`, ownerA, { reason: "Lunch", salon_id: "salon-b", "reason = 'x', salon_id": "salon-b" });
    expect(res.status).toBe(200);
    const [sql, params] = writes()[0];
    expect(sql).toBe("UPDATE blocked_times SET reason = $1, updated_at = NOW() WHERE id = $2 AND salon_id = $3 RETURNING *");
    expect(params).toEqual(["Lunch", ID, "salon-a"]);
  });
});
