import { listTopups } from "../ewallet/ewallet.collections";
import { Request, Response, NextFunction } from "express";
import { reportsService } from "./reports.service";
import { sendSuccess } from "../utils/response.util";
import { getSalonId } from "../utils/salon.util";
import { AppError } from "../../middleware/error.middleware";
import { getHomeServiceReport } from "./homeService.report";

type AuthRequest = Request & {
    user?: {
        userId: string;
        role?: string;
        salonId?: string | null;
    };
};

const asString = (value: unknown): string | undefined => {
    return typeof value === "string" && value.trim() !== ""
        ? value
        : undefined;
};

// Shared between getSalesSummaryReport and getSalesSummaryReportChart — same
// filter set (both read the same table/date range), the chart endpoint just
// omits page/limit/is_export since it groups everything by day instead of
// paginating individual rows.
// Only "yes" / "no" mean anything; every other value is ignored (no filter).
function asHomeService(v: unknown): string | undefined {
    return v === "yes" || v === "no" ? v : undefined;
}

function parseSalesSummaryFilters(body: any) {
    return {
        start_date: asString(body.start_date),
        end_date: asString(body.end_date),
        staff_id: asString(body.staff_id),
        staff_ids: Array.isArray(body.staff_ids)
            ? body.staff_ids.map((v: unknown) => String(v)).filter(Boolean)
            : undefined,
        search: asString(body.search),
        status: asString(body.status),
        category_id: asString(body.category_id),
        category_ids: Array.isArray(body.category_ids)
            ? body.category_ids.map((v: unknown) => String(v)).filter(Boolean)
            : undefined,
        payment_mode: asString(body.payment_mode),
        payment_modes: Array.isArray(body.payment_modes)
            ? body.payment_modes.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
            : undefined,
        item_type: asString(body.item_type),
        item_types: Array.isArray(body.item_types)
            ? body.item_types.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
            : undefined,
        service_id: asString(body.service_id),
        service_ids: Array.isArray(body.service_ids)
            ? body.service_ids.map((v: unknown) => String(v)).filter(Boolean)
            : undefined,
        payment_status: asString(body.payment_status),
        payment_statuses: Array.isArray(body.payment_statuses)
            ? body.payment_statuses.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
            : undefined,
        include_gst: body.include_gst !== false,
        home_service: asHomeService(body.home_service),
    };
}

// ======================================================
// LEGACY REPORTS (pre-existing GET-based reports module)
// Mounted at /api/v1/reports via legacyReports.routes.ts — kept alongside
// the newer independent POST /api/report/* endpoints below.
// ======================================================

export const reportsController = {

 async getSalesSummary(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {

    try {

        const salonId = await getSalonId(req);

        const query = {
            period: asString(req.query.period),
            from: asString(req.query.from),
            to: asString(req.query.to),
        };

        const data = await reportsService.getSalesSummary(
            salonId,
            query
        );

        sendSuccess(
            res,
            200,
            data,
            "Sales Summary fetched successfully"
        );

    } catch (err) {
        next(err);
    }

},

async getSalesSummaryTable(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {

    try {

        const salonId = await getSalonId(req);

        const data = await reportsService.getSalesSummaryTable(
            salonId,
            {
                from: asString(req.query.from),
                to: asString(req.query.to),
            }
        );

        sendSuccess(
            res,
            200,
            data,
            "Sales Summary table fetched successfully"
        );

    } catch (err) {
        next(err);
    }

},


// ======================================================
// PRODUCT REVENUE REPORT
// GET /api/v1/reports/product-revenue
// ======================================================

async getProductRevenueReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);

        const data = await reportsService.getProductRevenueReport(
            salonId,
            {
                search: asString(req.query.search),

                from: asString(req.query.from),

                to: asString(req.query.to),

                category_id: asString(req.query.category_id),

                brand_id: asString(req.query.brand_id),

                sales_person: asString(req.query.sales_person),

                payment_mode: asString(req.query.payment_mode),

                page: req.query.page ? Number(req.query.page) : undefined,

                limit: req.query.limit ? Number(req.query.limit) : undefined,
            }
        );

        sendSuccess(
            res,
            200,
            data,
            "Product revenue report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

async getProductRevenueTable(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);

        const data = await reportsService.getProductRevenueTable(
            salonId,
            {
                from: asString(req.query.from),
                to: asString(req.query.to),
            }
        );

        sendSuccess(
            res,
            200,
            data,
            "Product revenue table fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

async getProductRevenue(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);

        const data = await reportsService.getProductRevenue(
         salonId,
            {
                from: asString(req.query.from),
                to: asString(req.query.to),
            }
        );

        sendSuccess(
            res,
            200,
            data,
            "Product revenue report fetched successfully"
        );

    } catch (error) {
        next(error);
    }
},

// ======================================================
// SERVICE REVENUE REPORT
// GET /api/v1/reports/service-revenue
// ======================================================

async getServiceRevenue(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);

        const data = await reportsService.getServiceRevenue(
            salonId,
            {
                from: asString(req.query.from),
                to: asString(req.query.to),
            }
        );

        sendSuccess(
            res,
            200,
            data,
            "Service revenue report fetched successfully"
        );

    } catch (error) {
        next(error);
    }
},

async getServiceRevenueTable(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);

        const data = await reportsService.getServiceRevenueTable(
            salonId,
            {
                from: asString(req.query.from),
                to: asString(req.query.to),
            }
        );

        sendSuccess(
            res,
            200,
            data,
            "Service revenue table fetched successfully"
        );

    } catch (error) {
        next(error);
    }
},

async getStylistRevenue(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);

        const data = await reportsService.getStylistRevenue(
            salonId,
            {
                from: asString(req.query.from),
                to: asString(req.query.to),
            }
        );

        sendSuccess(
            res,
            200,
            data,
            "Stylist revenue report fetched successfully"
        );

    } catch (error) {
        next(error);
    }
},

async getStylistRevenueTable(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);

        const data = await reportsService.getStylistRevenueTable(
            salonId,
            {
                from: asString(req.query.from),
                to: asString(req.query.to),
            }
        );

        sendSuccess(
            res,
            200,
            data,
            "Stylist revenue table fetched successfully"
        );

    } catch (error) {
        next(error);
    }
},

async getTipReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);

        const data = await reportsService.getTipReport(
            salonId,
            {
                from: asString(req.query.from),
                to: asString(req.query.to),
                search: asString(req.query.search),
                stylist: asString(req.query.stylist),
                payment: asString(req.query.payment),
                status: asString(req.query.status),
            }
        );

        sendSuccess(
            res,
            200,
            data,
            "Tip report fetched successfully"
        );

    } catch (error) {
        next(error);
    }
},

async getTipReportTable(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);

        const data = await reportsService.getTipReportTable(
            salonId,
            {
                from: asString(req.query.from),
                to: asString(req.query.to),
            }
        );

        sendSuccess(
            res,
            200,
            data,
            "Tip report table fetched successfully"
        );

    } catch (error) {
        next(error);
    }
},

async getAppointmentReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);

        const data = await reportsService.getAppointmentReport(
            salonId,
            {
                from: asString(req.query.from),
                to: asString(req.query.to),
            }
        );

        sendSuccess(
            res,
            200,
            data,
            "Appointment report fetched successfully"
        );

    } catch (error) {
        next(error);
    }
},

async getAppointmentReportTable(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);

        const data = await reportsService.getAppointmentReportTable(
            salonId,
            {
                from: asString(req.query.from),
                to: asString(req.query.to),
            }
        );

        sendSuccess(
            res,
            200,
            data,
            "Appointment report table fetched successfully"
        );

    } catch (error) {
        next(error);
    }
},

async getAppointmentDetailTable(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const statusesRaw = asString(req.query.statuses);

        const data = await reportsService.getAppointmentDetailTable(
            salonId,
            {
                from: asString(req.query.from),
                to: asString(req.query.to),
                dateType: req.query.dateType === "booking" ? "booking" : "appointment",
                statuses: statusesRaw ? statusesRaw.split(",").map((s) => s.trim()).filter(Boolean) : undefined,
            }
        );

        sendSuccess(
            res,
            200,
            data,
            "Appointment detail report fetched successfully"
        );

    } catch (error) {
        next(error);
    }
},

async getDailySheetTable(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const date = asString(req.query.date);

        if (!date) {
            res.status(400).json({ success: false, message: "date is required" });
            return;
        }

        const data = await reportsService.getDailySheetTable(
            salonId,
            {
                date,
                service: asString(req.query.service),
                staff: asString(req.query.staff),
            }
        );

        sendSuccess(
            res,
            200,
            data,
            "Daily sheet report fetched successfully"
        );

    } catch (error) {
        next(error);
    }
},

async getRewardPointsSummary(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);

        const data = await reportsService.getRewardPointsSummary(
            salonId,
            {
                search: asString(req.query.search),
            }
        );

        sendSuccess(
            res,
            200,
            data,
            "Reward points summary fetched successfully"
        );

    } catch (error) {
        next(error);
    }
},

async getServiceReminderReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);

        const data = await reportsService.getServiceReminderReport(
            salonId,
            {
                from: asString(req.query.from),
                to: asString(req.query.to),
            }
        );

        sendSuccess(
            res,
            200,
            data,
            "Service reminder report fetched successfully"
        );

    } catch (error) {
        next(error);
    }
},

async getServiceReminderTable(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);

        const data = await reportsService.getServiceReminderTable(
            salonId,
            {
                from: asString(req.query.from),
                to: asString(req.query.to),
            }
        );

        sendSuccess(
            res,
            200,
            data,
            "Service reminder table fetched successfully"
        );

    } catch (error) {
        next(error);
    }
},

async getGuestCollectionReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);

        const data = await reportsService.getGuestCollectionReport(
            salonId,
            {
                from: asString(req.query.from),
                to: asString(req.query.to),
            }
        );

        sendSuccess(
            res,
            200,
            data,
            "Guest collection report fetched successfully"
        );

    } catch (error) {
        next(error);
    }
},

async getGuestCollectionTable(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);

        const data = await reportsService.getGuestCollectionTable(
            salonId,
            {
                from: asString(req.query.from),
                to: asString(req.query.to),
            }
        );

        sendSuccess(
            res,
            200,
            data,
            "Guest collection table fetched successfully"
        );

    } catch (error) {
        next(error);
    }
},

async getStaffAttendanceReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);

        const data = await reportsService.getStaffAttendanceReport(
            salonId,
            {
                from: asString(req.query.from),
                to: asString(req.query.to),
            }
        );

        sendSuccess(
            res,
            200,
            data,
            "Staff attendance report fetched successfully"
        );

    } catch (error) {
        next(error);
    }
},

async getStaffAttendanceTable(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);

        const data = await reportsService.getStaffAttendanceTable(
            salonId,
            {
                from: asString(req.query.from),
                to: asString(req.query.to),
            }
        );

        sendSuccess(
            res,
            200,
            data,
            "Staff attendance table fetched successfully"
        );

    } catch (error) {
        next(error);
    }
},

async getBalanceReceivedReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);

        const data = await reportsService.getBalanceReceivedReport(
            salonId,
            {
                from: asString(req.query.from),
                to: asString(req.query.to),
                search: asString(req.query.search),
                page: req.query.page ? Number(req.query.page) : undefined,
                limit: req.query.limit ? Number(req.query.limit) : undefined,
                sort_by: asString(req.query.sort_by),
                sort_order: asString(req.query.sort_order) as "asc" | "desc" | undefined,
            }
        );

        sendSuccess(
            res,
            200,
            data,
            "Balance received report fetched successfully"
        );

    } catch (error) {
        next(error);
    }
},

async getBalanceReceivedTable(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);

        const data = await reportsService.getBalanceReceivedTable(
            salonId,
            {
                from: asString(req.query.from),
                to: asString(req.query.to),
            }
        );

        sendSuccess(
            res,
            200,
            data,
            "Balance received table fetched successfully"
        );

    } catch (error) {
        next(error);
    }
},

async getDayWiseReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);

        const data = await reportsService.getDayWiseReport(
            salonId,
            {
                from: asString(req.query.from),
                to: asString(req.query.to),
                search: asString(req.query.search),
                page: req.query.page ? Number(req.query.page) : undefined,
                limit: req.query.limit ? Number(req.query.limit) : undefined,
                sort_by: asString(req.query.sort_by),
                sort_order: asString(req.query.sort_order) as "asc" | "desc" | undefined,
            }
        );

        sendSuccess(
            res,
            200,
            data,
            "Day wise report fetched successfully"
        );

    } catch (error) {
        next(error);
    }
},

async getDayWiseTable(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);

        const data = await reportsService.getDayWiseTable(
            salonId,
            {
                from: asString(req.query.from),
                to: asString(req.query.to),
            }
        );

        sendSuccess(
            res,
            200,
            data,
            "Day wise table fetched successfully"
        );

    } catch (error) {
        next(error);
    }
},

async getCouponRedemptionReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);

        const data = await reportsService.getCouponRedemptionReport(
            salonId,
            {
                from: asString(req.query.from),
                to: asString(req.query.to),
            }
        );

        sendSuccess(
            res,
            200,
            data,
            "Coupon redemption report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

async getCouponRedemptionTable(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);

        const data = await reportsService.getCouponRedemptionTable(
            salonId,
            {
                from: asString(req.query.from),
                to: asString(req.query.to),
            }
        );

        sendSuccess(
            res,
            200,
            data,
            "Coupon redemption table fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},


// ======================================================
// INDEPENDENT REPORT APIs — POST /api/report/*
// Read sales/sale_items/payments/appointments directly via SQL, never
// through the legacy handlers above or the Appointment HTTP API/service.
// ======================================================

async getSalesSummaryReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            ...parseSalesSummaryFilters(body),
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getSalesSummaryReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Sales summary report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// Powers the Sales Summary report's Graph page (Overview tab) — trend,
// payment mode split, item type / category / staff / service breakdowns,
// payment status split, day/time heatmap, and period-over-period comparison,
// all for the same filters currently applied to the table.
async getSalesSummaryReportChart(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};
        const filters = parseSalesSummaryFilters(body);
        const granularity: "day" | "week" | "month" =
            body.granularity === "week" || body.granularity === "month" ? body.granularity : "day";
        const topLimit = Number.isFinite(Number(body.top_limit)) && Number(body.top_limit) > 0
            ? Math.min(Math.floor(Number(body.top_limit)), 50)
            : 5;

        const data = await reportsService.getSalesSummaryReportChart(salonId, filters, granularity, topLimit);

        sendSuccess(
            res,
            200,
            data,
            "Sales summary chart fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

async getSaleDetail(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const data = await reportsService.getSaleDetail(salonId, String(req.params.saleId));

        if (!data.sale) {
            throw new AppError(404, "Sale not found", "NOT_FOUND");
        }

        sendSuccess(
            res,
            200,
            data,
            "Sale detail fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// DAILY SHEET REPORT (independent report API)
// POST /api/report/daily-sheet
// ======================================================

async getDailySheetReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            date: asString(body.date),
            service_id: asString(body.service_id),
            service_ids: Array.isArray(body.service_ids)
                ? body.service_ids.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            staff_ids: Array.isArray(body.staff_ids)
                ? body.staff_ids.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            search: asString(body.search),
            payment_mode: asString(body.payment_mode),
            payment_modes: Array.isArray(body.payment_modes)
                ? body.payment_modes.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            status: asString(body.status),
            statuses: Array.isArray(body.statuses)
                ? body.statuses.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            item_type: asString(body.item_type),
            item_types: Array.isArray(body.item_types)
                ? body.item_types.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            time_from: asString(body.time_from),
            time_to: asString(body.time_to),
            home_service: asHomeService(body.home_service),
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getDailySheetReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Daily sheet report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// PRODUCT RETAIL REPORT (independent report API)
// POST /api/report/product-retail
// ======================================================

async getProductRetailReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            product_id: asString(body.product_id),
            search: asString(body.search),
            staff_ids: Array.isArray(body.staff_ids)
                ? body.staff_ids.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            brand_id: asString(body.brand_id),
            brand_ids: Array.isArray(body.brand_ids)
                ? body.brand_ids.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            category_id: asString(body.category_id),
            category_ids: Array.isArray(body.category_ids)
                ? body.category_ids.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            min_price: body.min_price !== undefined ? Number(body.min_price) : undefined,
            max_price: body.max_price !== undefined ? Number(body.max_price) : undefined,
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getProductRetailReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Product retail report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// Powers the Product Retail report's Graph page (same "click the graph icon
// next to the table" pattern as Sales Summary) — trend, payment mode split,
// and top products/brands/categories/staff, all for the same filters
// currently applied to the table.
async getProductRetailReportChart(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            search: asString(body.search),
            staff_ids: Array.isArray(body.staff_ids)
                ? body.staff_ids.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            brand_id: asString(body.brand_id),
            brand_ids: Array.isArray(body.brand_ids)
                ? body.brand_ids.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            category_id: asString(body.category_id),
            category_ids: Array.isArray(body.category_ids)
                ? body.category_ids.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            min_price: body.min_price !== undefined ? Number(body.min_price) : undefined,
            max_price: body.max_price !== undefined ? Number(body.max_price) : undefined,
        };
        const granularity: "day" | "week" | "month" =
            body.granularity === "week" || body.granularity === "month" ? body.granularity : "day";
        const topLimit = Number.isFinite(Number(body.top_limit)) && Number(body.top_limit) > 0
            ? Math.min(Math.floor(Number(body.top_limit)), 50)
            : 5;

        const data = await reportsService.getProductRetailReportChart(salonId, filters, granularity, topLimit);

        sendSuccess(
            res,
            200,
            data,
            "Product retail chart fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// SERVICE SALE REPORT (independent report API)
// POST /api/report/service-sale
// ======================================================

async getServiceSaleReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            staff_ids: Array.isArray(body.staff_ids)
                ? body.staff_ids.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            category_id: asString(body.category_id),
            category_ids: Array.isArray(body.category_ids)
                ? body.category_ids.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            service_id: asString(body.service_id),
            service_ids: Array.isArray(body.service_ids)
                ? body.service_ids.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            min_price: body.min_price !== undefined ? Number(body.min_price) : undefined,
            max_price: body.max_price !== undefined ? Number(body.max_price) : undefined,
            payment_method: asString(body.payment_method),
            payment_methods: Array.isArray(body.payment_methods)
                ? body.payment_methods.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            search: asString(body.search),
            sort_by: asString(body.sort_by) as
                | "date" | "invoice_no" | "service_name" | "staff_name" | "price" | "total"
                | undefined,
            sort_dir: asString(body.sort_dir) as "asc" | "desc" | undefined,
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getServiceSaleReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Service sale report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// Powers the Service Sale report's Graph page.
async getServiceSaleReportChart(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            staff_ids: Array.isArray(body.staff_ids)
                ? body.staff_ids.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            category_id: asString(body.category_id),
            category_ids: Array.isArray(body.category_ids)
                ? body.category_ids.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            service_id: asString(body.service_id),
            service_ids: Array.isArray(body.service_ids)
                ? body.service_ids.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            min_price: body.min_price !== undefined ? Number(body.min_price) : undefined,
            max_price: body.max_price !== undefined ? Number(body.max_price) : undefined,
            payment_method: asString(body.payment_method),
            payment_methods: Array.isArray(body.payment_methods)
                ? body.payment_methods.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            search: asString(body.search),
        };
        const granularity: "day" | "week" | "month" =
            body.granularity === "week" || body.granularity === "month" ? body.granularity : "day";
        const topLimit = Number.isFinite(Number(body.top_limit)) && Number(body.top_limit) > 0
            ? Math.min(Math.floor(Number(body.top_limit)), 50)
            : 5;

        const data = await reportsService.getServiceSaleReportChart(salonId, filters, granularity, topLimit);

        sendSuccess(
            res,
            200,
            data,
            "Service sale chart fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// GST / TAXES REPORT (independent report API)
// POST /api/report/gst
// ======================================================

async getGstReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            staff_ids: Array.isArray(body.staff_ids)
                ? body.staff_ids.map((v: unknown) => String(v)).filter(Boolean)
                : undefined,
            item_types: Array.isArray(body.item_types)
                ? body.item_types.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            payment_methods: Array.isArray(body.payment_methods)
                ? body.payment_methods.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            search: asString(body.search),
            // 'non_gst' lists invoices with no GST; anything else (including absent) is the normal GST report.
            gst_mode: body.gst_mode === "non_gst" ? ("non_gst" as const) : ("gst" as const),
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getGstReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "GST report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// PRODUCT INVENTORY SALES (independent report API)
// POST /api/report/product-inventory-sales
// Per-product units-sold + tax-inclusive revenue, keyed by product_id, for
// the Product Inventory report's "Sales" column.
// ======================================================

async getProductInventorySales(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};
        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
        };
        const data = await reportsService.getProductInventorySales(salonId, filters);
        sendSuccess(res, 200, data, "Product inventory sales fetched successfully");
    } catch (err) {
        next(err);
    }
},

// ======================================================
// PRODUCT MARGIN REPORT (independent report API)
// POST /api/report/product-margin
// ======================================================

async getProductMarginReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            search: asString(body.search),
            brand_ids: Array.isArray(body.brand_ids)
                ? body.brand_ids.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            category_ids: Array.isArray(body.category_ids)
                ? body.category_ids.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getProductMarginReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Product margin report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// REWARD POINTS REPORT (independent report API)
// POST /api/report/reward-points
// ======================================================

async getRewardPointsReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const numOrUndefined = (v: unknown) => v !== undefined && v !== null && v !== "" ? Number(v) : undefined;
        const filters = {
            search: asString(body.search),
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            status: asString(body.status) as any,
            points_available_min: numOrUndefined(body.points_available_min),
            points_available_max: numOrUndefined(body.points_available_max),
            points_redeemed_min: numOrUndefined(body.points_redeemed_min),
            points_redeemed_max: numOrUndefined(body.points_redeemed_max),
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getRewardPointsReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Reward points report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// E-WALLET REPORT (independent report API)
// POST /api/report/ewallet
// ======================================================

async getEwalletTopups(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};
        const data = await listTopups(salonId, { start_date: asString(body.start_date), end_date: asString(body.end_date) });
        sendSuccess(res, 200, data, "E-wallet top-ups fetched successfully");
    } catch (error) {
        next(error);
    }
},

async getEwalletReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            search: asString(body.search),
            as_of_date: asString(body.as_of_date),
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            status: asString(body.status),
            balance_min: body.balance_min !== undefined ? Number(body.balance_min) : undefined,
            balance_max: body.balance_max !== undefined ? Number(body.balance_max) : undefined,
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getEwalletReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "E-wallet report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// PRODUCT INVENTORY REPORT (independent report API)
// POST /api/report/product-inventory
// ======================================================

async getProductInventoryReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            search: asString(body.search),
            category_id: asString(body.category_id),
            category_ids: Array.isArray(body.category_ids) ? body.category_ids.map(String) : undefined,
            brand_id: asString(body.brand_id),
            brand_ids: Array.isArray(body.brand_ids) ? body.brand_ids.map(String) : undefined,
            stock_status: (body.stock_status === "in_stock" || body.stock_status === "low_stock" || body.stock_status === "out_of_stock")
                ? body.stock_status
                : undefined,
            date_from: asString(body.date_from),
            date_to: asString(body.date_to),
            expiry_from: asString(body.expiry_from),
            expiry_to: asString(body.expiry_to),
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getProductInventoryReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Product inventory report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// Powers the Product Inventory report's Graph page.
async getProductInventoryChart(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            search: asString(body.search),
            category_id: asString(body.category_id),
            category_ids: Array.isArray(body.category_ids) ? body.category_ids.map(String) : undefined,
            brand_id: asString(body.brand_id),
            brand_ids: Array.isArray(body.brand_ids) ? body.brand_ids.map(String) : undefined,
            stock_status: (body.stock_status === "in_stock" || body.stock_status === "low_stock" || body.stock_status === "out_of_stock")
                ? body.stock_status
                : undefined,
            date_from: asString(body.date_from),
            date_to: asString(body.date_to),
            expiry_from: asString(body.expiry_from),
            expiry_to: asString(body.expiry_to),
        };
        const topLimit = Number.isFinite(Number(body.top_limit)) && Number(body.top_limit) > 0
            ? Math.min(Math.floor(Number(body.top_limit)), 50)
            : 5;

        const data = await reportsService.getProductInventoryChart(salonId, filters, topLimit);

        sendSuccess(
            res,
            200,
            data,
            "Product inventory chart fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// SLOW MOVING / FAST MOVING PRODUCTS REPORTS (independent report APIs)
// ======================================================

async getSlowMovingProductsReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            search: asString(body.search),
            category_id: asString(body.category_id),
            category_ids: Array.isArray(body.category_ids) ? body.category_ids.map(String) : undefined,
            brand_id: asString(body.brand_id),
            brand_ids: Array.isArray(body.brand_ids) ? body.brand_ids.map(String) : undefined,
            date_from: asString(body.date_from),
            date_to: asString(body.date_to),
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
            sort_by: asString(body.sort_by),
            sort_dir: body.sort_dir === "desc" ? ("desc" as const) : body.sort_dir === "asc" ? ("asc" as const) : undefined,
        };

        const data = await reportsService.getSlowMovingProductsReport(salonId, filters);

        sendSuccess(res, 200, data, "Slow moving products report fetched successfully");
    } catch (error) {
        next(error);
    }
},

async getFastMovingProductsReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            search: asString(body.search),
            category_id: asString(body.category_id),
            category_ids: Array.isArray(body.category_ids) ? body.category_ids.map(String) : undefined,
            brand_id: asString(body.brand_id),
            brand_ids: Array.isArray(body.brand_ids) ? body.brand_ids.map(String) : undefined,
            date_from: asString(body.date_from),
            date_to: asString(body.date_to),
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
            sort_by: asString(body.sort_by),
            sort_dir: body.sort_dir === "desc" ? ("desc" as const) : body.sort_dir === "asc" ? ("asc" as const) : undefined,
        };

        const data = await reportsService.getFastMovingProductsReport(salonId, filters);

        sendSuccess(res, 200, data, "Fast moving products report fetched successfully");
    } catch (error) {
        next(error);
    }
},

