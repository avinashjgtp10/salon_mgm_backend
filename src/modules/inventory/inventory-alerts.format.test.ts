jest.mock("../../config/database", () => ({ __esModule: true, default: { query: jest.fn() } }));
import { formatExpiryDate } from "./inventory-alerts.service";

describe("formatExpiryDate", () => {
    it("shows dd-MM-yyyy", () => expect(formatExpiryDate("2026-12-08")).toBe("08-12-2026"));
    it("ignores a time part", () => expect(formatExpiryDate("2026-01-05T00:00:00.000Z")).toBe("05-01-2026"));
    it("leaves anything else as it came", () => {
        expect(formatExpiryDate("soon")).toBe("soon");
        expect(formatExpiryDate(null)).toBe("");
    });
});
