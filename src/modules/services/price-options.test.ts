import { applyPriceOption, validatePriceOptions, withBaseFromOptions } from "./price-options";

const options = [{ duration: 120, price: 10, home_price: 14 }, { duration: 60, price: 5, home_price: 7 }];

describe("price options", () => {
    it("accepts none, and refuses one option, repeats and bad numbers", () => {
        expect(() => validatePriceOptions(undefined)).not.toThrow();
        expect(() => validatePriceOptions([])).not.toThrow();
        expect(() => validatePriceOptions(options)).not.toThrow();
        expect(() => validatePriceOptions([options[0]])).toThrow();
        expect(() => validatePriceOptions([options[0], options[0]])).toThrow();
        expect(() => validatePriceOptions([options[0], { duration: 30, price: 0 }])).toThrow();
    });

    it("copies the shortest option into the single price, duration and home price", () => {
        expect(withBaseFromOptions<any>({ price_options: options }, true))
            .toMatchObject({ price: 5, duration: 60, home_service_price: 7 });
        expect(withBaseFromOptions<any>({ price_options: options }, false).price_options[0].home_price).toBeNull();
        expect(() => withBaseFromOptions<any>({ price_options: [options[0], { duration: 60, price: 5 }] }, true)).toThrow();
        expect(withBaseFromOptions<any>({ price: 9 }, false)).toEqual({ price: 9 });
    });

    it("prices a booking at the chosen length", () => {
        const service = { price: "5.00", duration: 60, price_options: options };
        expect(applyPriceOption(service, 120)).toMatchObject({ price: 10, duration: 120, home_service_price: 14 });
        expect(applyPriceOption(service)).toMatchObject({ price: 5, duration: 60 });
        expect(() => applyPriceOption(service, 90)).toThrow();
        const plain = { price: "5.00", duration: 60, price_options: [] };
        expect(applyPriceOption(plain)).toBe(plain);
        expect(() => applyPriceOption(plain, 120)).toThrow();
    });
});
