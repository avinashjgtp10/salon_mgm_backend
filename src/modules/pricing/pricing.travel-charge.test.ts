import { computeBillTotals } from "./pricing.engine";

const gst = [{
    tax_name: "GST", tax_value: 10, inclusive_taxes: false,
    applicable_for: { service: true, product: true, membership: true, packages: true },
}];

const bill = (over: Partial<Parameters<typeof computeBillTotals>[0]> = {}) => computeBillTotals({
    actualAmounts: { service: 1000, packages: 0, product: 0, membership: 0 },
    discountType: "flat", discountValue: 0, taxes: gst, exCharges: 0, tip: 0, travelCharge: 200,
    ...over,
});

describe("home service travel charge", () => {
    it("is added to the service price and taxed, outside the subtotal", () => {
        const r = bill();
        expect(r.subtotal).toBe(1000);
        expect(r.gstAmount).toBe(120);
        expect(r.grandTotal).toBe(1320);
    });

    it("is not reduced by a bill discount, whole-bill included, or by a coupon", () => {
        // 10% of the service and its tax (1,100) = 110; the 220 for travel stays whole.
        expect(bill({ discountType: "percentage", discountValue: 10, discountAppliesTo: ["bill"] }).grandTotal).toBe(1210);
        expect(bill({ couponDiscount: 5000 }).grandTotal).toBe(220);
    });

    it("changes nothing on a salon visit", () => {
        expect(bill({ travelCharge: 0 }).grandTotal).toBe(1100);
        expect(bill({ travelCharge: undefined }).grandTotal).toBe(1100);
    });
});
