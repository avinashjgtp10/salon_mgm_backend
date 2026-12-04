import { publicReviewerName, summariseRating } from "./publicSalonProfile";

describe("public salon profile", () => {
    it("shows no rating when there are no visible reviews", () => {
        expect(summariseRating({ 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 })).toBeNull();
        expect(summariseRating({})).toBeNull();
    });

    it("averages the visible reviews to one decimal", () => {
        expect(summariseRating({ 5: 2, 4: 1 })).toEqual({ average: 4.7, count: 3 });
    });

    it("publishes only a first name, never a number or e-mail saved as one", () => {
        expect(publicReviewerName("Asha Patil")).toBe("Asha");
        expect(publicReviewerName("9876543210")).toBe("Guest");
        expect(publicReviewerName("a@example.com")).toBe("Guest");
        expect(publicReviewerName("  ")).toBe("Guest");
    });
});
