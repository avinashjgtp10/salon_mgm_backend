jest.mock("../../config/database", () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock("../../config/logger", () => ({ __esModule: true, default: { error: jest.fn() } }));
jest.mock("../notifications/staffNotificationScope", () => ({ ownStaffId: jest.fn() }));

import pool from "../../config/database";
import { ownStaffId } from "../notifications/staffNotificationScope";
import {
    HIDDEN_ADDRESS_LINE, hideEnquiryAddress, homeAddressLine, keepSavedAddress, protectEnquiryAddress, redactNotes,
} from "./enquiryAddressPrivacy";

const query = pool.query as unknown as jest.Mock;
const ownStaff = ownStaffId as jest.Mock;

const notes = ["HOME SERVICE", homeAddressLine("Flat 4,\nPark Road,\nPune"), "Preferred: 2026-12-03 15:00"].join("\n");
const enquiry = { id: "e1", staff_id: "s1", notes };
const staff = { userId: "u1", role: "staff", salonId: "salon" };

const asStaff = (roleName: string, staffId: string) => {
    query.mockResolvedValue({ rows: [{ name: roleName }] });
    ownStaff.mockResolvedValue(staffId);
};
function respond(user: typeof staff, body: unknown): Promise<any> {
    return new Promise((resolve) => {
        const res: any = { json: (sent: unknown) => { resolve(sent); return res; } };
        hideEnquiryAddress({ user } as any, res, () => res.json(body));
    });
}

beforeEach(() => jest.clearAllMocks());

describe("enquiry home address privacy", () => {
    it("keeps a multi-line address on one line, so none of it can slip through", () => {
        expect(notes).toContain("Home address: Flat 4, Park Road, Pune");
        const hidden = redactNotes(notes);
        expect(hidden).not.toMatch(/Park Road|Pune|Flat 4/);
        expect(hidden).toContain("Preferred: 2026-12-03 15:00");
    });

    it.each(["salon_owner", "admin"])("shows it to the %s", async (role) => {
        const sent = await respond({ ...staff, role }, { data: [enquiry] });
        expect(sent.data[0].notes).toBe(notes);
    });

    it.each(["Manager", "Receptionist"])("shows it to a %s", async (role) => {
        asStaff(role, "s9");
        expect((await respond(staff, { data: enquiry })).data.notes).toBe(notes);
    });

    it("shows it to the assigned staff member", async () => {
        asStaff("Staff", "s1");
        expect((await respond(staff, { data: enquiry })).data.notes).toBe(notes);
    });

    it("hides it from other staff, in lists and report rows, without altering the original", async () => {
        asStaff("Staff", "s9");
        const sent = await respond(staff, { data: { rows: [{ enquiry_id: "e1", staff_id: null, notes }] } });
        expect(sent.data.rows[0].notes).toContain(HIDDEN_ADDRESS_LINE);
        expect(sent.data.rows[0].notes).not.toContain("Park Road");
        expect(enquiry.notes).toBe(notes);
    });

    it("hides it when the check fails", async () => {
        query.mockRejectedValue(new Error("db down"));
        expect((await respond(staff, { data: enquiry })).data.notes).not.toContain("Park Road");
    });

    it("keeps the saved address through other edits, removal or a made-up replacement", () => {
        const line = homeAddressLine("Flat 4, Park Road, Pune");
        expect(keepSavedAddress(`${redactNotes(notes)}\nCalled back`, notes)).toBe(`${notes}\nCalled back`);
        expect(keepSavedAddress("Called back", notes)).toBe(`Called back\n${line}`);
        expect(keepSavedAddress("", notes)).toBe(line);
        expect(keepSavedAddress("Home address: somewhere else", notes)).toBe(line);
    });

    it("applies that to an update from staff who can't see it", async () => {
        ownStaff.mockResolvedValue("s9");
        query.mockResolvedValueOnce({ rows: [{ name: "Staff" }] }).mockResolvedValueOnce({ rows: [enquiry] });
        const req: any = { user: staff, params: { id: "e1" }, body: { notes: "", status: "Contacted" } };
        await protectEnquiryAddress(req, {} as any, () => {});
        expect(req.body).toEqual({ notes: homeAddressLine("Flat 4, Park Road, Pune"), status: "Contacted" });
    });
});
