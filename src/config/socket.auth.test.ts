// Socket.IO: no token, no connection; a token only opens its own salon's room.

jest.mock("./database", () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock("./logger", () => ({ __esModule: true, default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.mock("../modules/auth/session.util", () => ({ isSessionActive: jest.fn().mockResolvedValue(true) }));

import http from "http";
import type { AddressInfo } from "net";
import jwt from "jsonwebtoken";
import { io as connect, type Socket } from "socket.io-client";
import pool from "./database";
import { isSessionActive } from "../modules/auth/session.util";
import { initSocket, salonRoom } from "./socket";

const query = pool.query as jest.Mock;
const server = http.createServer();
const io = initSocket(server);
const clients: Socket[] = [];
let url = "";

beforeAll((done) => {
  process.env.JWT_ACCESS_SECRET = "test-secret";
  server.listen(0, () => {
    url = `http://localhost:${(server.address() as AddressInfo).port}`;
    done();
  });
});
beforeEach(() => query.mockResolvedValue({ rows: [{ ok: false }] })); // no extra membership
afterEach(() => clients.splice(0).forEach((c) => c.disconnect()));
afterAll((done) => { io.close(() => done()); });

const tokenFor = (salonId: string, extra: object = {}, secret = "test-secret") =>
  jwt.sign({ userId: `owner-of-${salonId}`, role: "salon_owner", salonId, ...extra }, secret, { expiresIn: "5m" });

function open(token?: string): Promise<{ socket: Socket; error?: string }> {
  const socket = connect(url, { auth: token ? { token } : {}, transports: ["websocket"], reconnection: false });
  clients.push(socket);
  return new Promise((resolve) => {
    socket.on("connect", () => resolve({ socket }));
    socket.on("connect_error", (err) => resolve({ socket, error: err.message }));
  });
}

const join = (socket: Socket, salonId: string) => socket.timeout(2000).emitWithAck("join_salon", salonId);
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

describe("socket authentication", () => {
  it.each([
    ["no token", undefined],
    ["a forged token", tokenFor("salon-a", {}, "wrong-secret")],
    ["an expired token", jwt.sign({ userId: "u", role: "salon_owner", salonId: "salon-a", exp: 1 }, "test-secret")],
    ["a nonsense token", "abc"],
  ])("rejects a connection with %s", async (_label, token) => {
    const { socket, error } = await open(token);
    expect(error).toBe("UNAUTHORIZED");
    expect(socket.connected).toBe(false);
    expect(io.sockets.adapter.rooms.get(salonRoom("salon-a"))).toBeUndefined();
  });

  it("rejects a token whose login session has ended", async () => {
    (isSessionActive as jest.Mock).mockResolvedValueOnce(false);
    expect((await open(tokenFor("salon-a", { sid: "s1" }))).error).toBe("UNAUTHORIZED");
  });
});

describe("salon rooms", () => {
  it("never delivers Salon B's events to a Salon A token", async () => {
    const a = (await open(tokenFor("salon-a"))).socket;
    const b = (await open(tokenFor("salon-b"))).socket;
    const seenByA: unknown[] = [];
    const seenByB: unknown[] = [];
    a.onAny((...args) => seenByA.push(args));
    b.onAny((...args) => seenByB.push(args));

    expect(await join(a, "salon-b")).toEqual({ ok: false });
    expect(await join(b, "salon-b")).toEqual({ ok: true });
    io.to(salonRoom("salon-b")).emit("inbox:message", { contactPhone: "+910000000000", message: "private" });
    await settle();

    expect(seenByB).toHaveLength(1);
    expect(seenByA).toHaveLength(0);
  });

  it("lets a token join its own salon", async () => {
    const a = (await open(tokenFor("salon-a"))).socket;
    expect(await join(a, "salon-a")).toEqual({ ok: true });
  });

  it("lets an owner join another salon the database says is theirs", async () => {
    const a = (await open(tokenFor("salon-a"))).socket;
    query.mockResolvedValue({ rows: [{ ok: true }] });
    expect(await join(a, "salon-c")).toEqual({ ok: true });
    expect(query).toHaveBeenLastCalledWith(expect.any(String), ["salon-c", "owner-of-salon-a"]);
  });

  it("refuses the room when the membership check fails", async () => {
    const a = (await open(tokenFor("salon-a"))).socket;
    query.mockRejectedValue(new Error("db down"));
    expect(await join(a, "salon-b")).toEqual({ ok: false });
  });
});