// ======================================================
// BRAND PERFORMANCE REPORT (independent report API)
// POST /api/report/brand-performance
// ======================================================

async getBrandPerformanceReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            search: asString(body.search),
            brand_id: asString(body.brand_id),
            brand_ids: Array.isArray(body.brand_ids) ? body.brand_ids.map(String) : undefined,
            date_from: asString(body.date_from),
            date_to: asString(body.date_to),
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getBrandPerformanceReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Brand performance report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// PURCHASE VS SALES INVENTORY REPORT (independent report API)
// POST /api/report/purchase-vs-sales
// ======================================================

async getPurchaseVsSalesReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            search: asString(body.search),
            category_id: asString(body.category_id),
            category_ids: Array.isArray(body.category_ids) ? body.category_ids.map(String) : undefined,
            brand_id: asString(body.brand_id),
            brand_ids: Array.isArray(body.brand_ids) ? body.brand_ids.map(String) : undefined,
            date_from: asString(body.date_from),
            date_to: asString(body.date_to),
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getPurchaseVsSalesReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Purchase vs sales inventory report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// STOCK MOVEMENT REPORT (independent report API)
// POST /api/report/stock-movement
// ======================================================

async getStockMovementReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            search: asString(body.search),
            category_id: asString(body.category_id),
            category_ids: Array.isArray(body.category_ids) ? body.category_ids.map(String) : undefined,
            brand_id: asString(body.brand_id),
            brand_ids: Array.isArray(body.brand_ids) ? body.brand_ids.map(String) : undefined,
            stock_status: body.stock_status as "in_stock" | "low_stock" | "out_of_stock" | undefined,
            product_type: body.product_type as "retail" | "consumable" | "both" | undefined,
            branch_id: asString(body.branch_id),
            product_id: asString(body.product_id),
            product_ids: Array.isArray(body.product_ids) ? body.product_ids.map(String) : undefined,
            date_from: asString(body.date_from),
            date_to: asString(body.date_to),
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getStockMovementReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Stock movement report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// CLIENT REVENUE REPORT (independent report API)
// POST /api/report/client-revenue
// ======================================================

async getClientRevenueReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            search: asString(body.search),
            staff_ids: Array.isArray(body.staff_ids)
                ? body.staff_ids.map((v: unknown) => String(v)).filter(Boolean)
                : undefined,
            gender: asString(body.gender),
            membership_status: asString(body.membership_status),
            last_visit_from: asString(body.last_visit_from),
            last_visit_to: asString(body.last_visit_to),
            sort_by: asString(body.sort_by),
            sort_dir: body.sort_dir === "asc" ? "asc" as const : body.sort_dir === "desc" ? "desc" as const : undefined,
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getClientRevenueReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Client revenue report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// Powers the Client Revenue report's Graph page.
async getClientRevenueReportChart(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            search: asString(body.search),
            staff_ids: Array.isArray(body.staff_ids)
                ? body.staff_ids.map((v: unknown) => String(v)).filter(Boolean)
                : undefined,
            gender: asString(body.gender),
            membership_status: asString(body.membership_status),
            last_visit_from: asString(body.last_visit_from),
            last_visit_to: asString(body.last_visit_to),
        };
        const granularity: "day" | "week" | "month" =
            body.granularity === "week" || body.granularity === "month" ? body.granularity : "day";
        const topLimit = Number.isFinite(Number(body.top_limit)) && Number(body.top_limit) > 0
            ? Math.min(Math.floor(Number(body.top_limit)), 50)
            : 5;

        const data = await reportsService.getClientRevenueReportChart(salonId, filters, granularity, topLimit);

        sendSuccess(
            res,
            200,
            data,
            "Client revenue chart fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// ALL CLIENTS REPORT (independent report API)
// POST /api/report/all-clients
// ======================================================

async getAllClientsReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const asStringArray = (value: unknown): string[] | undefined =>
            Array.isArray(value)
                ? value.map((v: unknown) => String(v)).filter(Boolean)
                : undefined;
        const asBool = (value: unknown): boolean | undefined =>
            typeof value === "boolean" ? value : undefined;

        const filters = {
            search: asString(body.search),
            genders: asStringArray(body.genders),
            client_source: asString(body.client_source),
            birth_month: body.birth_month !== undefined ? Number(body.birth_month) : undefined,
            joined_from: asString(body.joined_from),
            joined_to: asString(body.joined_to),
            total_spend_min: body.total_spend_min !== undefined ? Number(body.total_spend_min) : undefined,
            total_spend_max: body.total_spend_max !== undefined ? Number(body.total_spend_max) : undefined,
            has_membership: asBool(body.has_membership),
            has_package: asBool(body.has_package),
            last_visit_from: asString(body.last_visit_from),
            last_visit_to: asString(body.last_visit_to),
            customer_type: body.customer_type === "new" ? "new" as const : body.customer_type === "repetitive" ? "repetitive" as const : undefined,
            status: body.status === "active" ? "active" as const : body.status === "blocked" ? "blocked" as const : undefined,
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getAllClientsReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "All clients report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// BIRTHDAY REPORT (independent report API)
// POST /api/report/birthday
// ======================================================

async getBirthdayReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const asStringArray = (value: unknown): string[] | undefined =>
            Array.isArray(value)
                ? value.map((v: unknown) => String(v)).filter(Boolean)
                : undefined;

        const filters = {
            search: asString(body.search),
            genders: asStringArray(body.genders),
            status: body.status === "active" ? "active" as const : body.status === "blocked" ? "blocked" as const : undefined,
            birth_month: body.birth_month !== undefined ? Number(body.birth_month) : undefined,
            upcoming_within_days: body.upcoming_within_days !== undefined && body.upcoming_within_days !== null && body.upcoming_within_days !== ""
                ? Number(body.upcoming_within_days) : undefined,
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getBirthdayReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Birthday report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// ANNIVERSARY REPORT (independent report API)
// POST /api/report/anniversary
// ======================================================

async getAnniversaryReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            search: asString(body.search),
            status: body.status === "active" ? "active" as const : body.status === "blocked" ? "blocked" as const : undefined,
            anniversary_month: body.anniversary_month !== undefined ? Number(body.anniversary_month) : undefined,
            upcoming_within_days: body.upcoming_within_days !== undefined && body.upcoming_within_days !== null && body.upcoming_within_days !== ""
                ? Number(body.upcoming_within_days) : undefined,
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getAnniversaryReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Anniversary report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// NEW CLIENT FOLLOW-UP REPORT (independent report API)
// POST /api/report/new-client-follow-up
// ======================================================

async getNewClientFollowUpReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            new_within_days: body.new_within_days !== undefined ? Number(body.new_within_days) : undefined,
            search: asString(body.search),
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getNewClientFollowUpReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "New client follow-up report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// CANCELLATION RECOVERY REPORT (independent report API)
// POST /api/report/cancellation-recovery
// ======================================================

async getCancellationRecoveryReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            cancelled_within_days: body.cancelled_within_days !== undefined ? Number(body.cancelled_within_days) : undefined,
            search: asString(body.search),
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getCancellationRecoveryReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Cancellation recovery report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// MEMBERSHIP OPPORTUNITY REPORT (independent report API)
// POST /api/report/membership-opportunity
// ======================================================

async getMembershipOpportunityReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const asStringArray = (value: unknown): string[] | undefined =>
            Array.isArray(value)
                ? value.map((v: unknown) => String(v)).filter(Boolean)
                : undefined;

        const filters = {
            window_days: body.window_days !== undefined ? Number(body.window_days) : undefined,
            min_visits: body.min_visits !== undefined ? Number(body.min_visits) : undefined,
            search: asString(body.search),
            has_membership: body.has_membership === "has" ? "has" as const : body.has_membership === "no" ? "no" as const : undefined,
            last_visit_from: asString(body.last_visit_from),
            last_visit_to: asString(body.last_visit_to),
            genders: asStringArray(body.genders),
            client_source: asString(body.client_source),
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getMembershipOpportunityReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Membership opportunity report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// NO-SHOW RECOVERY REPORT (independent report API)
// POST /api/report/no-show-recovery
// ======================================================

async getNoShowRecoveryReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const asStringArray = (value: unknown): string[] | undefined =>
            Array.isArray(value)
                ? value.map((v: unknown) => String(v)).filter(Boolean)
                : undefined;

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            staff_ids: asStringArray(body.staff_ids),
            service_ids: asStringArray(body.service_ids),
            search: asString(body.search),
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getNoShowRecoveryReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "No-show recovery report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// ENQUIRY REPORT (independent report API)
// POST /api/report/enquiries
// ======================================================

async getEnquiryReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const asStringArray = (value: unknown): string[] | undefined =>
            Array.isArray(value)
                ? value.map((v: unknown) => String(v)).filter(Boolean)
                : undefined;

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            staff_ids: asStringArray(body.staff_ids),
            service_ids: asStringArray(body.service_ids),
            statuses: asStringArray(body.statuses),
            sources: asStringArray(body.sources),
            follow_up_date: asString(body.follow_up_date),
            search: asString(body.search),
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getEnquiryReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Enquiry report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// Powers the Enquiry Report's Graph page.
async getEnquiryReportChart(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const asStringArray = (value: unknown): string[] | undefined =>
            Array.isArray(value)
                ? value.map((v: unknown) => String(v)).filter(Boolean)
                : undefined;

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            staff_ids: asStringArray(body.staff_ids),
            service_ids: asStringArray(body.service_ids),
            statuses: asStringArray(body.statuses),
            sources: asStringArray(body.sources),
            follow_up_date: asString(body.follow_up_date),
            search: asString(body.search),
        };
        const granularity: "day" | "week" | "month" =
            body.granularity === "week" || body.granularity === "month" ? body.granularity : "day";
        const topLimit = Number.isFinite(Number(body.top_limit)) && Number(body.top_limit) > 0
            ? Math.min(Math.floor(Number(body.top_limit)), 50)
            : 5;

        const data = await reportsService.getEnquiryReportChart(salonId, filters, granularity, topLimit);

        sendSuccess(
            res,
            200,
            data,
            "Enquiry chart fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// CUSTOMER FREQUENCY REPORT (independent report API)
// POST /api/report/customer-frequency
// ======================================================

async getCustomerFrequencyReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const allowedCustomerTypes = ["most_frequent", "least_frequent", "most_spending", "least_spending", "new", "old", "lost"];
        const customerType = asString(body.customer_type);

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            search: asString(body.search),
            staff_ids: Array.isArray(body.staff_ids)
                ? body.staff_ids.map((v: unknown) => String(v)).filter(Boolean)
                : undefined,
            customer_type: customerType && allowedCustomerTypes.includes(customerType)
                ? customerType as "most_frequent" | "least_frequent" | "most_spending" | "least_spending" | "new" | "old" | "lost"
                : undefined,
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getCustomerFrequencyReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Customer frequency report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// Powers the Client Frequency report's Graph page.
async getCustomerFrequencyReportChart(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const allowedCustomerTypes = ["most_frequent", "least_frequent", "most_spending", "least_spending", "new", "old", "lost"];
        const customerType = asString(body.customer_type);

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            search: asString(body.search),
            staff_ids: Array.isArray(body.staff_ids)
                ? body.staff_ids.map((v: unknown) => String(v)).filter(Boolean)
                : undefined,
            customer_type: customerType && allowedCustomerTypes.includes(customerType)
                ? customerType as "most_frequent" | "least_frequent" | "most_spending" | "least_spending" | "new" | "old" | "lost"
                : undefined,
        };
        const granularity: "day" | "week" | "month" =
            body.granularity === "week" || body.granularity === "month" ? body.granularity : "day";
        const topLimit = Number.isFinite(Number(body.top_limit)) && Number(body.top_limit) > 0
            ? Math.min(Math.floor(Number(body.top_limit)), 50)
            : 5;

        const data = await reportsService.getCustomerFrequencyReportChart(salonId, filters, granularity, topLimit);

        sendSuccess(
            res,
            200,
            data,
            "Customer frequency chart fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// LOST CUSTOMERS REPORT (independent report API)
// POST /api/report/lost-customers
// ======================================================

async getLostCustomersReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            search: asString(body.search),
            staff_ids: Array.isArray(body.staff_ids)
                ? body.staff_ids.map((v: unknown) => String(v)).filter(Boolean)
                : undefined,
            lost_days: body.lost_days !== undefined ? Number(body.lost_days) : undefined,
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getLostCustomersReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Lost customers report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// REFERRAL REPORT (independent report API)
// POST /api/report/referral
// ======================================================

async getReferralReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            search: asString(body.search),
            staff_ids: Array.isArray(body.staff_ids)
                ? body.staff_ids.map((v: unknown) => String(v)).filter(Boolean)
                : undefined,
            reward_status: asString(body.reward_status),
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getReferralReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Referral report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// CLIENT SOURCE REPORT (independent report API)
// POST /api/report/client-source
// ======================================================

async getClientSourceReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            sources: Array.isArray(body.sources)
                ? body.sources.map((v: unknown) => String(v)).filter(Boolean)
                : undefined,
        };

        const data = await reportsService.getClientSourceReport(salonId, filters);

        sendSuccess(res, 200, data, "Client source report fetched successfully");
    } catch (error) {
        next(error);
    }
},

// ======================================================
// CUSTOMER SPEND SEGMENTS REPORT (independent report API)
// POST /api/report/customer-spend
// ======================================================

async getCustomerSpendReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const asStringArray = (value: unknown): string[] | undefined =>
            Array.isArray(value)
                ? value.map((v: unknown) => String(v)).filter(Boolean)
                : undefined;

        // Only the three real segment keys may reach the SQL — anything else
        // would silently return an empty table.
        const ALLOWED_SEGMENTS = ["vip", "regular", "low"];
        const segments = asStringArray(body.segments)?.filter(s => ALLOWED_SEGMENTS.includes(s));

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            search: asString(body.search),
            staff_ids: asStringArray(body.staff_ids),
            segments: segments && segments.length > 0 ? segments : undefined,
            vip_min_spend: body.vip_min_spend !== undefined ? Number(body.vip_min_spend) : undefined,
            low_max_spend: body.low_max_spend !== undefined ? Number(body.low_max_spend) : undefined,
            min_visits: body.min_visits !== undefined ? Number(body.min_visits) : undefined,
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getCustomerSpendReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Customer spend report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// SERVICE FREQUENCY REPORT (independent report API)
// POST /api/report/service-frequency
// ======================================================

async getServiceFrequencyReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const asStringArray = (value: unknown): string[] | undefined =>
            Array.isArray(value)
                ? value.map((v: unknown) => String(v)).filter(Boolean)
                : undefined;

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            search: asString(body.search),
            service_ids: asStringArray(body.service_ids),
            category_ids: asStringArray(body.category_ids),
            staff_ids: asStringArray(body.staff_ids),
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getServiceFrequencyReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Service frequency report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// Powers the Service Frequency report's Graph page.
async getServiceFrequencyReportChart(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const asStringArray = (value: unknown): string[] | undefined =>
            Array.isArray(value)
                ? value.map((v: unknown) => String(v)).filter(Boolean)
                : undefined;

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            search: asString(body.search),
            service_ids: asStringArray(body.service_ids),
            category_ids: asStringArray(body.category_ids),
            staff_ids: asStringArray(body.staff_ids),
        };
        const granularity: "day" | "week" | "month" =
            body.granularity === "week" || body.granularity === "month" ? body.granularity : "day";
        const topLimit = Number.isFinite(Number(body.top_limit)) && Number(body.top_limit) > 0
            ? Math.min(Math.floor(Number(body.top_limit)), 50)
            : 5;

        const data = await reportsService.getServiceFrequencyReportChart(salonId, filters, granularity, topLimit);

        sendSuccess(
            res,
            200,
            data,
            "Service frequency chart fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// MEMBERSHIP HISTORY REPORT (independent report API)
// POST /api/report/membership-history
// ======================================================

async getMembershipHistoryReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const asStringArray = (value: unknown): string[] | undefined =>
            Array.isArray(value)
                ? value.map((v: unknown) => String(v)).filter(Boolean)
                : undefined;

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            search: asString(body.search),
            membership_names: asStringArray(body.membership_names),
            benefit_types: asStringArray(body.benefit_types),
            pricing_types: asStringArray(body.pricing_types),
            staff_ids: asStringArray(body.staff_ids),
            statuses: asStringArray(body.statuses),
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getMembershipHistoryReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Membership history report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// PAYMENT COLLECTION REPORT (independent report API)
// POST /api/report/payment-collection
// ======================================================

async getPaymentCollectionReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const asStringArray = (value: unknown): string[] | undefined =>
            Array.isArray(value)
                ? value.map((v: unknown) => String(v)).filter(Boolean)
                : undefined;

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            search: asString(body.search),
            staff_ids: asStringArray(body.staff_ids),
            payment_statuses: asStringArray(body.payment_statuses),
            payment_methods: asStringArray(body.payment_methods),
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getPaymentCollectionReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Payment collection report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// Powers the Payment Collection report's Graph page.
async getPaymentCollectionReportChart(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const asStringArray = (value: unknown): string[] | undefined =>
            Array.isArray(value)
                ? value.map((v: unknown) => String(v)).filter(Boolean)
                : undefined;

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            search: asString(body.search),
            staff_ids: asStringArray(body.staff_ids),
            payment_statuses: asStringArray(body.payment_statuses),
            payment_methods: asStringArray(body.payment_methods),
        };
        const granularity: "day" | "week" | "month" =
            body.granularity === "week" || body.granularity === "month" ? body.granularity : "day";
        const topLimit = Number.isFinite(Number(body.top_limit)) && Number(body.top_limit) > 0
            ? Math.min(Math.floor(Number(body.top_limit)), 50)
            : 5;

        const data = await reportsService.getPaymentCollectionReportChart(salonId, filters, granularity, topLimit);

        sendSuccess(
            res,
            200,
            data,
            "Payment collection chart fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// PENDING PAYMENT REPORT (independent report API)
// POST /api/report/pending-payment
// ======================================================

async getPendingPaymentReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const asStringArray = (value: unknown): string[] | undefined =>
            Array.isArray(value)
                ? value.map((v: unknown) => String(v)).filter(Boolean)
                : undefined;

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            search: asString(body.search),
            home_service: asHomeService(body.home_service),
            staff_ids: asStringArray(body.staff_ids),
            payment_methods: asStringArray(body.payment_methods),
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getPendingPaymentReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Pending payment report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// CASH MANAGEMENT REPORT (independent report API)
// POST /api/report/cash-management
// ======================================================

async getCashManagementReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const asStringArray = (value: unknown): string[] | undefined =>
            Array.isArray(value)
                ? value.map((v: unknown) => String(v)).filter(Boolean)
                : undefined;

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            search: asString(body.search),
            statuses: asStringArray(body.statuses),
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getCashManagementReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Cash management report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// Powers the Cash Management report's Graph page.
async getCashManagementReportChart(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const asStringArray = (value: unknown): string[] | undefined =>
            Array.isArray(value)
                ? value.map((v: unknown) => String(v)).filter(Boolean)
                : undefined;

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            search: asString(body.search),
            statuses: asStringArray(body.statuses),
        };
        const granularity: "day" | "week" | "month" =
            body.granularity === "week" || body.granularity === "month" ? body.granularity : "day";
        const topLimit = Number.isFinite(Number(body.top_limit)) && Number(body.top_limit) > 0
            ? Math.min(Math.floor(Number(body.top_limit)), 50)
            : 5;

        const data = await reportsService.getCashManagementReportChart(salonId, filters, granularity, topLimit);

        sendSuccess(
            res,
            200,
            data,
            "Cash management chart fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// STAFF SALES REPORT (independent report API)
// POST /api/report/staff-sales
// ======================================================

async getStaffSalesReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            staff_id: asString(body.staff_id),
            staff_ids: Array.isArray(body.staff_ids)
                ? body.staff_ids.map((v: unknown) => String(v)).filter(Boolean)
                : undefined,
            search: asString(body.search),
            home_service: asHomeService(body.home_service),
            page: body.page != null ? Number(body.page) : undefined,
            limit: body.limit != null ? Number(body.limit) : undefined,
            payment_mode: asString(body.payment_mode),
            payment_modes: Array.isArray(body.payment_modes)
                ? body.payment_modes.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            item_type: asString(body.item_type),
            item_types: Array.isArray(body.item_types)
                ? body.item_types.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            payment_status: asString(body.payment_status),
            payment_statuses: Array.isArray(body.payment_statuses)
                ? body.payment_statuses.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            sort: body.sort === "sales_desc" || body.sort === "sales_asc" ? body.sort : undefined,
            include_gst: body.include_gst !== false,
        };

        const data = await reportsService.getStaffSalesReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Staff sales report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// Powers the Staff Sales report's Graph page.
async getStaffSalesReportChart(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const asStringArray = (value: unknown): string[] | undefined =>
            Array.isArray(value)
                ? value.map((v: unknown) => String(v)).filter(Boolean)
                : undefined;

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            staff_id: asString(body.staff_id),
            staff_ids: asStringArray(body.staff_ids),
            search: asString(body.search),
            payment_mode: asString(body.payment_mode),
            payment_modes: asStringArray(body.payment_modes),
            item_type: asString(body.item_type),
            item_types: asStringArray(body.item_types),
            payment_status: asString(body.payment_status),
            payment_statuses: asStringArray(body.payment_statuses),
            home_service: asHomeService(body.home_service),
            include_gst: body.include_gst !== false,
        };
        const granularity: "day" | "week" | "month" =
            body.granularity === "week" || body.granularity === "month" ? body.granularity : "day";
        const topLimit = Number.isFinite(Number(body.top_limit)) && Number(body.top_limit) > 0
            ? Math.min(Math.floor(Number(body.top_limit)), 50)
            : 5;

        const data = await reportsService.getStaffSalesReportChart(salonId, filters, granularity, topLimit);

        sendSuccess(
            res,
            200,
            data,
            "Staff sales chart fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// STAFF PERFORMANCE REPORT (independent report API)
// POST /api/report/staff-performance
// ======================================================

async getStaffPerformanceReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            staff_ids: Array.isArray(body.staff_ids)
                ? body.staff_ids.map((v: unknown) => String(v)).filter(Boolean)
                : undefined,
            branch_id: asString(body.branch_id),
            payment_mode: asString(body.payment_mode),
            payment_modes: Array.isArray(body.payment_modes)
                ? body.payment_modes.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            payment_status: asString(body.payment_status),
            payment_statuses: Array.isArray(body.payment_statuses)
                ? body.payment_statuses.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            item_type: asString(body.item_type),
            item_types: Array.isArray(body.item_types)
                ? body.item_types.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            service_id: asString(body.service_id),
            product_id: asString(body.product_id),
            package_id: asString(body.package_id),
            package_ids: Array.isArray(body.package_ids)
                ? body.package_ids.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            membership_id: asString(body.membership_id),
            membership_ids: Array.isArray(body.membership_ids)
                ? body.membership_ids.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            search: asString(body.search),
            include_gst: body.include_gst !== false,
            page: body.page != null ? Number(body.page) : undefined,
            limit: body.limit != null ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getStaffPerformanceReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Staff performance report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// Powers the Staff Performance report's Graph page.
async getStaffPerformanceReportChart(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const asStringArray = (value: unknown): string[] | undefined =>
            Array.isArray(value)
                ? value.map((v: unknown) => String(v)).filter(Boolean)
                : undefined;

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            staff_ids: asStringArray(body.staff_ids),
            branch_id: asString(body.branch_id),
            payment_mode: asString(body.payment_mode),
            payment_modes: asStringArray(body.payment_modes),
            payment_status: asString(body.payment_status),
            payment_statuses: asStringArray(body.payment_statuses),
            item_type: asString(body.item_type),
            item_types: asStringArray(body.item_types),
            service_id: asString(body.service_id),
            product_id: asString(body.product_id),
            package_id: asString(body.package_id),
            package_ids: asStringArray(body.package_ids),
            membership_id: asString(body.membership_id),
            membership_ids: asStringArray(body.membership_ids),
            search: asString(body.search),
            include_gst: body.include_gst !== false,
        };
        const granularity: "day" | "week" | "month" =
            body.granularity === "week" || body.granularity === "month" ? body.granularity : "day";
        const topLimit = Number.isFinite(Number(body.top_limit)) && Number(body.top_limit) > 0
            ? Math.min(Math.floor(Number(body.top_limit)), 50)
            : 5;

        const data = await reportsService.getStaffPerformanceReportChart(salonId, filters, granularity, topLimit);

        sendSuccess(
            res,
            200,
            data,
            "Staff performance chart fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// STAFF ITEM SALES REPORT (independent report API)
// POST /api/report/staff-item-sales
// ======================================================

async getStaffItemSalesReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const itemType = asString(body.item_type);
        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            item_type: (["service", "product", "membership", "package"].includes(itemType ?? "")
                ? itemType : "service") as "service" | "product" | "membership" | "package",
            staff_id: asString(body.staff_id),
            staff_ids: Array.isArray(body.staff_ids) ? body.staff_ids.map(String) : undefined,
            search: asString(body.search),
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getStaffItemSalesReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Staff item sales report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// Powers the Staff Item Sales report's Graph page.
async getStaffItemSalesReportChart(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const itemType = asString(body.item_type);
        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            item_type: (["service", "product", "membership", "package"].includes(itemType ?? "")
                ? itemType : "service") as "service" | "product" | "membership" | "package",
            staff_id: asString(body.staff_id),
            staff_ids: Array.isArray(body.staff_ids) ? body.staff_ids.map(String) : undefined,
            search: asString(body.search),
        };
        const granularity: "day" | "week" | "month" =
            body.granularity === "week" || body.granularity === "month" ? body.granularity : "day";
        const topLimit = Number.isFinite(Number(body.top_limit)) && Number(body.top_limit) > 0
            ? Math.min(Math.floor(Number(body.top_limit)), 50)
            : 5;

        const data = await reportsService.getStaffItemSalesReportChart(salonId, filters, granularity, topLimit);

        sendSuccess(
            res,
            200,
            data,
            "Staff item sales chart fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// PACKAGE SALE REPORT (independent report API)
// POST /api/report/package-sale
// ======================================================

async getPackageSaleReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            search: asString(body.search),
            staff_ids: Array.isArray(body.staff_ids)
                ? body.staff_ids.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            package_name: asString(body.package_name),
            package_names: Array.isArray(body.package_names) ? body.package_names.map(String) : undefined,
            package_status: asString(body.package_status),
            package_statuses: Array.isArray(body.package_statuses) ? body.package_statuses.map(String) : undefined,
            payment_status: asString(body.payment_status),
            payment_statuses: Array.isArray(body.payment_statuses) ? body.payment_statuses.map(String) : undefined,
            payment_method: asString(body.payment_method),
            payment_methods: Array.isArray(body.payment_methods) ? body.payment_methods.map(String) : undefined,
            min_amount: body.min_amount !== undefined ? Number(body.min_amount) : undefined,
            max_amount: body.max_amount !== undefined ? Number(body.max_amount) : undefined,
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getPackageSaleReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Package sale report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// Powers the Package Sale report's Graph page.
async getPackageSaleChart(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            search: asString(body.search),
            staff_ids: Array.isArray(body.staff_ids)
                ? body.staff_ids.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            package_name: asString(body.package_name),
            package_names: Array.isArray(body.package_names) ? body.package_names.map(String) : undefined,
            package_status: asString(body.package_status),
            package_statuses: Array.isArray(body.package_statuses) ? body.package_statuses.map(String) : undefined,
            payment_status: asString(body.payment_status),
            payment_statuses: Array.isArray(body.payment_statuses) ? body.payment_statuses.map(String) : undefined,
            payment_method: asString(body.payment_method),
            payment_methods: Array.isArray(body.payment_methods) ? body.payment_methods.map(String) : undefined,
            min_amount: body.min_amount !== undefined ? Number(body.min_amount) : undefined,
            max_amount: body.max_amount !== undefined ? Number(body.max_amount) : undefined,
        };
        const granularity: "day" | "week" | "month" =
            body.granularity === "week" || body.granularity === "month" ? body.granularity : "day";
        const topLimit = Number.isFinite(Number(body.top_limit)) && Number(body.top_limit) > 0
            ? Math.min(Math.floor(Number(body.top_limit)), 50)
            : 5;

        const data = await reportsService.getPackageSaleChart(salonId, filters, granularity, topLimit);

        sendSuccess(
            res,
            200,
            data,
            "Package sale chart fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// PACKAGE HISTORY REPORT (independent report API)
// POST /api/report/package-history
// ======================================================

async getPackageHistoryReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            search: asString(body.search),
            package_name: asString(body.package_name),
            package_names: Array.isArray(body.package_names) ? body.package_names.map(String) : undefined,
            service_name: asString(body.service_name),
            service_names: Array.isArray(body.service_names) ? body.service_names.map(String) : undefined,
            staff_ids: Array.isArray(body.staff_ids)
                ? body.staff_ids.map((v: unknown) => String(v)).filter(Boolean)
                : undefined,
            status: asString(body.status) as any,
            statuses: Array.isArray(body.statuses) ? body.statuses.map(String) : undefined,
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getPackageHistoryReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Package history report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// MEMBER SALE REPORT (independent report API)
// POST /api/report/member-sale
// ======================================================

async getMemberSaleReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            search: asString(body.search),
            status: asString(body.status) as any,
            statuses: Array.isArray(body.statuses) ? body.statuses.map(String) : undefined,
            membership_id: asString(body.membership_id),
            membership_ids: Array.isArray(body.membership_ids) ? body.membership_ids.map(String) : undefined,
            staff_ids: Array.isArray(body.staff_ids)
                ? body.staff_ids.map((v: unknown) => String(v)).filter(Boolean)
                : undefined,
            pricing_type: asString(body.pricing_type),
            pricing_types: Array.isArray(body.pricing_types) ? body.pricing_types.map(String) : undefined,
            price_min: body.price_min !== undefined && body.price_min !== null && body.price_min !== ""
                ? Number(body.price_min) : undefined,
            price_max: body.price_max !== undefined && body.price_max !== null && body.price_max !== ""
                ? Number(body.price_max) : undefined,
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getMemberSaleReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Member sale report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// Powers the Membership Sale report's Graph page.
async getMemberSaleChart(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            search: asString(body.search),
            status: asString(body.status) as any,
            statuses: Array.isArray(body.statuses) ? body.statuses.map(String) : undefined,
            membership_id: asString(body.membership_id),
            membership_ids: Array.isArray(body.membership_ids) ? body.membership_ids.map(String) : undefined,
            staff_ids: Array.isArray(body.staff_ids)
                ? body.staff_ids.map((v: unknown) => String(v)).filter(Boolean)
                : undefined,
            pricing_type: asString(body.pricing_type),
            pricing_types: Array.isArray(body.pricing_types) ? body.pricing_types.map(String) : undefined,
            price_min: body.price_min !== undefined && body.price_min !== null && body.price_min !== ""
                ? Number(body.price_min) : undefined,
            price_max: body.price_max !== undefined && body.price_max !== null && body.price_max !== ""
                ? Number(body.price_max) : undefined,
        };
        const granularity: "day" | "week" | "month" =
            body.granularity === "week" || body.granularity === "month" ? body.granularity : "day";
        const topLimit = Number.isFinite(Number(body.top_limit)) && Number(body.top_limit) > 0
            ? Math.min(Math.floor(Number(body.top_limit)), 50)
            : 5;

        const data = await reportsService.getMemberSaleChart(salonId, filters, granularity, topLimit);

        sendSuccess(
            res,
            200,
            data,
            "Member sale chart fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// APPOINTMENT DETAIL REPORT (independent report API)
// POST /api/report/appointment-detail
// ======================================================

async getAppointmentDetailReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            from: asString(body.from),
            to: asString(body.to),
            statuses: Array.isArray(body.statuses)
                ? body.statuses.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            search: asString(body.search),
            home_service: asHomeService(body.home_service),
            payment_methods: Array.isArray(body.payment_methods)
                ? body.payment_methods.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            staff_ids: Array.isArray(body.staff_ids)
                ? body.staff_ids.map((v: unknown) => String(v)).filter(Boolean)
                : undefined,
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getAppointmentDetailReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Appointment detail report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// HOME SERVICE REPORT (independent report API)
// POST /api/report/home-service
// ======================================================

async getHomeServiceReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};
        const day = /^\d{4}-\d{2}-\d{2}$/;
        if (typeof body.from !== "string" || !day.test(body.from) || typeof body.to !== "string" || !day.test(body.to)) {
            throw new AppError(400, "from and to are required (YYYY-MM-DD)", "VALIDATION_ERROR");
        }
        if (body.to < body.from) throw new AppError(400, "to must not be before from", "VALIDATION_ERROR");
        const list = (value: unknown): string[] | undefined =>
            Array.isArray(value) ? value.map((v) => String(v)).filter((v) => v.trim() !== "") : undefined;

        const data = await getHomeServiceReport(
            salonId,
            { from: body.from, to: body.to, statuses: list(body.statuses), staff_ids: list(body.staff_ids), search: asString(body.search) },
            req.user as any,
        );
        sendSuccess(res, 200, data, "Home service report fetched successfully");
    } catch (error) {
        next(error);
    }
},

// ======================================================
// ONLINE APPOINTMENT REPORT (independent report API)
// POST /api/report/online-appointment
// ======================================================
async getOnlineAppointmentReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            from: asString(body.from),
            to: asString(body.to),
            statuses: Array.isArray(body.statuses)
                ? body.statuses.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            search: asString(body.search),
            home_service: asHomeService(body.home_service),
            payment_methods: Array.isArray(body.payment_methods)
                ? body.payment_methods.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            staff_ids: Array.isArray(body.staff_ids)
                ? body.staff_ids.map((v: unknown) => String(v)).filter(Boolean)
                : undefined,
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getOnlineAppointmentReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Online appointment report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// UPCOMING APPOINTMENTS REPORT (independent report API)
// POST /api/report/upcoming-appointments
// ======================================================

async getUpcomingAppointmentsReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            from: asString(body.from),
            to: asString(body.to),
            search: asString(body.search),
            home_service: asHomeService(body.home_service),
            client_ids: Array.isArray(body.client_ids)
                ? body.client_ids.map((v: unknown) => String(v)).filter(Boolean)
                : undefined,
            staff_ids: Array.isArray(body.staff_ids)
                ? body.staff_ids.map((v: unknown) => String(v)).filter(Boolean)
                : undefined,
            service_ids: Array.isArray(body.service_ids)
                ? body.service_ids.map((v: unknown) => String(v)).filter(Boolean)
                : undefined,
            package_ids: Array.isArray(body.package_ids)
                ? body.package_ids.map((v: unknown) => String(v)).filter(Boolean)
                : undefined,
            statuses: Array.isArray(body.statuses)
                ? body.statuses.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            appointment_types: Array.isArray(body.appointment_types)
                ? body.appointment_types.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getUpcomingAppointmentsReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Upcoming appointments report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// WA MARKETING CAMPAIGN REPORT (independent report API)
// POST /api/report/wa-campaign
// ======================================================

async getWaCampaignReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const validBuckets = ["high", "medium", "low", "none"];

        const filters = {
            search: asString(body.search),
            statuses: Array.isArray(body.statuses)
                ? body.statuses.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            template_ids: Array.isArray(body.template_ids)
                ? body.template_ids.map((v: unknown) => String(v)).filter(Boolean)
                : undefined,
            date_from: asString(body.date_from),
            date_to: asString(body.date_to),
            delivery_bucket: validBuckets.includes(body.delivery_bucket) ? body.delivery_bucket : undefined,
            read_bucket: validBuckets.includes(body.read_bucket) ? body.read_bucket : undefined,
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getWaCampaignReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "WA campaign report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// OPEN RATE REPORT (independent report API)
// POST /api/report/open-rate          — summary + campaign rows + trend
// POST /api/report/open-rate/campaign — one campaign's drill-down
// ======================================================

async getOpenRateReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const asStringArray = (v: unknown): string[] | undefined =>
            Array.isArray(v)
                ? v.map((x) => String(x)).filter((x) => x.trim() !== "")
                : undefined;

        const VALID_CHANNELS = ["whatsapp", "sms", "email"];
        const channels = asStringArray(body.channels)?.filter((c) => VALID_CHANNELS.includes(c));

        const filters = {
            search: asString(body.search),
            campaign_ids: asStringArray(body.campaign_ids),
            message_statuses: asStringArray(body.message_statuses),
            campaign_statuses: asStringArray(body.campaign_statuses),
            channels: channels as ("whatsapp" | "sms" | "email")[] | undefined,
            date_from: asString(body.date_from),
            date_to: asString(body.date_to),
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
            sort_by: asString(body.sort_by),
            sort_dir: body.sort_dir === "asc" ? ("asc" as const) : ("desc" as const),
        };

        const data = await reportsService.getOpenRateReport(salonId, filters);

        sendSuccess(res, 200, data, "Open rate report fetched successfully");
    } catch (error) {
        next(error);
    }
},

async getOpenRateCampaignDetail(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};
        const campaignId = asString(body.campaign_id);
        if (!campaignId) {
            res.status(400).json({ success: false, message: "campaign_id is required" });
            return;
        }

        const data = await reportsService.getOpenRateCampaignDetail(salonId, campaignId, {
            status: asString(body.status),
            search: asString(body.search),
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
        });

        if (!data) {
            res.status(404).json({ success: false, message: "Campaign not found" });
            return;
        }

        sendSuccess(res, 200, data, "Campaign detail fetched successfully");
    } catch (error) {
        next(error);
    }
},

async getBirthdayCampaignReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const asStringArray = (v: unknown): string[] | undefined =>
            Array.isArray(v)
                ? v.map((x) => String(x)).filter((x) => x.trim() !== "")
                : undefined;

        const filters = {
            search: asString(body.search),
            statuses: asStringArray(body.statuses),
            date_from: asString(body.date_from),
            date_to: asString(body.date_to),
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
            sort_by: asString(body.sort_by),
            sort_dir: body.sort_dir === "asc" ? ("asc" as const) : ("desc" as const),
        };

        const data = await reportsService.getBirthdayCampaignReport(salonId, filters);

        sendSuccess(res, 200, data, "Birthday campaign report fetched successfully");
    } catch (error) {
        next(error);
    }
},

// ======================================================
// REPLY RATE REPORT (independent report API)
// POST /api/report/reply-rate          — summary + campaign rows
// POST /api/report/reply-rate/campaign — one campaign's recipients
// ======================================================

async getReplyRateReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const asStringArray = (v: unknown): string[] | undefined =>
            Array.isArray(v)
                ? v.map((x) => String(x)).filter((x) => x.trim() !== "")
                : undefined;

        const VALID_CHANNELS = ["whatsapp", "sms", "email"];
        const channels = asStringArray(body.channels)?.filter((c) => VALID_CHANNELS.includes(c));

        const filters = {
            search: asString(body.search),
            campaign_ids: asStringArray(body.campaign_ids),
            message_statuses: asStringArray(body.message_statuses),
            campaign_statuses: asStringArray(body.campaign_statuses),
            channels: channels as ("whatsapp" | "sms" | "email")[] | undefined,
            date_from: asString(body.date_from),
            date_to: asString(body.date_to),
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
            sort_by: asString(body.sort_by),
            sort_dir: body.sort_dir === "asc" ? ("asc" as const) : ("desc" as const),
        };

        const data = await reportsService.getReplyRateReport(salonId, filters);

        sendSuccess(res, 200, data, "Reply rate report fetched successfully");
    } catch (error) {
        next(error);
    }
},

