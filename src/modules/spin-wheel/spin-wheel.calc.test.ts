import { addDays, pickReward, quoteReward, toBillLines, type Bill, type RewardRules } from "./spin-wheel.calc";

const money = (v: number) => String(v);
const rules = (over: Partial<RewardRules>): RewardRules => ({
    kind: "percent", value: 10, applies_to: "bill", item_ids: [], item_name: null,
    min_bill: 0, max_discount: null, ...over,
});
const bill: Bill = {
    services: toBillLines([{ service_id: "hair", price: 500, quantity: 2 }, { service_id: "spa", price: 1000 }], ["service_id"]),
    products: toBillLines([{ product_id: "oil", price: 400 }], ["product_id"]),
    packages: toBillLines([{ package_id: "bridal", price: 3000 }], ["package_id"]),
    memberships: toBillLines([{ membership_id: "gold", price: 2000 }], ["membership_id"]),
};

describe("quoteReward", () => {
    it("takes a percentage of the whole bill, up to the maximum", () => {
        expect(quoteReward(rules({}), bill, money)).toEqual({ ok: true, amount: 740 });
        expect(quoteReward(rules({ max_discount: 100 }), bill, money)).toEqual({ ok: true, amount: 100 });
    });
    it("limits a discount to the chosen items", () => {
        expect(quoteReward(rules({ kind: "flat", value: 5000, applies_to: "service", item_ids: ["spa"] }), bill, money)).toEqual({ ok: true, amount: 1000 });
        expect(quoteReward(rules({ value: 50, applies_to: "product", item_ids: ["oil"] }), bill, money)).toEqual({ ok: true, amount: 200 });
        expect(quoteReward(rules({ value: 10, applies_to: "package", item_ids: ["bridal"] }), bill, money)).toEqual({ ok: true, amount: 300 });
        expect(quoteReward(rules({ value: 25, applies_to: "membership", item_ids: ["gold"] }), bill, money)).toEqual({ ok: true, amount: 500 });
    });
    it("takes any item of the type when none is chosen", () => {
        expect(quoteReward(rules({ applies_to: "service" }), bill, money)).toEqual({ ok: true, amount: 200 });
    });
    it("says what to add when the item is not on the bill", () => {
        expect(quoteReward(rules({ applies_to: "membership", item_ids: ["silver"], item_name: "Silver" }), bill, money))
            .toEqual({ ok: false, reason: "Add Silver to the bill to use this reward" });
    });
    it("frees one unit of the free item, and only when it is on the bill", () => {
        expect(quoteReward(rules({ kind: "free_item", applies_to: "service", item_ids: ["hair"] }), bill, money)).toEqual({ ok: true, amount: 500 });
        expect(quoteReward(rules({ kind: "free_item", applies_to: "package", item_ids: ["bridal"] }), bill, money)).toEqual({ ok: true, amount: 3000 });
        expect(quoteReward(rules({ kind: "free_item", applies_to: "service", item_ids: ["nails"] }), bill, money).ok).toBe(false);
    });
    it("needs the minimum bill", () => {
        expect(quoteReward(rules({ min_bill: 50000 }), bill, money).ok).toBe(false);
    });
    it("ignores services covered by a package", () => {
        const covered: Bill = { services: [{ itemId: "hair", amount: 500, qty: 1, isPackageService: true }], products: [], packages: [], memberships: [] };
        expect(quoteReward(rules({}), covered, money).ok).toBe(false);
    });
});

describe("pickReward", () => {
    const slices = [
        { id: "a", probability: 50, stock: 1, won_count: 1 },
        { id: "b", probability: 25, stock: null, won_count: 9 },
        { id: "c", probability: 25, stock: 5, won_count: 0 },
    ];
    it("leaves sold-out slices out and shares their chance", () => {
        expect(pickReward(slices, 0)?.id).toBe("b");
        expect(pickReward(slices, 0.75)?.id).toBe("c");
    });
    it("returns nothing when everything is claimed", () => {
        expect(pickReward([slices[0]])).toBeNull();
    });
});

it("adds days across a month end", () => {
    expect(addDays("2026-01-31", 1)).toBe("2026-02-01");
});
