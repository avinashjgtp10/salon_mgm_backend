// GET /api/v1/users/:id — a salon owner may only read themselves and the people of their own salon.

jest.mock("../../config/database", () => ({
  __esModule: true,
  default: { query: jest.fn() },
}));

import express from "express";
import jwt from "jsonwebtoken";
import request from "supertest";
import pool from "../../config/database";
import { errorHandler } from "../../middleware/error.middleware";
import usersRoutes from "./users.routes";

const mockQuery = pool.query as jest.Mock;

const OWNER = "11111111-1111-1111-1111-111111111111";
const SALON = "22222222-2222-2222-2222-222222222222";
const MY_STAFF = "33333333-3333-3333-3333-333333333333";
const STRANGER = "44444444-4444-4444-4444-444444444444";

const app = express();
app.use("/api/v1/users", usersRoutes);
app.use(errorHandler);

function get(id: string, role: string, userId = OWNER) {
  const token = jwt.sign({ userId, role, salonId: SALON }, "test-secret");
  return request(app).get(`/api/v1/users/${id}`).set("Authorization", `Bearer ${token}`);
}

const readsUserRecord = () => mockQuery.mock.calls.some(([sql]) => String(sql).includes("FROM users"));

describe("GET /users/:id access", () => {
  beforeAll(() => {
    process.env.JWT_ACCESS_SECRET = "test-secret";
  });

  beforeEach(() => {
    mockQuery.mockReset();
    mockQuery.mockImplementation(async (sql: string, params: string[]) => {
      if (sql.includes("FROM salons")) return { rows: params[0] === MY_STAFF ? [{}] : [] };
      return { rows: [{ id: params[0], email: "person@example.com", role: "staff" }] };
    });
  });

  it("returns 404 to a salon owner for an unrelated user, without reading the record", async () => {
    const res = await get(STRANGER, "salon_owner");
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain("person@example.com");
    expect(readsUserRecord()).toBe(false);
  });

  it("checks the relation against the caller's own id and token salon", async () => {
    await get(STRANGER, "salon_owner");
    expect(mockQuery.mock.calls[0][1]).toEqual([STRANGER, OWNER, SALON]);
  });

  it("lets a salon owner read a user of their salon", async () => {
    const res = await get(MY_STAFF, "salon_owner");
    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(MY_STAFF);
  });

  it("lets a salon owner read themselves", async () => {
    expect((await get(OWNER, "salon_owner")).status).toBe(200);
  });

  it("lets an admin read any user", async () => {
    const res = await get(STRANGER, "admin");
    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(STRANGER);
  });

  it("returns 404, not a database error, for a malformed id", async () => {
    expect((await get("not-a-uuid", "salon_owner")).status).toBe(404);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("still refuses staff", async () => {
    expect((await get(MY_STAFF, "staff")).status).toBe(403);
  });
});
