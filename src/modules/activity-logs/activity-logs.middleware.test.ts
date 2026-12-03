import express from "express";
import type { AddressInfo } from "net";
import { activityLogger } from "./activity-logs.middleware";
import { activityLogsRepository } from "./activity-logs.repository";

jest.mock("./activity-logs.repository", () => ({
  activityLogsRepository: { insert: jest.fn().mockResolvedValue(undefined), findRecordLabel: jest.fn().mockResolvedValue(null) },
}));
jest.mock("../../config/socket", () => ({ getIO: () => ({ to: () => ({ emit: jest.fn() }) }), salonRoom: (id: string) => id }));
jest.mock("../../config/logger", () => ({ warn: jest.fn() }));

const insert = activityLogsRepository.insert as jest.Mock;

async function post(headers: Record<string, string> = {}, extraUser: Record<string, unknown> = {}) {
  const app = express();
  app.set("trust proxy", 1); // same setting as app.ts
  app.use(express.json(), activityLogger);
  app.post("/api/v1/clients", (req, res) => {
    (req as any).user = { userId: "u1", salonId: "s1", role: "salon_owner", ...extraUser };
    res.status(201).json({ success: true, data: { id: "c1", full_name: "Priya" } });
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  await fetch(`http://127.0.0.1:${port}/api/v1/clients`, { method: "POST", headers });
  await new Promise((resolve) => server.close(resolve));
}

describe("Super Admin activity", () => {
  beforeEach(() => insert.mockClear());

  it("is not logged when a Super Admin is logged in as the salon", async () => {
    await post({}, { impersonatedBy: "super_admin" });
    await post({}, { platformContext: true });
    expect(insert).not.toHaveBeenCalled();
  });

  it("is still logged for a branch owner entering the salon", async () => {
    await post({}, { impersonatedBy: "branch_owner" });
    expect(insert).toHaveBeenCalledTimes(1);
  });
});

describe("activity log IP address", () => {
  beforeEach(() => insert.mockClear());

  it("stores the caller's address", async () => {
    await post();
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({ ipAddress: "127.0.0.1", description: 'Added client "Priya"' }));
  });

  it("stores the real address when a proxy forwards it", async () => {
    await post({ "x-forwarded-for": "203.0.113.7" });
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({ ipAddress: "203.0.113.7" }));
  });
});
