// Every /branches/:id route (and holiday delete) must stay inside the caller's salon.

jest.mock("../../config/database", () => ({ __esModule: true, default: { query: jest.fn(), connect: jest.fn() } }));
jest.mock("../../middleware/auth.middleware", () => ({
    authMiddleware: (req: any, _res: any, next: any) => {
        req.user = JSON.parse(req.headers["x-test-user"]);
        next();
    },
}));

import express from "express";
import request from "supertest";
import pool from "../../config/database";
import router from "./branches.routes";

const mockQuery = pool.query as jest.Mock;
const mockConnect = (pool as any).connect as jest.Mock;
const BRANCH = "11111111-1111-4111-8111-111111111111";
const HOLIDAY = "22222222-2222-4222-8222-222222222222";
const ROW = { id: BRANCH, salon_id: "salon-a", name: "Main", is_main: true };

const app = express();
app.use(express.json());
app.use("/branches", router);
app.use((err: any, _req: any, res: any, _next: any) => res.status(err.statusCode ?? 500).json({ message: err.message }));

const ownerA = { userId: "a", role: "salon_owner", salonId: "salon-a" };
const ownerB = { userId: "b", role: "salon_owner", salonId: "salon-b" };

const sqlRun = (): string[] => mockQuery.mock.calls.map(([sql]) => sql);
const writes = () => sqlRun().filter((sql) => /^\s*(UPDATE|INSERT|DELETE)/.test(sql));

// BRANCH and HOLIDAY belong to salon-a.
beforeEach(() => {
    mockConnect.mockReset();
    mockQuery.mockReset();
    mockQuery.mockImplementation(async (sql: string, params: any[]) => {
        const owned = params.includes("salon-a");
        if (/^\s*DELETE FROM branch_holidays/.test(sql)) return { rows: [], rowCount: owned ? 1 : 0 };
        return { rows: owned ? [ROW] : [], rowCount: owned ? 1 : 0 };
    });
});

const days = Array.from({ length: 7 }, (_, day_of_week) => ({ day_of_week, is_closed: true }));

describe("branch ownership", () => {
    it.each([
        ["get", `/branches/${BRANCH}`, undefined],
        ["patch", `/branches/${BRANCH}`, { is_main: true }],
        ["get", `/branches/${BRANCH}/timings`, undefined],
        ["post", `/branches/${BRANCH}/timings`, { days }],
        ["put", `/branches/${BRANCH}/timings`, { days }],
        ["get", `/branches/${BRANCH}/holidays`, undefined],
        ["post", `/branches/${BRANCH}/holidays`, { holiday_date: "2026-12-25" }],
    ])("%s %s returns 404 to another salon and writes nothing", async (method, url, body) => {
        const res = await (request(app) as any)[method](url).set("x-test-user", JSON.stringify(ownerB)).send(body);
        expect(res.status).toBe(404);
        expect(writes()).toEqual([]);
        expect(mockConnect).not.toHaveBeenCalled();
    });

    it("rejects another salon deleting a holiday", async () => {
        const res = await request(app).delete(`/branches/holidays/${HOLIDAY}`).set("x-test-user", JSON.stringify(ownerB));
        expect(res.status).toBe(404);
        expect(mockQuery.mock.calls[0][1]).toEqual([HOLIDAY, "salon-b"]);
    });

    it("lets the owning salon read, set the main branch and delete a holiday", async () => {
        const as = JSON.stringify(ownerA);
        expect((await request(app).get(`/branches/${BRANCH}`).set("x-test-user", as)).status).toBe(200);
        expect((await request(app).patch(`/branches/${BRANCH}`).set("x-test-user", as).send({ is_main: true })).status).toBe(200);
        expect((await request(app).delete(`/branches/holidays/${HOLIDAY}`).set("x-test-user", as)).status).toBe(200);

        const unsetMain = mockQuery.mock.calls.find(([sql]) => sql.includes("SET is_main = FALSE"));
        expect(unsetMain?.[1]).toEqual(["salon-a"]);
    });

    it("ignores salon_id and unknown keys in the update body", async () => {
        const res = await request(app)
            .patch(`/branches/${BRANCH}`)
            .set("x-test-user", JSON.stringify(ownerA))
            .send({ name: "New", salon_id: "salon-b", "name = 'x', salon_id": "salon-b" });
        expect(res.status).toBe(200);
        const [sql, params] = mockQuery.mock.calls.find(([s]) => s.startsWith("UPDATE branches"))!;
        expect(sql).toBe("UPDATE branches SET name = $1, updated_at = NOW() WHERE id = $2 AND salon_id = $3 RETURNING *");
        expect(params).toEqual(["New", BRANCH, "salon-a"]);
    });
});
