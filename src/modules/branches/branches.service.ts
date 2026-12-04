// src/modules/branches/branches.service.ts

import logger from "../../config/logger";
import { AppError } from "../../middleware/error.middleware";
import { branchesRepository } from "./branches.repository";
import { Branch, BranchHoliday, BranchTiming, CreateBranchBody, TimingDayInput, UpdateBranchBody } from "./branches.types";

async function requireOwnBranch(branchId: string, salonId: string): Promise<Branch> {
    const branch = await branchesRepository.findById(branchId, salonId);
    // 404 rather than 403, so another salon can't learn that the branch exists
    if (!branch) throw new AppError(404, "Branch not found", "NOT_FOUND");
    return branch;
}

export const branchesService = {
    // --------- BRANCH ----------
    async createBranch(salonId: string, body: CreateBranchBody): Promise<Branch> {
        logger.info("branchesService.createBranch called", { salonId });

        if (body.is_main === true) {
            await branchesRepository.unsetMainBranch(salonId);
        }

        try {
            return await branchesRepository.create(salonId, body);
        } catch (e: any) {
            if (e?.code === "23505") {
                throw new AppError(409, "Main branch already exists for this salon", "MAIN_BRANCH_EXISTS");
            }
            throw e;
        }
    },

    async listBranchesBySalon(salonId: string): Promise<Branch[]> {
        const branches = await branchesRepository.listBySalonId(salonId);
        
        if (branches.length === 0) {
            try {
                logger.info("Auto-creating Main Branch for salon", { salonId });
                // address_line1/city/state/pincode are NOT NULL columns, but an
                // empty string satisfies that just fine and — unlike the literal
                // "Default City"/"000000" placeholders this used to write — gets
                // correctly filtered out (.filter(Boolean)) everywhere a branch
                // address is rendered (receipts, WhatsApp templates, etc.),
                // exactly like the salon's own blank address fields already do.
                // Previously these fake-looking values were printed verbatim on
                // customer-facing documents until someone filled in real ones.
                const mainBranch = await branchesRepository.create(salonId, {
                    name: "Main Branch",
                    address_line1: "",
                    city: "",
                    state: "",
                    pincode: "",
                    phone: "",
                    is_main: true,
                });
                return [mainBranch];
            } catch (e) {
                logger.error("Failed to auto-create main branch", { salonId, error: e });
                return [];
            }
        }
        
        return branches;
    },

    async getBranchById(id: string, salonId: string): Promise<Branch> {
        return requireOwnBranch(id, salonId);
    },

    async updateBranch(branchId: string, salonId: string, patch: UpdateBranchBody): Promise<Branch> {
        await requireOwnBranch(branchId, salonId);

        if (patch.is_main === true) {
            await branchesRepository.unsetMainBranch(salonId);
        }

        try {
            const updated = await branchesRepository.update(branchId, salonId, patch);
            if (!updated) throw new AppError(404, "Branch not found", "NOT_FOUND");
            return updated;
        } catch (e: any) {
            if (e?.code === "23505") {
                throw new AppError(409, "Main branch already exists for this salon", "MAIN_BRANCH_EXISTS");
            }
            throw e;
        }
    },

    // --------- TIMINGS ----------
    async getTimings(branchId: string, salonId: string): Promise<BranchTiming[]> {
        await requireOwnBranch(branchId, salonId);
        return branchesRepository.listTimings(branchId, salonId);
    },

    async setTimings(branchId: string, salonId: string, days: TimingDayInput[]): Promise<BranchTiming[]> {
        await requireOwnBranch(branchId, salonId);
        return branchesRepository.upsertTimings(branchId, days);
    },

    async replaceTimings(branchId: string, salonId: string, days: TimingDayInput[]): Promise<BranchTiming[]> {
        await requireOwnBranch(branchId, salonId);
        return branchesRepository.replaceTimings(branchId, salonId, days);
    },

    // --------- HOLIDAYS ----------
    async createHoliday(branchId: string, salonId: string, holidayDate: string, reason?: string): Promise<BranchHoliday> {
        await requireOwnBranch(branchId, salonId);
        return branchesRepository.createHoliday(branchId, holidayDate, reason);
    },

    async listHolidays(branchId: string, salonId: string, from?: string, to?: string): Promise<BranchHoliday[]> {
        await requireOwnBranch(branchId, salonId);
        return branchesRepository.listHolidays(branchId, salonId, from, to);
    },

    async deleteHoliday(holidayId: string, salonId: string): Promise<void> {
        const deleted = await branchesRepository.deleteHolidayById(holidayId, salonId);
        if (!deleted) throw new AppError(404, "Holiday not found", "NOT_FOUND");
    },
};
