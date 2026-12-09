import jwt, { Secret } from "jsonwebtoken";
import pool from "../../config/database";
import { branchOwnerRepository } from "./branch-owner.repository";
import { superAdminRepository } from "../super-admin/super-admin.repository";
import { AppError } from "../../middleware/error.middleware";
import { salonDashboardRepository } from "../salon-dashboard/salon-dashboard.repository";
import { getRevenueFiguresBySalon } from "../salon-dashboard/salon-revenue";
import { staffCommissionsService, staffService } from "../staff/staff.service";
import { rolesService } from "../roles/roles.service";
import { billingService } from "../billing/billing.service";
import { supportService } from "../support/support.service";
import { notificationsService } from "../notifications/notifications.service";

const ACCESS_SECRET: Secret = process.env.JWT_ACCESS_SECRET || "";

async function assertSalonsAssigned(branchOwnerId: string, salonIds: string[]) {
    for (const salonId of salonIds) {
        const ok = await branchOwnerRepository.isSalonAssignedToBranchOwner(branchOwnerId, salonId);
        if (!ok) throw new AppError(403, "Salon not assigned to you", "FORBIDDEN");
    }
}

export const branchOwnerService = {

  async getMySalons(branchOwnerId: string) {
    return branchOwnerRepository.getMySalons(branchOwnerId);
  },

  // Payload for POST /salons/list: the salon rows plus the My Salons summary
  // tiles, so the page needs only this one call. revenue_today comes out of
  // Postgres as a numeric (string), so it's coerced to a number here — summing
  // the raw strings concatenates them instead of adding.
  async getMySalonsList(branchOwnerId: string) {
    const rows: any[] = await branchOwnerRepository.getMySalons(branchOwnerId);
    // Today's revenue is the salon dashboard's own figure, not this query's
    // older sales.created_at-based sum, so it matches what each salon sees.
    const figures = await getRevenueFiguresBySalon(rows.map((s) => s.id));
    const salons = rows.map((s) => ({ ...s, revenue_today: figures.get(s.id)?.today ?? (Number(s.revenue_today) || 0) }));
    const active = salons.filter((s) => s.status === "active").length;
    const summary = {
      total_salons: salons.length,
      active_salons: active,
      inactive_salons: salons.length - active,
      total_staff: salons.reduce((n, s) => n + (Number(s.staff_count) || 0), 0),
      revenue_today: salons.reduce((n, s) => n + s.revenue_today, 0),
      without_active_plan: salons.filter((s) => !s.has_active_plan).length,
    };
    return { salons, summary };
  },

  // Single combined payload for the Branch Owner dashboard — replaces what
  // used to be 3 separate calls (salons, stats, payments), 2 of which
  // (/stats, /payments) hit routes that never existed on the backend and
  // silently 404'd, leaving those cards permanently empty on the frontend.
  // inventorySummary (low-stock/pending-transfer counts for the "Needs
  // Attention" panel) was a 4th separate GET from the dashboard page until
  // this — folded in here so the page makes exactly one call, same as every
  // other Branch Owner page after the one-API-per-page pass.
  async getDashboard(branchOwnerId: string) {
    const [salons, stats, payments, dailyTrend, inventorySummary, attention] = await Promise.all([
      branchOwnerRepository.getMySalons(branchOwnerId),
      branchOwnerRepository.getDashboardStats(branchOwnerId),
      branchOwnerRepository.getRecentPayments(branchOwnerId, 10),
      branchOwnerRepository.getRevenueTrend(branchOwnerId, "daily"),
      branchOwnerRepository.getInventorySummary(branchOwnerId),
      branchOwnerRepository.getAttentionMetrics(branchOwnerId),
    ]);
    // Revenue KPIs come from each salon's own dashboard figures (sum across the
    // assigned salons) instead of this module's legacy revenue_events query,
    // which dated sales by created_at and used sales.total_amount — so the
    // totals here never matched the salon website for the same salon.
    const figures = await getRevenueFiguresBySalon((salons as any[]).map((s) => s.id));
    let allTime = 0, today = 0, newClients = 0, appointments = 0;
    for (const f of figures.values()) {
      allTime += f.allTime; today += f.today; newClients += f.newClientsToday; appointments += f.appointmentsToday;
    }
    const salonRows = (salons as any[]).map((s) => ({
      ...s,
      revenue_today: figures.get(s.id)?.today ?? s.revenue_today,
      appointments_today: figures.get(s.id)?.appointmentsToday ?? s.appointments_today,
    }));
    if (figures.size > 0) {
      (stats as any).total_revenue = allTime;
      (stats as any).revenue_today = today;
      (stats as any).new_clients_today = newClients;
      (stats as any).bookings_today = appointments;
    }
    // Dashboard's initial paint only needs the daily points array — the
    // priorPeriodRevenue figure is only meaningful once the frontend also
    // knows which period it belongs to, which the dedicated revenue-trend
    // endpoint provides when the Daily/Weekly/Monthly toggle is used.
    return { salons: salonRows, stats, payments, revenueTrend: dailyTrend.points, inventorySummary, attention };
  },

  // Everything the dashboard KPI cards show, in one payload, scoped to either
  // every assigned salon or the single salon picked in the dropdown. Revenue
  // and appointment figures sum salonDashboardRepository.getSummary() per
  // salon, so they match each salon's own dashboard cards exactly.
  async getDashboardCards(branchOwnerId: string, salonId?: string) {
    if (salonId) await assertSalonsAssigned(branchOwnerId, [salonId]);
    const allSalons: any[] = await branchOwnerRepository.getMySalons(branchOwnerId);
    const salons = salonId ? allSalons.filter((s) => s.id === salonId) : allSalons;

    const [summaries, scopeTotals] = await Promise.all([
      Promise.all(salons.map((s) => salonDashboardRepository.getSummary(s.id))),
      branchOwnerRepository.getScopeTotals(salons.map((s) => s.id)),
    ]);

    const sum = (pick: (x: (typeof summaries)[number]) => number | undefined) =>
      summaries.reduce((n, x) => n + (Number(pick(x)) || 0), 0);
    const active = salons.filter((s) => s.status === "active").length;

    return {
      salons: {
        total: salons.length,
        active,
        inactive: salons.length - active,
        without_plan: salons.filter((s) => !s.has_active_plan).length,
      },
      staff: salons.reduce((n, s) => n + (Number(s.staff_count) || 0), 0),
      clients: scopeTotals.total_clients,
      bookings: {
        total: scopeTotals.total_bookings,
        today: sum((x) => x.todayAppointmentsCount),
        yesterday: sum((x) => x.yesterdayAppointmentsCount),
      },
      new_clients: {
        today: sum((x) => x.newClientsToday),
        this_month: sum((x) => x.newClientsThisMonth),
      },
      revenue: {
        this_month: sum((x) => x.totalRevenue),
        last_month: sum((x) => x.lastMonthRevenue),
        today: sum((x) => x.todayRevenue),
        yesterday: sum((x) => x.yesterdayRevenue),
        all_time: sum((x) => x.allTimeRevenue),
      },
    };
  },

  // Separate from getDashboard so switching the Daily/Weekly/Monthly toggle
  // (or the branch filter) on the Revenue Overview card only refetches
  // this, not the whole page.
  async getRevenueTrend(branchOwnerId: string, period: "daily" | "weekly" | "monthly", salonId?: string) {
    return branchOwnerRepository.getRevenueTrend(branchOwnerId, period, salonId);
  },

  // No limit here (unlike the dashboard's 10-row preview above) — the
  // Payments page's summary cards must total every matching payment, and a
  // fixed cap silently truncated older ones out of that total.
  async getPayments(branchOwnerId: string, status?: string) {
    return branchOwnerRepository.getRecentPayments(branchOwnerId, undefined, status);
  },

  async listSalonProducts(branchOwnerId: string, salonId: string, search?: string) {
    await assertSalonsAssigned(branchOwnerId, [salonId]);
    return branchOwnerRepository.listProductsForSalon(salonId, search);
  },

  // Best-effort match for the destination-side picker: barcode first (most
  // reliable), then exact case-insensitive name — surfaced to the frontend
  // as a *suggestion* the sender confirms or overrides, never auto-applied
  // silently.
  async suggestMatch(branchOwnerId: string, sourceSalonId: string, sourceProductId: string, destSalonId: string) {
    await assertSalonsAssigned(branchOwnerId, [sourceSalonId, destSalonId]);
    const source = await branchOwnerRepository.findProduct(sourceProductId, sourceSalonId);
    if (!source) throw new AppError(404, "Source product not found", "NOT_FOUND");

    const destCandidates = await branchOwnerRepository.listProductsForSalon(destSalonId);
    const byBarcode = source.barcode
        ? destCandidates.find((p) => p.barcode && p.barcode === source.barcode)
        : undefined;
    const byName = destCandidates.find((p) => p.name.trim().toLowerCase() === source.name.trim().toLowerCase());

    return { source, suggested: byBarcode ?? byName ?? null };
  },

  // Instant transfer: moves the stock immediately (source decremented, dest
  // incremented, in one transaction) and records it as 'completed' straight
  // away — no separate confirmation step.
  async transferStock(branchOwnerId: string, body: {
      source_salon_id: string; dest_salon_id: string; source_product_id: string;
      dest_product_id?: string; quantity: number; reason?: string;
  }) {
      const { source_salon_id, dest_salon_id, source_product_id, quantity } = body;
      if (source_salon_id === dest_salon_id) throw new AppError(400, "Source and destination salon must differ", "VALIDATION_ERROR");
      if (!(quantity > 0)) throw new AppError(400, "Quantity must be greater than zero", "VALIDATION_ERROR");
      await assertSalonsAssigned(branchOwnerId, [source_salon_id, dest_salon_id]);

      // Mirrors the frontend's From/To pickers (only active branches are
      // offered there) — enforced here too since this is the actual gate
      // against a stale page or a direct API call still naming an inactive
      // salon a client-side filter alone wouldn't catch.
      const [sourceActive, destActive] = await Promise.all([
        branchOwnerRepository.isSalonActive(source_salon_id),
        branchOwnerRepository.isSalonActive(dest_salon_id),
      ]);
      if (!sourceActive || !destActive) {
        throw new AppError(400, "Stock can only be transferred between active salons", "VALIDATION_ERROR");
      }

      const source = await branchOwnerRepository.findProduct(source_product_id, source_salon_id);
      if (!source) throw new AppError(404, "Source product not found", "NOT_FOUND");
      if (quantity > source.amount) {
          throw new AppError(400, `Insufficient stock (available ${source.amount}, requested ${quantity})`, "INSUFFICIENT_STOCK");
      }

      let destProductId = body.dest_product_id;
      if (destProductId) {
          const dest = await branchOwnerRepository.findProduct(destProductId, dest_salon_id);
          if (!dest) throw new AppError(404, "Destination product not found", "NOT_FOUND");
      } else {
          // No match picked — create the equivalent product in the destination salon.
          const created = await branchOwnerRepository.createProductInSalon(dest_salon_id, source.id, {
              name: source.name,
              barcode: source.barcode,
              measure_unit: source.measure_unit,
              category_id: null, // categories are salon-scoped too — can't carry the source's id across
              supplier_id: null, // same for suppliers
              supply_price: source.supply_price,
              retail_price: source.retail_price,
              markup_percentage: source.markup_percentage,
          });
          destProductId = created.id;
      }

      const client = await pool.connect();
      try {
          await client.query("BEGIN");
          await branchOwnerRepository.executeTransfer(client, {
              sourceSalonId: source_salon_id, destSalonId: dest_salon_id,
              sourceProductId: source_product_id, destProductId: destProductId!,
              quantity, reason: body.reason?.trim() || null, createdBy: branchOwnerId,
          });
          await client.query("COMMIT");
      } catch (err) {
          await client.query("ROLLBACK");
          throw err;
      } finally {
          client.release();
      }

      return branchOwnerRepository.recordTransfer(branchOwnerId, {
          source_salon_id, dest_salon_id, source_product_id, dest_product_id: destProductId,
          product_name: source.name, quantity, reason: body.reason?.trim() || null,
          status: "completed",
      });
  },

  // Actually moves the stock: re-validates available quantity at the source
  // (it may have changed since the transfer was requested) inside the same
  // transaction as the update, then marks the transfer completed.
  async completeTransfer(branchOwnerId: string, transferId: string) {
      const transfer = await branchOwnerRepository.findTransfer(transferId, branchOwnerId);
      if (!transfer) throw new AppError(404, "Transfer not found", "NOT_FOUND");
      if (transfer.status !== "pending") throw new AppError(409, `Cannot complete a transfer in status "${transfer.status}"`, "INVALID_TRANSITION");

      const source = await branchOwnerRepository.findProduct(transfer.source_product_id, transfer.source_salon_id);
      if (!source || Number(transfer.quantity) > source.amount) {
          throw new AppError(400, `Insufficient stock at source (available ${source?.amount ?? 0}, requested ${transfer.quantity})`, "INSUFFICIENT_STOCK");
      }

      const client = await pool.connect();
      try {
          await client.query("BEGIN");
          await branchOwnerRepository.executeTransfer(client, {
              sourceSalonId: transfer.source_salon_id, destSalonId: transfer.dest_salon_id,
              sourceProductId: transfer.source_product_id, destProductId: transfer.dest_product_id,
              quantity: Number(transfer.quantity), reason: transfer.reason ?? null, createdBy: branchOwnerId,
          });
          await client.query("COMMIT");
      } catch (err) {
          await client.query("ROLLBACK");
          throw err;
      } finally {
          client.release();
      }

      return branchOwnerRepository.setTransferStatus(transferId, "completed");
  },

  async cancelTransfer(branchOwnerId: string, transferId: string) {
      const transfer = await branchOwnerRepository.findTransfer(transferId, branchOwnerId);
      if (!transfer) throw new AppError(404, "Transfer not found", "NOT_FOUND");
      if (transfer.status !== "pending") throw new AppError(409, `Cannot cancel a transfer in status "${transfer.status}"`, "INVALID_TRANSITION");
      return branchOwnerRepository.setTransferStatus(transferId, "cancelled");
  },

  async listTransfers(branchOwnerId: string, status?: string, salonId?: string) {
      return branchOwnerRepository.listTransfers(branchOwnerId, status, salonId);
  },

  async getInventorySummary(branchOwnerId: string, salonId?: string) {
      return branchOwnerRepository.getInventorySummary(branchOwnerId, salonId);
  },

  async getBranchOverview(branchOwnerId: string) {
      return branchOwnerRepository.getBranchOverview(branchOwnerId);
  },

  async getLowStockAlerts(branchOwnerId: string, salonId?: string) {
      return branchOwnerRepository.getLowStockAlerts(branchOwnerId, salonId);
  },

  async getCategoryBreakdown(branchOwnerId: string) {
      return branchOwnerRepository.getCategoryBreakdown(branchOwnerId);
  },

  async getProductsByCategory(branchOwnerId: string, categoryName: string) {
      return branchOwnerRepository.getProductsByCategory(branchOwnerId, categoryName);
  },

  // ── Multi-Branch Finance ──────────────────────────────────────────────────

  async getFinanceOverview(branchOwnerId: string) {
      const salons = await branchOwnerRepository.getMySalons(branchOwnerId);
      const rows = await Promise.all(salons.map(async (salon: any) => {
          const [summary, commission] = await Promise.all([
              salonDashboardRepository.getSummary(salon.id),
              staffCommissionsService.getSalonSummary(salon.id),
          ]);
          return {
              salonId: salon.id,
              salonName: salon.name,
              totalRevenue: summary.totalRevenue,
              allTimeRevenue: summary.allTimeRevenue,
              todayRevenue: summary.todayRevenue,
              totalCommission: commission.total_commission,
              pendingPayout: commission.pending_payout,
              paidOut: commission.paid_out,
          };
      }));
      const totals = rows.reduce((acc, r) => ({
          totalRevenue: acc.totalRevenue + r.totalRevenue,
          allTimeRevenue: acc.allTimeRevenue + r.allTimeRevenue,
          todayRevenue: acc.todayRevenue + r.todayRevenue,
          totalCommission: acc.totalCommission + r.totalCommission,
          pendingPayout: acc.pendingPayout + r.pendingPayout,
          paidOut: acc.paidOut + r.paidOut,
      }), { totalRevenue: 0, allTimeRevenue: 0, todayRevenue: 0, totalCommission: 0, pendingPayout: 0, paidOut: 0 });
      return { salons: rows, totals };
  },

  async getCashManagementOverview(branchOwnerId: string, from?: string, to?: string) {
      // Default to "today" in the salon's business timezone (Asia/Kolkata —
      // same convention cash-management.repository.ts already uses for its
      // own same-day counter checks) whenever the caller doesn't specify a
      // range, rather than the previous behavior of summing every cash
      // session ever opened for each salon. A bare `new Date()` ISO slice
      // would use the server's own UTC day instead, which is wrong for the
      // first ~5.5 hours of every IST day (see that file's own comment on
      // this exact pitfall).
      // No range given => each salon's OWN today (branches can be in different timezones),
      // resolved in SQL against that salon's timezone.
      const effectiveFrom = from || null;
      const effectiveTo = to || null;
      const rows = await branchOwnerRepository.getCashManagementBySalon(branchOwnerId, effectiveFrom, effectiveTo);
      const salons = rows.map((r: any) => ({
          salonId: r.salon_id,
          salonName: r.salon_name,
          openingBalance: Math.round(Number(r.total_opening_balance ?? 0)),
          cashRevenue: Math.round(Number(r.total_cash_revenue ?? 0)),
          cashExpense: Math.round(Number(r.total_cash_expense ?? 0)),
          closingBalance: Math.round(Number(r.total_closing_balance ?? 0)),
          reconciliationAmount: Math.round(Number(r.total_reconciliation_amount ?? 0)),
          totalSessions: Number(r.total_sessions ?? 0),
          openSessions: Number(r.open_sessions ?? 0),
          closedSessions: Number(r.closed_sessions ?? 0),
      }));
      const totals = salons.reduce((acc, r) => ({
          openingBalance: acc.openingBalance + r.openingBalance,
          cashRevenue: acc.cashRevenue + r.cashRevenue,
          cashExpense: acc.cashExpense + r.cashExpense,
          closingBalance: acc.closingBalance + r.closingBalance,
          reconciliationAmount: acc.reconciliationAmount + r.reconciliationAmount,
          totalSessions: acc.totalSessions + r.totalSessions,
          openSessions: acc.openSessions + r.openSessions,
          closedSessions: acc.closedSessions + r.closedSessions,
      }), { openingBalance: 0, cashRevenue: 0, cashExpense: 0, closingBalance: 0, reconciliationAmount: 0, totalSessions: 0, openSessions: 0, closedSessions: 0 });
      return { salons, totals };
  },

  async getSalonStaffCommissions(branchOwnerId: string, salonId: string, status?: string) {
      await assertSalonsAssigned(branchOwnerId, [salonId]);
      return staffCommissionsService.getEarnedBySalon(salonId, undefined, undefined, undefined, undefined, undefined, status);
  },

  async settleStaffCommission(branchOwnerId: string, salonId: string, staffId: string, amount: number) {
      await assertSalonsAssigned(branchOwnerId, [salonId]);
      if (!(amount > 0)) throw new AppError(400, "Settlement amount must be greater than zero", "VALIDATION_ERROR");
      return staffCommissionsService.settleStaffCommission(salonId, staffId, amount, branchOwnerId);
  },

  // ── Staff Performance Across Branches ─────────────────────────────────────

  async getStaffPerformance(branchOwnerId: string, period?: string) {
      const salons = await branchOwnerRepository.getMySalons(branchOwnerId);
      const perSalon = await Promise.all(salons.map(async (salon: any) => {
          const [revenue, commission] = await Promise.all([
              salonDashboardRepository.getStaffRevenue(salon.id, period),
              staffCommissionsService.getEarnedBySalon(salon.id),
          ]);
          const commissionByStaff = new Map(commission.map((c: any) => [c.staff_id, c]));
          return revenue.map((r: any) => {
              const c: any = commissionByStaff.get(r.id);
              return {
                  staffId: r.id,
                  name: r.name,
                  role: r.role,
                  salonId: salon.id,
                  salonName: salon.name,
                  revenue: r.revenue,
                  commissionEarned: c?.total_earned ?? 0,
                  pendingPayout: c?.pending_payout ?? 0,
                  paidOut: c?.paid_out ?? 0,
                  transactionCount: c?.transaction_count ?? 0,
              };
          });
      }));
      return perSalon.flat();
  },

  async enterSalon(branchOwnerId: string, salonId: string) {
    const isAssigned = await branchOwnerRepository.isSalonAssignedToBranchOwner(branchOwnerId, salonId);
    if (!isAssigned) throw new AppError(403, "Salon not assigned to you", "FORBIDDEN");

    const ownerId = await superAdminRepository.getSalonOwnerId(salonId);
    if (!ownerId) throw new AppError(404, "Salon or owner not found", "NOT_FOUND");
    if (!ACCESS_SECRET) throw new AppError(500, "JWT config missing", "SERVER_ERROR");

    const token = jwt.sign(
      { userId: ownerId, role: "salon_owner", salonId, impersonatedBy: "branch_owner" },
      ACCESS_SECRET,
      { expiresIn: "1h" } as any
    );
    return { token, isOnboardingComplete: true };
  },

  // Lets a branch owner reset the login password for a salon they manage —
  // scoped via assertSalonsAssigned so they can only touch salons assigned
  // to them, and resolved to that salon's owner_id rather than accepting a
  // user id directly from the frontend.
  async resetSalonOwnerPassword(branchOwnerId: string, salonId: string, newPassword: string) {
    await assertSalonsAssigned(branchOwnerId, [salonId]);
    if (!newPassword || newPassword.length < 6) throw new AppError(400, "Password must be at least 6 characters", "VALIDATION_ERROR");
    const ownerId = await superAdminRepository.getSalonOwnerId(salonId);
    if (!ownerId) throw new AppError(404, "Salon or owner not found", "NOT_FOUND");
    await superAdminRepository.resetUserPassword(ownerId, newPassword);
    return { success: true };
  },

  async deleteSalon(branchOwnerId: string, salonId: string) {
    await assertSalonsAssigned(branchOwnerId, [salonId]);
    const result = await superAdminRepository.deleteSalon(salonId, branchOwnerId);
    if (!result) throw new AppError(404, "Salon not found", "NOT_FOUND");
    return { success: true };
  },

  // ── Staff & Permissions ──────────────────────────────────────────────────

  async getSalonStaff(branchOwnerId: string, salonId: string) {
    await assertSalonsAssigned(branchOwnerId, [salonId]);
    const { data } = await staffService.list(salonId, {});
    return data;
  },

  // Single-call version of the Staff & Permissions page — the frontend used
  // to GET /salons/:salonId/staff once per assigned salon (N browser round
  // trips), PLUS a separate /salons/list call just to populate the page's
  // salon filter dropdown. This does the per-salon staff fan-out server-side
  // in one request, tagging each staff row with its salonId/salonName so the
  // page can still render the combined table and the salon column — and
  // returns the already-fetched `salons` list alongside it, since this
  // method calls getMySalons() internally anyway. Returning `salons` here
  // (rather than deriving it from the staff rows) matters because a salon
  // with zero staff still needs to appear in the filter dropdown, and it
  // would otherwise contribute no rows to `staff` at all.
  //
  // Pagination is applied AFTER combining every assigned salon's staff into
  // one list, not passed down to each per-salon staffService.list call —
  // page/limit per salon would paginate each salon independently (e.g.
  // page=2 asking every salon for ITS OWN rows 21-40), which isn't the same
  // as "rows 21-40 of the combined, salon-tagged list" the frontend actually
  // wants. search/role/status/permissions filters are applied the same way,
  // in-memory over the combined set, since role_name/has_overrides are
  // joined-in display fields staffService.list can't filter by itself.
  //
  // staffService.list's own default limit (50) would otherwise silently drop
  // staff beyond the 50th in any single salon — MAX_PER_SALON below is a
  // generous ceiling so a salon's full roster is always pulled in before
  // this method does its own combined pagination.
  async getAllStaff(branchOwnerId: string, opts: {
    page?: number; limit?: number; search?: string;
    salonIds?: string[]; roleNames?: string[]; isActive?: boolean; hasOverrides?: boolean;
  } = {}) {
    const MAX_PER_SALON = 2000;
    const salons = await branchOwnerRepository.getMySalons(branchOwnerId);
    const perSalon = await Promise.all(salons.map(async (salon: any) => {
      const { data } = await staffService.list(salon.id, { limit: MAX_PER_SALON });
      return data.map((member: any) => ({ ...member, salonId: salon.id, salonName: salon.name }));
    }));
    let combined = perSalon.flat();

    if (opts.salonIds?.length) combined = combined.filter((m: any) => opts.salonIds!.includes(m.salonId));
    if (opts.roleNames?.length) combined = combined.filter((m: any) => opts.roleNames!.includes(m.role_name));
    if (opts.isActive !== undefined) combined = combined.filter((m: any) => (m.is_active !== false) === opts.isActive);
    if (opts.hasOverrides !== undefined) combined = combined.filter((m: any) => !!m.has_overrides === opts.hasOverrides);
    if (opts.search?.trim()) {
      const q = opts.search.trim().toLowerCase();
      combined = combined.filter((m: any) => {
        const name = m.fullName || `${m.first_name ?? ""} ${m.last_name ?? ""}`.trim() || m.email || "";
        return `${name} ${m.email ?? ""} ${m.salonName ?? ""}`.toLowerCase().includes(q);
      });
    }

    const total = combined.length;
    const page = Math.max(1, opts.page ?? 1);
    const limit = Math.max(1, opts.limit ?? (total || 1));
    const start = (page - 1) * limit;
    const staff = opts.page || opts.limit ? combined.slice(start, start + limit) : combined;

    return {
      salons,
      staff,
      pagination: { total, page, limit, total_pages: Math.max(1, Math.ceil(total / limit)) },
    };
  },

  // ── Roles & Permissions (real system) ──────────────────────────────────────
  // Thin proxies into rolesService, scoped by the same assertSalonsAssigned()
  // gate every other salon-scoped method here uses, with an ActorContext that
  // stands in for the branch owner's own identity (real userId, for the
  // audit log) — see roles.service.ts's assertNoEscalation for why role:
  // "branch_owner" must be recognized there too.
  async listSalonRoles(branchOwnerId: string, salonId: string) {
    await assertSalonsAssigned(branchOwnerId, [salonId]);
    return rolesService.listRoles(salonId);
  },

  async getStaffPermissions(branchOwnerId: string, salonId: string, staffId: string) {
    await assertSalonsAssigned(branchOwnerId, [salonId]);
    return rolesService.getStaffEffectivePermissions(staffId, salonId);
  },

  async setStaffOverrides(
    branchOwnerId: string, salonId: string, staffId: string,
    overrides: Record<string, boolean | null>, ipAddress: string | null, userAgent: string | null,
  ) {
    await assertSalonsAssigned(branchOwnerId, [salonId]);
    const actor = { userId: branchOwnerId, role: "branch_owner", salonId, ipAddress, userAgent };
    return rolesService.setStaffOverrides(staffId, salonId, actor, overrides);
  },

  async assignStaffRole(
    branchOwnerId: string, salonId: string, staffId: string,
    roleId: string, ipAddress: string | null, userAgent: string | null,
  ) {
    await assertSalonsAssigned(branchOwnerId, [salonId]);
    const actor = { userId: branchOwnerId, role: "branch_owner", salonId, ipAddress, userAgent };
    return rolesService.assignStaffRole(staffId, salonId, actor, roleId);
  },

  // ── Subscription (read-only) ──────────────────────────────────────────────
  // A branch owner can see, but never change, a managed salon's billing plan
  // — upgrade/cancel/payment stays exclusive to salon_owner/admin via
  // billing.routes.ts's own roleMiddleware. This just assembles the same
  // subscription + plan shape the salon owner's Billing page reads, scoped
  // through assertSalonsAssigned instead of req.user.salonId.
  async getSalonSubscription(branchOwnerId: string, salonId: string) {
    await assertSalonsAssigned(branchOwnerId, [salonId]);
    const subscription = await billingService.getSubscription(salonId);
    if (!subscription) return { subscription: null, plan: null };
    const plan = await billingService.getPlanById(subscription.plan_id).catch(() => null);
    return { subscription, plan };
  },

  // Every salon this branch owner manages, with its subscription, plan and invoices, in ONE call (the Subscription page used to
  // make two requests per salon). The salon list comes from the owner's own assignments, so no salon outside them can appear.
  // One salon failing to load never blanks the others: it is returned empty and marked failed so the page can show it as
  // "No Plan" and not remember the answer.
  async getSalonsBilling(branchOwnerId: string) {
    const salons: { id: string }[] = await branchOwnerRepository.getMySalons(branchOwnerId);
    const entries = await Promise.all(salons.map(async (s) => {
      try {
        const subscription = await billingService.getSubscription(s.id);
        const plan = subscription ? await billingService.getPlanById(subscription.plan_id).catch(() => null) : null;
        const { data } = await billingService.listInvoices({ salon_id: s.id, limit: 50 });
        return [s.id, { subscription: subscription ?? null, plan, invoices: data, failed: false }] as const;
      } catch {
        return [s.id, { subscription: null, plan: null, invoices: [], failed: true }] as const;
      }
    }));
    return Object.fromEntries(entries);
  },

  // Read-only subscription overview across every managed salon (see branchOwnerRepository.getSubscriptionOverview).
  async getSubscriptionOverview(branchOwnerId: string) {
    return branchOwnerRepository.getSubscriptionOverview(branchOwnerId);
  },

  async getSalonInvoices(branchOwnerId: string, salonId: string) {
    await assertSalonsAssigned(branchOwnerId, [salonId]);
    const { data } = await billingService.listInvoices({ salon_id: salonId, limit: 50 });
    return data;
  },

  // ── Support ────────────────────────────────────────────────────────────────
  // supportService.submitTicket requires a real salon_id (support_tickets.
  // salon_id is NOT NULL) — a branch_owner JWT carries no salonId of its own
  // (see enterSalon, which mints a separate salon-scoped token), so the Help
  // page must always pass one explicitly, validated the same way every other
  // salon-scoped branch-owner action is.
  async submitSupportTicket(branchOwnerId: string, params: {
    salonId: string; subject: string; category: string; message: string; priority?: string;
  }) {
    const { salonId, subject, category, message, priority = "medium" } = params;
    if (!salonId) throw new AppError(400, "Select a salon to report the issue against", "VALIDATION_ERROR");
    await assertSalonsAssigned(branchOwnerId, [salonId]);
    if (!subject?.trim() || !message?.trim()) {
      throw new AppError(400, "Subject and message are required", "VALIDATION_ERROR");
    }
    return supportService.submitTicket({
      salon_id: salonId, user_id: branchOwnerId, subject: subject.trim(),
      category: category || "general", message: message.trim(), priority,
    });
  },

  // ── Notifications ────────────────────────────────────────────────────────
  // The real notifications system (notifications.service.ts) is scoped to a
  // single salonId taken from the JWT via getSalonId(req) — but a
  // branch_owner's JWT carries no salonId of its own, and they manage
  // multiple salons. So notifications are scoped per-request to whichever
  // salon the branch owner currently has selected in the topbar switcher,
  // validated through assertSalonsAssigned like every other salon-scoped
  // branch-owner action, rather than trusting req.user.salonId.
  // salonId === "all" aggregates across every salon assigned to this branch
  // owner (the topbar's "All Branches Overview" / notification panel's own
  // Branch selector) — every other value is the existing single-salon path,
  // still validated through assertSalonsAssigned so a branch owner can never
  // read/mutate another salon's notifications by guessing its id.
  async listNotifications(branchOwnerId: string, salonId: string) {
    if (salonId === "all") {
      const salonIds = await branchOwnerRepository.getAssignedSalonIds(branchOwnerId);
      return notificationsService.listForSalons(salonIds);
    }
    await assertSalonsAssigned(branchOwnerId, [salonId]);
    return notificationsService.list(salonId);
  },

  async getUnreadNotificationCount(branchOwnerId: string, salonId: string) {
    if (salonId === "all") {
      const salonIds = await branchOwnerRepository.getAssignedSalonIds(branchOwnerId);
      return notificationsService.getUnreadCountForSalons(salonIds);
    }
    await assertSalonsAssigned(branchOwnerId, [salonId]);
    return notificationsService.getUnreadCount(salonId);
  },

  async markNotificationRead(branchOwnerId: string, salonId: string, notificationId: string) {
    // Marking a single notification read is always by its own real salon_id
    // (the panel's item click handler sends the notification's actual
    // salon), even when the panel itself is in the "All Branches" view — so
    // this path never receives "all" and keeps its existing single-salon
    // validation unchanged.
    await assertSalonsAssigned(branchOwnerId, [salonId]);
    return notificationsService.markRead(notificationId, salonId);
  },

  async markAllNotificationsRead(branchOwnerId: string, salonId: string) {
    if (salonId === "all") {
      const salonIds = await branchOwnerRepository.getAssignedSalonIds(branchOwnerId);
      await notificationsService.markAllReadForSalons(salonIds);
      return { success: true };
    }
    await assertSalonsAssigned(branchOwnerId, [salonId]);
    await notificationsService.markAllRead(salonId);
    return { success: true };
  },

};
