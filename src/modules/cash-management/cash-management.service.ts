import { salonDashboardRepository } from "../salon-dashboard/salon-dashboard.repository";
import { AppError } from "../../middleware/error.middleware";
import { cashManagementRepository } from "./cash-management.repository";
import { salonDashboardService } from "../salon-dashboard/salon-dashboard.service";
import { salonsRepository } from "../salons/salons.repository";
import { usersRepo } from "../users/users.repository";
import { whatsappAutomationService } from "../whatsapp-automation/whatsapp-automation.service";
import { whatsappAutomationRepository } from "../whatsapp-automation/whatsapp-automation.repository";
import { configRepository } from "../marketing/whatsapp/config/config.repository";
import logger from "../../config/logger";
import type { AutomationEventType } from "../whatsapp-automation/whatsapp-automation.types";
import { getSalonTimezone } from "../../config/salonTimezone";
import type {
  CloseCounterBody,
  CounterListFilters,
  CreateExpenseBody,
  EditCounterBody,
  ExpenseListFilters,
  OpenCounterBody,
  SummaryBundleBody,
  SummaryBundleSection,
  UpdateExpenseBody,
} from "./cash-management.types";
import { getSalonMoneyFormatter, getSalonDateLocale } from "../../config/currency";
import { EXPENSE_PAYMENT_METHODS, EXPENSE_STATUSES } from "./cash-management.types";

/** Lower-cases and validates an expense payment method; undefined when none was given, a 400 when it is not one of the allowed methods. */
function normalizePaymentMethod(value: unknown): string | undefined {
  if (value === undefined || value === null || String(value).trim() === "") return undefined;
  const method = String(value).trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (!(EXPENSE_PAYMENT_METHODS as readonly string[]).includes(method)) {
    throw new AppError(400, `payment_method must be one of: ${EXPENSE_PAYMENT_METHODS.join(", ")}`, "VALIDATION_ERROR");
  }
  return method;
}

/** Validates an expense status ("paid" | "unpaid"); undefined when none was given. */
function normalizeExpenseStatus(value: unknown): string | undefined {
  if (value === undefined || value === null || String(value).trim() === "") return undefined;
  const status = String(value).trim().toLowerCase();
  if (!(EXPENSE_STATUSES as readonly string[]).includes(status)) {
    throw new AppError(400, `status must be one of: ${EXPENSE_STATUSES.join(", ")}`, "VALIDATION_ERROR");
  }
  return status;
}

const SUMMARY_BUNDLE_SECTIONS: SummaryBundleSection[] = [
  "cash_dashboard",
  "cash_counters",
  "cash_expenses",
  "dashboard_summary",
];

const formatDateIST = (d: Date | string, timeZone: string, locale: string) =>
  new Date(d).toLocaleDateString(locale, { timeZone, day: "2-digit", month: "short", year: "numeric" });

const formatTimeIST = (d: Date | string, timeZone: string, locale: string) =>
  new Date(d).toLocaleTimeString(locale, { timeZone, hour: "2-digit", minute: "2-digit", hour12: true });


// The owner's own "WhatsApp Alerts Number" (users.phone, Settings > Profile
// & Business > Contact Details) is the first choice — it's specifically
// meant for internal alerts like this one, kept separate from Business Phone
// (salons.phone) so a customer-facing print number never silently becomes
// where these operational messages get sent. Falls back to Business Phone
// for any salon that hasn't set a personal alerts number, so this doesn't
// silently stop working for existing salons.
// The owner can list several alert numbers (Settings > Profile): the primary users.phone first, then the
// extra users.alert_phones. Business Phone is still the fallback when none is set.
// `ownNumber` is set when a number was left out for being the salon's own WhatsApp number: WhatsApp cannot send a
// message from a number to itself (Meta refuses it as "(#100) Invalid parameter").
export async function resolveOwnerNotifyPhones(salon: any): Promise<{ phones: string[]; ownNumber: string | null }> {
  const out: string[] = [];
  const seen = new Set<string>();
  const lastTen = (p: unknown) => String(p ?? "").replace(/\D/g, "").slice(-10);
  const config = salon?.id ? await configRepository.findBySalonId(salon.id).catch(() => null) : null;
  const sender = lastTen(config?.display_phone);
  let ownNumber: string | null = null;
  const add = (p: unknown) => {
    const s = String(p ?? "").trim();
    const key = lastTen(s);
    if (!s || seen.has(key)) return;
    seen.add(key);
    if (sender.length === 10 && key === sender) { ownNumber = s; return; }
    out.push(s);
  };
  if (salon?.owner_id) {
    const owner: any = await usersRepo.findById(salon.owner_id);
    add(owner?.phone);
    for (const p of owner?.alert_phones ?? []) add(p);
  }
  if (out.length === 0) add(salon?.phone);
  return { phones: out, ownNumber };
}

