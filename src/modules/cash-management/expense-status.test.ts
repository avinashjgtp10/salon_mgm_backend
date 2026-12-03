// Add / edit expense: the payment status the user picks (Paid or Unpaid) must be the one that is saved.
// Before the fix the controller dropped `status`, so every new expense was saved as "paid".

const mockServiceCreate = jest.fn();
const mockServiceUpdate = jest.fn();
const mockRepoCreate = jest.fn();
const mockRepoUpdate = jest.fn();

jest.mock("../utils/email.service", () => ({ emailService: {} }));
jest.mock("../../config/currency", () => ({ getSalonCurrency: jest.fn(), getSalonMoneyFormatter: jest.fn(), getSalonDateLocale: jest.fn() }));
jest.mock("../salon-dashboard/salon-dashboard.controller", () => ({ checkDashboardSubPermission: jest.fn(), redactFinancialSummaryFields: jest.fn() }));
jest.mock("../salon-dashboard/salon-dashboard.repository", () => ({ salonDashboardRepository: {} }));
jest.mock("../salon-dashboard/salon-dashboard.service", () => ({ salonDashboardService: {} }));
jest.mock("../salons/salons.repository", () => ({ salonsRepository: {} }));
jest.mock("../users/users.repository", () => ({ usersRepo: {} }));
jest.mock("../whatsapp-automation/whatsapp-automation.service", () => ({ whatsappAutomationService: {} }));
jest.mock("../whatsapp-automation/whatsapp-automation.repository", () => ({ whatsappAutomationRepository: {} }));
jest.mock("../marketing/whatsapp/config/config.repository", () => ({ configRepository: {} }));
jest.mock("../../config/salonTimezone", () => ({ getSalonTimezone: jest.fn() }));
jest.mock("./cash-management.repository", () => ({
    cashManagementRepository: {
        createExpense: (...a: unknown[]) => mockRepoCreate(...a),
        updateExpense: (...a: unknown[]) => mockRepoUpdate(...a),
    },
}));

import { cashManagementController } from "./cash-management.controller";
import { cashManagementService } from "./cash-management.service";

const res = () => {
    const r: any = {};
    r.status = jest.fn().mockReturnValue(r);
    r.json = jest.fn().mockReturnValue(r);
    return r;
};
const req = (body: Record<string, unknown>, params: Record<string, string> = {}) =>
    ({ body, params, user: { userId: "u1", salonId: "s1", role: "salon_owner" } }) as any;

describe("expense payment status: controller", () => {
    let createSpy: jest.SpyInstance, updateSpy: jest.SpyInstance;
    beforeEach(() => {
        mockServiceCreate.mockReset(); mockServiceUpdate.mockReset();
        createSpy = jest.spyOn(cashManagementService, "createExpense").mockImplementation((...a: any[]) => mockServiceCreate(...a));
        updateSpy = jest.spyOn(cashManagementService, "updateExpense").mockImplementation((...a: any[]) => mockServiceUpdate(...a));
    });
    afterEach(() => { createSpy.mockRestore(); updateSpy.mockRestore(); });

    it("passes the Unpaid status the user chose when adding an expense", async () => {
        await cashManagementController.createExpense(req({ expense_type: "Rent", amount: 500, payment_method: "cash", status: "unpaid" }), res(), jest.fn());
        expect(mockServiceCreate).toHaveBeenCalledTimes(1);
        expect(mockServiceCreate.mock.calls[0][2]).toMatchObject({ status: "unpaid" });
    });

    it("passes Paid through too", async () => {
        await cashManagementController.createExpense(req({ expense_type: "Rent", amount: 500, status: "paid" }), res(), jest.fn());
        expect(mockServiceCreate.mock.calls[0][2]).toMatchObject({ status: "paid" });
    });

    it("leaves status undefined when the client sent none (the service then defaults to paid)", async () => {
        await cashManagementController.createExpense(req({ expense_type: "Rent", amount: 500 }), res(), jest.fn());
        expect(mockServiceCreate.mock.calls[0][2].status).toBeUndefined();
    });

    it("passes the status when editing an expense", async () => {
        await cashManagementController.updateExpense(req({ status: "unpaid" }, { id: "e1" }), res(), jest.fn());
        expect(mockServiceUpdate.mock.calls[0][2]).toMatchObject({ status: "unpaid" });
    });

    it("does not touch the status on an edit that does not send one", async () => {
        await cashManagementController.updateExpense(req({ amount: 10 }, { id: "e1" }), res(), jest.fn());
        expect(mockServiceUpdate.mock.calls[0][2].status).toBeUndefined();
    });
});

describe("expense payment status: service", () => {
    beforeEach(() => { mockRepoCreate.mockReset(); mockRepoUpdate.mockReset(); mockRepoCreate.mockResolvedValue({ expense: {} }); mockRepoUpdate.mockResolvedValue({ expense: {} }); });

    it("saves an Unpaid expense as unpaid", async () => {
        await cashManagementService.createExpense("s1", "u1", { expense_type: "Rent", amount: 500, status: "unpaid" });
        expect(mockRepoCreate.mock.calls[0][0].body.status).toBe("unpaid");
    });

    it("accepts the status in any letter case", async () => {
        await cashManagementService.createExpense("s1", "u1", { expense_type: "Rent", amount: 500, status: " Unpaid " });
        expect(mockRepoCreate.mock.calls[0][0].body.status).toBe("unpaid");
    });

    it("saves a Paid expense as paid, and defaults to paid when none is sent", async () => {
        await cashManagementService.createExpense("s1", "u1", { expense_type: "Rent", amount: 500, status: "paid" });
        await cashManagementService.createExpense("s1", "u1", { expense_type: "Rent", amount: 500 });
        expect(mockRepoCreate.mock.calls[0][0].body.status).toBe("paid");
        expect(mockRepoCreate.mock.calls[1][0].body.status).toBe("paid");
    });

    it("rejects an unknown status", async () => {
        await expect(cashManagementService.createExpense("s1", "u1", { expense_type: "Rent", amount: 500, status: "maybe" })).rejects.toMatchObject({ statusCode: 400 });
        expect(mockRepoCreate).not.toHaveBeenCalled();
    });

    it("changes an expense to unpaid on edit", async () => {
        await cashManagementService.updateExpense("s1", "e1", { status: "unpaid" });
        expect(mockRepoUpdate.mock.calls[0][0].body.status).toBe("unpaid");
    });
});
