import { canCancel, GIFT_CODE_RE, giftCardState, isRecipient, makeGiftCode } from "./gift-cards.rules";

describe("gift card rules", () => {
    it("makes readable codes", () => {
        for (let i = 0; i < 50; i++) expect(makeGiftCode()).toMatch(GIFT_CODE_RE);
    });

    it("keeps a card usable through its expiry day", () => {
        expect(giftCardState({ status: "active", expires_at: "2026-12-04" }, "2026-12-04")).toBe("active");
        expect(giftCardState({ status: "active", expires_at: "2026-12-04" }, "2026-12-05")).toBe("expired");
        expect(giftCardState({ status: "active", expires_at: null }, "2030-01-01")).toBe("active");
        expect(giftCardState({ status: "redeemed", expires_at: "2020-01-01" }, "2026-12-04")).toBe("redeemed");
    });

    const card = { recipient_phone: "9823012345", recipient_dial_code: "+91" };

    it("works only for the recipient's number", () => {
        expect(isRecipient(card, { phone_number: "9823012345", phone_country_code: "+91" })).toBe(true);
        expect(isRecipient(card, { phone_number: "+91 98230 12345", phone_country_code: null })).toBe(true);
        expect(isRecipient(card, { phone_number: "9823012346", phone_country_code: "+91" })).toBe(false);
        expect(isRecipient(card, { phone_number: "9823012345", phone_country_code: "+971" })).toBe(false);
        expect(isRecipient(card, { phone_number: "", phone_country_code: "+91" })).toBe(false);
    });

    it("cancels only an unused card on its sale day", () => {
        expect(canCancel({ status: "active", sold_day: "2026-12-04" }, "2026-12-04")).toBe(true);
        expect(canCancel({ status: "active", sold_day: "2026-12-03" }, "2026-12-04")).toBe(false);
        expect(canCancel({ status: "redeemed", sold_day: "2026-12-04" }, "2026-12-04")).toBe(false);
    });
});
