// Ids that arrive in a request body must belong to the signed-in salon. A foreign key only proves that a row exists,
// not whose it is, so every save that links one record to another asks here first.
import pool from "../../config/database";
import { AppError } from "../../middleware/error.middleware";

type Id = string | null | undefined;

export interface SalonLinks {
    suppliers?: Id[];
    products?: Id[];
    branches?: Id[];
    orders?: Id[];
}

const TABLES: Record<keyof SalonLinks, { table: string; label: string; code: string }> = {
    suppliers: { table: "suppliers", label: "Supplier", code: "SUPPLIER_NOT_FOUND" },
    products: { table: "products", label: "Product", code: "PRODUCT_NOT_FOUND" },
    branches: { table: "branches", label: "Branch", code: "BRANCH_NOT_FOUND" },
    orders: { table: "orders", label: "Order", code: "ORDER_NOT_FOUND" },
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Throws 404 (never saying whether the record exists elsewhere) unless every given id is this salon's. Empty ids are skipped. */
export async function assertSalonLinks(salonId: string, links: SalonLinks): Promise<void> {
    for (const kind of Object.keys(links) as (keyof SalonLinks)[]) {
        const { table, label, code } = TABLES[kind];
        const given = (links[kind] ?? []).filter((id): id is string => id !== null && id !== undefined && id !== "");
        if (!given.length) continue;
        const ids = [...new Set(given.map((id) => String(id).toLowerCase()))];
        const notFound = () => new AppError(404, `${label} not found in this salon`, code);
        if (!ids.every((id) => UUID_RE.test(id))) throw notFound();
        const { rows } = await pool.query(`SELECT id FROM ${table} WHERE id = ANY($1::uuid[]) AND salon_id = $2`, [ids, salonId]);
        if (rows.length !== ids.length) throw notFound();
    }
}
