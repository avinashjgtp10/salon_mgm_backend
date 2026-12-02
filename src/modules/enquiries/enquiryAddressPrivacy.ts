import { Request, Response, NextFunction } from "express";
import pool from "../../config/database";
import logger from "../../config/logger";
import { PermUser } from "../../middleware/permission.middleware";
import { AppError } from "../../middleware/error.middleware";
import { isAssignedTo, loadViewer, STAFF_CHANGE_REFUSED } from "../appointments/homeServiceAddress";

// A Home Service request from the WhatsApp booking form keeps the client's address as one line of the enquiry
// notes. The same rule as for appointments applies: managers (receptionists included) and the staff member
// assigned to the enquiry may see it. Anything that can't be confirmed is hidden.

export const HOME_ADDRESS_PREFIX = "Home address: ";
export const HIDDEN_ADDRESS_LINE = `${HOME_ADDRESS_PREFIX}hidden (assigned staff and managers only)`;

type Row = Record<string, any>;

/** The notes line for an address. Always one line, so hiding the line hides all of it. */
export const homeAddressLine = (address: string) => `${HOME_ADDRESS_PREFIX}${address.replace(/\s+/g, " ").trim()}`;

const isAddressLine = (line: string) => line.trimStart().toLowerCase().startsWith(HOME_ADDRESS_PREFIX.trim().toLowerCase());
const linesOf = (notes: string) => notes.split(/\r?\n/);
const hasAddress = (notes: unknown): notes is string => typeof notes === "string" && linesOf(notes).some(isAddressLine);

export const redactNotes = (notes: string) => linesOf(notes).map((l) => (isAddressLine(l) ? HIDDEN_ADDRESS_LINE : l)).join("\n");

/** Notes saved by someone who can't see the address: their other edits are kept, the address stays as it was. */
export function keepSavedAddress(submitted: string, saved: string): string {
    const kept = linesOf(saved).filter(isAddressLine);
    if (!kept.length) return submitted;
    const lines = submitted ? linesOf(submitted) : [];
    const at = lines.findIndex(isAddressLine);
    const others = lines.filter((l) => !isAddressLine(l));
    others.splice(at < 0 ? others.length : at, 0, ...kept);
    return others.join("\n");
}

/** Every enquiry or report row in a response body whose notes carry an address. */
function findRows(value: unknown, found: Row[] = []): Row[] {
    if (Array.isArray(value)) value.forEach((v) => findRows(v, found));
    else if (value && typeof value === "object") {
        const row = value as Row;
        if (hasAddress(row.notes)) found.push(row);
        else Object.values(row).forEach((v) => findRows(v, found));
    }
    return found;
}

/** Strips the address from a JSON response the viewer may not see it in. */
export const hideEnquiryAddress = (req: Request & { user?: PermUser }, res: Response, next: NextFunction) => {
    const send = res.json.bind(res);
    res.json = ((body: unknown) => {
        if (!findRows(body).length) return send(body);
        // A copy, so objects the request is still working with are never altered.
        const copy = JSON.parse(JSON.stringify(body));
        const rows = findRows(copy);
        const hide = (row: Row) => { row.notes = redactNotes(row.notes); };
        loadViewer(req.user)
            .then((viewer) => rows.forEach((row) => { if (!viewer.seesAll && !isAssignedTo(row, viewer.staffId)) hide(row); }))
            .catch((err) => {
                logger.error("Enquiry address check failed; hiding the address", { message: err?.message });
                rows.forEach(hide);
            })
            .finally(() => { send(copy); });
        return res;
    }) as Response["json"];
    next();
};

/**
 * On update, for anyone who isn't a manager: a Home Service enquiry's staff can't be changed, and someone who
 * can't see the address can't change or erase it by editing the notes.
 */
export const protectEnquiryAddress = async (req: Request & { user?: PermUser }, _res: Response, next: NextFunction) => {
    try {
        const body = req.body ?? {};
        if (!("notes" in body) && !("staff_id" in body)) return next();
        const viewer = await loadViewer(req.user);
        if (viewer.seesAll) return next();
        // Checked against the saved assignment, not the one in this request.
        const { rows } = await pool.query(
            `SELECT staff_id, notes FROM enquiries WHERE id = $1 AND salon_id = $2`,
            [String(req.params.id), req.user?.salonId]
        );
        const saved = rows[0];
        if (!saved || !hasAddress(saved.notes)) return next();
        if (body.staff_id !== undefined && String(body.staff_id ?? "") !== String(saved.staff_id ?? "")) {
            return next(new AppError(403, STAFF_CHANGE_REFUSED, "FORBIDDEN"));
        }
        if ("notes" in body && !isAssignedTo(saved, viewer.staffId)) {
            req.body.notes = keepSavedAddress(String(req.body.notes ?? ""), saved.notes);
        }
        return next();
    } catch (err) { return next(err); }
};
