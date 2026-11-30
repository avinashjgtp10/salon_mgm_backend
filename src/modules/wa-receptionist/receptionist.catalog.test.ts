import { findService, searchServices, servicesForQuestion, topCategories } from "./receptionist.catalog";

const s = (name: string, category_name = "Other", booking_count = 0) => ({ name, category_name, booking_count });
const menu = [
    s("Balayage", "Hair Colour", 4), s("Haircut Men", "Hair", 90), s("Haircut Women", "Hair", 60), s("Hair Spa", "Hair", 10),
    s("Instant Glow Facial Women", "Facial", 30), s("Jeannot Facial", "Facial", 5), s("Face Cleanup Women", "Facial", 50), s("Back Massage", "Massage", 20),
];
const names = (list: Array<{ name: string }>) => list.map((x) => x.name);
const one = (request: string) => {
    const found = findService(menu, request);
    return found.kind === "one" ? found.service.name : found.kind;
};

describe("finding a service", () => {
    it.each([
        ["balayage", "Balayage"], ["hey, do you do balayage?", "Balayage"], ["balyage", "Balayage"], ["back massage please", "Back Massage"],
        ["glow facial", "Instant Glow Facial Women"], ["hair spa", "Hair Spa"], ["mens haircut", "Haircut Men"], ["womens hair cut", "Haircut Women"],
    ])("%s -> %s", (request, name) => expect(one(request)).toBe(name));

    it("offers the matches, most booked first, when more than one fits", () => {
        const found = findService(menu, "haircut");
        expect(found.kind === "many" && names(found.services)).toEqual(["Haircut Men", "Haircut Women"]);
        const facials = findService(menu, "facial");
        expect(facials.kind === "many" && names(facials.services)).toEqual(["Instant Glow Facial Women", "Jeannot Facial", "Face Cleanup Women"]);
    });

    it("never picks by itself on a partial match", () => {
        expect(findService(menu, "gold facial")).toMatchObject({ kind: "many" });
    });

    it("finds nothing for something unrelated or empty", () => {
        expect(one("car wash")).toBe("none");
        expect(one("I want to book an appointment")).toBe("none");
    });

    it("asks which one when two share a name", () => {
        expect(findService([s("Threading"), s("Threading")], "threading")).toMatchObject({ kind: "many" });
    });

    it("stays quick and exact with thousands of services", () => {
        const big = [...Array.from({ length: 3000 }, (_, i) => s(`Treatment ${i} Package`, "Treatments")), ...menu];
        const started = Date.now();
        const found = findService(big, "balayage");
        expect(found.kind === "one" && found.service.name).toBe("Balayage");
        expect(searchServices(big, "treatment").full.length).toBe(3000);
        expect(Date.now() - started).toBeLessThan(1500);
    });
});

describe("what the model is given", () => {
    const big = [...Array.from({ length: 100 }, (_, i) => s(`Treatment ${i}`)), ...menu];

    it("sends everything when it fits", () => {
        expect(servicesForQuestion(menu, ["how much is balayage"], 60)).toBe(menu);
    });

    it("puts the asked-about service first, even from the end of a long list", () => {
        const given = servicesForQuestion(big, ["how much is balayage?"], 60);
        expect(given).toHaveLength(60);
        expect(given[0].name).toBe("Balayage");
    });
});

describe("example categories", () => {
    it("lists the most booked, without 'Other'", () => {
        expect(topCategories([...menu, s("Misc", "Other", 999)], 3)).toEqual(["Hair", "Facial", "Massage"]);
    });
});