const OWN_NUMBER_REASON = "The owner's number is the salon's own WhatsApp number, and WhatsApp cannot message itself. Add a different owner number in Settings > Profile.";

// Nobody left to alert: say why in Message Logs instead of skipping silently (or failing at Meta with no explanation).
async function recordOwnNumberSkip(salonId: string, eventType: AutomationEventType, counterId: string, phone: string): Promise<void> {
  if (!(await whatsappAutomationRepository.isSalonAutomationEnabled(salonId, eventType))) return;
  const log = await whatsappAutomationRepository.createLog({
    salonId, clientId: null, phone: phone.replace(/\D/g, ""), eventType, templateName: eventType,
    referenceId: counterId, referenceType: "cash_management", status: "QUEUED",
  });
  await whatsappAutomationRepository.markFailed(log.id, OWN_NUMBER_REASON, {}, null);
}

// Sends one alert to every number. The first is a normal send; the rest get their own dedupe key (so the
// once-per-counter guard doesn't drop them) and skip the SMS/Email fan-out (the owner is not emailed per number).
async function triggerForOwnerPhones(phones: string[], payload: Omit<Parameters<typeof whatsappAutomationService.trigger>[0], "phone">): Promise<void> {
  for (const [i, phone] of phones.entries()) {
    await whatsappAutomationService.trigger({
      ...payload,
      phone,
      ...(i > 0 ? { dedupeKeySuffix: phone.replace(/\D/g, "").slice(-10), whatsappOnly: true } : {}),
    });
  }
}

// Fire-and-forget WhatsApp alert to the SALON OWNER (never a client) after a
// counter open/close — deliberately not awaited by either caller below, and
// whatsappAutomationService.trigger() itself never throws, so a WhatsApp
// failure (missing config, unapproved template, Meta rejection, timeout)
// can never block or fail the open/close transaction that already committed.
// referenceId is the counter's own row id — combined with dedupeByReference,
// this can send at most once per (event, counter), even on a retry.
async function notifyOwnerCashCounterOpened(salonId: string, counter: any, opts?: { updated?: boolean }): Promise<void> {
  try {
    const salon = await salonsRepository.findById(salonId);
    const { phones: ownerPhones, ownNumber } = await resolveOwnerNotifyPhones(salon);
    if (ownerPhones.length === 0) {
      if (ownNumber) await recordOwnNumberSkip(salonId, opts?.updated ? "cash_counter_opened_updated" : "cash_counter_opened", counter.id, ownNumber);
      logger.info(`[WA-AUTO] cash_counter_opened skipped — salon ${salonId} has no owner WhatsApp number on file`);
      return;
    }
    const formatMoney = await getSalonMoneyFormatter(salonId);
    const variables = {
      "1": salon?.business_name ?? "your salon",
      "2": formatDateIST(counter.opened_at, await getSalonTimezone(salonId), await getSalonDateLocale(salonId)),
      "3": formatTimeIST(counter.opened_at, await getSalonTimezone(salonId), await getSalonDateLocale(salonId)),
      "4": formatMoney(parseFloat(counter.opening_balance ?? "0")),
    };
    await triggerForOwnerPhones(ownerPhones, {
      salonId,
      eventType: opts?.updated ? "cash_counter_opened_updated" : "cash_counter_opened",
      clientId: null,
      countryCode: null,
      variables,
      referenceId: counter.id,
      referenceType: "cash_management",
      // Every saved edit must announce its own values, so an "updated" message is never deduped.
      dedupeByReference: !opts?.updated,
    });
  } catch (err: any) {
    logger.error("[WA-AUTO] cash_counter_opened trigger failed:", err?.message ?? err);
  }
}

