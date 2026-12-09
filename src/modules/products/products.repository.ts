import pool from "../../config/database";
import {
    Product, CreateProductBody, UpdateProductBody, ProductListFilters,
    ProductPhoto, Brand, CreateBrandBody, UpdateBrandBody,
} from "./products.types";
import { alertUnitSizeSql, isLowStockSql } from "../inventory/low-stock.sql";
import { writeStockLedger } from "../inventory/stock-ledger.write";
import { AppError } from "../../middleware/error.middleware";

const PRODUCT_COLUMNS = `id, name, barcode, brand_id, category_id, supplier_id, measure_unit, product_type, size, amount, bottle_size, qty_alert,
    short_description, description, remark, lot_number, supply_price, retail_sales_enabled,
    retail_price, markup_percentage, tax_type, custom_tax_rate, tax_group, hsn_sac,
    team_commission_enabled, team_commission_rate, expiry_date, is_active, is_public, created_at, updated_at,
    ${alertUnitSizeSql("products")} AS qty_alert_unit_size`;

const PRODUCT_COLUMNS_P = `p.id, p.name, p.barcode, p.brand_id, p.category_id, p.supplier_id, p.measure_unit, p.product_type, p.size, p.amount, p.bottle_size, p.qty_alert,
    p.short_description, p.description, p.remark, p.lot_number, p.supply_price, p.retail_sales_enabled,
    p.retail_price, p.markup_percentage, p.tax_type, p.custom_tax_rate, p.tax_group, p.hsn_sac,
    p.team_commission_enabled, p.team_commission_rate, p.expiry_date, p.is_active, p.is_public, p.created_at, p.updated_at,
    ${alertUnitSizeSql("p")} AS qty_alert_unit_size`;

// The columns "save product" may write. `amount` (the stock) is deliberately NOT one of them: stock changes only through
// stock movements, each recorded in the Stock Ledger, so saving a form can never undo a sale or any other movement made
// while it was open. The list is also what keeps request field names out of the SQL.
export const EDITABLE_PRODUCT_COLUMNS: ReadonlySet<string> = new Set([
    "name", "barcode", "brand_id", "category_id", "supplier_id", "measure_unit", "product_type", "size", "bottle_size",
    "qty_alert", "qty_alert_unit_size", "short_description", "description", "remark", "lot_number", "supply_price",
    "retail_sales_enabled", "retail_price", "markup_percentage", "tax_type", "custom_tax_rate", "tax_group", "hsn_sac",
    "team_commission_enabled", "team_commission_rate", "expiry_date", "is_active", "is_public",
]);

// ─── Products Repository ──────────────────────────────────────────────────────

// What each sortable column of the Products list orders by (`p` = the table prefix: "" or "p."). The list pages on the
// server, so the order is decided here — sorting only the rows already on screen reorders one page, not the catalogue.
// Several columns show a DERIVED value, so the SQL mirrors what the grid displays rather than the raw column.
const PRODUCT_SORTS: Record<string, (p: string) => string> = {
    name: (p) => `LOWER(${p}name)`,
    created_at: (p) => `${p}created_at`,
    supply_price: (p) => `${p}supply_price`,
    retail_price: (p) => `${p}retail_price`,
    // "Retail price" column: the retail price, or the supply price when no retail price is set.
    price: (p) => `COALESCE(NULLIF(${p}retail_price, 0), NULLIF(${p}supply_price, 0), ${p}retail_price, ${p}supply_price)`,
    // "Stock Left" column: bottles for a bottle-tracked product (a part-used bottle still counts as one), else the amount.
    stock: (p) => `CASE WHEN ${p}bottle_size > 0 THEN CEIL(COALESCE(${p}amount, 0) / ${p}bottle_size) ELSE COALESCE(${p}amount, 0) END`,
    product_type: (p) => `${p}product_type`,
    // The grid shows the category / supplier NAME; the table only holds their ids.
    category: (p) => `LOWER((SELECT sort_cat.name FROM service_categories sort_cat WHERE sort_cat.id = ${p}category_id))`,
    supplier: (p) => `LOWER((SELECT sort_sup.name FROM suppliers sort_sup WHERE sort_sup.id = ${p}supplier_id))`,
};

/** The ORDER BY for a products list. Unknown / missing sort_by = newest first. Nulls last either way, and `id` last
 *  so equal rows keep a fixed order — otherwise paging through ties can repeat or skip rows between pages. */