async getReplyRateCampaignDetail(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};
        const campaignId = asString(body.campaign_id);
        if (!campaignId) {
            res.status(400).json({ success: false, message: "campaign_id is required" });
            return;
        }

        const data = await reportsService.getReplyRateCampaignDetail(salonId, campaignId, {
            replied: body.replied === "yes" ? "yes" : body.replied === "no" ? "no" : undefined,
            search: asString(body.search),
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
        });

        if (!data) {
            res.status(404).json({ success: false, message: "Campaign not found" });
            return;
        }

        sendSuccess(res, 200, data, "Campaign reply detail fetched successfully");
    } catch (error) {
        next(error);
    }
},

// ======================================================
// CLIENT RATING REPORT (independent report API)
// POST /api/report/client-rating
// ======================================================

async getClientRatingReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const allowedMinRatings = [1, 2, 3, 4, 5];
        const minRatingNum = body.min_rating !== undefined ? Number(body.min_rating) : undefined;

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            search: asString(body.search),
            staff_ids: Array.isArray(body.staff_ids)
                ? body.staff_ids.map((v: unknown) => String(v)).filter(Boolean)
                : undefined,
            min_rating: minRatingNum !== undefined && allowedMinRatings.includes(minRatingNum)
                ? minRatingNum
                : undefined,
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getClientRatingReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Client rating report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// REBOOKING RATE REPORT (independent report API)
// POST /api/report/rebooking-rate
// ======================================================

async getRebookingRateReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            search: asString(body.search),
            staff_ids: Array.isArray(body.staff_ids)
                ? body.staff_ids.map((v: unknown) => String(v)).filter(Boolean)
                : undefined,
            rebooking_days: body.rebooking_days !== undefined ? Number(body.rebooking_days) : undefined,
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
            sort: body.sort === "rate_asc" || body.sort === "rate_desc" ? body.sort : undefined,
        };

        const data = await reportsService.getRebookingRateReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Rebooking rate report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// PAYROLL HISTORY REPORT (independent report API)
// POST /api/report/payroll-history
// ======================================================

async getPayrollHistoryReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            start_date: asString(body.start_date),
            end_date: asString(body.end_date),
            search: asString(body.search),
            staff_ids: Array.isArray(body.staff_ids)
                ? body.staff_ids.filter((s: unknown) => typeof s === "string" && s.trim() !== "")
                : undefined,
            payment_status: asString(body.payment_status),
            payment_statuses: Array.isArray(body.payment_statuses) ? body.payment_statuses.map(String) : undefined,
            payment_method: asString(body.payment_method),
            payment_methods: Array.isArray(body.payment_methods) ? body.payment_methods.map(String) : undefined,
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getPayrollHistoryReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Payroll history report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

// ======================================================
// CONSUMABLE ANALYTICS REPORT (independent report API)
// POST /api/report/consumable-analytics
// ======================================================
async getConsumableAnalyticsReport(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const salonId = await getSalonId(req);
        const body = req.body ?? {};

        const filters = {
            from: asString(body.from),
            to: asString(body.to),
            client_ids: Array.isArray(body.client_ids)
                ? body.client_ids.map((v: unknown) => String(v)).filter(Boolean)
                : undefined,
            product_ids: Array.isArray(body.product_ids)
                ? body.product_ids.map((v: unknown) => String(v)).filter(Boolean)
                : undefined,
            service_ids: Array.isArray(body.service_ids)
                ? body.service_ids.map((v: unknown) => String(v)).filter(Boolean)
                : undefined,
            page: body.page !== undefined ? Number(body.page) : undefined,
            limit: body.limit !== undefined ? Number(body.limit) : undefined,
            is_export: body.is_export === true,
        };

        const data = await reportsService.getConsumableAnalyticsReport(salonId, filters);

        sendSuccess(
            res,
            200,
            data,
            "Consumable analytics report fetched successfully"
        );
    } catch (error) {
        next(error);
    }
},

};
