const query = jest.fn();
const purchase = jest.fn();
jest.mock("../../config/database", () => ({ __esModule: true, default: { query: (...a: unknown[]) => query(...a) } }));
jest.mock("../../config/logger", () => ({ __esModule: true, default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));
jest.mock("./client-memberships.service", () => ({ clientMembershipsService: { purchase: (...a: unknown[]) => purchase(...a) } }));

import { AppError } from "../../middleware/error.middleware";
import { MAX_BULK_ROWS, bulkAssignMemberships } from "./client-memberships.bulk";
import { lookupClientsByPhones } from "../clients/clients.phone-lookup";

const CLIENT = "11111111-1111-1111-1111-111111111111";
const OTHER = "22222222-2222-2222-2222-222222222222";
const PLAN = "33333333-3333-3333-3333-333333333333";
const row = (over: Record<string, unknown> = {}) => ({ clientId: CLIENT, membershipId: PLAN, membershipName: "Gold", expiresAt: "2027-12-31", ...over });

beforeEach(() => {
    query.mockReset();
    purchase.mockReset();
    query.mockImplementation(async (sql: string) => ({ rows: [{ id: sql.includes("FROM clients") ? CLIENT : PLAN }] }));
    purchase.mockResolvedValue({});
});

describe("bulk assign", () => {
    it("checks ownership once for the whole batch and assigns every row", async () => {
        const { results } = await bulkAssignMemberships("salon", [row(), row(), row()]);
        expect(results.every((r) => r.ok)).toBe(true);
        expect(query).toHaveBeenCalledTimes(2);
        expect(purchase).toHaveBeenCalledTimes(3);
    });

    it("never records a sale, whatever the request says", async () => {
        await bulkAssignMemberships("salon", [row({ silent: false, pricePaid: 5000, paymentMethod: "cash" })]);
        expect(purchase.mock.calls[0][1]).toMatchObject({ silent: true, pricePaid: 0, paymentMethod: "complimentary" });
    });

    it("fails only the bad rows", async () => {
        purchase.mockRejectedValueOnce(new AppError(400, "Loyalty memberships cannot be sold", "X")).mockRejectedValueOnce(new Error("duplicate key in table"));
        const { results } = await bulkAssignMemberships("salon", [row(), row(), row({ clientId: OTHER }), row({ expiresAt: "" }), row()]);
        expect(results.map((r) => r.error ?? "ok")).toEqual(["Loyalty memberships cannot be sold", "Assign failed", "Client not found", "Expiry date is required", "ok"]);
    });

    it("refuses an empty or oversized batch", async () => {
        await expect(bulkAssignMemberships("salon", [])).rejects.toThrow("non-empty");
        await expect(bulkAssignMemberships("salon", Array(MAX_BULK_ROWS + 1).fill(row()))).rejects.toThrow("at most");
        expect(purchase).not.toHaveBeenCalled();
    });
});

describe("phone lookup", () => {
    it("matches all numbers in one query", async () => {
        query.mockResolvedValue({ rows: [{ id: CLIENT, first_name: "Asha", last_name: "Rao", phone_number: "9876543210", phone_key: "9876543210" }] });
        const matches = await lookupClientsByPhones("salon", ["+91 98765 43210", "9876543210", "9123456780"]);
        expect(query).toHaveBeenCalledTimes(1);
        expect(query.mock.calls[0][1]).toEqual(["salon", ["9876543210", "9123456780"]]);
        expect(matches).toEqual([{ key: "9876543210", id: CLIENT, name: "Asha Rao" }]);
    });

    it("refuses a missing list", async () => {
        await expect(lookupClientsByPhones("salon", undefined)).rejects.toThrow("non-empty");
    });
});