async function notifyOwnerCashCounterClosed(
  salonId: string,
  counter: any,
  opts?: { dedupe?: boolean; updated?: boolean },
): Promise<void> {
  try {
    const salon = await salonsRepository.findById(salonId);
    const { phones: ownerPhones, ownNumber } = await resolveOwnerNotifyPhones(salon);
    if (ownerPhones.length === 0) {
      if (ownNumber) await recordOwnNumberSkip(salonId, opts?.updated ? "cash_counter_closed_updated" : "cash_counter_closed", counter.id, ownNumber);
      logger.info(`[WA-AUTO] cash_counter_closed skipped — salon ${salonId} has no owner WhatsApp number on file`);
      return;
    }
    // Total Collection deliberately sums just these three lines (cash + card
    // + upi), not cash_revenue (cash-only, used elsewhere for the
    // reconciliation/variance math) — so the number always adds up to the
    // breakdown shown right above it. The three are rendered as ONE variable
    // (not three separate ones) to stay under Meta's too-many-variables-for-
    // this-length limit — but NOT as a multi-line value: Meta rejects a
    // parameter VALUE containing \n/\t or 4+ consecutive spaces outright
    // (error 132018), independent of whether the template's own approved
    // BODY text has real line breaks. bill_receipt's {{items}} avoids this
    // the same way — a single-line, comma-joined value, never \n-joined.
    const formatMoney = await getSalonMoneyFormatter(salonId);
    const cashAmt = Number(counter.cash_amount ?? 0);
    const cardAmt = Number(counter.card_amount ?? 0);
    const upiAmt  = Number(counter.upi_amount ?? 0);
    const collectionBreakdown = `Cash: ${formatMoney(cashAmt)} | Card: ${formatMoney(cardAmt)} | UPI: ${formatMoney(upiAmt)}`;

    // Expenses/in-store-cash are the actual shift's physical drawer figures
    // (cash_management.cash_expense / in_store_cash) — deliberately NOT
    // re-derived from the service-date-bounded totals above, since those
    // answer "what date does this revenue belong to" while these two answer
    // "what actually happened to the physical cash this shift."
    // Meta approved the 7-param resubmission on 2026-09-26 (confirmed live
    // via the Graph API — template now expects {{6}}/{{7}}), so these are
    // back in after being commented out while the approval was pending.
    const expenses = Number(counter.cash_expense ?? 0);
    const inStoreCash = counter.in_store_cash === null || counter.in_store_cash === undefined
      ? 0
      : Number(counter.in_store_cash);

    const variables = {
      "1": salon?.business_name ?? "your salon",
      "2": formatDateIST(counter.closed_at ?? new Date(), await getSalonTimezone(salonId), await getSalonDateLocale(salonId)),
      "3": formatTimeIST(counter.closed_at ?? new Date(), await getSalonTimezone(salonId), await getSalonDateLocale(salonId)),
      "4": collectionBreakdown,
      "5": formatMoney(cashAmt + cardAmt + upiAmt),
      "6": formatMoney(expenses),
      "7": formatMoney(inStoreCash),
    };
    await triggerForOwnerPhones(ownerPhones, {
      salonId,
      eventType: opts?.updated ? "cash_counter_closed_updated" : "cash_counter_closed",
      clientId: null,
      countryCode: null,
      variables,
      referenceId: counter.id,
      referenceType: "cash_management",
      // Explicit resend (Dashboard > Overall Collection's "Resend to
      // WhatsApp") must always actually send, even though the original
      // automatic close already used this same counter.id as its dedupe key
      // — opts.dedupe: false skips that guard on purpose.
      dedupeByReference: opts?.updated ? false : opts?.dedupe !== false,
    });
  } catch (err: any) {
    logger.error("[WA-AUTO] cash_counter_closed trigger failed:", err?.message ?? err);
  }
}

