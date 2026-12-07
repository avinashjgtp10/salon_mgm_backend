// Consumable usage can be larger than the stock. Only what really left stock may ever come back.
import { returnableOnReduce, shareDeducted } from "./usage-stock";

describe("what each line really took", () => {
    it("shares a short stock among the lines in order", () => {
        expect(shareDeducted([100], 30)).toEqual([30]);
        expect(shareDeducted([20, 25], 30)).toEqual([20, 10]);
        expect(shareDeducted([20, 25], 0)).toEqual([0, 0]);
        expect(shareDeducted([20, 25], 90)).toEqual([20, 25]);
        expect(shareDeducted([2.5], 0.375)).toEqual([0.375]);
        expect(shareDeducted([5], -2)).toEqual([0]);
    });
});

describe("what lowering a usage may give back", () => {
    it("gives nothing while the new usage still covers everything taken", () => {
        expect(returnableOnReduce({ used: 100, held: 30 }, 40)).toBe(0);
    });
    it("gives back only the part no longer covered", () => {
        expect(returnableOnReduce({ used: 60, held: 30 }, 50)).toBe(20);
        expect(returnableOnReduce({ used: 100, held: 30 }, 100)).toBe(30);
    });
    it("gives back the whole reduction when there was enough stock", () => {
        expect(returnableOnReduce({ used: 20, held: 20 }, 5)).toBe(5);
    });
    it("gives nothing when nothing is held (unknown older records, or already returned)", () => {
        expect(returnableOnReduce({ used: 100, held: 0 }, 100)).toBe(0);
        expect(returnableOnReduce({ used: 0, held: 0 }, 10)).toBe(0);
    });
});
