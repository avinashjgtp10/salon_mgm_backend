jest.mock("../../config/database", () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock("../../config/logger", () => ({ __esModule: true, default: { error: jest.fn() } }));
jest.mock("../notifications/staffNotificationScope", () => ({ ownStaffId: jest.fn().mockResolvedValue("s1") }));

import pool from "../../config/database";
import { managersOnlyClientAddresses } from "./clientAddressPrivacy";
import { protectHomeServiceHandoff, protectHomeServiceStaff } from "../appointments/homeServiceAddress";
import { protectEnquiryAddress, homeAddressLine } from "../enquiries/enquiryAddressPrivacy";

const query = pool.query as unknown as jest.Mock;
const staff = { userId: "u1", role: "staff", salonId: "salon" };
const owner = { ...staff, role: "salon_owner" };
const client = { id: "c1", full_name: "Meera", addresses: [{ type: "home", address_line1: "12 Park Road" }] };

/** The role lookup returns `roleName`; any other query returns `saved`. */
const db = (roleName: string, saved?: unknown) =>
    query.mockImplementation(async (sql: string) => ({ rows: /JOIN roles/.test(sql) ? [{ name: roleName }] : saved ? [saved] : [] }));

async function respond(req: any, body: unknown): Promise<any> {
    let sent!: (v: unknown) => void;
    const result = new Promise((resolve) => { sent = resolve; });
    const res: any = { json: (v: unknown) => { sent(v); return res; } };
    await managersOnlyClientAddresses(req, res, () => res.json(body));
    return result;
}
const run = (guard: any, req: any) => new Promise<any>((resolve) => { guard(req, {}, (err?: unknown) => resolve(err)); });

beforeEach(() => jest.clearAllMocks());

describe("client profile addresses", () => {
    it.each(["Manager", "Receptionist"])("shows them to a %s", async (role) => {
        db(role);
        expect((await respond({ user: staff, method: "GET" }, { data: client })).data.addresses).toHaveLength(1);
    });

    it("hides them from other staff, in lists too, without altering the original", async () => {
        db("Staff");
        const sent = await respond({ user: staff, method: "GET" }, { data: { items: [client] } });
        expect(sent.data.items[0]).toMatchObject({ addresses: [], addresses_hidden: true });
        expect(client.addresses).toHaveLength(1);
    });

    it("stops other staff replacing saved addresses, but lets the owner", async () => {
        db("Staff");
        const req: any = { user: staff, method: "PATCH", body: { addresses: [], first_name: "M" } };
        await managersOnlyClientAddresses(req, { json: jest.fn() } as any, () => {});
        expect(req.body).toEqual({ first_name: "M" });

        const mine: any = { user: owner, method: "PATCH", body: { addresses: [] } };
        await managersOnlyClientAddresses(mine, { json: jest.fn() } as any, () => {});
        expect(mine.body).toHaveProperty("addresses");
    });
});

describe("who is on a home service", () => {
    const saved = { is_home_service: true, staff_id: "s1", services: [{ staff_id: "s1" }], package_items: [], membership_items: [] };
    const update = (body: unknown, user = staff) => ({ user, params: { id: "a1" }, body });

    it("lets staff save the same people again, with other changes", async () => {
        db("Staff", saved);
        expect(await run(protectHomeServiceStaff, update({ staff_id: "s1", services: [{ staff_id: "s1", price: 900 }], notes: "x" }))).toBeUndefined();
    });

    it.each([
        ["replace the staff", { staff_id: "s2", services: [{ staff_id: "s2" }] }],
        ["add themselves to a second service", { services: [{ staff_id: "s1" }, { staff_id: "s2" }] }],
        ["join a shared service", { services: [{ staff_id: "s1", co_staff_ids: ["s2"] }] }],
    ])("refuses staff who %s", async (_name, body) => {
        db("Staff", saved);
        expect(await run(protectHomeServiceStaff, update(body))).toMatchObject({ statusCode: 403 });
    });

    it("lets a receptionist change them, and anyone change a salon booking", async () => {
        db("Receptionist", saved);
        expect(await run(protectHomeServiceStaff, update({ staff_id: "s2" }))).toBeUndefined();
        db("Staff", { ...saved, is_home_service: false });
        expect(await run(protectHomeServiceStaff, update({ staff_id: "s2" }))).toBeUndefined();
    });

    it("refuses a handoff by other staff", async () => {
        db("Staff", saved);
        expect(await run(protectHomeServiceHandoff, update({ to_staff_id: "s2" }))).toMatchObject({ statusCode: 403 });
    });

    it("refuses staff assigning a home service enquiry, even the one already assigned to them", async () => {
        db("Staff", { staff_id: "s1", notes: homeAddressLine("12 Park Road, Pune") });
        expect(await run(protectEnquiryAddress, update({ staff_id: "s2" }))).toMatchObject({ statusCode: 403 });
        expect(await run(protectEnquiryAddress, update({ staff_id: "s1" }))).toBeUndefined();
    });

    it("leaves other enquiries alone", async () => {
        db("Staff", { staff_id: null, notes: "Wants a haircut" });
        expect(await run(protectEnquiryAddress, update({ staff_id: "s2" }))).toBeUndefined();
    });
});
