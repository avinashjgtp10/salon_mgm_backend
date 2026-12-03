// Landing-page demo enquiries are copied to Curvelead without ever breaking the form.

jest.mock("axios", () => ({ __esModule: true, default: { post: jest.fn() } }));
jest.mock("../../config/logger", () => ({ __esModule: true, default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

import axios from "axios";
import logger from "../../config/logger";
import { curveleadService } from "./curvelead.service";
import { DemoRequest } from "./demo-requests.types";

const post = axios.post as jest.Mock;
const demo = {
    id: "demo-1", name: "Rahul Sharma", email: "rahul@example.com", phone: "+919876543210",
    salon_name: "Glow", city: "Pune", locations_count: "2",
} as DemoRequest;

describe("curveleadService.sendDemoLead", () => {
    beforeEach(() => {
        jest.clearAllMocks();
        delete process.env.CURVELEAD_API_URL;
        process.env.CURVELEAD_API_KEY = "test-key";
    });

    it("posts the enquiry with the API key header", async () => {
        post.mockResolvedValue({ data: { message: "Lead created.", id: "lead-1" } });
        await curveleadService.sendDemoLead(demo);

        const [url, body, config] = post.mock.calls[0];
        expect(url).toBe("https://curvelead.com/api/integrations/ingest");
        expect(body).toEqual({
            name: "Rahul Sharma", phone: "+919876543210", email: "rahul@example.com",
            source: "salonox_website", source_detail: "Demo request | Business: Glow | City: Pune | Locations: 2",
        });
        expect(config.headers["x-api-key"]).toBe("test-key");
    });

    it("uses the built-in key when CURVELEAD_API_KEY is not set", async () => {
        delete process.env.CURVELEAD_API_KEY;
        post.mockResolvedValue({ data: {} });
        await curveleadService.sendDemoLead(demo);
        expect(post.mock.calls[0][2].headers["x-api-key"]).toMatch(/^clk_/);
    });

    it("does not throw when Curvelead fails, and keeps the key out of the logs", async () => {
        post.mockRejectedValue({ message: "boom", response: { status: 401, data: { message: "Invalid API key" } }, config: { headers: { "x-api-key": "test-key" } } });
        await expect(curveleadService.sendDemoLead(demo)).resolves.toBeUndefined();
        expect(JSON.stringify((logger.error as jest.Mock).mock.calls)).not.toContain("test-key");
    });
});
