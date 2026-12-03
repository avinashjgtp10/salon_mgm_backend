import multer from "multer";
import { Router } from "express";
import { authMiddleware } from "../../middleware/auth.middleware";
import { requireModule } from "../../middleware/moduleLock.middleware";
import { roleMiddleware } from "../../middleware/role.middleware";
import { requireSalon } from "../../middleware/salon.middleware";
import { requirePermission } from "../../middleware/permission.middleware";
import { cashManagementController } from "./cash-management.controller";

const router = Router();
const upload = multer({ storage: multer.memoryStorage() });
const guard = [authMiddleware, requireSalon, roleMiddleware("salon_owner", "admin", "staff")];
const viewCash = requirePermission("view_cash_management");
// Cash Management ticket: Open Counter/Close Counter each get their own
// dedicated toggle. Export PDF/Excel/CSV are frontend-only (client-side
// jsPDF/xlsx generation from already-fetched data, see
// cashManagement.export.ts) — no backend route to gate.
const openCounter = requirePermission("open_counter");
const closeCounter = requirePermission("close_counter");
// Edit an already opened/closed counter (opening balance; in-store cash + remarks once closed).
const editCounter = requirePermission("edit_counter");
// Expenses have their own "Expense" permission module: none of these depend on
// view_cash_management (see Migration/add_expense_module_permission_keys.sql).
const viewExpenses = requirePermission("view_expenses");
const createExpenses = requirePermission("create_expenses");
const editExpenses = requirePermission("edit_expenses");
const deleteExpenses = requirePermission("delete_expenses");

router.use(authMiddleware, requireModule("cash_management"));

router.post("/open", ...guard, openCounter, cashManagementController.openCounter);
router.get("/cashdashboard", ...guard, viewCash, cashManagementController.getDashboard);
// Close Counter modal: its own small request (today's Cash/UPI/Card + expected closing) instead of the Home-page dashboard bundle.
router.get("/close-summary", ...guard, closeCounter, cashManagementController.getCloseSummary);
router.get("/", ...guard, viewCash, cashManagementController.listCounters);
router.get("/income", ...guard, viewCash, cashManagementController.listCashIncomeEntries);
router.get("/expenses", ...guard, viewExpenses, cashManagementController.listExpenses);
// Revenue vs paid expenses, net cash flow, chart and category data for the All Expense page.
router.get("/expenses/overview", ...guard, viewExpenses, cashManagementController.getExpenseOverview);
// Consolidates GET /cashdashboard, GET / (counters), GET /expenses and
// GET /api/v1/dashboard/summary into one call — payload's `sections` picks
// which of those to run.
router.post("/summary-bundle", ...guard, viewCash, cashManagementController.getSummaryBundle);
router.post("/expenses", ...guard, createExpenses, cashManagementController.createExpense);
router.put("/expenses/:id", ...guard, editExpenses, cashManagementController.updateExpense);
router.delete("/expenses/:id", ...guard, deleteExpenses, cashManagementController.deleteExpense);
router.post("/close", ...guard, closeCounter, cashManagementController.closeCounter);
router.put("/counters/:id", ...guard, editCounter, cashManagementController.editCounter);
router.post("/resend-closed-message", ...guard, viewCash, cashManagementController.resendClosedCounterMessage);
router.post("/send-summary-email", ...guard, viewCash, upload.single("file"), cashManagementController.sendSummaryEmail);
router.post("/email-summary", ...guard, viewCash, upload.single("file"), cashManagementController.sendSummaryEmail);

export default router;