const buildProductOrderBy = (filters: ProductListFilters, p: string): string => {
    const expr = PRODUCT_SORTS[filters.sort_by ?? "created_at"] ?? PRODUCT_SORTS.created_at;
    const dir = filters.sort_order === "ASC" ? "ASC" : "DESC";
    return `ORDER BY ${expr(p)} ${dir} NULLS LAST, ${p}id`;
};

export const productsRepository = {
    /** How many services use this product as a consumable (the same count the Consumable Inventory list shows as "Assigned Services"). */
    async countAssignedServices(productId: string): Promise<number> {
        const { rows } = await pool.query(`SELECT COUNT(*)::int AS n FROM service_consumables WHERE product_id = $1`, [productId]);
        return rows[0]?.n ?? 0;
    },

    async findById(id: string, salonId: string): Promise<Product | null> {
        const { rows } = await pool.query(
            `SELECT ${PRODUCT_COLUMNS} FROM products WHERE id = $1 AND salon_id = $2`,
            [id, salonId]
        );
        return rows[0] || null;
    },

    async findByBarcode(barcode: string, salonId: string, excludeId?: string): Promise<Product | null> {
        const values: unknown[] = [barcode, salonId];
        let sql = `SELECT ${PRODUCT_COLUMNS} FROM products WHERE barcode = $1 AND salon_id = $2`;
        if (excludeId) {
            values.push(excludeId);
            sql += ` AND id != $${values.length}`;
        }
        const { rows } = await pool.query(sql, values);
        return rows[0] || null;
    },

    // Duplicate-guard for the name+brand+category combination — `IS NOT DISTINCT
    // FROM` so two products that both have no brand/category still count as the
    // same combination (a plain `=` would silently let NULL = NULL pass).
    async findByNameBrandCategory(
        name: string,
        brandId: string | null | undefined,
        categoryId: string | null | undefined,
        salonId: string,
        excludeId?: string
    ): Promise<Product | null> {
        const values: unknown[] = [name.trim(), brandId ?? null, categoryId ?? null, salonId];
        let sql = `SELECT ${PRODUCT_COLUMNS} FROM products
            WHERE LOWER(name) = LOWER($1)
            AND brand_id IS NOT DISTINCT FROM $2
            AND category_id IS NOT DISTINCT FROM $3
            AND salon_id = $4`;
        if (excludeId) {
            values.push(excludeId);
            sql += ` AND id != $${values.length}`;
        }
        const { rows } = await pool.query(sql, values);
        return rows[0] || null;
    },

    // Bulk import needs to duplicate-check every row against every existing
    // product (by barcode, and by name+brand+category) — doing that as two
    // SELECTs per row means an N-row file fires ~2N sequential round-trips
    // before it even starts creating anything, which is slow enough on a
    // large file to trip an upstream proxy/gateway timeout well before the
    // request actually finishes. Fetching just the columns duplicate-checks
    // need, once, lets the import build its own in-memory lookup instead.
    async listMinimalForImport(salonId: string): Promise<Array<{ id: string; barcode: string | null; name: string; brand_id: string | null; category_id: string | null }>> {
        const { rows } = await pool.query(
            `SELECT id, barcode, name, brand_id, category_id FROM products WHERE salon_id = $1`,
            [salonId]
        );
        return rows;
    },

    // `prefix` is the column-qualifier to use (e.g. "p." when querying the aliased
    // `products p` join used by listExport, "" for the unaliased table in `list`).
    _buildFilterConditions(filters: ProductListFilters, salonId: string, prefix = ""): { where: string; values: unknown[] } {
        const conditions: string[] = [];
        const values: unknown[] = [];
        let idx = 1;

        // Always scope to salon first
        conditions.push(`${prefix}salon_id = $${idx++}`);
        values.push(salonId);

        if (filters.search) {
            // An all-digit term may be a price ("500", "49.5"): the Calendar / Quick Sale product picker sends it here
            // instead of downloading the whole catalogue to filter in the browser. Superset match; the picker trims it.
            const priceMatch = /^[0-9]+([.][0-9]+)?$/.test(String(filters.search).trim())
                ? ` OR ${prefix}retail_price::text LIKE $${idx}`
                : "";
            conditions.push(
                `(${prefix}name ILIKE $${idx} OR ${prefix}barcode ILIKE $${idx}${priceMatch} OR EXISTS (
                    SELECT 1 FROM suppliers sup_search
                    WHERE sup_search.id = ${prefix}supplier_id AND sup_search.name ILIKE $${idx}
                ))`
            );
            values.push(`%${filters.search}%`);
            idx++;
        }
        if (filters.category_id) {
            conditions.push(`${prefix}category_id = $${idx++}`);
            values.push(filters.category_id);
        }
        if (filters.supplier_id) {
            conditions.push(`${prefix}supplier_id = $${idx++}`);
            values.push(filters.supplier_id);
        }
        if (filters.brand_id) {
            conditions.push(`${prefix}brand_id = $${idx++}`);
            values.push(filters.brand_id);
        }
        if (filters.product_type) {
            // Accepts one type or a comma list ("retail,both") so callers
            // like Quick Sale can ask for several types in one request.
            const types = String(filters.product_type)
                .split(",")
                .map((t) => t.trim())
                .filter((t) => ["retail", "consumable", "both"].includes(t));
            if (types.length > 0) {
                conditions.push(`${prefix}product_type::text = ANY($${idx++}::text[])`);
                values.push(types);
            }
        }
        if (filters.retail_sales_enabled !== undefined) {
            conditions.push(`${prefix}retail_sales_enabled = $${idx++}`);
            values.push(filters.retail_sales_enabled);
        }
        if (filters.min_price !== undefined) {
            conditions.push(`${prefix}supply_price >= $${idx++}`);
            values.push(filters.min_price);
        }
        if (filters.max_price !== undefined) {
            conditions.push(`${prefix}supply_price <= $${idx++}`);
            values.push(filters.max_price);
        }
        if (filters.stock !== undefined && filters.stock !== "all") {
            if (filters.stock === "low") {
                // Low = in stock but at/below the Low Stock Alert threshold
                // (Product Quantity × Unit Size, in base units) — the one shared
                // rule in inventory/low-stock.sql.ts. `prefix` is "" or "p.".
                conditions.push(`(${prefix}amount > 0 AND ${isLowStockSql(prefix ? "p" : "products")})`);
            } else if (filters.stock === "in_stock") {
                conditions.push(`${prefix}amount > 0`);
            } else if (filters.stock === "out_of_stock") {
                conditions.push(`${prefix}amount = 0`);
            }
        }
        // Deactivated products are hidden by default everywhere this filter is
        // used (Products list, exports) — pass is_active: false explicitly to
        // see them (no caller does yet, but the option exists for later).
        conditions.push(`${prefix}is_active = $${idx++}`);
        values.push(filters.is_active ?? true);

        const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
        return { where, values };
    },

    async list(filters: ProductListFilters, salonId: string): Promise<{ data: Product[]; total: number }> {
        const { where, values } = productsRepository._buildFilterConditions(filters, salonId);

        const page = filters.page ?? 1;
        const limit = filters.limit ?? 20;
        const offset = (page - 1) * limit;

        const dataIdx = values.length + 1;
        const [{ rows: countRows }, { rows }] = await Promise.all([
            pool.query(`SELECT COUNT(*) AS total FROM products ${where}`, values),
            pool.query(
                `SELECT ${PRODUCT_COLUMNS} FROM products ${where} ${buildProductOrderBy(filters, "")} LIMIT $${dataIdx} OFFSET $${dataIdx + 1}`,
                [...values, limit, offset]
            ),
        ]);
        const total = parseInt(countRows[0].total, 10);

        return { data: rows, total };
    },

    // Same filtering as `list`, but returns every matching row (no pagination) with the
    // brand name joined in, for use by the export endpoints so exports mirror the table.
    async listExport(filters: ProductListFilters, salonId: string): Promise<Product[]> {
        const { where, values } = productsRepository._buildFilterConditions(filters, salonId, "p.");

        const { rows } = await pool.query(
            `SELECT ${PRODUCT_COLUMNS_P}, pb.name as brand_name, sc.name as category_name, sup.name as supplier_name
             FROM products p
             LEFT JOIN product_brands pb ON p.brand_id = pb.id
             LEFT JOIN service_categories sc ON p.category_id = sc.id
             LEFT JOIN suppliers sup ON p.supplier_id = sup.id
             ${where}
             ${buildProductOrderBy(filters, "p.")}`,
            values
        );
        return rows;
    },

    async create(data: CreateProductBody, salonId: string, createdBy: string | null = null): Promise<Product> {
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
        const { rows } = await client.query(
            `INSERT INTO products (
        salon_id,
        name, barcode, brand_id, category_id, supplier_id, measure_unit, product_type, size, amount, bottle_size, qty_alert,
        short_description, description, remark, lot_number,
        supply_price, retail_sales_enabled, retail_price, markup_percentage,
        tax_type, custom_tax_rate, tax_group, hsn_sac, team_commission_enabled, team_commission_rate, expiry_date, is_public
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28) RETURNING ${PRODUCT_COLUMNS}`,
            [
                salonId,
                data.name, data.barcode ?? null, data.brand_id ?? null, data.category_id ?? null, data.supplier_id ?? null,
                data.measure_unit ?? "ml", data.product_type ?? "retail", data.size ?? null, data.amount ?? 0, data.bottle_size ?? null, data.qty_alert ?? null,
                data.short_description ?? null, data.description ?? null, data.remark ?? null, data.lot_number ?? null,
                data.supply_price ?? 0, data.retail_sales_enabled ?? true,
                data.retail_price ?? null, data.markup_percentage ?? null,
                data.tax_type ?? "no_tax", data.custom_tax_rate ?? null, data.tax_group ?? null, data.hsn_sac ?? null,
                data.team_commission_enabled ?? false, data.team_commission_rate ?? null, data.expiry_date ?? null,
                data.is_public ?? true,
            ]
        );
        // Kept out of the INSERT above so creating a product doesn't depend on
        // the qty_alert_unit_size column existing — only a product that really
        // sets a Low Stock Alert unit size needs the migration.
        let created = rows[0];
        if (data.qty_alert_unit_size != null) {
            const { rows: withAlert } = await client.query(
                `UPDATE products SET qty_alert_unit_size = $1 WHERE id = $2 AND salon_id = $3 RETURNING ${PRODUCT_COLUMNS}`,
                [data.qty_alert_unit_size, created.id, salonId]
            );
            created = withAlert[0];
        }
        const opening = Number(created.amount) || 0;
        await writeStockLedger(client, {
            salonId, productId: created.id, type: "opening_stock", quantity: opening, balanceAfter: opening,
            reference: "Opening stock", supplierId: data.supplier_id ?? null, createdBy,
        });
            await client.query("COMMIT");
            return created;
        } catch (err) {
            await client.query("ROLLBACK");
            throw err;
        } finally {
            client.release();
        }
    },

    async update(id: string, patch: UpdateProductBody, salonId: string): Promise<Product> {
        const keys = (Object.keys(patch) as (keyof UpdateProductBody)[]).filter((k) => EDITABLE_PRODUCT_COLUMNS.has(String(k)));
        if (keys.length === 0) {
            const { rows } = await pool.query(
                `SELECT ${PRODUCT_COLUMNS} FROM products WHERE id = $1 AND salon_id = $2`, [id, salonId]
            );
            return rows[0];
        }
        const setParts: string[] = [];
        const values: unknown[] = [];
        keys.forEach((k, i) => { setParts.push(`${String(k)} = $${i + 1}`); values.push((patch as any)[k]); });
        setParts.push(`updated_at = NOW()`);
        values.push(id);
        values.push(salonId);
        let where = `id = $${values.length - 1} AND salon_id = $${values.length}`;
        // The stock is a number in this product's unit: relabelling it (10 pcs becoming 10 ml) would silently change what is
        // on the shelf. Checked inside the UPDATE itself, so stock arriving at the same moment can't slip past.
        const newUnit = keys.includes("measure_unit") ? patch.measure_unit : undefined;
        if (newUnit) {
            values.push(newUnit);
            where += ` AND (measure_unit IS NULL OR LOWER(measure_unit::text) = LOWER($${values.length}::text) OR COALESCE(amount, 0) = 0)`;
        }
        // For ml / g and the like the stock is a measured quantity, so another bottle size only changes how many bottles it
        // makes. For items counted in pieces, a sale removes (units sold x unit size), so a new size would change what the
        // stored number means.
        const changesUnitSize = keys.includes("bottle_size");
        if (changesUnitSize) {
            values.push(patch.bottle_size ?? null);
            where += ` AND (LOWER(COALESCE(measure_unit::text, '')) IN ('ml', 'l', 'g', 'kg', 'oz', 'lb') OR bottle_size IS NOT DISTINCT FROM $${values.length}::numeric OR COALESCE(amount, 0) = 0)`;
        }
        const { rows } = await pool.query(
            `UPDATE products SET ${setParts.join(", ")} WHERE ${where} RETURNING ${PRODUCT_COLUMNS}`,
            values
        );
        if (!rows[0] && (newUnit || changesUnitSize)) {
            throw new AppError(409, "The unit (and, for items counted in pieces, the unit size) can't be changed while this product has stock. Reduce the stock to 0 with a Stock Ledger adjustment, make the change, then add the stock again.", "UNIT_CHANGE_WITH_STOCK");
        }
        return rows[0];
    },

    async delete(id: string, salonId: string): Promise<boolean> {
        const { rowCount } = await pool.query(
            `DELETE FROM products WHERE id = $1 AND salon_id = $2`, [id, salonId]
        );
        return (rowCount ?? 0) > 0;
    },

};