export const cashManagementService = {
  async openCounter(salonId: string, createdBy: string, body: OpenCounterBody) {
    if (!Number.isFinite(body.opening_balance) || body.opening_balance < 0) {
      throw new AppError(400, "opening_balance must be a non-negative number", "VALIDATION_ERROR");
    }

    const counter = await cashManagementRepository.openCounter({
      salonId,
      openingBalance: body.opening_balance,
      createdBy,
    });

    // Fire-and-forget — only reached once the open has actually committed, so
    // a validation/DB failure above (which throws) never triggers a message.
    notifyOwnerCashCounterOpened(salonId, counter).catch(() => {});

    return counter;
  },

  // Edit an opened or closed counter (see cashManagementRepository.editCounter). The owner's WhatsApp "updated" message is
  // sent only after the edit has been saved, carries the saved values, and never fails the edit itself.
  async editCounter(salonId: string, editedBy: string, cashManagementId: string, body: EditCounterBody) {
    if (!cashManagementId?.trim()) {
      throw new AppError(400, "cash_management_id is required", "VALIDATION_ERROR");
    }
    const num = (v: unknown, name: string): number | undefined => {
      if (v === undefined || v === null || v === "") return undefined;
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0) throw new AppError(400, `${name} must be a non-negative number`, "VALIDATION_ERROR");
      return n;
    };
    const openingBalance = num(body.opening_balance, "opening_balance");
    const closingBalance = num(body.closing_balance, "closing_balance");
    const inStoreCash = num(body.in_store_cash, "in_store_cash");
    const remarks = body.remarks === undefined ? undefined : body.remarks === null ? null : String(body.remarks);
    if (openingBalance === undefined && closingBalance === undefined && inStoreCash === undefined && remarks === undefined) {
      throw new AppError(400, "Nothing to update", "VALIDATION_ERROR");
    }

    const counter = await cashManagementRepository.editCounter({
      salonId,
      cashManagementId: cashManagementId.trim(),
      editedBy,
      changes: { openingBalance, closingBalance, inStoreCash, remarks },
    });

    if (counter.status === "closed") notifyOwnerCashCounterClosed(salonId, counter, { updated: true }).catch(() => {});
    else notifyOwnerCashCounterOpened(salonId, counter, { updated: true }).catch(() => {});

    return counter;
  },

  // Everything the Close Counter modal shows, in ONE request that belongs to Cash Management itself.
  // Before, the modal borrowed POST /api/v1/dashboard (the whole Home-page bundle: summary, appointments, revenue chart,
  // birthdays, …) just to read three payment-mode figures, so it needed the Dashboard permission/plan and fetched a lot it
  // never used. Today's Cash / UPI / Card come from the same split-aware breakdown the Home page's Overall Collection card
  // reads (a Cash+UPI split credits each leg to its own method); opening balance and cash expense come from the counter.
  // Expected closing = opening balance + today's cash − cash expense, computed here so the modal and any other screen
  // can never disagree on it.
  async getCloseSummary(salonId: string, cashManagementId?: string) {
    const [counter, breakdown] = await Promise.all([
      this.getDashboardSummary(salonId, cashManagementId),
      salonDashboardRepository.getPaymentModeBreakdown(salonId, "today"),
    ]);
    const pick = (method: string) =>
      Number(breakdown.entries.find((e) => String(e.method).toLowerCase() === method)?.amount ?? 0) || 0;
    const cash = pick("cash");
    const openingBalance = Number(counter.opening_balance ?? 0) || 0;
    const cashExpense = Number(counter.cash_expense ?? 0) || 0;
    return {
      cash_management_id: counter.cash_management_id,
      status: counter.status,
      opening_balance: openingBalance,
      cash_expense: cashExpense,
      cash_amount: cash,
      upi_amount: pick("upi"),
      card_amount: pick("card"),
      expected_closing: openingBalance + cash - cashExpense,
      suggested_in_store_cash: Math.max(0, openingBalance + cash - cashExpense),
    };
  },

  async getDashboardSummary(salonId: string, cashManagementId?: string) {
    return cashManagementRepository.getDashboardSummary(
      salonId,
      cashManagementId?.trim(),
    );
  },

  async listCashIncomeEntries(salonId: string, cashManagementId: string) {
    if (!cashManagementId?.trim()) {
      throw new AppError(400, "cash_management_id is required", "VALIDATION_ERROR");
    }
    return cashManagementRepository.listCashIncomeEntries({
      salonId,
      cashManagementId: cashManagementId.trim(),
    });
  },

  async listCounters(filters: CounterListFilters) {
    if (filters.status && !["open", "closed"].includes(filters.status)) {
      throw new AppError(400, "status must be open or closed", "VALIDATION_ERROR");
    }
    return cashManagementRepository.listCounters(filters);
  },

  /** Revenue, paid expenses, unpaid expenses and net cash flow for a date range, plus the chart and category data. */
  async getExpenseOverview(salonId: string, from?: string, to?: string) {
    const isDate = (v?: string) => !v || /^\d{4}-\d{2}-\d{2}$/.test(v);
    if (!isDate(from) || !isDate(to)) {
      throw new AppError(400, "from and to must be YYYY-MM-DD dates", "VALIDATION_ERROR");
    }
    return cashManagementRepository.getExpenseOverview({ salonId, from, to });
  },

  async listExpenses(filters: ExpenseListFilters) {
    return cashManagementRepository.listExpenses(filters);
  },

  async createExpense(salonId: string, createdBy: string, body: CreateExpenseBody) {
    if (!body.expense_type?.trim()) {
      throw new AppError(400, "expense_type is required", "VALIDATION_ERROR");
    }
    if (!Number.isFinite(body.amount) || body.amount < 0) {
      throw new AppError(400, "amount must be a non-negative number", "VALIDATION_ERROR");
    }
    const paymentMethod = normalizePaymentMethod(body.payment_method) ?? "cash";
    const status = normalizeExpenseStatus(body.status) ?? "paid";

    return cashManagementRepository.createExpense({
      salonId,
      createdBy,
      body: { ...body, payment_method: paymentMethod, status },
    });
  },

  async updateExpense(salonId: string, expenseId: string, body: UpdateExpenseBody) {
    if (!expenseId.trim()) {
      throw new AppError(400, "expense id is required", "VALIDATION_ERROR");
    }
    if (body.amount !== undefined && (!Number.isFinite(body.amount) || body.amount < 0)) {
      throw new AppError(400, "amount must be a non-negative number", "VALIDATION_ERROR");
    }
    if (body.expense_type !== undefined && !body.expense_type.trim()) {
      throw new AppError(400, "expense_type cannot be empty", "VALIDATION_ERROR");
    }
    const paymentMethod = body.payment_method !== undefined ? normalizePaymentMethod(body.payment_method) : undefined;
    const status = body.status !== undefined ? normalizeExpenseStatus(body.status) : undefined;

    return cashManagementRepository.updateExpense({
      salonId,
      expenseId: expenseId.trim(),
      body: {
        ...body,
        ...(paymentMethod !== undefined ? { payment_method: paymentMethod } : {}),
        ...(status !== undefined ? { status } : {}),
      },
    });
  },

  async deleteExpense(salonId: string, expenseId: string) {
    if (!expenseId.trim()) {
      throw new AppError(400, "expense id is required", "VALIDATION_ERROR");
    }
    return cashManagementRepository.deleteExpense({
      salonId,
      expenseId: expenseId.trim(),
    });
  },

  async closeCounter(salonId: string, closedBy: string, body: CloseCounterBody) {
    if (!body.cash_management_id?.trim()) {
      throw new AppError(400, "cash_management_id is required", "VALIDATION_ERROR");
    }
    if (!Number.isFinite(body.in_store_cash) || body.in_store_cash < 0) {
      throw new AppError(400, "in_store_cash must be a non-negative number", "VALIDATION_ERROR");
    }

    const counter = await cashManagementRepository.closeCounter({
      salonId,
      cashManagementId: body.cash_management_id.trim(),
      inStoreCash: body.in_store_cash,
      remarks: body.remarks,
      closedBy,
    });

    // Fire-and-forget — only reached once the close has actually committed,
    // so a validation/DB failure above (which throws) never triggers a
    // message, and an already-closed/not-found counter never gets here either.
    notifyOwnerCashCounterClosed(salonId, counter).catch(() => {});

    return counter;
  },

  // Dashboard > Overall Collection's "Resend to WhatsApp" action, shown only
  // when the user has "Yesterday" selected — re-sends that day's already-
  // closed counter's Cash Counter Closed message on demand. Awaited (not
  // fire-and-forget, unlike the automatic close-time send above) since this
  // is a deliberate user action that needs a real success/failure result to
  // show a toast for, not a background side effect.
  async resendClosedCounterMessage(salonId: string, dateIso: string) {
    // No verified Meta connection means trigger() returns silently without writing any log, so the
    // wait loop below would find nothing and report "in progress" — a false success. Say so instead.
    const waConfig = await configRepository.findBySalonId(salonId);
    if (!waConfig?.is_verified) {
      throw new AppError(400, "WhatsApp (Meta) is not connected for this salon, so the message can't be sent.", "WHATSAPP_NOT_CONNECTED");
    }

    const counter = await cashManagementRepository.findClosedCounterByOpenedDate(salonId, dateIso);
    if (!counter) {
      throw new AppError(404, `No closed cash counter found for ${dateIso}`, "COUNTER_NOT_FOUND");
    }

    // Whatever log already exists for this counter BEFORE firing this resend
    // (from the original automatic close, or an earlier resend) — captured
    // so the poll below can tell "no new attempt has landed yet" apart from
    // "the new attempt already reached a terminal state", instead of racing
    // and reporting THIS stale row as if it were the fresh one.
    const priorLog = await whatsappAutomationRepository.findLatestByReference(counter.id, "cash_management");
    const priorLogId = priorLog?.id ?? null;

    const methodCounts = await cashManagementRepository.getCollectionTotalsForDate(salonId, dateIso);

    // Deliberately NOT awaited: whatsappAutomationService.trigger()'s own
    // retry loop sleeps synchronously BETWEEN attempts (0 / 1min / 5min /
    // 15min) inside this same call — awaiting it directly would hold this
    // HTTP request open for up to ~21 minutes on a genuine Meta failure
    // (this is exactly what happened testing today's #132000 param-count
    // bug: the request hung rather than failing fast). Fire it, then poll
    // the log it writes for a few seconds for the fast path (Meta almost
    // always accepts/rejects attempt 1 in under a second) — anything slower
    // reports back as still-in-progress rather than blocking the response.
    notifyOwnerCashCounterClosed(
      salonId,
      { ...counter, ...methodCounts },
      { dedupe: false },
    ).catch(() => {});

    const POLL_MS = 500;
    const MAX_WAIT_MS = 6000;
    let log = null as Awaited<ReturnType<typeof whatsappAutomationRepository.findLatestByReference>>;
    for (let waited = 0; waited < MAX_WAIT_MS; waited += POLL_MS) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      const candidate = await whatsappAutomationRepository.findLatestByReference(counter.id, "cash_management");
      if (!candidate || candidate.id === priorLogId) continue; // still the OLD row — no new attempt yet
      log = candidate;
      if (log.status !== "QUEUED") break;
    }

    if (!log || log.status === "QUEUED") {
      return { sent: false, status: "IN_PROGRESS", failure_reason: null };
    }
    return {
      sent: log.status === "SENT",
      status: log.status,
      failure_reason: log.failure_reason ?? null,
    };
  },

  // Fetches only the sections the caller asked for, in parallel, so a page
  // that needs several of the cash-management/dashboard widgets at once can
  // do it in one round trip instead of four.
  async getSummaryBundle(salonId: string, body: SummaryBundleBody) {
    const sections = Array.isArray(body.sections) ? body.sections : [];
    if (!sections.length) {
      throw new AppError(400, "sections must be a non-empty array", "VALIDATION_ERROR");
    }
    const invalid = sections.filter((s) => !SUMMARY_BUNDLE_SECTIONS.includes(s));
    if (invalid.length) {
      throw new AppError(400, `Invalid section(s): ${invalid.join(", ")}`, "VALIDATION_ERROR");
    }

    const tasks: Partial<Record<SummaryBundleSection, Promise<unknown>>> = {};

    if (sections.includes("cash_dashboard")) {
      tasks.cash_dashboard = this.getDashboardSummary(salonId, body.cash_management_id);
    }
    if (sections.includes("cash_counters")) {
      tasks.cash_counters = this.listCounters({
        salonId,
        status: body.counters?.status,
        search: body.counters?.search,
        from: body.counters?.from,
        to: body.counters?.to,
        sortBy: body.counters?.sort_by,
        sortOrder: body.counters?.sort_order === "asc" ? "asc" : "desc",
        page: body.counters?.page,
        limit: body.counters?.limit,
      });
    }
    if (sections.includes("cash_expenses")) {
      tasks.cash_expenses = this.listExpenses({
        salonId,
        cashManagementId: body.expenses?.cash_management_id ?? body.cash_management_id,
        search: body.expenses?.search,
        sortBy: body.expenses?.sort_by,
        sortOrder: body.expenses?.sort_order === "asc" ? "asc" : "desc",
        page: body.expenses?.page,
        limit: body.expenses?.limit,
      });
    }
    if (sections.includes("dashboard_summary")) {
      tasks.dashboard_summary = salonDashboardService.getSummary(salonId);
    }

    const keys = Object.keys(tasks) as SummaryBundleSection[];
    const values = await Promise.all(keys.map((key) => tasks[key]));
    const result: Partial<Record<SummaryBundleSection, unknown>> = {};
    keys.forEach((key, i) => { result[key] = values[i]; });
    return result;
  },
};
