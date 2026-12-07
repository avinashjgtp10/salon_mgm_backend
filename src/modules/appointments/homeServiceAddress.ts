import { Request, Response, NextFunction } from "express";
import pool from "../../config/database";
import logger from "../../config/logger";
import { AppError } from "../../middleware/error.middleware";
import { PermUser } from "../../middleware/permission.middleware";
import { ownStaffId } from "../notifications/staffNotificationScope";

// A Home Service address may be seen only by managers (receptionists count as
// managers) and by the staff assigned to that appointment. Everything else gets
// the appointment without it. Anything that can't be confirmed is hidden.

const OWNER_ROLES = ["salon_owner", "admin", "branch_owner", "super_admin"];
// Matched against the name of the staff member's role in Roles & Permissions
// ("Manager", "Salon Manager", "Receptionist", "Front Desk").
const MANAGER_ROLE_NAME = /manager|reception|front\s*desk/i;

type Row = Record<string, any>;

interface Viewer {
    seesAll: boolean;
    staffId: string | null;
}

export async function loadViewer(user?: PermUser): Promise<Viewer> {
    if (!user?.userId) return { seesAll: false, staffId: null };
    if (OWNER_ROLES.includes(user.role ?? "")) return { seesAll: true, staffId: null };
    if (user.role !== "staff" || !user.salonId) return { seesAll: false, staffId: null };
    const { rows } = await pool.query<{ name: string }>(
        `SELECT r.name FROM staff s JOIN roles r ON r.id = s.role_id
         WHERE s.user_id = $1 AND s.salon_id = $2 AND s.is_active = true`,
        [user.userId, user.salonId]
    );
    if (rows.some((r) => MANAGER_ROLE_NAME.test(r.name))) return { seesAll: true, staffId: null };
    return { seesAll: false, staffId: await ownStaffId(user.userId, user.salonId) };
}

// Who goes on the visit. A product's seller doesn't, so being one gives no access.
const VISIT_ITEMS = ["services", "package_items", "membership_items"];

export function assignedStaffIds(appointment: Row): string[] {
    const items: Row[] = VISIT_ITEMS.flatMap((key) => (Array.isArray(appointment[key]) ? appointment[key] : []));
    const ids = [appointment.staff_id, ...items.flatMap((item) => [item?.staff_id, ...(Array.isArray(item?.co_staff_ids) ? item.co_staff_ids : [])])];
    return [...new Set(ids.filter(Boolean).map(String))].sort();
}

export const isAssignedTo = (appointment: Row, staffId: string | null): boolean =>
    !!staffId && assignedStaffIds(appointment).includes(staffId);

/** Managers (receptionists included), owners and admins. */
export const isManager = async (user?: PermUser): Promise<boolean> => (await loadViewer(user)).seesAll;

export const STAFF_CHANGE_REFUSED = "Only managers and receptionists can change the staff on a Home Service.";
const refuseStaffChange = () => new AppError(403, STAFF_CHANGE_REFUSED, "FORBIDDEN");

/**
 * Only managers change who is on a Home Service. Otherwise anyone able to edit it
 * could put themselves on it and read the client's address. Compared with the saved
 * assignment, so saving the same staff again (payment, notes, a new time) passes.
 */
export const protectHomeServiceStaff = async (req: Request & { user?: PermUser }, _res: Response, next: NextFunction) => {
    try {
        const body = req.body ?? {};
        if (!["staff_id", ...VISIT_ITEMS].some((key) => key in body)) return next();
        if (await isManager(req.user)) return next();
        const { rows } = await pool.query(
            `SELECT is_home_service, staff_id, services, package_items, membership_items
             FROM appointments WHERE id = $1 AND salon_id = $2`,
            [String(req.params.id), req.user?.salonId]
        );
        const saved = rows[0];
        if (!saved?.is_home_service) return next();
        const sent = Object.fromEntries(["staff_id", ...VISIT_ITEMS].filter((key) => body[key] !== undefined).map((key) => [key, body[key]]));
        const was = assignedStaffIds(saved).join(",");
        return assignedStaffIds({ ...saved, ...sent }).join(",") === was ? next() : next(refuseStaffChange());
    } catch (err) { return next(err); }
};

/** Handing a service to someone else is always a change of staff. */
export const protectHomeServiceHandoff = async (req: Request & { user?: PermUser }, _res: Response, next: NextFunction) => {
    try {
        if (await isManager(req.user)) return next();
        const { rows } = await pool.query(
            `SELECT is_home_service FROM appointments WHERE id = $1 AND salon_id = $2`,
            [String(req.params.id), req.user?.salonId]
        );
        return rows[0]?.is_home_service ? next(refuseStaffChange()) : next();
    } catch (err) { return next(err); }
};

/** Every Home Service appointment anywhere inside a response body. */
export function findHomeServiceRows(value: unknown, found: Row[] = []): Row[] {
    if (Array.isArray(value)) value.forEach((v) => findHomeServiceRows(v, found));
    else if (value && typeof value === "object") {
        const row = value as Row;
        if (row.is_home_service === true) found.push(row);
        else Object.values(row).forEach((v) => findHomeServiceRows(v, found));
    }
    return found;
}

function hide(row: Row) {
    row.home_service_address = null;
    // The pin and its details give the address away just as well.
    for (const key of ["home_service_latitude", "home_service_longitude", "home_service_location"]) {
        if (key in row) row[key] = null;
    }
    // Tells the booking window to say it's hidden, and not to save a blank over it.
    row.home_service_address_hidden = true;
}

/** Router-wide: strips the address from every JSON response the viewer may not see it in. */
export const hideHomeServiceAddress = (req: Request & { user?: PermUser }, res: Response, next: NextFunction) => {
    const send = res.json.bind(res);
    res.json = ((body: unknown) => {
        if (!findHomeServiceRows(body).length) return send(body);
        // A copy, so objects the request is still working with are never altered.
        const copy = JSON.parse(JSON.stringify(body));
        const rows = findHomeServiceRows(copy);
        loadViewer(req.user)
            .then((viewer) => rows.forEach((row) => { if (!viewer.seesAll && !isAssignedTo(row, viewer.staffId)) hide(row); }))
            .catch((err) => {
                logger.error("Home service address check failed; hiding the address", { message: err?.message });
                rows.forEach(hide);
            })
            .finally(() => { send(copy); });
        return res;
    }) as Response["json"];
    next();
};

/** On update: someone who can't see the address can't change or erase it either. */
export const protectHomeServiceAddress = async (req: Request & { user?: PermUser }, _res: Response, next: NextFunction) => {
    try {
        if (!req.body || !("home_service_address" in req.body)) return next();
        const viewer = await loadViewer(req.user);
        if (viewer.seesAll) return next();
        // Checked against the saved assignment, not the one in this request.
        const { rows } = await pool.query(
            `SELECT staff_id, services, package_items, membership_items
             FROM appointments WHERE id = $1 AND salon_id = $2`,
            [String(req.params.id), req.user?.salonId]
        );
        if (!rows[0] || !isAssignedTo(rows[0], viewer.staffId)) delete req.body.home_service_address;
        return next();
    } catch (err) { return next(err); }
};
