import { addDays, pickReward, quoteReward, toBillLines, type Bill, type RewardRules } from "./spin-wheel.calc";

const money = (v: number) => String(v);
const rules = (over: Partial<RewardRules>): RewardRules => ({
    kind: "percent", value: 10, value_type: null, service_id: null, product_id: null, item_name: null,
    min_bill: 0, max_discount: null, eligible_service_ids: [], ...over,
});
const bill: Bill = {
    services: toBillLines([{ service_id: "hair", price: 500, quantity: 2 }, { service_id: "spa", price: 1000 }], ["service_id"]),
    products: toBillLines([{ product_id: "oil", price: 400 }], ["product_id"]),
    packages: [], memberships: [],
};

describe("quoteReward", () => {
    it("takes a percentage of the whole bill, up to the maximum", () => {
        expect(quoteReward(rules({}), bill, money)).toEqual({ ok: true, amount: 240 });
        expect(quoteReward(rules({ max_discount: 100 }), bill, money)).toEqual({ ok: true, amount: 100 });
    });
    it("limits a discount to the eligible services", () => {
        expect(quoteReward(rules({ kind: "flat", value: 5000, eligible_service_ids: ["spa"] }), bill, money)).toEqual({ ok: true, amount: 1000 });
    });
    it("frees one unit of the free service, and only when it is on the bill", () => {
        expect(quoteReward(rules({ kind: "free_service", service_id: "hair" }), bill, money)).toEqual({ ok: true, amount: 500 });
        expect(quoteReward(rules({ kind: "free_service", service_id: "nails" }), bill, money).ok).toBe(false);
    });
    it("discounts only the product", () => {
        expect(quoteReward(rules({ kind: "product_discount", product_id: "oil", value: 50, value_type: "percent" }), bill, money)).toEqual({ ok: true, amount: 200 });
    });
    it("needs the minimum bill", () => {
        expect(quoteReward(rules({ min_bill: 5000 }), bill, money).ok).toBe(false);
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
