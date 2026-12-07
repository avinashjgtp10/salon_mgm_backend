import { Request, Response, NextFunction } from "express";
import logger from "../../config/logger";
import { AppError } from "../../middleware/error.middleware";
import { sendSuccess } from "../utils/response.util";
import { productsService, brandsService } from "./products.service";
import { productsImportService } from "./products.import";
import { assertSalonLinks } from "../inventory/salon-links";
import {
    CreateProductBody, UpdateProductBody, ReorderPhotosBody,
    CreateBrandBody, UpdateBrandBody,
} from "./products.types";

type AuthRequest = Request & {
    user?: { userId: string; role?: string; salonId?: string };
};

const getSalonId = (req: AuthRequest): string => {
    const salonId = req.user?.salonId;
    if (!salonId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
    return salonId;
};

const getBaseUrl = (req: Request) => `${req.protocol}://${req.get("host")}`;

const parseListFilters = (req: AuthRequest) => {
    const { search, category_id, supplier_id, brand_id, product_type, retail_sales_enabled, min_price, max_price, stock, sort_by, sort_order } = req.query;
    return {
        search: search as string | undefined,
        category_id: category_id as string | undefined,
        supplier_id: supplier_id as string | undefined,
        brand_id: brand_id as string | undefined,
        product_type: product_type as "retail" | "consumable" | "both" | undefined,
        retail_sales_enabled:
            retail_sales_enabled !== undefined ? retail_sales_enabled === "true" : undefined,
        min_price: min_price ? parseFloat(min_price as string) : undefined,
        max_price: max_price ? parseFloat(max_price as string) : undefined,
        stock: stock as "all" | "low" | "in_stock" | "out_of_stock" | undefined,
        sort_by: sort_by as string | undefined,
        sort_order: sort_order as "ASC" | "DESC" | undefined,
    };
};

// Same shape as parseListFilters, sourced from a JSON body instead of query
// params — used by POST /products/search.
export const parseSearchFilters = (req: AuthRequest) => {
    const { search, category_id, brand_id, product_type, retail_sales_enabled, min_price, max_price, stock, sort_by, sort_order } = req.body ?? {};
    return {
        search: search as string | undefined,
        category_id: category_id as string | undefined,
        brand_id: brand_id as string | undefined,
        product_type: product_type as "retail" | "consumable" | "both" | undefined,
        retail_sales_enabled: typeof retail_sales_enabled === "boolean" ? retail_sales_enabled : undefined,
        min_price: min_price !== undefined ? Number(min_price) : undefined,
        max_price: max_price !== undefined ? Number(max_price) : undefined,
        stock: stock as "all" | "low" | "in_stock" | "out_of_stock" | undefined,
        sort_by: sort_by as string | undefined,
        sort_order: sort_order as "ASC" | "DESC" | undefined,
    };
};

// ─── Products Controller ──────────────────────────────────────────────────────

export const productsController = {
    // GET /api/v1/products
    async list(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            logger.debug("GET /products called", {
                requesterUserId: req.user?.userId, requesterRole: req.user?.role,
                path: req.originalUrl, method: req.method,
            });
            const { page, limit, pageSize } = req.query;
            const salonId = await getSalonId(req);
            const resolvedLimit = pageSize
                ? parseInt(pageSize as string, 10)
                : limit ? parseInt(limit as string, 10) : undefined;
            const result = await productsService.list({
                requesterUserId: req.user?.userId ?? "anonymous",
                requesterRole: req.user?.role,
                salonId,
                filters: {
                    ...parseListFilters(req),
                    page: page ? parseInt(page as string, 10) : undefined,
                    limit: resolvedLimit,
                },
            });
            return sendSuccess(res, 200, result, "Products fetched successfully");
        } catch (err) {
            logger.error("GET /products error", { err });
            return next(err);
        }
    },

    // POST /api/v1/products/search
    async search(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            logger.debug("POST /products/search called", {
                requesterUserId: req.user?.userId, requesterRole: req.user?.role,
                path: req.originalUrl, method: req.method,
            });
            const { page, limit, pageSize } = req.body ?? {};
            const salonId = await getSalonId(req);
            const resolvedLimit = pageSize !== undefined
                ? Number(pageSize)
                : limit !== undefined ? Number(limit) : undefined;
            const result = await productsService.list({
                requesterUserId: req.user?.userId ?? "anonymous",
                requesterRole: req.user?.role,
                salonId,
                filters: {
                    ...parseSearchFilters(req),
                    page: page !== undefined ? Number(page) : undefined,
                    limit: resolvedLimit,
                },
            });
            return sendSuccess(res, 200, result, "Products fetched successfully");
        } catch (err) {
            logger.error("POST /products/search error", { err });
            return next(err);
        }
    },

    // GET /api/v1/products/:id
    async getById(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const id = String(req.params.id || "").trim();
            logger.debug("GET /products/:id called", { productId: id, path: req.originalUrl, method: req.method });
            if (!id) throw new AppError(400, "id is required", "VALIDATION_ERROR");
            const salonId = await getSalonId(req);
            const product = await productsService.getById(id, salonId);
            return sendSuccess(res, 200, product, "Product fetched successfully");
        } catch (err) {
            logger.error("GET /products/:id error", { err });
            return next(err);
        }
    },

    // POST /api/v1/products
    async create(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const userId = req.user?.userId;
            const role = req.user?.role;
            logger.debug("POST /products called", { userId, role, path: req.originalUrl, method: req.method });
            if (!userId) throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
            const salonId = await getSalonId(req);
            const files = (req.files as Express.Multer.File[]) ?? [];
            const baseUrl = getBaseUrl(req);
            await assertSalonLinks(salonId, { suppliers: [req.body.supplier_id] });
            const product = await productsService.create({
                requesterUserId: userId,
                requesterRole: role,
                salonId,
                body: req.body as CreateProductBody,
                files: files.map((f) => ({ url: `${baseUrl}/uploads/${f.filename}`, filename: f.filename })),
            });
            return sendSuccess(res, 201, product, "Product created successfully");
        } catch (err) {
            logger.error("POST /products error", { err });
            return next(err);
        }
    },

    // PATCH /api/v1/products/:id
    async update(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const userId = req.user?.userId;
            const role = req.user?.role;
            const id = String(req.params.id || "").trim();
            logger.debug("PATCH /products/:id called", {
                productId: id, requesterUserId: userId, requesterRole: role,
                path: req.originalUrl, method: req.method,
            });
            if (!userId) throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
            if (!id) throw new AppError(400, "id is required", "VALIDATION_ERROR");
            const salonId = await getSalonId(req);
            await assertSalonLinks(salonId, { suppliers: [req.body.supplier_id] });
            const updated = await productsService.update({
                productId: id, requesterUserId: userId, requesterRole: role,
                salonId, patch: req.body as UpdateProductBody,
            });
            return sendSuccess(res, 200, updated, "Product updated successfully");
        } catch (err) {
            logger.error("PATCH /products/:id error", { err });
            return next(err);
        }
    },

    // DELETE /api/v1/products/:id
    async delete(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const userId = req.user?.userId;
            const role = req.user?.role;
            const id = String(req.params.id || "").trim();
            logger.debug("DELETE /products/:id called", {
                productId: id, requesterUserId: userId, requesterRole: role,
                path: req.originalUrl, method: req.method,
            });
            if (!userId) throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
            if (!id) throw new AppError(400, "id is required", "VALIDATION_ERROR");
            const salonId = await getSalonId(req);
            await productsService.delete({ productId: id, requesterUserId: userId, requesterRole: role, salonId });
            return sendSuccess(res, 200, { id }, "Product deleted successfully");
        } catch (err) {
            logger.error("DELETE /products/:id error", { err });
            return next(err);
        }
    },

    // POST /api/v1/products/:id/photos
    async uploadPhotos(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const userId = req.user?.userId;
            const id = String(req.params.id || "").trim();
            logger.debug("POST /products/:id/photos called", {
                productId: id, requesterUserId: userId, path: req.originalUrl, method: req.method,
            });
            if (!userId) throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
            if (!id) throw new AppError(400, "id is required", "VALIDATION_ERROR");
            const salonId = await getSalonId(req);
            const files = (req.files as Express.Multer.File[]) ?? [];
            const baseUrl = getBaseUrl(req);
            const photos = await productsService.uploadPhotos({
                productId: id,
                requesterUserId: userId,
                salonId,
                files: files.map((f) => ({ url: `${baseUrl}/uploads/${f.filename}`, filename: f.filename })),
            });
            return sendSuccess(res, 201, photos, "Photos uploaded successfully");
        } catch (err) {
            logger.error("POST /products/:id/photos error", { err });
            return next(err);
        }
    },

    // PUT /api/v1/products/:id/photos/reorder
    async reorderPhotos(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const userId = req.user?.userId;
            const id = String(req.params.id || "").trim();
            logger.debug("PUT /products/:id/photos/reorder called", {
                productId: id, requesterUserId: userId, path: req.originalUrl, method: req.method,
            });
            if (!userId) throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
            if (!id) throw new AppError(400, "id is required", "VALIDATION_ERROR");
            const salonId = await getSalonId(req);
            await productsService.reorderPhotos({
                productId: id, requesterUserId: userId, salonId, body: req.body as ReorderPhotosBody,
            });
            return sendSuccess(res, 200, null, "Photos reordered successfully");
        } catch (err) {
            logger.error("PUT /products/:id/photos/reorder error", { err });
            return next(err);
        }
    },

    // DELETE /api/v1/products/:id/photos/:photoId
    async deletePhoto(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const userId = req.user?.userId;
            const id = String(req.params.id || "").trim();
            const photoId = String(req.params.photoId || "").trim();
            logger.debug("DELETE /products/:id/photos/:photoId called", {
                productId: id, photoId, requesterUserId: userId, path: req.originalUrl, method: req.method,
            });
            if (!userId) throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
            if (!id) throw new AppError(400, "id is required", "VALIDATION_ERROR");
            if (!photoId) throw new AppError(400, "photoId is required", "VALIDATION_ERROR");
            const salonId = await getSalonId(req);
            await productsService.deletePhoto({ productId: id, photoId, requesterUserId: userId, salonId });
            return sendSuccess(res, 200, { id: photoId }, "Photo deleted successfully");
        } catch (err) {
            logger.error("DELETE /products/:id/photos/:photoId error", { err });
            return next(err);
        }
    },

    async exportCSV(req: any, res: any, next: any) {
        try {
            logger.debug("GET /products/export/csv called", { path: req.originalUrl, query: req.query });
            const salonId = await getSalonId(req);
            const { stream, filename } = await productsService.exportCSV({
                requesterUserId: req.user?.userId ?? "anonymous",
                requesterRole: req.user?.role,
                salonId,
                filters: parseListFilters(req),
            });
            res.setHeader("Content-Type", "text/csv");
            res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
            stream.pipe(res);
        } catch (err) { return next(err); }
    },

    async exportExcel(req: any, res: any, next: any) {
        try {
            logger.debug("GET /products/export/excel called", { path: req.originalUrl, query: req.query });
            const salonId = await getSalonId(req);
            const { buffer, filename } = await productsService.exportExcel({
                requesterUserId: req.user?.userId ?? "anonymous",
                requesterRole: req.user?.role,
                salonId,
                filters: parseListFilters(req),
            });
            res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
            res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
            res.send(buffer);
        } catch (err) { return next(err); }
    },

    async exportPDF(req: any, res: any, next: any) {
        try {
            logger.debug("GET /products/export/pdf called", { path: req.originalUrl, query: req.query });
            const salonId = await getSalonId(req);
            const { stream, filename } = await productsService.exportPDF({
                requesterUserId: req.user?.userId ?? "anonymous",
                requesterRole: req.user?.role,
                salonId,
                filters: parseListFilters(req),
            });
            res.setHeader("Content-Type", "application/pdf");
            res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
            stream.pipe(res);
        } catch (err) { return next(err); }
    },

    // POST /api/v1/products/import
    async importProducts(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const userId = req.user?.userId;
            const role = req.user?.role;
            logger.debug("POST /products/import called", {
                userId, role, path: req.originalUrl, method: req.method,
            });
            if (!userId) throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
            const salonId = await getSalonId(req);
            const file = (req.file as Express.Multer.File) ?? null;
            if (!file) throw new AppError(400, "No file uploaded", "VALIDATION_ERROR");
            const updateExisting = req.body?.updateExisting === "true" || req.body?.updateExisting === true;
            // dry_run=true: run every check but save nothing (the import screen validates first, then asks the user to confirm).
            const dryRun = String(req.body?.dry_run ?? req.query?.dry_run ?? "").toLowerCase() === "true";
            const result = await productsImportService.importProducts({
                file: file.buffer,
                filename: file.originalname,
                salonId,
                requesterUserId: userId,
                requesterRole: role,
                updateExisting,
                dryRun,
            });
            return sendSuccess(res, 200, result, `${dryRun ? "Dry run (nothing saved)" : "Import completed"}: ${result.success} created, ${result.failed} failed, ${result.skipped} skipped`);
        } catch (err) {
            logger.error("POST /products/import error", { err });
            return next(err);
        }
    },
};

