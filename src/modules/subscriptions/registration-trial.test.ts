const query = jest.fn();
const release = jest.fn();
const connect = jest.fn();
jest.mock("../../config/database", () => ({ __esModule: true, default: { connect: (...a: unknown[]) => connect(...a), query: jest.fn() } }));
jest.mock("../../config/logger", () => ({ __esModule: true, default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

import { startRegistrationTrial, TRIAL_PLAN_SLUG } from "./registration-trial";
import { getTrialSettings } from "./trial-settings";

jest.mock("./trial-settings", () => ({ getTrialSettings: jest.fn() }));
const settings = getTrialSettings as jest.Mock;

const NOW = new Date("2026-12-01T10:00:00.000Z");
const answer = (inserted: unknown[]) => query.mockImplementation(async (sql: string) => ({ rows: /INSERT INTO subscriptions/.test(sql) ? inserted : [] }));
const sent = () => query.mock.calls.map((c) => String(c[0]));

beforeEach(() => { jest.clearAllMocks(); connect.mockResolvedValue({ query, release }); settings.mockResolvedValue({ enabled: true, days: 7 }); });

describe("startRegistrationTrial", () => {
    it("starts a 7 day trial and returns when it ends", async () => {
        answer([{ id: "sub1" }]);
        const end = await startRegistrationTrial("salon-1", "user-1", NOW);
        expect(end?.toISOString()).toBe("2026-12-08T10:00:00.000Z");
        const insert = query.mock.calls.find((c) => /INSERT INTO subscriptions/.test(c[0]))!;
        expect(insert[1]).toEqual(["salon-1", "user-1", NOW.toISOString(), "2026-12-08T10:00:00.000Z", TRIAL_PLAN_SLUG]);
        expect(insert[0]).toMatch(/'trialing', TRUE/);
        expect(sent()[sent().length - 1]).toBe("COMMIT");
        expect(release).toHaveBeenCalled();
    });

    it("lasts as many days as Super Admin has set", async () => {
        settings.mockResolvedValue({ enabled: true, days: 14 });
        answer([{ id: "sub1" }]);
        expect((await startRegistrationTrial("salon-1", "user-1", NOW))?.toISOString()).toBe("2026-12-15T10:00:00.000Z");
    });

    it("starts nothing while the trial is switched off, or when the setting can't be read", async () => {
        settings.mockResolvedValue({ enabled: false, days: 7 });
        expect(await startRegistrationTrial("salon-1", "user-1", NOW)).toBeNull();
        settings.mockRejectedValue(new Error("TEST database down"));
        await expect(startRegistrationTrial("salon-1", "user-1", NOW)).resolves.toBeNull();
        expect(connect).not.toHaveBeenCalled();
    });

    it("returns null when the database starts none (already had a plan or trial)", async () => {
        answer([]);
        expect(await startRegistrationTrial("salon-1", "user-1", NOW)).toBeNull();
    });

    it("never throws, so registration can't fail because of it", async () => {
        query.mockImplementation(async (sql: string) => { if (/INSERT/.test(sql)) throw new Error("TEST failure"); return { rows: [] }; });
        await expect(startRegistrationTrial("salon-1", "user-1", NOW)).resolves.toBeNull();
        expect(sent()).toContain("ROLLBACK");
        expect(release).toHaveBeenCalled();
        connect.mockRejectedValue(new Error("TEST no connection"));
        await expect(startRegistrationTrial("salon-1", "user-1", NOW)).resolves.toBeNull();
    });
});
