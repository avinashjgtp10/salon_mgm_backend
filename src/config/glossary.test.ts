// The "Do Not Translate" list: listed labels stay English in every language; everything else is translated as before.
import en from "../locales/en.json";
import { applyGlossary, cleanTerms, DEFAULT_GLOSSARY, keepsEnglish } from "./glossary";
import { translator } from "./i18n";

afterEach(() => applyGlossary(DEFAULT_GLOSSARY));

describe("matching", () => {
    it("ignores capitals, plurals and trailing punctuation", () => {
        for (const s of ["Invoice", "invoice", "INVOICES", "Invoice:", "+ Service", "Taxes", "Salaries", "Walk-in", "Search…"]) {
            expect([s, keepsEnglish(s)]).toEqual([s, true]);
        }
    });

    it("leaves sentences, other words and the answer \"No\" to be translated", () => {
        for (const s of ["Your appointment is booked", "Grand Total", "Haircut", "No", "Invoice {{no}}", "", "&", "Save Changes"]) {
            expect([s, keepsEnglish(s)]).toEqual([s, false]);
        }
    });

    it("keeps a label made only of listed words", () => {
        for (const s of ["Tax Invoice", "Add Client", "Gift Card Balance", "Cash / Card", "Cancel Booking?"]) {
            expect([s, keepsEnglish(s)]).toEqual([s, true]);
        }
    });

    it("drops blanks and repeats from a saved list", () => {
        expect(cleanTerms([" Invoice ", "invoice", "", "  ", "Gift   Card"])).toEqual(["Invoice", "Gift Card"]);
    });
});

describe("translator with the list", () => {
    const total = (en as any).receipt.total as string;

    it.each(["hi", "ar", "th"])("keeps a listed label in English in %s", (lang) => {
        expect(translator(lang)("receipt.total")).toBe(total);
        expect(translator(lang)("receipt.grandTotal")).not.toBe("Grand Total");
    });

    it("writes listed words inside a Hindi sentence in English, leaving filled-in names alone", () => {
        const title = translator("hi")("notify.whatsapp.bookingRequest.title", { name: "बुकिंग" });
        expect(title).toBe("Booking अनुरोध: बुकिंग");
        expect(translator("hi")("notify.inventory.low.title")).toBe("Low Stock अलर्ट");
    });

    it("does the same in Arabic, keeping the attached \"the\" in front", () => {
        const title = translator("ar")("notify.whatsapp.bookingRequest.title", { name: "الحجز" });
        expect(title).toContain("Booking");
        expect(title).toContain("الحجز"); // the filled-in name is untouched
        expect(translator("ar")("notify.inventory.low.title")).toContain("Low Stock");
    });

    it("does the same in Chinese, spaced from the Chinese around it", () => {
        const title = translator("zh")("notify.whatsapp.bookingRequest.title", { name: "预约" });
        expect(title).toContain("Booking");
        expect(title).toContain("：预约"); // the filled-in name is untouched
        expect(translator("zh")("notify.invoiceNotGenerated")).toBe("尚未生成 Invoice");
    });

    it("does the same in Korean, leaving filled-in names alone", () => {
        const title = translator("ko")("notify.whatsapp.bookingRequest.title", { name: "예약" });
        expect(title).toContain("Booking");
        expect(title).toContain(": 예약"); // the filled-in name is untouched
    });

    it.each(["ja", "th", "id", "vi", "ms"])("does the same in %s", (lang) => {
        const title = translator(lang)("notify.whatsapp.bookingRequest.title", { name: "{x}" });
        expect(title).toContain("Booking");
        expect(title).toContain("{x}"); // the filled-in name is untouched
        expect(translator(lang)("notify.inventory.low.title")).toContain("Stock");
    });

    it("follows a changed list without new code", () => {
        applyGlossary(["Grand Total"]);
        expect(translator("hi")("receipt.grandTotal")).toBe("Grand Total");
        expect(translator("hi")("receipt.total")).not.toBe(total);
    });
});