// ─── Brands Controller ────────────────────────────────────────────────────────

export const brandsController = {
    // GET /api/v1/products/brands
    async list(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            logger.debug("GET /products/brands called", { path: req.originalUrl, method: req.method });
            const salonId = await getSalonId(req);
            const brands = await brandsService.list(salonId);
            return sendSuccess(res, 200, brands, "Brands fetched successfully");
        } catch (err) {
            logger.error("GET /products/brands error", { err });
            return next(err);
        }
    },

    // GET /api/v1/products/brands/:id
    async getById(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const id = String(req.params.id || "").trim();
            logger.debug("GET /products/brands/:id called", { brandId: id, path: req.originalUrl, method: req.method });
            if (!id) throw new AppError(400, "id is required", "VALIDATION_ERROR");
            const salonId = await getSalonId(req);
            const brand = await brandsService.getById(id, salonId);
            return sendSuccess(res, 200, brand, "Brand fetched successfully");
        } catch (err) {
            logger.error("GET /products/brands/:id error", { err });
            return next(err);
        }
    },

    // POST /api/v1/products/brands
    async create(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const userId = req.user?.userId;
            const role = req.user?.role;
            logger.debug("POST /products/brands called", { userId, role, path: req.originalUrl, method: req.method });
            if (!userId) throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
            const salonId = await getSalonId(req);
            const brand = await brandsService.create({
                requesterUserId: userId, requesterRole: role, salonId, body: req.body as CreateBrandBody,
            });
            return sendSuccess(res, 201, brand, "Brand created successfully");
        } catch (err) {
            logger.error("POST /products/brands error", { err });
            return next(err);
        }
    },

    // PATCH /api/v1/products/brands/:id
    async update(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const userId = req.user?.userId;
            const role = req.user?.role;
            const id = String(req.params.id || "").trim();
            logger.debug("PATCH /products/brands/:id called", {
                brandId: id, requesterUserId: userId, requesterRole: role,
                path: req.originalUrl, method: req.method,
            });
            if (!userId) throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
            if (!id) throw new AppError(400, "id is required", "VALIDATION_ERROR");
            const salonId = await getSalonId(req);
            const updated = await brandsService.update({
                brandId: id, requesterUserId: userId, requesterRole: role,
                salonId, patch: req.body as UpdateBrandBody,
            });
            return sendSuccess(res, 200, updated, "Brand updated successfully");
        } catch (err) {
            logger.error("PATCH /products/brands/:id error", { err });
            return next(err);
        }
    },

    // DELETE /api/v1/products/brands/:id
    async delete(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const userId = req.user?.userId;
            const role = req.user?.role;
            const id = String(req.params.id || "").trim();
            logger.debug("DELETE /products/brands/:id called", {
                brandId: id, requesterUserId: userId, requesterRole: role,
                path: req.originalUrl, method: req.method,
            });
            if (!userId) throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
            if (!id) throw new AppError(400, "id is required", "VALIDATION_ERROR");
            const salonId = await getSalonId(req);
            await brandsService.delete({ brandId: id, requesterUserId: userId, requesterRole: role, salonId });
            return sendSuccess(res, 200, { id }, "Brand deleted successfully");
        } catch (err) {
            logger.error("DELETE /products/brands/:id error", { err });
            return next(err);
        }
    },
};

