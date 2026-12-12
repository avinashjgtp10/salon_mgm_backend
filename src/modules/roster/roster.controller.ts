import { Request, Response, NextFunction } from "express";
import { AppError } from "../../middleware/error.middleware";
import { sendSuccess } from "../utils/response.util";
import { rosterService } from "./roster.service";
import type { Caller } from "../staff-requests/staffRequests.service";
import type { MobileStaffRequest } from "../mobile-staff/mobileStaff.middleware";

type AuthRequest = Request & { user?: { userId: string; role?: string; salonId?: string | null } };

const caller = (req: AuthRequest): Caller => {
    const u = req.user;
    if (!u?.salonId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
    return { userId: u.userId, role: String(u.role ?? ""), salonId: u.salonId };
};
const me = (req: MobileStaffRequest) => {
    if (!req.staff) throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
    return req.staff;
};
const wrap = (fn: (req: any, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };

export const rosterController = {
    templates: wrap(async (req, res) => { sendSuccess(res, 200, await rosterService.templates(caller(req).salonId), "Shift templates"); }),
    createTemplate: wrap(async (req, res) => { sendSuccess(res, 201, await rosterService.createTemplate(caller(req).salonId, req.body), "Template created"); }),
    deleteTemplate: wrap(async (req, res) => { await rosterService.deleteTemplate(caller(req).salonId, String(req.params.id)); sendSuccess(res, 200, null, "Template removed"); }),
    week: wrap(async (req, res) => { sendSuccess(res, 200, await rosterService.getWeek(caller(req).salonId, String(req.query.week_start ?? "")), "Roster week"); }),
    assign: wrap(async (req, res) => { sendSuccess(res, 200, await rosterService.assign(caller(req), req.body), "Roster draft updated"); }),
    copyWeek: wrap(async (req, res) => { sendSuccess(res, 200, await rosterService.copyWeek(caller(req), req.body), "Week copied"); }),
    discard: wrap(async (req, res) => { await rosterService.discard(caller(req).salonId, req.body?.week_start); sendSuccess(res, 200, null, "Draft discarded"); }),
    publish: wrap(async (req, res) => { sendSuccess(res, 200, await rosterService.publish(caller(req), req.body?.week_start), "Roster published"); }),
    settings: wrap(async (req, res) => { sendSuccess(res, 200, await rosterService.settings(caller(req).salonId), "Roster settings"); }),
    saveSettings: wrap(async (req, res) => { sendSuccess(res, 200, await rosterService.saveSettings(caller(req).salonId, req.body), "Roster settings saved"); }),
    wizard: wrap(async (req, res) => { sendSuccess(res, 200, await rosterService.wizard(caller(req).salonId), "Setup wizard"); }),
    holidays: wrap(async (req, res) => { sendSuccess(res, 200, await rosterService.holidays(caller(req).salonId, req.query.year ? Number(req.query.year) : undefined), "Holidays"); }),
    addHoliday: wrap(async (req, res) => { sendSuccess(res, 201, await rosterService.addHoliday(caller(req).salonId, req.body), "Holiday saved"); }),
    deleteHoliday: wrap(async (req, res) => { await rosterService.deleteHoliday(caller(req).salonId, String(req.params.id)); sendSuccess(res, 200, null, "Holiday removed"); }),
    pendingSwaps: wrap(async (req, res) => { sendSuccess(res, 200, await rosterService.pendingSwaps(caller(req).salonId), "Swaps waiting"); }),
    approveSwap: wrap(async (req, res) => { sendSuccess(res, 200, await rosterService.decideSwap(caller(req), String(req.params.id), "approve"), "Swap approved"); }),
    rejectSwap: wrap(async (req, res) => { sendSuccess(res, 200, await rosterService.decideSwap(caller(req), String(req.params.id), "reject"), "Swap rejected"); }),
};

export const mobileRosterController = {
    openSwaps: wrap(async (req, res) => { sendSuccess(res, 200, await rosterService.openSwaps(me(req).salonId, me(req).id), "Open swaps"); }),
    offerSwap: wrap(async (req, res) => { sendSuccess(res, 201, await rosterService.offerSwap(me(req).salonId, me(req).id, req.body), "Swap offered"); }),
    acceptSwap: wrap(async (req, res) => { sendSuccess(res, 200, await rosterService.acceptSwap(me(req).salonId, me(req).id, String(req.params.id)), "Swap accepted"); }),
};
