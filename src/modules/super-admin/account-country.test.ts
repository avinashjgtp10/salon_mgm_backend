import { accountCountry } from "./account-country";

describe("account country", () => {
    it("saves the chosen country and dial code", () => {
        expect(accountCountry("ae", "+971")).toEqual({ country: "AE", countryCode: "+971" });
        expect(accountCountry("GB", "+44")).toEqual({ country: "GB", countryCode: "+44" });
    });

    it("keeps the old behaviour when no country is sent", () => {
        expect(accountCountry(undefined, undefined)).toEqual({ country: null, countryCode: null });
    });

    it("refuses a country or dial code that billing can't use", () => {
        expect(() => accountCountry("XX", "+1")).toThrow("Select a valid country");
        expect(() => accountCountry("India", "+91")).toThrow("Select a valid country");
        expect(() => accountCountry("IN", "91; DROP")).toThrow("Select a valid country code");
    });
});