// ─── Product Photos Repository ────────────────────────────────────────────────

export const productPhotosRepository = {
    async findByProductId(productId: string): Promise<ProductPhoto[]> {
        const { rows } = await pool.query(
            `SELECT * FROM product_photos WHERE product_id = $1 ORDER BY sort_order ASC`, [productId]
        );
        return rows;
    },

    async findById(id: string): Promise<ProductPhoto | null> {
        const { rows } = await pool.query(`SELECT * FROM product_photos WHERE id = $1`, [id]);
        return rows[0] || null;
    },

    async insertMany(
        productId: string,
        files: { url: string; filename: string }[],
        startOrder: number
    ): Promise<ProductPhoto[]> {
        if (files.length === 0) return [];
        const valueClauses = files
            .map((_, i) => `($${i * 4 + 1}, $${i * 4 + 2}, $${i * 4 + 3}, $${i * 4 + 4})`)
            .join(", ");
        const values = files.flatMap((f, i) => [productId, f.url, f.filename, startOrder + i]);
        const { rows } = await pool.query(
            `INSERT INTO product_photos (product_id, url, filename, sort_order) VALUES ${valueClauses} RETURNING *`,
            values
        );
        return rows;
    },

    async reorder(updates: { id: string; sort_order: number }[]): Promise<void> {
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            for (const u of updates) {
                await client.query(`UPDATE product_photos SET sort_order = $1 WHERE id = $2`, [u.sort_order, u.id]);
            }
            await client.query("COMMIT");
        } catch (err) {
            await client.query("ROLLBACK");
            throw err;
        } finally {
            client.release();
        }
    },

    async delete(id: string): Promise<boolean> {
        const { rowCount } = await pool.query(`DELETE FROM product_photos WHERE id = $1`, [id]);
        return (rowCount ?? 0) > 0;
    },

    async getMaxSortOrder(productId: string): Promise<number> {
        const { rows } = await pool.query(
            `SELECT COALESCE(MAX(sort_order), -1) AS max_order FROM product_photos WHERE product_id = $1`,
            [productId]
        );
        return parseInt(rows[0].max_order, 10);
    },
};

