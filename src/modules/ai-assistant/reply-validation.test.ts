import { isDegenerateReply } from "./reply-validation";

describe("isDegenerateReply", () => {
    it.each([
        "Yes.",
        "You have 12 new clients this month.",
        "Today there are 5 bookings.",
        "आज की कमाई ₹4,500 है।",
        "إجمالي المبيعات اليوم 500 درهم",
        "₹4,500",
    ])("accepts a real answer: %s", (reply) => {
        expect(isDegenerateReply(reply)).toBe(false);
    });

    it.each(["!!!!!!!!!!", "…", "- - - -", "ab".repeat(20), "a a a ".repeat(10)])("rejects a stuck reply: %s", (reply) => {
        expect(isDegenerateReply(reply)).toBe(true);
    });

    it("leaves empty and non-text values to the caller", () => {
        expect(isDegenerateReply("   ")).toBe(false);
        expect(isDegenerateReply(null)).toBe(false);
    });
});
