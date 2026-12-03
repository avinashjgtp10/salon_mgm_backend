// Changing a billed appointment's client must move the bill, or refuse without touching anything.

jest.mock("../../config/database", () => ({ __esModule: true, default: { connect: jest.fn() } }));

import pool from "../../config/database";
import { transferBillToClient } from "./bill-client-transfer";

const query = jest.fn();
const release = jest.fn();
(pool.connect as jest.Mock).mockResolvedValue({ query, release });

type Bill = {
    payments?: object[]; sales?: object[]; packages?: object[]; memberships?: object[];
    membershipItems?: object[]; points?: number; canTakePoints?: boolean;
    referral?: boolean; packageInUse?: boolean; targetExists?: boolean;
};

const payment = { id: "pay-1", ewallet_used: "0", membership_wallet_used: "0", membership_discount_used: "0", reward_points_used: "0", referral_credit_used: "0", package_used: "0" };

function bill(b: Bill = {}) {
    query.mockReset();
    query.mockImplementation(async (sql: string) => {
        const rows = (r: object[] = []) => ({ rows: r, rowCount: r.length });
        if (sql.includes("FROM appointments WHERE id")) return rows([{ client_id: "old", sale_id: null, membership_items: b.membershipItems ?? [] }]);
        if (sql.includes("FROM payments WHERE appointment_id = $1 FOR UPDATE")) return rows(b.payments ?? [payment]);
        if (sql.includes("FROM sales WHERE")) return rows(b.sales ?? [{ id: "sale-1", referral_source: null }]);
        if (sql.startsWith("SELECT id FROM client_packages")) return rows(b.packages);
        if (sql.startsWith("SELECT id FROM client_memberships")) return rows(b.memberships);
        if (sql.includes("FROM clients WHERE id")) return rows(b.targetExists === false ? [] : [{ name: "Asha ", phone_number: "99", email: null }]);
        if (sql.includes("FROM referral_ledger")) return rows(b.referral ? [{}] : []);
        if (sql.includes("FROM client_package_session_history")) return rows(b.packageInUse ? [{}] : []);
        if (sql.includes("SUM(points)")) return rows([{ points: String(b.points ?? 0) }]);
        if (sql.includes("reward_points_balance >= $1")) return { rows: [], rowCount: b.canTakePoints === false ? 0 : 1 };
        return rows();
    });
}

const move = (toClientId: string | null = "new") => transferBillToClient({ appointmentId: "appt-1", salonId: "salon-1", toClientId });
const ran = (start: string) => query.mock.calls.filter(([sql]) => sql.startsWith(start));
const updates = () => ran("UPDATE");

describe("transferBillToClient", () => {
    it("moves payments, sale, packages and the appointment, then commits", async () => {
        bill({ packages: [{ id: "pkg-1" }] });
        await expect(move()).resolves.toBe(true);
        expect(ran("UPDATE payments")[0][1]).toEqual(["appt-1", "new"]);
        expect(ran("UPDATE sales")[0][1]).toEqual([["sale-1"], "new"]);
        expect(ran("UPDATE client_packages")[0][1]).toEqual(["new", "Asha", "99", null, ["pkg-1"]]);
        expect(ran("UPDATE appointments")[0][1]).toEqual(["appt-1", "new"]);
        expect(ran("COMMIT")).toHaveLength(1);
    });

    it("moves earned reward points and their ledger rows", async () => {
        bill({ points: 1599 });
        await move();
        const balances = ran("UPDATE clients").map(([, params]) => params);
        expect(balances).toEqual([[1599, "old"], [1599, "new"]]);
        expect(ran("UPDATE reward_points_ledger")[0][1]).toEqual([["pay-1"], "old", "new"]);
    });

    it("does nothing when the appointment has no bill", async () => {
        bill({ payments: [], sales: [] });
        await expect(move()).resolves.toBe(false);
        expect(updates()).toEqual([]);
    });

    it.each([
        ["wallet was used", { payments: [{ ...payment, ewallet_used: "50" }] }],
        ["points were redeemed", { payments: [{ ...payment, reward_points_used: "10" }] }],
        ["a referral reward was given", { referral: true }],
        ["a package is in use", { packageInUse: true }],
        ["a membership can't be traced to the bill", { membershipItems: [{ name: "Gold" }] }],
    ])("refuses and changes nothing when %s", async (_label, b) => {
        bill(b);
        await expect(move()).rejects.toMatchObject({ statusCode: 409 });
        expect(updates()).toEqual([]);
        expect(ran("ROLLBACK")).toHaveLength(1);
    });

    it("refuses when the earned points are already spent", async () => {
        bill({ points: 100, canTakePoints: false });
        await expect(move()).rejects.toMatchObject({ statusCode: 409 });
        expect(ran("UPDATE payments")).toEqual([]);
        expect(ran("COMMIT")).toEqual([]);
    });

    it("refuses removing the client from a billed appointment", async () => {
        bill();
        await expect(move(null)).rejects.toMatchObject({ statusCode: 409 });
    });

    it("returns 404 for a client from another salon", async () => {
        bill({ targetExists: false });
        await expect(move()).rejects.toMatchObject({ statusCode: 404 });
        expect(updates()).toEqual([]);
    });
});
