// GET /payments/:appointmentId must stay inside the caller's salon and require view_payment_details.

jest.mock("../../config/database", () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock("../../middleware/auth.middleware", () => ({
  authMiddleware: (req: any, _res: any, next: any) => {
    req.user = JSON.parse(req.headers["x-test-user"]);
    next();
  },
}));

import express from "express";
import request from "supertest";
import pool from "../../config/database";
import router from "./payments.routes";

const mockQuery = pool.query as jest.Mock;
const APPT = "11111111-1111-1111-1111-111111111111";
const PAYMENT = { id: "pay-1", appointment_id: APPT, salon_id: "salon-a" };

const app = express();
app.use("/payments", router);
app.use((err: any, _req: any, res: any, _next: any) => res.status(err.statusCode ?? 500).json({ message: err.message }));

// APPT and its payment belong to salon-a. `allowed` is the staff member's view_payment_details value.
function mockDb(allowed: boolean) {
  mockQuery.mockImplementation(async (sql: string, params: any[]) => {
    if (sql.includes("role_id FROM staff")) return { rows: [{ id: `staff-${params[0]}`, role_id: `role-${params[0]}` }] };
    if (sql.includes("FROM staff_permission_overrides")) return { rows: [] };
    if (sql.includes("FROM role_permissions")) return { rows: [{ permission_key: "view_payment_details", allowed }] };
    if (sql.includes("FROM appointments")) return { rows: params[1] === "salon-a" ? [{}] : [] };
    if (sql.includes("FROM payments")) return { rows: params[1] === "salon-a" ? [PAYMENT] : [] };
    return { rows: [] };
  });
}

const get = (user: object, id = APPT) =>
  request(app).get(`/payments/${id}`).set("x-test-user", JSON.stringify(user));

const paymentsWereRead = () => mockQuery.mock.calls.some(([sql]) => sql.includes("FROM payments"));

describe("GET /payments/:appointmentId access", () => {
  beforeEach(() => mockQuery.mockReset());

  it("returns the payment to the owning salon's owner", async () => {
    mockDb(false);
    const res = await get({ userId: "owner-a", role: "salon_owner", salonId: "salon-a" });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual(PAYMENT);
  });

  it("returns 404 to a user from another salon without reading payments", async () => {
    mockDb(true);
    const res = await get({ userId: "owner-b", role: "salon_owner", salonId: "salon-b" });
    expect(res.status).toBe(404);
    expect(paymentsWereRead()).toBe(false);
  });

  it("returns 403 to staff without view_payment_details without reading payments", async () => {
    mockDb(false);
    const res = await get({ userId: "staff-no", role: "staff", salonId: "salon-a" });
    expect(res.status).toBe(403);
    expect(paymentsWereRead()).toBe(false);
  });

  it("returns the payment to staff with view_payment_details", async () => {
    mockDb(true);
    const res = await get({ userId: "staff-yes", role: "staff", salonId: "salon-a" });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual(PAYMENT);
  });

  it("rejects an id that is not a UUID", async () => {
    mockDb(true);
    const res = await get({ userId: "owner-a", role: "salon_owner", salonId: "salon-a" }, "abc");
    expect(res.status).toBe(400);
  });
});
