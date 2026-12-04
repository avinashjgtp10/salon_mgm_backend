// Biometric punches need an allowed address, claiming needs the salon's own code, and device events stay in that salon.

jest.mock("../../config/database", () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock("../../config/logger", () => ({ __esModule: true, default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.mock("../attendance/attendance.service", () => ({ attendanceService: { push: jest.fn() } }));
jest.mock("../../config/salonTimezone", () => ({ getSalonTimezone: jest.fn().mockResolvedValue("Asia/Kolkata") }));
jest.mock("../auth/session.util", () => ({ isSessionActive: jest.fn().mockResolvedValue(true) }));
const mockEmit = jest.fn();
const mockTo = jest.fn((_room: string) => ({ emit: mockEmit }));
jest.mock("../../config/socket", () => {
    const actual = jest.requireActual("../../config/socket");
    return { ...actual, getIO: () => ({ to: mockTo, emit: jest.fn(() => { throw new Error("broadcast"); }) }) };
});

import express from "express";
import jwt from "jsonwebtoken";
import request from "supertest";
import pool from "../../config/database";
import { subscribeDevices } from "../../config/socket";
import { attendanceService } from "../attendance/attendance.service";
import { admsRouter } from "./device.routes";
import { deviceService } from "./device.service";
import { hashClaimCode, isIpAllowed, parseAllowedIps } from "./device.security";

const query = pool.query as jest.Mock;
const push = attendanceService.push as jest.Mock;

const app = express();
app.set("trust proxy", 1);
app.use("/iclock", admsRouter);

const device = { id: "dev-1", salon_id: "salon-a", serial_no: "SN1", is_active: true, allowed_ips: ["203.0.113.10"], last_rejected_ip: null };
const punch = (ip: string, sn = "SN1") =>
    request(app).post(`/iclock/cdata?SN=${sn}&table=ATTLOG`).set("x-forwarded-for", ip).type("text/plain").send("1\t2026-12-04 09:15:00\t0\t1");

// salon-a holds the claim "ABCD2345" for SN9
let registered: Record<string, object> = {};
beforeEach(() => {
    jest.clearAllMocks();
    registered = { SN1: device };
    query.mockImplementation(async (sql: string, params: any[]) => {
        if (sql.includes("FROM devices WHERE serial_no")) return { rows: registered[params[0]] ? [registered[params[0]]] : [] };
        if (sql.includes("FROM staff_biometric_mappings")) return { rows: [{ staff_id: "staff-1" }] };
        if (sql.startsWith("DELETE FROM device_claim_codes")) return { rowCount: params[0] === "SN9" && params[1] === "salon-a" && params[2] === hashClaimCode("ABCD2345") ? 1 : 0 };
        if (sql.includes("SELECT salon_id FROM device_claim_codes")) return { rows: params[0] === "SN9" ? [{ salon_id: "salon-a" }] : [] };
        if (sql.includes("SELECT serial_no FROM device_claim_codes")) return { rows: params[0] === "salon-a" ? [{ serial_no: "SN9" }] : [] };
        if (sql.startsWith("INSERT INTO devices")) return { rows: [{ ...device, serial_no: params[1], salon_id: params[0], allowed_ips: params[4] }] };
        return { rows: [], rowCount: 0 };
    });
});

describe("attendance punches", () => {
    it("accepts a punch from the device's allowed address", async () => {
        const res = await punch("203.0.113.10");
        expect(res.text).toBe("OK: 1");
        expect(push).toHaveBeenCalledWith("salon-a", expect.objectContaining({ staff_id: "staff-1" }));
    });

    it.each([
        ["from another address", "198.51.100.7", "SN1"],
        ["with a forged first hop", "203.0.113.10, 198.51.100.7", "SN1"],
        ["for an unregistered serial", "203.0.113.10", "UNKNOWN"],
    ])("rejects a punch %s", async (_label, ip, sn) => {
        const res = await punch(ip, sn);
        expect(res.status).toBe(403);
        expect(push).not.toHaveBeenCalled();
    });

    it("rejects every punch while a device has no allowed address", async () => {
        registered.SN1 = { ...device, allowed_ips: [] };
        expect((await punch("203.0.113.10")).status).toBe(403);
    });
});

describe("allow-list", () => {
    it("matches addresses and ranges", () => {
        expect(isIpAllowed("::ffff:203.0.113.10", ["203.0.113.10"])).toBe(true);
        expect(isIpAllowed("203.0.113.99", ["203.0.113.0/24"])).toBe(true);
        expect(isIpAllowed("203.0.114.1", ["203.0.113.0/24"])).toBe(false);
    });

    it.each(["0.0.0.0/0", "10.0.0.0/8", "abc", "1.2.3.4/33"])("refuses %s", (entry) => {
        expect(() => parseAllowedIps([entry])).toThrow();
    });
});

describe("claiming and events", () => {
    beforeEach(async () => { await deviceService.handleHeartbeat("SN9", "203.0.113.20"); });

    it("shows a pending device, and its events, only to the salon holding the claim", async () => {
        expect((await deviceService.getPending("salon-a")).map((p) => p.sn)).toEqual(["SN9"]);
        expect(await deviceService.getPending("salon-b")).toEqual([]);
        for (const [room] of mockTo.mock.calls) expect(room).toBe("devices:salon-a");
    });

    it("stops salon B claiming salon A's device, even with the code", async () => {
        await expect(deviceService.connectPending("salon-b", "SN9", { name: "x", claim_code: "ABCD2345" })).rejects.toMatchObject({ code: "INVALID_CLAIM_CODE" });
        expect(query.mock.calls.some(([sql]) => sql.startsWith("INSERT INTO devices"))).toBe(false);
    });

    it("requires a claim code", async () => {
        await expect(deviceService.connectPending("salon-a", "SN9", { name: "x" })).rejects.toMatchObject({ code: "CLAIM_CODE_REQUIRED" });
    });

    it("registers with the right code and allows the address the device was seen from", async () => {
        const created = await deviceService.connectPending("salon-a", "SN9", { name: "Door", claim_code: "abcd-2345" });
        expect(created.allowed_ips).toEqual(["203.0.113.20"]);
    });
});

describe("device socket room", () => {
    process.env.JWT_ACCESS_SECRET = "test-access-secret";
    const token = (role: string, salonId: string) => jwt.sign({ userId: "u1", role, salonId }, "test-access-secret");
    const subscribe = async (payload: object) => {
        const socket = { rooms: new Set<string>(), join: jest.fn(), leave: jest.fn() };
        const ok = await subscribeDevices(socket as any, payload);
        return { ok, joined: socket.join.mock.calls.map(([room]) => room) };
    };

    it("admits the salon's owner", async () => {
        expect(await subscribe({ salonId: "salon-a", token: token("salon_owner", "salon-a") })).toEqual({ ok: true, joined: ["devices:salon-a"] });
    });

    it.each([
        ["no token", { salonId: "salon-a" }],
        ["another salon's owner", { salonId: "salon-a", token: token("salon_owner", "salon-b") }],
        ["staff", { salonId: "salon-a", token: token("staff", "salon-a") }],
    ])("refuses %s", async (_label, payload) => {
        expect(await subscribe(payload)).toEqual({ ok: false, joined: [] });
    });
});
