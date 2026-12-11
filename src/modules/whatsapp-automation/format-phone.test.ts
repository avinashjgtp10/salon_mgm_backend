import { formatPhone } from "./whatsapp-automation.service";
import { splitInternationalNumber } from "../../config/phoneRules";

describe("WhatsApp number formatting", () => {
    it.each([
        ["9876543210", "+91", "919876543210"],
        ["9198765432", "+91", "919198765432"], // an Indian number that itself starts with 91
        ["919876543210", "+91", "919876543210"], // already full
        ["501234567", "+971", "971501234567"],
        ["971501234567", "+971", "971501234567"],
        ["634224378", "+31", "31634224378"],
        ["9876543210", null, "919876543210"],
        ["09876543210", null, "919876543210"],
        ["00971501234567", null, "971501234567"],
        ["0501234567", "+971", "971501234567"],
    ])("%s with %s -> %s", (phone, code, full) => expect(formatPhone(phone, code)).toBe(full));

    it("splits a full number back into the same parts", () => {
        expect(splitInternationalNumber("919198765432")).toEqual({ dialCode: "+91", national: "9198765432" });
        expect(splitInternationalNumber("12025550123")).toEqual({ dialCode: "+1", national: "2025550123" });
    });
});
