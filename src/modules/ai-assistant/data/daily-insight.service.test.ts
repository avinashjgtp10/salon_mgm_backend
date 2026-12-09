import redis from "../../../config/redis";
import { dataAssistantService } from "./data-assistant.service";
import { dailyInsightService } from "./daily-insight.service";

jest.mock("../../../config/redis", () => ({ __esModule: true, default: { get: jest.fn(), set: jest.fn() } }));
jest.mock("../../../config/logger", () => ({ __esModule: true, default: { warn: jest.fn(), error: jest.fn(), info: jest.fn() } }));
jest.mock("../../salons/salons.repository", () => ({ salonsRepository: { findById: jest.fn().mockResolvedValue({ timezone: "Asia/Kolkata" }) } }));
jest.mock("./data-assistant.service", () => ({ dataAssistantService: { ask: jest.fn() } }));

const get = redis.get as jest.Mock;
const set = redis.set as jest.Mock;
const ask = dataAssistantService.ask as jest.Mock;
const user = { userId: "u1", role: "salon_owner", salonId: "s1" };

describe("dailyInsightService", () => {
    beforeEach(() => {
        jest.clearAllMocks();
        get.mockResolvedValue(null);
        set.mockResolvedValue("OK");
    });

    it("caches a real answer for the day", async () => {
        ask.mockResolvedValue({ reply: "**12** clients have not visited in 90 days.", toolsUsed: [] });
        await expect(dailyInsightService.get(user)).resolves.toMatchObject({ text: "12 clients have not visited in 90 days." });
        expect(set).toHaveBeenCalledWith(expect.any(String), "12 clients have not visited in 90 days.", "EX", 26 * 60 * 60);
    });

    it("never shows an error notice as the insight, and waits before trying again", async () => {
        ask.mockResolvedValue({ reply: "LUNOX has reached its daily AI limit for this salon.", toolsUsed: [], failed: true });
        await expect(dailyInsightService.get(user)).resolves.toBeNull();
        expect(set).toHaveBeenCalledWith(expect.any(String), "__no_insight__", "EX", 15 * 60);
    });

    it("does not call the AI while a failure is remembered", async () => {
        get.mockResolvedValue("__no_insight__");
        await expect(dailyInsightService.get(user)).resolves.toBeNull();
        expect(ask).not.toHaveBeenCalled();
    });
});
