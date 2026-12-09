import logger from '../../config/logger';
import { NextFunction, Request, Response } from "express";
import { AppError } from "../../middleware/error.middleware";
import { sendSuccess } from "../utils/response.util";
import { emailService } from "../utils/email.service";
import { getSalonCurrency } from "../../config/currency";
import { cashManagementService } from "./cash-management.service";
import { checkDashboardSubPermission, redactFinancialSummaryFields } from "../salon-dashboard/salon-dashboard.controller";
import type {
  CloseCounterBody,
  EditCounterBody,
  CreateExpenseBody,
  OpenCounterBody,
  SummaryBundleBody,
  UpdateExpenseBody,
} from "./cash-management.types";

type AuthRequest = Request & {
  user?: {
    userId: string;
    role?: string;
    salonId?: string | null;
  };
};

const getSalonId = (req: AuthRequest): string => {
  const salonId = req.user?.salonId;
  if (!salonId) {
    throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
  }
  return salonId;
};

const getUserId = (req: AuthRequest): string => {
  const userId = req.user?.userId;
  if (!userId) {
    throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
  }
  return userId;
};

const parsePage = (value: unknown, fallback: number) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
};

const parseOptionalPositiveInt = (value: unknown): number | undefined => {
  if (value === undefined || value === null || String(value).trim() === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : undefined;
};

const parseSortOrder = (value: unknown): "asc" | "desc" =>
  String(value || "").toLowerCase() === "asc" ? "asc" : "desc";

export const cashManagementController = {
  async openCounter(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const salonId = getSalonId(req);
      const userId = getUserId(req);
      const body = req.body as OpenCounterBody;

      const counter = await cashManagementService.openCounter(salonId, userId, {
        opening_balance: Number(body.opening_balance),
      });

      return sendSuccess(res, 201, counter, "Cash counter opened successfully");
    } catch (error) {
      return next(error);
    }
  },

  async getDashboard(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const salonId = getSalonId(req);
      const cashManagementId =
        req.query.cash_management_id !== undefined
          ? String(req.query.cash_management_id || "").trim()
          : undefined;

      const summary = await cashManagementService.getDashboardSummary(
        salonId,
        cashManagementId,
      );

      return sendSuccess(res, 200, summary, "Cash dashboard fetched successfully");
    } catch (error) {
      return next(error);
    }
  },

  // GET /api/v1/cash-management/close-summary — the Close Counter modal's own data (see service.getCloseSummary).
  async getCloseSummary(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const salonId = getSalonId(req);
      const cashManagementId =
        req.query.cash_management_id !== undefined
          ? String(req.query.cash_management_id || "").trim() || undefined
          : undefined;
      const data = await cashManagementService.getCloseSummary(salonId, cashManagementId);
      return sendSuccess(res, 200, data, "Close counter summary fetched successfully");
    } catch (error) {
      return next(error);
    }
  },

  async listCashIncomeEntries(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const salonId = getSalonId(req);
      const cashManagementId = String(req.query.cash_management_id || "").trim();
      const data = await cashManagementService.listCashIncomeEntries(salonId, cashManagementId);
      return sendSuccess(res, 200, data, "Cash income entries fetched successfully");
    } catch (error) {
      return next(error);
    }
  },

  async listCounters(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const salonId = getSalonId(req);
      const data = await cashManagementService.listCounters({
        salonId,
        status: req.query.status ? (String(req.query.status).toLowerCase() as "open" | "closed") : undefined,
        search: req.query.search ? String(req.query.search) : undefined,
        from: req.query.from ? String(req.query.from) : undefined,
        to: req.query.to ? String(req.query.to) : undefined,
        sortBy: req.query.sort_by ? String(req.query.sort_by) : undefined,
        sortOrder: parseSortOrder(req.query.sort_order),
        page: parseOptionalPositiveInt(req.query.limit) ? parsePage(req.query.page, 1) : undefined,
        limit: parseOptionalPositiveInt(req.query.limit),
      });

      return sendSuccess(res, 200, data, "Cash counter transactions fetched successfully");
    } catch (error) {
      return next(error);
    }
  },

  async listExpenses(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const salonId = getSalonId(req);
      const data = await cashManagementService.listExpenses({
        salonId,
        cashManagementId: req.query.cash_management_id
          ? String(req.query.cash_management_id)
          : undefined,
        search: req.query.search ? String(req.query.search) : undefined,
        sortBy: req.query.sort_by ? String(req.query.sort_by) : undefined,
        sortOrder: parseSortOrder(req.query.sort_order),
        page: parseOptionalPositiveInt(req.query.limit) ? parsePage(req.query.page, 1) : undefined,
        limit: parseOptionalPositiveInt(req.query.limit),
      });

      return sendSuccess(res, 200, data, "Cash expenses fetched successfully");
    } catch (error) {
      return next(error);
    }
  },

  async getExpenseOverview(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const salonId = getSalonId(req);
      const data = await cashManagementService.getExpenseOverview(
        salonId,
        req.query.from ? String(req.query.from) : undefined,
        req.query.to ? String(req.query.to) : undefined,
      );
      return sendSuccess(res, 200, data, "Expense overview fetched successfully");
    } catch (error) {
      return next(error);
    }
  },

  async createExpense(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const salonId = getSalonId(req);
      const userId = getUserId(req);
      const body = req.body as CreateExpenseBody;

      const result = await cashManagementService.createExpense(salonId, userId, {
        cash_management_id: String(body.cash_management_id || "").trim(),
        expense_type: String(body.expense_type || "").trim(),
        payment_method: body.payment_method ? String(body.payment_method) : undefined,
        // Without this the chosen status was dropped here and the service fell back to "paid" for every new expense.
        status: body.status != null ? String(body.status) : undefined,
        description: body.description ? String(body.description) : undefined,
        amount: Number(body.amount),
        expense_date: body.expense_date ? String(body.expense_date) : undefined,
      });

      return sendSuccess(res, 201, result, "Cash expense added successfully");
    } catch (error) {
      return next(error);
    }
  },

  async updateExpense(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const salonId = getSalonId(req);
      const body = req.body as UpdateExpenseBody;

      const result = await cashManagementService.updateExpense(salonId, String(req.params.id || ""), {
        expense_type: body.expense_type != null ? String(body.expense_type) : undefined,
        payment_method: body.payment_method != null ? String(body.payment_method) : undefined,
        status: body.status != null ? String(body.status) : undefined,
        description: body.description != null ? String(body.description) : undefined,
        amount: body.amount != null ? Number(body.amount) : undefined,
        expense_date: body.expense_date != null ? String(body.expense_date) : undefined,
      });

      return sendSuccess(res, 200, result, "Cash expense updated successfully");
    } catch (error) {
      return next(error);
    }
  },

  async deleteExpense(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const salonId = getSalonId(req);
      const result = await cashManagementService.deleteExpense(salonId, String(req.params.id || ""));
      return sendSuccess(res, 200, result, "Cash expense deleted successfully");
    } catch (error) {
      return next(error);
    }
  },

  async closeCounter(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const salonId = getSalonId(req);
      const userId = getUserId(req);
      const body = req.body as CloseCounterBody;
      const cashManagementId =
        body.cash_management_id !== undefined && body.cash_management_id !== null
          ? String(body.cash_management_id || "").trim()
          : String(req.query.cash_management_id || "").trim();
      const inStoreCashRaw =
        body.in_store_cash !== undefined && body.in_store_cash !== null
          ? body.in_store_cash
          : req.query.in_store_cash;
      const remarks =
        body.remarks !== undefined && body.remarks !== null
          ? String(body.remarks)
          : req.query.remarks !== undefined && req.query.remarks !== null
            ? String(req.query.remarks)
            : undefined;

      const result = await cashManagementService.closeCounter(salonId, userId, {
        cash_management_id: cashManagementId,
        in_store_cash: Number(inStoreCashRaw),
        remarks,
      });

      return sendSuccess(res, 200, result, "Cash counter closed successfully");
    } catch (error) {
      return next(error);
    }
  },

  async editCounter(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const result = await cashManagementService.editCounter(
        getSalonId(req),
        getUserId(req),
        String(req.params.id || ""),
        (req.body ?? {}) as EditCounterBody,
      );
      return sendSuccess(res, 200, result, "Cash counter updated successfully");
    } catch (error) {
      return next(error);
    }
  },

  // Dashboard > Overall Collection's "Resend to WhatsApp" action — date is
  // the IST calendar date (YYYY-MM-DD) the counter OPENED on, matching how
  // that day's Cash Counter Closed message was originally computed.
  async resendClosedCounterMessage(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const salonId = getSalonId(req);
      const date = String(req.body?.date || req.query?.date || "").trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        throw new AppError(400, "date must be in YYYY-MM-DD format", "VALIDATION_ERROR");
      }

      const result = await cashManagementService.resendClosedCounterMessage(salonId, date);

      return sendSuccess(
        res,
        200,
        result,
        result.sent ? "Cash counter message resent" : "Could not resend — see failure_reason",
      );
    } catch (error) {
      return next(error);
    }
  },

  async getSummaryBundle(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const salonId = getSalonId(req);
      const body = (req.body || {}) as SummaryBundleBody;

      if (Array.isArray(body.sections) && body.sections.includes("dashboard_summary")) {
        const canViewDashboard = await checkDashboardSubPermission(req, "view_dashboard");
        if (!canViewDashboard) {
          throw new AppError(403, "You do not have permission to view the dashboard summary", "FORBIDDEN");
        }
      }

      // The route only checks view_cash_management; the expense list inside the bundle needs the Expense permission too.
      if (Array.isArray(body.sections) && body.sections.includes("cash_expenses")) {
        const canViewExpenses = await checkDashboardSubPermission(req, "view_expenses");
        if (!canViewExpenses) {
          throw new AppError(403, "You do not have permission to view expenses", "FORBIDDEN");
        }
      }

      const result = await cashManagementService.getSummaryBundle(salonId, body);

      if (result.dashboard_summary) {
        const canFinancials = await checkDashboardSubPermission(req, "view_dashboard_financials");
        if (!canFinancials) {
          result.dashboard_summary = redactFinancialSummaryFields(result.dashboard_summary as Record<string, unknown>);
        }
      }

      return sendSuccess(res, 200, result, "Summary bundle fetched successfully");
    } catch (error) {
      return next(error);
    }
  },

  async sendSummaryEmail(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const email = req.body?.email || req.query?.email;
      const recipientEmail = String(email || "").trim();
      if (!recipientEmail) {
        return sendSuccess(res, 200, { sent: false }, "No recipient email provided");
      }

      // The summary is for THIS salon: its language, and its currency (the amounts used to print in the default one).
      const salonId = getSalonId(req);
      await emailService.sendDailySummaryEmail({
        to: recipientEmail,
        salonId,
        currency: await getSalonCurrency(salonId),
        summary: {
          openingBalance: Number(req.body?.opening_balance ?? req.body?.openingBalance ?? 0),
          cashRevenue: Number(req.body?.cash_revenue ?? req.body?.cashRevenue ?? 0),
          cashExpense: Number(req.body?.cash_expense ?? req.body?.cashExpense ?? 0),
          closingBalance: Number(req.body?.closing_balance ?? req.body?.closingBalance ?? 0),
          inStoreCash: Number(req.body?.in_store_cash ?? req.body?.inStoreCash ?? 0),
          reconciliationAmount: Number(req.body?.reconciliation_amount ?? req.body?.reconciliationAmount ?? 0),
          remarks: req.body?.remarks ? String(req.body.remarks) : "",
          upiPaymentAmount: Number(req.body?.upi_payment_amount ?? req.body?.upiPaymentAmount ?? 0),
          cardPaymentAmount: Number(req.body?.card_payment_amount ?? req.body?.cardPaymentAmount ?? 0),
        },
      });

      return sendSuccess(res, 200, { sent: true }, "Daily summary email sent successfully");
    } catch (error) {
      logger.error("[cash-management-controller] Error sending summary email:", error);
      return next(error);
    }
  },
};