// ─── Brands Repository ────────────────────────────────────────────────────────

export const brandsRepository = {
    async findById(id: string, salonId: string): Promise<Brand | null> {
        const { rows } = await pool.query(
            `SELECT * FROM product_brands WHERE id = $1 AND salon_id = $2`,
            [id, salonId]
        );
        return rows[0] || null;
    },

    async findByName(name: string, salonId: string): Promise<Brand | null> {
        const { rows } = await pool.query(
            `SELECT * FROM product_brands WHERE LOWER(name) = LOWER($1) AND salon_id = $2`,
            [name, salonId]
        );
        return rows[0] || null;
    },

    async list(salonId: string): Promise<Brand[]> {
        const { rows } = await pool.query(
            `SELECT * FROM product_brands WHERE salon_id = $1 ORDER BY name ASC`,
            [salonId]
        );
        return rows;
    },

    async create(data: CreateBrandBody, salonId: string): Promise<Brand> {
        const { rows } = await pool.query(
            `INSERT INTO product_brands (salon_id, name) VALUES ($1, $2) RETURNING *`,
            [salonId, data.name.trim()]
        );
        return rows[0];
    },

    async update(id: string, patch: UpdateBrandBody, salonId: string): Promise<Brand> {
        const keys = (Object.keys(patch) as (keyof UpdateBrandBody)[]).filter((k) => k === "name");
        if (keys.length === 0) {
            const { rows } = await pool.query(
                `SELECT * FROM product_brands WHERE id = $1 AND salon_id = $2`, [id, salonId]
            );
            return rows[0];
        }
        const setParts: string[] = [];
        const values: unknown[] = [];
        keys.forEach((k, i) => { setParts.push(`${String(k)} = $${i + 1}`); values.push((patch as any)[k]); });
        setParts.push(`updated_at = NOW()`);
        values.push(id);
        values.push(salonId);
        const { rows } = await pool.query(
            `UPDATE product_brands SET ${setParts.join(", ")} WHERE id = $${values.length - 1} AND salon_id = $${values.length} RETURNING *`,
            values
        );
        return rows[0];
    },

    async delete(id: string, salonId: string): Promise<boolean> {
        const { rowCount } = await pool.query(
            `DELETE FROM product_brands WHERE id = $1 AND salon_id = $2`, [id, salonId]
        );
        return (rowCount ?? 0) > 0;
    },
};
