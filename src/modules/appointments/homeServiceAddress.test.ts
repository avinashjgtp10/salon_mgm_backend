jest.mock("../../config/database", () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock("../../config/logger", () => ({ __esModule: true, default: { error: jest.fn() } }));
jest.mock("../notifications/staffNotificationScope", () => ({ ownStaffId: jest.fn() }));

import pool from "../../config/database";
import { ownStaffId } from "../notifications/staffNotificationScope";
import { hideHomeServiceAddress, protectHomeServiceAddress } from "./homeServiceAddress";

const query = pool.query as unknown as jest.Mock;
const ownStaff = ownStaffId as jest.Mock;

const appointment = {
    is_home_service: true, home_service_address: "12 Park Road", staff_id: "s1",
    services: [{ staff_id: "s1", co_staff_ids: ["s2"] }],
};

function respond(user: { userId: string; role: string; salonId: string }, body: unknown): Promise<any> {
    return new Promise((resolve) => {
        const res: any = { json: (sent: unknown) => { resolve(sent); return res; } };
        hideHomeServiceAddress({ user } as any, res, () => res.json(body));
    });
}

const staff = { userId: "u1", role: "staff", salonId: "salon" };
const asStaff = (roleName: string | null, staffId: string) => {
    query.mockResolvedValue({ rows: roleName ? [{ name: roleName }] : [] });
    ownStaff.mockResolvedValue(staffId);
};

beforeEach(() => jest.clearAllMocks());

describe("home service address privacy", () => {
    it("shows it to the owner", async () => {
        const sent = await respond({ ...staff, role: "salon_owner" }, { data: appointment });
        expect(sent.data.home_service_address).toBe("12 Park Road");
    });

    it.each(["Manager", "Receptionist", "Front Desk"])("shows it to a %s", async (role) => {
        asStaff(role, "other");
        const sent = await respond(staff, { data: appointment });
        expect(sent.data.home_service_address).toBe("12 Park Road");
    });

    it.each(["s1", "s2"])("shows it to assigned staff %s", async (id) => {
        asStaff("Staff", id);
        const sent = await respond(staff, { data: appointment });
        expect(sent.data.home_service_address).toBe("12 Park Road");
    });

    it("hides it from other staff, in lists too, without altering the original", async () => {
        asStaff("Staff", "s9");
        const sent = await respond(staff, { data: { data: [appointment] } });
        expect(sent.data.data[0]).toMatchObject({ home_service_address: null, home_service_address_hidden: true });
        expect(appointment.home_service_address).toBe("12 Park Road");
    });

    it("hides it when the check fails", async () => {
        query.mockRejectedValue(new Error("db down"));
        const sent = await respond(staff, { data: appointment });
        expect(sent.data.home_service_address).toBeNull();
    });

    it("drops an address update from staff who can't see it", async () => {
        asStaff("Staff", "s9");
        query.mockResolvedValueOnce({ rows: [{ name: "Staff" }] }).mockResolvedValueOnce({ rows: [appointment] });
        const req: any = { user: staff, params: { id: "a1" }, body: { home_service_address: null, notes: "x" } };
        await protectHomeServiceAddress(req, {} as any, () => {});
        expect(req.body).toEqual({ notes: "x" });
    });
});
