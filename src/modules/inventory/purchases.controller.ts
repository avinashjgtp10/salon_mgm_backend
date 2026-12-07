import { Request, Response, NextFunction } from "express";
import logger from "../../config/logger";
import { AppError } from "../../middleware/error.middleware";
import { sendSuccess } from "../utils/response.util";
import pool from "../../config/database";
import { purchasesRepository } from "./purchases.repository";
import { assertSalonLinks } from "./salon-links";

type AuthRequest = Request & { user?: { userId: string; role?: string; salonId?: string } };

const getSalonId = (req: AuthRequest): string => {
    const salonId = req.user?.salonId;
    if (!salonId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
    return salonId;
};

const asPositiveInt = (value: unknown, fallback: number): number => {
    const n = parseInt(String(value ?? ""), 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
};

export const purchasesController = {
    // Active staff to choose from in the "Received By" picker. Deliberately its
    // own tiny endpoint rather than the Staff list: that one needs view_team /
    // calendar permissions, which someone who only handles stock may not have.
    async listReceivers(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
        try {
            const salonId = getSalonId(req);
            const { rows } = await pool.query(
                `SELECT id,
                        NULLIF(TRIM(CONCAT(first_name, ' ', COALESCE(last_name, ''))), '') AS name
                   FROM staff
                  WHERE salon_id = $1 AND COALESCE(is_active, TRUE) = TRUE
                  ORDER BY first_name ASC, last_name ASC NULLS LAST`,
                [salonId],
            );
            sendSuccess(res, 200, rows, "Receivers fetched");
        } catch (err) { next(err); }
    },

    async create(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
        try {
            const salonId = getSalonId(req);
            const userId = req.user?.userId;
            if (!userId) throw new AppError(401, "Authentication required", "NO_USER");
            await assertSalonLinks(salonId, { suppliers: [req.body.supplier_id], products: (Array.isArray(req.body.items) ? req.body.items : []).map((i: any) => i?.product_id) });

            const result = await purchasesRepository.create(
                {
                    supplier_id: req.body.supplier_id,
                    purchase_date: req.body.purchase_date ?? undefined,
                    received_by_staff_id: req.body.received_by_staff_id ?? null,
                    items: req.body.items.map((i: any) => ({
                        product_id: i.product_id,
                        quantity: Number(i.quantity),
                        purchase_price: Number(i.purchase_price),
                        expiry_date: i.expiry_date ?? null,
                    })),
                },
                salonId,
                userId,
            );

            logger.info("Purchase recorded", {
                salonId, userId,
                purchaseNumber: result.purchase.purchase_number,
                itemCount: result.updatedProducts.length,
            });
            sendSuccess(res, 201, result, "Purchase recorded");
        } catch (err: any) {
            if (typeof err?.message === "string" && err.message.startsWith("Product not found in this salon")) {
                next(new AppError(404, err.message, "PRODUCT_NOT_FOUND"));
                return;
            }
            next(err);
        }
    },

    // POST /product-inventory/purchases/historical — a past bill, recorded without any stock change.
    async createHistorical(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
        try {
            const salonId = getSalonId(req);
            const userId = req.user?.userId;
            if (!userId) throw new AppError(401, "Authentication required", "NO_USER");

            const result = await purchasesRepository.createHistorical(
                {
                    supplier_id: req.body.supplier_id,
                    purchase_date: req.body.purchase_date,
                    bill_number: req.body.bill_number?.trim() || null,
                    notes: req.body.notes?.trim() || null,
                    items: req.body.items.map((i: any) => ({
                        product_id: i.product_id,
                        quantity: Number(i.quantity),
                        purchase_price: Number(i.purchase_price),
                        tax_percent: Number(i.tax_percent) || 0,
                    })),
                },
                salonId,
                userId,
            );

            logger.info("Historical purchase recorded (no stock change)", {
                salonId, userId, purchaseNumber: result.purchase.purchase_number,
            });
            sendSuccess(res, 201, result, "Past bill recorded");
        } catch (err) { next(err); }
    },

    // PUT /product-inventory/purchases/historical/:id
    async updateHistorical(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
        try {
            const salonId = getSalonId(req);
            const result = await purchasesRepository.updateHistorical(
                String(req.params.id),
                {
                    purchase_date: req.body.purchase_date,
                    bill_number: req.body.bill_number?.trim() || null,
                    notes: req.body.notes?.trim() || null,
                    items: req.body.items.map((i: any) => ({
                        id: typeof i.id === "string" ? i.id : undefined,
                        product_id: i.product_id,
                        quantity: Number(i.quantity),
                        purchase_price: Number(i.purchase_price),
                        tax_percent: Number(i.tax_percent) || 0,
                    })),
                },
                salonId,
            );
            logger.info("Historical purchase updated", { salonId, userId: req.user?.userId, purchaseNumber: result.purchase.purchase_number });
            sendSuccess(res, 200, result, "Past bill updated");
        } catch (err) { next(err); }
    },

    // POST /product-inventory/purchases/historical/:id/items — add product lines to an existing past bill (nothing else on the bill changes).
    async addHistoricalItems(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
        try {
            const salonId = getSalonId(req);
            const result = await purchasesRepository.addHistoricalItems(
                String(req.params.id),
                req.body.items.map((i: any) => ({
                    product_id: i.product_id,
                    quantity: Number(i.quantity),
                    purchase_price: Number(i.purchase_price),
                    tax_percent: Number(i.tax_percent) || 0,
                })),
                salonId,
            );
            logger.info("Products added to a past bill", {
                salonId, userId: req.user?.userId, purchaseNumber: result.purchase.purchase_number, added: req.body.items.length,
            });
            sendSuccess(res, 201, result, "Products added to the bill");
        } catch (err) { next(err); }
    },

    // DELETE /product-inventory/purchases/historical/:id
    async deleteHistorical(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
        try {
            const salonId = getSalonId(req);
            await purchasesRepository.deleteHistorical(String(req.params.id), salonId, req.user?.userId ?? null);
            logger.info("Historical purchase deleted", { salonId, userId: req.user?.userId, purchaseId: req.params.id });
            sendSuccess(res, 200, { id: String(req.params.id) }, "Past bill deleted");
        } catch (err) { next(err); }
    },

    async list(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
        try {
            const salonId = getSalonId(req);
            const result = await purchasesRepository.list(
                {
                    search: (req.query.search as string) || undefined,
                    supplier_id: (req.query.supplier_id as string) || undefined,
                    date_from: (req.query.date_from as string) || undefined,
                    date_to: (req.query.date_to as string) || undefined,
                    page: asPositiveInt(req.query.page, 1),
                    limit: asPositiveInt(req.query.limit, 20),
                },
                salonId,
            );
            sendSuccess(res, 200, result);
        } catch (err) {
            next(err);
        }
    },

    async chart(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
        try {
            const salonId = getSalonId(req);
            const filters = {
                search: (req.query.search as string) || undefined,
                supplier_id: (req.query.supplier_id as string) || undefined,
                date_from: (req.query.date_from as string) || undefined,
                date_to: (req.query.date_to as string) || undefined,
            };
            const granularity: "day" | "week" | "month" =
                req.query.granularity === "week" || req.query.granularity === "month" ? req.query.granularity : "day";
            const topLimitRaw = Number(req.query.top_limit);
            const topLimit = Number.isFinite(topLimitRaw) && topLimitRaw > 0 ? Math.min(Math.floor(topLimitRaw), 50) : 5;

            const [daily, top_suppliers, top_products] = await Promise.all([
                purchasesRepository.chartTrend(filters, salonId, granularity),
                purchasesRepository.chartTopSuppliers(filters, salonId, topLimit),
                purchasesRepository.chartTopProducts(filters, salonId, topLimit),
            ]);

            sendSuccess(res, 200, { daily, top_suppliers, top_products });
        } catch (err) {
            next(err);
        }
    },

    async getById(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
        try {
            const salonId = getSalonId(req);
            const purchase = await purchasesRepository.getById(String(req.params.id), salonId);
            if (!purchase) {
                next(new AppError(404, "Purchase not found", "PURCHASE_NOT_FOUND"));
                return;
            }
            sendSuccess(res, 200, purchase);
        } catch (err) {
            next(err);
        }
    },
};
