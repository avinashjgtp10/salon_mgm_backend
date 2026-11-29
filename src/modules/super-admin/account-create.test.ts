// Super Admin "Create Account" from the service down to the SQL, with a stand-in database: nothing real is written.
const queries: { sql: string; params: any[] }[] = [];
const client = {
    query: jest.fn(async (sql: string, params: any[] = []) => {
        queries.push({ sql, params });
        if (/INSERT INTO users/.test(sql)) return { rows: [{ id: "u1", first_name: params[0], email: params[2], role: params[5] }] };
        if (/INSERT INTO salons/.test(sql)) return { rows: [{ id: "s1", owner_id: params[0], business_name: params[1], country: params[4] }] };
        return { rows: [] };
    }),
    release: jest.fn(),
};
jest.mock("../../config/database", () => ({ __esModule: true, default: { connect: async () => client, query: jest.fn(async () => ({ rows: [] })) }, safeQuery: jest.fn() }));
jest.mock("../utils/email.service", () => ({ emailService: { sendAccountCreatedEmail: jest.fn(async () => undefined) } }));
const defaults = jest.fn(async () => undefined);
jest.mock("../salons/salons.service", () => ({ applyRegionalDefaults: defaults }));

import { superAdminService } from "./super-admin.service";

const owner = { first_name: "Asha", email: "Asha@Glow.test", password: "Secret123", role: "salon_owner", business_name: "Glow", phone: "501234567" };
const insert = (table: string) => queries.find((q) => new RegExp(`INSERT INTO ${table}`).test(q.sql))!;

beforeEach(() => { queries.length = 0; defaults.mockClear(); });

describe("Super Admin create account", () => {
    it("saves the country and dial code on the account and the salon, then applies that country's settings", async () => {
        const result: any = await superAdminService.createUser({ ...owner, country: "AE", country_code: "+971" });
        expect(insert("users").sql).toMatch(/phone, role, country, country_code, is_active/);
        expect(insert("users").params.slice(4, 8)).toEqual(["501234567", "salon_owner", "AE", "+971"]);
        expect(insert("salons").params[4]).toBe("AE");
        expect(defaults).toHaveBeenCalledWith(expect.objectContaining({ id: "s1", country: "AE" }), {});
        expect(result.salon).toBeUndefined();
    });

    it("creates the account even if applying the country settings fails", async () => {
        defaults.mockRejectedValueOnce(new Error("TEST failure"));
        await expect(superAdminService.createUser({ ...owner, country: "GB", country_code: "+44" })).resolves.toMatchObject({ id: "u1" });
    });

    it("creates no salon or salon settings for a role without a salon, but still saves its country", async () => {
        await superAdminService.createUser({ ...owner, role: "staff", business_name: undefined, country: "IN", country_code: "+91" });
        expect(insert("users").params.slice(6, 8)).toEqual(["IN", "+91"]);
        expect(insert("salons")).toBeUndefined();
        expect(defaults).not.toHaveBeenCalled();
    });

    it("writes nothing when the country is not one billing knows", async () => {
        await expect(superAdminService.createUser({ ...owner, country: "XX" })).rejects.toThrow("Select a valid country");
        expect(queries).toHaveLength(0);
    });
});
