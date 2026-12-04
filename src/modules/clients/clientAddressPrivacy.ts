import { Request, Response, NextFunction } from "express";
import logger from "../../config/logger";
import { PermUser } from "../../middleware/permission.middleware";
import { isManager } from "../appointments/homeServiceAddress";

// The addresses on a client's profile are for managers and receptionists only (owners and admins included).
// Assigned staff see the address of their own Home Service on the appointment, not on the profile.

type Row = Record<string, any>;

/** Every `addresses` list that has something in it, anywhere inside a response body. */
function findAddressLists(value: unknown, found: Row[] = []): Row[] {
    if (Array.isArray(value)) value.forEach((v) => findAddressLists(v, found));
    else if (value && typeof value === "object") {
        const row = value as Row;
        if (Array.isArray(row.addresses) && row.addresses.length) found.push(row);
        Object.entries(row).forEach(([key, v]) => { if (key !== "addresses") findAddressLists(v, found); });
    }
    return found;
}

export const managersOnlyClientAddresses = async (req: Request & { user?: PermUser }, res: Response, next: NextFunction) => {
    // Looked up once per request, and only when addresses are involved. Anything unconfirmed counts as not a manager.
    let allowed: Promise<boolean> | null = null;
    const canSee = () => (allowed ??= isManager(req.user).catch((err) => {
        logger.error("Client address check failed; hiding addresses", { message: err?.message });
        return false;
    }));

    const send = res.json.bind(res);
    res.json = ((body: unknown) => {
        if (!findAddressLists(body).length) return send(body);
        // A copy, so objects the request is still working with are never altered.
        const copy = JSON.parse(JSON.stringify(body));
        canSee()
            .then((ok) => { if (!ok) findAddressLists(copy).forEach((row) => { row.addresses = []; row.addresses_hidden = true; }); })
            .finally(() => { send(copy); });
        return res;
    }) as Response["json"];

    // Saving a list replaces every saved address, so someone who can't see them mustn't send one.
    // Adding the first addresses while creating a client is fine: there is nothing to overwrite.
    if (req.method === "PATCH" || req.method === "PUT") {
        if (req.body && "addresses" in req.body && !(await canSee())) delete req.body.addresses;
    }
    next();
};
