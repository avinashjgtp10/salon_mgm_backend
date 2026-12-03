jest.mock("../../config/database", () => ({ __esModule: true, default: { query: jest.fn(), connect: jest.fn() } }));
jest.mock("../../config/logger", () => ({ __esModule: true, default: { warn: jest.fn(), error: jest.fn(), info: jest.fn() } }));
jest.mock("../salons/salons.service", () => ({ salonsService: {} }));

import { salonSubscriptionService, shiftEnd } from "./salon-subscription.service";
import { salonSubscriptionRepository } from "./salon-subscription.repository";
jest.mock("../../config/salonTimezone", () => ({ getSalonTimezone: async () => "Asia/Kolkata" }));
import { daysRemaining } from "../subscription-billing/subscription-status";

const NOW = new Date("2026-12-03T09:30:00.000Z");
const HOUR = 3_600_000;

describe("extending a subscription", () => {
    it("expired + 1 day = exactly 24 hours from now, shown as 1 day left", () => {
        const end = shiftEnd(new Date("2026-11-20T00:00:00Z"), 1, "days", NOW);
        expect(end.getTime() - NOW.getTime()).toBe(24 * HOUR);
        expect(daysRemaining(end, NOW)).toBe(1);
    });
    it("running + 1 day adds exactly 24 hours to the stored expiry", () => {
        const current = new Date("2026-12-05T18:29:59Z");
        expect(shiftEnd(current, 1, "days", NOW).getTime() - current.getTime()).toBe(24 * HOUR);
    });
    it("is expired once the 24 hours are over", () => {
        const end = shiftEnd(null, 1, "days", NOW);
        expect(daysRemaining(end, new Date(end.getTime() - 1000))).toBe(1);
        expect(daysRemaining(end, end)! <= 0).toBe(true);
    });
    it("reducing counts back from the stored expiry, even a past one", () => {
        expect(shiftEnd(new Date("2026-12-01T10:00:00Z"), -2, "days", NOW).toISOString()).toBe("2026-11-29T10:00:00.000Z");
    });
    it("keeps the time and the month end when adding months or years", () => {
        expect(shiftEnd(new Date("2027-01-31T10:00:00Z"), 1, "months", NOW).toISOString()).toBe("2027-02-28T10:00:00.000Z");
        expect(shiftEnd(new Date("2028-02-29T10:00:00Z"), 1, "years", NOW).toISOString()).toBe("2029-02-28T10:00:00.000Z");
    });
});

describe("setting an exact end date", () => {
    const repo = salonSubscriptionRepository;
    beforeEach(() => {
        jest.restoreAllMocks();
        jest.spyOn(repo, "salonExists").mockResolvedValue(true as never);
        jest.spyOn(repo, "adjustExpiry").mockResolvedValue({ previous_end: null, updated: { current_period_end: "2027-11-30 18:29:59" } } as never);
    });

    it("accepts a YYYY-MM-DD date", async () => {
        await expect(salonSubscriptionService.adjustExpiry("salon", { end_date: "2027-11-30" })).resolves.toBeDefined();
        expect(repo.adjustExpiry).toHaveBeenCalledTimes(1);
    });

    it.each(["", "30-11-2027", "2027/11/30", "dddd-dd-dd", "2027-13-45"])("refuses %p", async (end_date) => {
        await expect(salonSubscriptionService.adjustExpiry("salon", { end_date })).rejects.toThrow("YYYY-MM-DD");
        expect(repo.adjustExpiry).not.toHaveBeenCalled();
    });
});
