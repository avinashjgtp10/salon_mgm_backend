import pool from "../../config/database";
import { assertStockForBill } from "../inventory/sale-stock";
import ExcelJS from "exceljs";
import { randomUUID } from "crypto";
import logger from "../../config/logger";
import { getSalonTimezone } from "../../config/salonTimezone";
import { AppError } from "../../middleware/error.middleware";
import { assertModuleUnlocked } from "../../middleware/moduleLock.middleware";
import { appointmentsRepository } from "./appointments.repository";
import { staffChanges } from "./homeServiceStaff";
import { maskClientName } from "../notifications/staffNotificationContent";
import { salesRepository } from "../sales/sales.repository";
import type { SaleItem } from "../sales/sales.types";
import { productsRepository } from "../products/products.repository";
import { appointmentConsumablesService } from "../inventory/inventory.service";
import { stockLedgerService } from "../inventory/stock-ledger.service";
import { tipCalculationService } from "../tips/tipCalculation.service";
import { consumableInventoryRepository } from "../inventory/consumable-inventory.repository";
import { resolveConversionRatio, FAMILY_MESSAGE } from "../inventory/unit-families";
import type { UnitConversion } from "../inventory/consumable-inventory.types";
import { commissionCalculationService } from "../commission/commissionCalculation.service";
import { blockedTimesRepository } from "../blocked_times/blocked_times.repository";
import { assertNotOnLeave } from "../staff-requests/leaveBlock";
import { bedsAppointments } from "../beds/beds.service";
import { recordTransaction } from "../transactions/transaction-recorder.service";
import { whatsappAutomationService } from "../whatsapp-automation/whatsapp-automation.service";
import { whatsappAutomationRepository } from "../whatsapp-automation/whatsapp-automation.repository";
import { waScheduledMessagesService } from "../whatsapp-automation/wa-scheduled-messages.service";
import { notificationsService } from "../notifications/notifications.service";
import { emailService } from "../utils/email.service";
import { canSendEmail } from "../utils/notif-prefs";
import { salonsRepository } from "../salons/salons.repository";
import { branchesRepository } from "../branches/branches.repository";
import { staffService } from "../staff/staff.service";
import { clientsRepository } from "../clients/clients.repository";
import { sendReceiptDocument } from "../sales/receipt-whatsapp.service";
import { sendPurchaseReceipt, getPurchaseReceiptPdf } from "../sales/receipt-send.helper";
import type { ActiveTaxRow } from "../pricing/pricing.engine";
import { computeAppointmentTotals } from "./appointment-totals";
import { getActiveTaxes, arePackageTaxesInclusive } from "../settings/tax.util";
import { paymentsRepository } from "../payments/payments.repository";
import { assertBillNotRefunded, changesBill } from "../refunds/refunds.lock";
import { spinRedemption } from "../spin-wheel/spin-wheel.redemption";
import { transferBillToClient } from "../payments/bill-client-transfer";
import { withRefundedAmounts } from "../refunds/refunds.repository";
import { clientPackagesService } from "../client-packages/client-packages.service";
import { clientPackagesRepository } from "../client-packages/client-packages.repository";
import { autoCreatePackagesForBill } from "../transactions/package-autocreate.helper";
import { clientMembershipsService } from "../client-memberships/client-memberships.service";
import { clientMembershipsRepository } from "../client-memberships/client-memberships.repository";
import {
    Appointment,
    AppointmentServiceConsumableRecord,
    AppointmentServiceItem,
    CreateAppointmentBody,
    IncomingAppointmentServiceItem,
    UpdateAppointmentBody,
    CancelAppointmentBody,
    TipBreakdownEntry,
} from "./appointments.types";
import { getBillRoundingUnit, formatSalonMoney, getSalonCurrency, getSalonDateLocale } from "../../config/currency";
import { salonTranslator } from "../../config/i18n";
import { describePaymentMethod } from "../payments/payment-method-label";
import { keptConsumables } from "./appointments.consumables";

// A "Booked" (never paid) appointment has no persisted, tax-inclusive total
// anywhere — `appointments` only stores the raw inputs (discount, ex_charges,
// tip, line items), and `tax_breakdown` above is sourced entirely from the
// `payments` table, which has zero rows until the client actually pays. That
// left the calendar tooltip/chip showing a bare pre-tax item sum for any
// unpaid booking. This backfills tax_breakdown at READ time only — same
// shared engine as checkout/preview, no DB write, no new column — and ONLY
// when a real payment hasn't already produced one; once money has actually
// been collected, that payment's tax_breakdown is authoritative (reflects
// wallet/coupon actually applied) and must never be overridden by a fresh
// recompute here.

// Single source of truth for "does this appointment's cached tax_breakdown
// need recomputing" — a payment's snapshot is only trustworthy if nothing has
// been edited since it was taken; once an edit (appointments.updated_at)
// postdates the last payment, that snapshot describes a bill that no longer
// exists. Every caller below MUST use this (not its own "is tax_breakdown
// empty?" shortcut) — a caller that only checks emptiness will short-circuit
// past a stale-but-non-empty snapshot and keep showing pre-edit GST forever.
//
// !Array.isArray, NOT `|| ...length === 0` — the repository's tax_breakdown
// subquery (appointments.repository.ts) only ever returns null when NO
// payment row exists yet (genuinely never computed, backfill is correct).
// A real payment that legitimately charged zero GST (tax module was off, or
// this specific bill had "Include GST" unchecked) stores an actual `[]`,
// which IS an array — that's a frozen, trustworthy zero, not a gap. The
// length===0 version couldn't tell these apart, so re-enabling GST later
// made every old GST-free paid bill recompute with TODAY's tax rates the
// next time it was opened or reprinted.
// appointments.updated_at is TIMESTAMPTZ (comes back with an explicit +00),
// but payments.created_at (last_payment_at, via the repository subquery) is
// TIMESTAMP WITHOUT TIME ZONE — config/database.ts's custom type parser
// deliberately returns it as a raw string with NO offset, and the DB session
// is forced to UTC on every connect, so the value IS UTC, it just isn't
// labelled. `new Date(...)` on a string with no offset falls back to
// interpreting it in the SERVER's LOCAL timezone instead of UTC — so
// comparing it directly against updated_at's +00 string silently compares
// two different clocks. On a server not already running in UTC, that made
// this comparison little better than random: a payment recorded 4 seconds
// before the true edit could easily come out "later" once local-time drift
// was added to only one side. Pin any offset-less string to UTC explicitly
// before comparing, so both sides are on the same clock.
function toUtcMs(value: string | Date): number {
    if (value instanceof Date) return value.getTime();
    // Postgres/pg can render a UTC offset as short as +00 (no minutes, no
    // colon) — the minutes half must be optional or a bare "+00" silently
    // fails to match, falls through to the "no offset" branch below, and
    // gets a literal Z appended after it (e.g. "...+00Z"), which is not a
    // parseable date and produces NaN.
    const hasOffset = /[zZ]|[+-]\d{2}(:?\d{2})?$/.test(value.trim());
    return new Date(hasOffset ? value : `${value.replace(" ", "T")}Z`).getTime();
}

function needsTaxBackfill(appt: Appointment): boolean {
    if (!Array.isArray(appt.tax_breakdown)) return true;
    return !!appt.last_payment_at && toUtcMs(appt.updated_at) > toUtcMs(appt.last_payment_at);
}

function backfillTaxBreakdown(appt: Appointment, activeTaxes: ActiveTaxRow[], roundingUnit: number = 1): Appointment {
    if (!needsTaxBackfill(appt)) return appt;
    const result = computeAppointmentTotals(appt, activeTaxes, roundingUnit);
    // result.grandTotal is the pure revenue figure (tip excluded, matches
    // sales.total_amount) — computed_grand_total is display-only (calendar
    // tooltip/chip, never written back), so tip is added back on for the
    // same reason pricing.service.ts's preview response does.
    return { ...appt, tax_breakdown: result.taxBreakdown, computed_grand_total: result.grandTotal + (Number(appt.tip_amount) || 0) };
}

// Once an appointment has a linked, paid sale, its real per-item GST lives on
// sale_items (see payments.service.ts/pricing.engine.ts's per-row
// allocation) — this attaches each item's own tax_amount back onto the
// matching entry in appt.services/package_items/product_items/
// membership_items, purely for READ-time display (receipt.ts via
// bookingMapper.ts); nothing is written back to the appointment's own JSONB
// columns. An unpaid appointment (no sale_id yet) is left untouched — there's
// nothing real to attach yet, and the frontend falls back to its existing
// blended-rate approximation in that case.
//
// Matching is by (item_type, item_id) first — falling back to (item_type,
// name+quantity+unit_price) for legacy sale_items rows recorded before
// item_id was reliably populated. Matches are consumed one at a time (not
// re-used) so two identical duplicate-service rows on the same appointment
// (see ServiceRow.tsx's duplicate-row support) each get their own sale_items
// row's tax rather than all of them collapsing onto the first match.
function attachItemTax(appt: Appointment, saleItems: SaleItem[]): Appointment {
    const remaining = [...saleItems];
    const takeMatch = (itemType: string, itemId: string | null | undefined, name: string, qty: number, price: number): number | undefined => {
        let idx = itemId ? remaining.findIndex((si) => si.item_type === itemType && si.item_id === itemId) : -1;
        if (idx === -1) {
            idx = remaining.findIndex((si) =>
                si.item_type === itemType &&
                !si.item_id &&
                si.name === name &&
                Number(si.quantity) === qty &&
                Math.abs(Number(si.unit_price) - price) < 0.01
            );
        }
        if (idx === -1) return undefined;
        const [match] = remaining.splice(idx, 1);
        return Number(match.tax_amount) || 0;
    };

    return {
        ...appt,
        services: (appt.services || []).map((s) => {
            const tax = takeMatch("service", s.service_id, s.name, Number(s.quantity) || Number((s as any).qty) || 1, Number(s.price) || 0);
            return tax !== undefined ? { ...s, tax_amount: tax } : s;
        }),
        package_items: (appt.package_items || []).map((p) => {
            const tax = takeMatch("package", p.package_id, p.name, Number(p.quantity) || Number((p as any).qty) || 1, Number(p.price) || 0);
            return tax !== undefined ? { ...p, tax_amount: tax } : p;
        }),
        product_items: (appt.product_items || []).map((pr) => {
            const tax = takeMatch("product", pr.product_id, pr.name, Number(pr.quantity) || Number((pr as any).qty) || 1, Number(pr.price) || 0);
            return tax !== undefined ? { ...pr, tax_amount: tax } : pr;
        }),
        membership_items: (appt.membership_items || []).map((m) => {
            const tax = takeMatch("membership", m.membership_id, m.name, Number(m.quantity) || Number((m as any).qty) || 1, Number(m.price) || 0);
            return tax !== undefined ? { ...m, tax_amount: tax } : m;
        }),
    };
}

async function enrichItemsWithTax(appt: Appointment): Promise<Appointment> {
    if (!appt.sale_id) return appt;
    try {
        const saleItems = await salesRepository.findItemsBySaleId(appt.sale_id);
        return attachItemTax(appt, saleItems);
    } catch (err: any) {
        logger.warn("[appointments] per-item tax enrichment failed:", err?.message ?? err);
        return appt;
    }
}

// Batched form for list() — one query for every linked sale in the whole
// page/day instead of one DB round-trip per appointment (see
// salesRepository.findItemsBySaleIds).
async function enrichManyWithTax(appts: Appointment[]): Promise<Appointment[]> {
    const saleIds = appts.map((a) => a.sale_id).filter((id): id is string => !!id);
    if (saleIds.length === 0) return appts;
    try {
        const bySaleId = await salesRepository.findItemsBySaleIds(saleIds);
        return appts.map((a) => a.sale_id && bySaleId.has(a.sale_id) ? attachItemTax(a, bySaleId.get(a.sale_id)!) : a);
    } catch (err: any) {
        logger.warn("[appointments] batch per-item tax enrichment failed:", err?.message ?? err);
        return appts;
    }
}

// The no-show scheduler (appointments.scheduler.ts) flips a "booked" appointment
// to "no-show" once its end time passes, but it's a setInterval running inside
// one Node process — that never fires at all if the process restarts often or
// the deployment runs multiple/ephemeral instances. Deriving it here too (same
// condition the scheduler's own SQL uses: booked + ends_at < now) means the
// calendar shows the correct status on read regardless of whether that
// background sweep ever actually ran — it doesn't replace the batch flip
// (reports/filters that query status='no-show' directly still need it), it
// just guarantees what's displayed is never stuck showing stale "booked".
function deriveDisplayStatus(appt: Appointment): Appointment {
    if (appt.status !== "booked" || !appt.ends_at) return appt;
    if (new Date(appt.ends_at) >= new Date()) return appt;
    return { ...appt, status: "no-show" };
}

// ── Job card (staff handoff workflow) ─────────────────────────────────────────
// Every staff-performed row of an appointment, in the order the client moves
// through them: services, then packages, then memberships, each in booking order.
type JobCardRow = AppointmentServiceItem & { status?: string };

function jobCardRows(appt: Pick<Appointment, "services" | "package_items" | "membership_items">): JobCardRow[] {
    return [...(appt.services ?? []), ...(appt.package_items ?? []), ...(appt.membership_items ?? [])] as JobCardRow[];
}

// The earliest unfinished row, owned by a different staff member, that comes
// before rows[index] — or null when rows[index] is ready to start. Unassigned
// rows never block, since nobody could finish them.
function waitingOn(rows: JobCardRow[], index: number): JobCardRow | null {
    const row = rows[index];
    if (!row) return null;
    return rows.slice(0, index).find((earlier) =>
        earlier.staff_id && earlier.staff_id !== row.staff_id && earlier.status !== "completed") ?? null;
}

// After a row is completed, tell each staff member whose pending service has
// just become ready that it's their turn — once per staff member.
async function notifyNewlyReadyStaff(before: Appointment, after: Appointment, salonId: string): Promise<void> {
    const beforeRows = jobCardRows(before);
    const afterRows = jobCardRows(after);
    const readyByStaff = new Map<string, string[]>();

    afterRows.forEach((row, index) => {
        if (!row.staff_id || (row.status ?? "pending") !== "pending") return;
        if (waitingOn(afterRows, index) || !waitingOn(beforeRows, index)) return;
        readyByStaff.set(row.staff_id, [...(readyByStaff.get(row.staff_id) ?? []), row.name]);
    });

    const nt = await salonTranslator(salonId);
    for (const [staffId, serviceNames] of readyByStaff) {
        const staff = await staffService.getById(staffId, salonId).catch(() => null);
        if (!staff?.is_active || !staff.user_id) continue;
        await notificationsService.create({
            salon_id: salonId,
            type: "appointment",
            reference_id: after.id,
            target_staff_user_id: staff.user_id,
            title: nt("notify.yourTurn.title"),
            body: nt("notify.yourTurn.body", { client: after.client_name ?? nt("notify.walkIn"), services: serviceNames.join(", ") }),
        });
    }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

// DD-MM-YYYY — matches the frontend's app-wide standard date format (see
// src/utils/dateFormat.ts's formatDateDDMMYYYY on the frontend), used here so
// notification text (e.g. "New Appointment Booked") reads the same way.
function formatDate(dateStr: string, timeZone: string): string {
    const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone,
        day: "2-digit", month: "2-digit", year: "numeric",
    }).formatToParts(new Date(dateStr));
    const day = parts.find(p => p.type === "day")?.value ?? "";
    const month = parts.find(p => p.type === "month")?.value ?? "";
    const year = parts.find(p => p.type === "year")?.value ?? "";
    return `${day}-${month}-${year}`;
}

async function formatTime(dateStr: string, salonId: string): Promise<string> {
    return new Date(dateStr).toLocaleTimeString(await getSalonDateLocale(salonId), {
        timeZone: await getSalonTimezone(salonId),
        hour: "2-digit", minute: "2-digit", hour12: true,
    });
}

// ── Consumables helpers ──────────────────────────────────────────────────────
// A new appointment/edit request carries consumables nested under each
// service row (services[].consumables[]) — see IncomingAppointmentServiceItem.
// That data is peeled off here and persisted separately into
// appointment_service_consumables (relational, not JSON — see that table's
// migration for why), so the `services` JSONB column never carries it.

// Stamps a stable id onto any service row that doesn't already have one —
// closes the gap where a row's id used to be a purely frontend convention
// the backend never generated or relied on. Mutates in place; rows that
// already have an id (round-tripped from a prior save) are left untouched.
function assignServiceRowIds(services?: IncomingAppointmentServiceItem[]): void {
    if (!services) return;
    for (const s of services) {
        if (!s.id) s.id = randomUUID();
    }
}

// Same stable-id stamping as assignServiceRowIds, for package_items/
// membership_items — needed so the staff handoff feature's
// PATCH/POST .../items/:itemId/* endpoints have a join key for these rows
// too (they previously had none; package_items was only ever diffed by
// name). Mutates in place; rows round-tripped from a prior save keep theirs.
function assignItemRowIds(items?: { id?: string }[]): void {
    if (!items) return;
    for (const item of items) {
        if (!item.id) item.id = randomUUID();
    }
}

// Salon Customization: a salon with Packages/Memberships locked can't add NEW
// package/membership rows to a bill. Rows already on the appointment are left
// alone so editing or paying an existing bill keeps working.
async function assertNoNewLockedItems(
    salonId: string | null | undefined,
    incoming: { id?: string }[] | null | undefined,
    existing: { id?: string }[] | null | undefined,
    key: "packages" | "memberships"
): Promise<void> {
    if (!incoming || incoming.length === 0) return;
    const known = new Set((existing ?? []).map((i) => i.id).filter(Boolean));
    if (incoming.some((i) => !i.id || !known.has(i.id))) await assertModuleUnlocked(salonId, key);
}

// Looks up, once per flattenServiceConsumables() call, every distinct
// product referenced by services[].consumables[]: its base unit
// (products.measure_unit) and its configured packaging conversions
// (product_unit_conversions) — the two things resolveConversionRatio needs
// to turn "1 Bottle" into a base-unit amount. One query pair per distinct
// product (typically 1-5 per appointment), not per consumable row.
async function buildUnitConversionContext(
    services: IncomingAppointmentServiceItem[] | undefined,
    salonId: string
): Promise<Map<string, { baseUnit: string; conversions: UnitConversion[] }>> {
    const productIds = new Set<string>();
    for (const s of services ?? []) {
        for (const c of s.consumables ?? []) {
            if (c.product_id) productIds.add(c.product_id);
        }
    }
    const context = new Map<string, { baseUnit: string; conversions: UnitConversion[] }>();
    await Promise.all(
        Array.from(productIds).map(async (id) => {
            const [product, conversions] = await Promise.all([
                productsRepository.findById(id, salonId),
                consumableInventoryRepository.getUnitConversions(id),
            ]);
            if (product) context.set(id, { baseUnit: product.measure_unit ?? "", conversions });
        })
    );
    return context;
}

// Flattens services[].consumables[] into one row per (service_row_id,
// product_id), ready for appointment_service_consumables. Must run AFTER
// assignServiceRowIds so every row has a stable id to key off. actual_qty
// defaults to the configured qty when the caller hasn't touched it yet.
//
// Unit Conversion: standard_qty/actual_qty stored here are ALWAYS base-unit
// amounts — inventory is deducted in the base unit only (see
// appointmentConsumablesService.collectServiceRowItems, which trusts
// actual_qty as-is with no conversion of its own). When a consumable was
// logged in a display unit other than the product's base unit (e.g. "1
// Bottle" on an ml-based product), what the caller sent is converted here,
// once, at ingestion — the raw entered amount is preserved separately as
// entered_qty for audit/history display. A unit that can't be resolved for
// this specific product (wrong measurement family, or a packaging unit this
// product has never had configured) is rejected outright: this can only be
// reached by bypassing the picker UI (which only ever offers resolvable
// units), so failing the whole request here — before anything is written —
// is correct, not overly strict; silently falling back to a 1:1 ratio is
// exactly the bug this replaces (a "1 L" entry deducted as if it were "1 ml").
function flattenServiceConsumables(
    services: IncomingAppointmentServiceItem[] | undefined,
    branchId: string | null,
    unitContext: Map<string, { baseUnit: string; conversions: UnitConversion[] }>
): AppointmentServiceConsumableRecord[] {
    if (!services) return [];
    const rows: AppointmentServiceConsumableRecord[] = [];
    for (const s of services) {
        if (!s.id || !s.consumables?.length) continue;
        for (const c of s.consumables) {
            if (!c.product_id) continue;
            const enteredStandardQty = Number(c.qty) || 0;
            const enteredActualQty = c.actual_qty !== undefined && c.actual_qty !== null ? Number(c.actual_qty) : enteredStandardQty;

            let ratio = 1;
            const productCtx = unitContext.get(c.product_id);
            if (productCtx && c.unit) {
                const resolved = resolveConversionRatio(productCtx.baseUnit, c.unit, productCtx.conversions);
                if (resolved === null) {
                    throw new AppError(
                        400,
                        `${FAMILY_MESSAGE} ("${c.unit}" is not a configured unit for this product.)`,
                        "INVALID_UNIT_CONVERSION",
                        { unit_name: c.unit, product_id: c.product_id }
                    );
                }
                ratio = resolved;
            }

            rows.push({
                service_row_id: s.id,
                service_id: s.service_id ?? null,
                product_id: c.product_id,
                standard_qty: enteredStandardQty * ratio,
                actual_qty: enteredActualQty * ratio,
                entered_qty: enteredActualQty,
                unit: c.unit ?? null,
                branch_id: branchId,
                staff_id: s.staff_id ?? null,
            });
        }
    }
    return rows;
}

// Strips the transient `consumables` field back off before the services
// array is written to the `services` JSONB column.
function stripConsumables(services: IncomingAppointmentServiceItem[] | undefined) {
    if (!services) return services;
    return services.map(({ consumables, ...rest }) => rest);
}

// Read-side counterpart to assignServiceRowIds/flattenServiceConsumables —
// joins appointment_service_consumables back onto each services[] item
// (matched by service_row_id === s.id) so a single GET still returns
// consumables in the same services[].consumables[] shape the frontend
// already sends, even though it's no longer stored inside that JSONB
// column. Only used by getById() (the edit-modal fetch) — the calendar's
// list/chip views don't display consumables, so skipping this there avoids
// an N+1 query per appointment on every calendar load.
async function attachConsumables(appt: Appointment): Promise<Appointment> {
    if (!appt.services?.length) return appt;
    const rows = await appointmentsRepository.getServiceConsumables(appt.id);
    if (!rows.length) return appt;
    const byRow = new Map<string, typeof rows>();
    for (const r of rows) {
        const list = byRow.get(r.service_row_id) ?? [];
        list.push(r);
        byRow.set(r.service_row_id, list);
    }
    return {
        ...appt,
        services: appt.services.map((s: any) => {
            const consumableRows = s.id ? byRow.get(s.id) : undefined;
            if (!consumableRows?.length) return s;
            return {
                ...s,
                consumables: consumableRows.map((r) => ({
                    product_id: r.product_id,
                    product_name: r.product_name ?? undefined,
                    qty: Number(r.standard_qty),
                    unit: r.unit ?? undefined,
                    actual_qty: Number(r.actual_qty),
                })),
            };
        }),
    };
}

// Shared by sendReceiptWhatsApp/getReceiptLink below — validates the
// appointment can have a receipt sent/shared, resolves its linked sale +
// items, and builds the params both receipt-send.helper.ts functions expect.
async function resolveReceiptContext(appointmentId: string, salonId: string) {
    const existing = await appointmentsRepository.findById(appointmentId);
    if (!existing || existing.salon_id !== salonId) throw new AppError(404, "Appointment not found", "NOT_FOUND");
    if (!["paid", "partial"].includes(existing.status))
        throw new AppError(400, "No receipt to send for this appointment yet", "BAD_REQUEST");
    if (!existing.client_id || !(existing as any).client_phone)
        throw new AppError(400, "This client has no phone number on file", "BAD_REQUEST");

    const sale = existing.sale_id
        ? await salesRepository.findById(existing.sale_id)
        : await salesRepository.findByAppointmentId(appointmentId);
    if (!sale) throw new AppError(400, "No invoice found for this appointment yet", "BAD_REQUEST");
    const items = await salesRepository.findItemsBySaleId(sale.id);

    // Redemption/tax figures live on the PAYMENT row, not the sale — same
    // fields payments.service.ts's own call site reads straight off the
    // payment it just created; this fetches the latest one for this
    // appointment instead, since this resolver runs after the fact (on-demand
    // "Send to WhatsApp" / re-download).
    const payment = await paymentsRepository.findByAppointmentId(appointmentId);

    const totalAmount = Number(sale.total_amount) || 0;
    const paidAmount = Number((existing as any).paid_amount) || 0;
    const dueAmount = Math.max(0, totalAmount - paidAmount);

    return {
        salonId,
        phone: (existing as any).client_phone as string,
        countryCode: (existing as any).client_phone_code ?? null,
        clientId: existing.client_id,
        clientName: existing.client_name ?? "Valued Customer",
        sale,
        items,
        appointment: {
            id: existing.id,
            scheduledAt: existing.scheduled_at,
            durationMinutes: existing.duration_minutes,
            status: existing.status,
            notes: existing.notes,
        },
        paidAmount,
        dueAmount,
        couponCode: sale.coupon_code ?? null,
        taxBreakdown: (payment as any)?.tax_breakdown ?? null,
        membershipWalletUsed: Number((payment as any)?.membership_wallet_used) || 0,
        membershipDiscountUsed: Number((payment as any)?.membership_discount_used) || 0,
        ewalletUsed: Number((payment as any)?.ewallet_used) || 0,
        rewardPointsValue: Number((payment as any)?.reward_points_value) || 0,
        referralCreditUsed: Number((payment as any)?.referral_credit_used) || 0,
        packageCoveredAmount: Number((payment as any)?.package_used) || 0,
    };
}

// The time as written in the client's confirmation and reschedule messages. A Home
// Service adds the departure time inside the same value: the Meta-approved templates
// have fixed slots, and a slot can't contain a line break.
async function clientTimeText(appointment: Appointment): Promise<string> {
    const time = await formatTime(appointment.scheduled_at, appointment.salon_id);
    if (!appointment.is_home_service || !appointment.home_service_travel_minutes) return time;
    const leave = new Date(new Date(appointment.scheduled_at).getTime() - appointment.home_service_travel_minutes * 60000);
    const nt = await salonTranslator(appointment.salon_id);
    return nt("notify.homeServiceClientTime", { time, leaveBy: await formatTime(leave.toISOString(), appointment.salon_id) });
}

// A failure here must never fail the booking itself.
async function saveHomeServiceAddress(clientId?: string | null, address?: string | null): Promise<void> {
    if (!clientId || !address?.trim()) return;
    try {
        await clientsRepository.addHomeAddressIfNew(clientId, address.trim());
    } catch (err: any) {
        logger.warn("Saving home service address to the client profile failed", { clientId, message: err?.message });
    }
}

// Tells each person taken off a Home Service, with the visit as they knew it.
// Its own type: the staff app rebuilds "appointment" alerts from who is assigned
// now, which would drop this one from the removed person's list.
async function notifyRemovedFromHomeService(before: Appointment, staffIds: string[]) {
    const nt = await salonTranslator(before.salon_id);
    const date = formatDate(before.scheduled_at, await getSalonTimezone(before.salon_id));
    const time = await formatTime(before.scheduled_at, before.salon_id);
    for (const staffId of staffIds) {
        const staff = await staffService.getById(staffId, before.salon_id).catch(() => null);
        if (!staff?.is_active || !staff.user_id) continue;
        await notificationsService.create({
            salon_id: before.salon_id,
            type: "appointment_removed",
            reference_id: before.id,
            target_staff_user_id: staff.user_id,
            event_key: "newAppointment",
            // Owners see this too, so it names the person instead of saying "you".
            title: nt("notify.homeServiceRemovedTitle"),
            body: nt("notify.homeServiceRemovedBody", {
                staff: [staff.first_name, staff.last_name].filter(Boolean).join(" "),
                client: maskClientName(before.client_name ?? nt("notify.walkIn")),
                date, time,
            }),
        });
    }
}

// ── Service ───────────────────────────────────────────────────────────────────

export const appointmentsService = {

    async create(params: {
        requesterUserId: string;
        requesterRole?: string;
        body: CreateAppointmentBody;
    }): Promise<Appointment> {
        const { requesterUserId, body } = params;

        if (body.staff_id && body.staff_id.trim().length > 0) {
            // Overlapping appointments for the same staff are allowed (e.g. hair color
            // processing time) — the receptionist books intentionally, not by mistake.
            const apptDate = new Date(body.scheduled_at);
            const dateStr  = apptDate.toISOString().slice(0, 10);
            const pad = (n: number) => String(n).padStart(2, "0");
            const startStr = `${pad(apptDate.getUTCHours())}:${pad(apptDate.getUTCMinutes())}`;
            const endMs    = apptDate.getTime() + body.duration_minutes * 60_000;
            const endDate  = new Date(endMs);
            const endStr   = `${pad(endDate.getUTCHours())}:${pad(endDate.getUTCMinutes())}`;

            const blocked = await blockedTimesRepository.hasOverlap({
                staffId: body.staff_id,
                date: dateStr,
                startTime: startStr,
                endTime: endStr,
            });
            if (blocked) {
                throw new AppError(409, "This time slot is blocked for the selected staff.", "BLOCKED_TIME");
            }
        }

        if (!body.service_id && body.services && body.services.length > 0) {
            body.service_id = body.services[0].service_id;
        }

        if (!body.staff_id && body.services && body.services.length > 0 && body.services[0].staff_id) {
            body.staff_id = body.services[0].staff_id ?? undefined;
        }

        // Approved full-day leave: the staff member cannot be booked that day (QA P2-06).
        await assertNotOnLeave(body.salon_id, [body.staff_id, ...(body.services ?? []).map((s: any) => s.staff_id)], body.scheduled_at);

        // Consumables never affect billing and are never deducted at booking
        // time (see appointment-consumables sequence in the feature docs) —
        // this just peels the declared recipe/actual-qty data off the JSONB
        // services array and stages it for a relational write once the
        // appointment row (and therefore its id) exists.
        await assertNoNewLockedItems(body.salon_id, body.package_items, null, "packages");
        await assertNoNewLockedItems(body.salon_id, body.membership_items, null, "memberships");
        assignServiceRowIds(body.services);
        assignItemRowIds(body.package_items);
        assignItemRowIds(body.membership_items);
        let consumableRows: AppointmentServiceConsumableRecord[] = [];
        if (body.services?.some((s) => s.consumables?.length)) {
            const branchId = await appointmentConsumablesService.resolveBranchId(body.salon_id, body.branch_id ?? null);
            const unitContext = await buildUnitConversionContext(body.services, body.salon_id);
            consumableRows = flattenServiceConsumables(body.services, branchId, unitContext);
        }
        body.services = stripConsumables(body.services) as typeof body.services;

        // Beds: hard-block a double-booked / inactive / under-maintenance bed before writing.
        await bedsAppointments.validate(body.salon_id, body.services, body.scheduled_at, body.duration_minutes);
        const appointment = await appointmentsRepository.create(body, requesterUserId);
        if (body.services?.some((s: any) => s.bed_id)) {
            try { await bedsAppointments.sync(body.salon_id, appointment); }
            catch (e) { await appointmentsRepository.update(appointment.id, { status: "deleted" } as any).catch(() => {}); throw e; }
        }
        logger.info("appointmentsService.create success", { appointmentId: appointment.id });
        if (body.is_home_service) await saveHomeServiceAddress(body.client_id, body.home_service_address);

        if (consumableRows.length) {
            await appointmentsRepository.replaceServiceConsumables(appointment.id, consumableRows);
        }

        // Stock for products attached at booking time is intentionally NOT
        // deducted here — it used to be (productsRepository.deductStock),
        // but that ran again at checkout via stockLedgerService.deductForSale
        // (bottle_size-aware, ledger-audited, idempotent per sale), so a
        // product sold via an appointment was silently double-deducted.
        // Checkout is the single source of truth for retail stock now; see
        // the matching removal of the cancel()/delete() restore calls below,
        // which only existed to undo this same premature deduction.

        // `appointment` here is the raw `INSERT ... RETURNING *` row
        // (appointments.repository.ts::create()), which has client_id but NOT
        // client_name (that's only ever populated by a JOIN to clients — see
        // findById() — appointments.types.ts marks it explicitly as a "joined
        // field, not a stored column"). Using `appointment.client_name`
        // directly always evaluated to undefined, so every "New Appointment
        // Booked" notification showed "Walk-in" regardless of which client
        // was actually picked. Re-fetched (with the join) once here and
        // reused below for WhatsApp automation, rather than querying twice.
        const full = appointment.client_id ? await appointmentsRepository.findById(appointment.id) : null;

        // Fire notification (fire-and-forget). Skipped for Quick Sale: it books
        // and checks out in one step, so nothing was "booked" for later and the
        // checkout's "Payment Complete" notification is the only one wanted.
        // The exception is a Quick Sale for a Home Service still to be visited: its
        // staff need telling when to leave. The client only sends travel minutes then.
        const upcomingHomeVisit = !!body.is_home_service && !!body.home_service_travel_minutes;
        if (body.source !== "quick_sale" || upcomingHomeVisit) {
            const nt = await salonTranslator(appointment.salon_id);
            notificationsService.create({
                salon_id: appointment.salon_id,
                type:     "appointment",
                reference_id: appointment.id,
                title:    nt("notify.newAppointment.title"),
                body:     nt("notify.appointmentLine", { client: full?.client_name ?? nt("notify.walkIn"), date: formatDate(appointment.scheduled_at, await getSalonTimezone(appointment.salon_id)), time: await formatTime(appointment.scheduled_at, appointment.salon_id) }),
                event_key: "newAppointment",
                scheduled_at: appointment.scheduled_at,
            }).catch((err: any) => {
                logger.error("New appointment notification failed", {
                    appointmentId: appointment.id,
                    salonId: appointment.salon_id,
                    message: err?.message,
                    stack: err?.stack,
                    error: err,
                });
            });
        }

        // ── WhatsApp Automation: Appointment Confirmation ─────────────────────
        // Calendar only — a Quick Sale appointment is booked and paid in the
        // same transaction, so there's no future visit to "confirm"; it gets
        // bill_receipt from checkout() instead. Dedup check — NEVER send
        // confirmation twice for the same appointment.
        if (appointment.client_id && body.source !== "quick_sale") {
            try {
                if (full && (full as any).client_phone) {
                    const alreadySent = await whatsappAutomationRepository.logExistsForReference(
                        full.id,
                        "appointment_confirmation"
                    );
                    if (!alreadySent) {
                        whatsappAutomationService.trigger({
                            salonId:       full.salon_id,
                            eventType:     "appointment_confirmation",
                            clientId:      full.client_id,
                            phone:         (full as any).client_phone,
                            countryCode:   (full as any).client_phone_code ?? null,
                            variables: {
                                "1": full.client_name                      ?? "Valued Customer",
                                "2": (full as any).salon_name              ?? "our salon",
                                "3": formatDate(full.scheduled_at, await getSalonTimezone(full.salon_id)),
                                "4": await clientTimeText(full),
                                "5": full.services?.[0]?.name ?? full.title ?? "your service",
                                "6": full.staff_name ?? "our team",
                            },
                            referenceId:   full.id,
                            referenceType: "appointment",
                            dedupeByReference: true,
                        }).catch(() => {});
                    }
                }
            } catch (err: any) {
                // Never block core flow — but log so a real bug here isn't invisible.
                logger.error("[WA-AUTO] appointment_confirmation trigger failed:", err?.message ?? err);
            }
        }

        // ── Scheduled Templates: service_reminder_24h ─────────────────────────
        // Package-linked appointments (booked via scheduleServicesForPackage in
        // client-packages.service.ts) get package_appointment_reminder_24h
        // instead, scheduled separately at that call site — skip here so the
        // client isn't scheduled two reminders for the same visit, mirroring
        // getAppointmentsForReminder24h()'s own exclusion of package-linked rows.
        if (full && (full as any).client_phone) {
            const isPackageLinked = (full.services ?? []).some((s: any) => s.is_package_service);
            if (!isPackageLinked) {
                waScheduledMessagesService.scheduleAppointmentReminder({
                    salonId: full.salon_id, clientId: full.client_id,
                    phone: (full as any).client_phone, countryCode: (full as any).client_phone_code ?? null,
                    appointmentId: full.id, scheduledAt: full.scheduled_at,
                    clientName: full.client_name ?? "Valued Customer",
                    salonName: (full as any).salon_name ?? "our salon",
                    serviceName: full.services?.[0]?.name ?? full.title ?? "your service",
                    staffName: full.staff_name ?? "our team",
                }).catch((err: any) => logger.error("[wa-scheduled] service_reminder_24h schedule failed:", err?.message ?? err));
            }
        }

        // ── Email: New Appointment (to salon owner) ───────────────────────────
        ;(async () => {
            try {
                // Calendar bookings only. A Quick Sale books and pays in one step, so nothing was booked for later: its owner email is
                // "Payment Received" (sent from checkout). Every other booking notification above is skipped for Quick Sale the same way.
                if (body.source === "quick_sale") return;
                const full = await appointmentsRepository.findById(appointment.id);
                if (!full) return;
                const ownerEmail = await salonsRepository.findOwnerEmailById(full.salon_id);
                if (!ownerEmail) return;
                const allowed = await canSendEmail(full.salon_id, "newAppointment");
                if (!allowed) return;
                await emailService.sendNewAppointmentEmail({
                    to:            ownerEmail,
                    salonId:       full.salon_id,
                    salonName:     (full as any).salon_name  ?? "your salon",
                    clientName:    full.client_name          ?? "Walk-in",
                    services:      full.services?.map((s: any) => s.name).join(", ") ?? "Service",
                    date:          formatDate(full.scheduled_at, await getSalonTimezone(full.salon_id)),
                    time:          await formatTime(full.scheduled_at, full.salon_id),
                    appointmentId: full.id,
                });
            } catch (err: any) { logger.error("[email] newAppointment failed:", err?.message ?? err); }
        })();

        return appointment;
    },

    async getById(id: string): Promise<Appointment> {
        const found = await appointmentsRepository.findById(id);
        if (!found) throw new AppError(404, "Appointment not found", "NOT_FOUND");
        const [withRefunds] = await withRefundedAmounts([found]);
        let appointment = await enrichItemsWithTax(deriveDisplayStatus(withRefunds));
        appointment = await attachConsumables(appointment);
        if (!needsTaxBackfill(appointment)) return appointment;
        const activeTaxes = await getActiveTaxes(appointment.salon_id).catch(() => []);
        return backfillTaxBreakdown(appointment, activeTaxes, await getBillRoundingUnit(appointment.salon_id));
    },

    // ── Staff handoff workflow ──────────────────────────────────────────────
    // A per-row (service/package/membership) progress tracker, deliberately
    // separate from the appointment's own payment `status` column — see
    // appointments.guards.ts's doc comments for why. Both methods below
    // write only the one JSONB array the target row lives in, via the
    // repository's generic update() (never routed through update()'s own
    // pricing/consumables/notification logic above, which doesn't apply
    // here), then re-read through getById() so the response is enriched the
    // same way every other appointment read is.

    async updateItemStatus(params: {
        appointmentId: string;
        itemId: string;
        salonId: string;
        status: "in_progress" | "completed";
        requesterRole?: string;
    }): Promise<Appointment> {
        const { appointmentId, itemId, salonId, status } = params;
        const existing = await appointmentsRepository.findById(appointmentId);
        if (!existing || existing.salon_id !== salonId) {
            throw new AppError(404, "Appointment not found", "NOT_FOUND");
        }

        const RANK: Record<string, number> = { pending: 0, in_progress: 1, completed: 2 };
        const arrayKey = (["services", "package_items", "membership_items"] as const)
            .find((key) => (existing[key] as { id?: string }[] | undefined)?.some((row) => row.id === itemId));
        if (!arrayKey) throw new AppError(404, "Service/package/membership row not found", "NOT_FOUND");

        // Job card runs in parallel: any staff member may start their own row
        // at any time, regardless of earlier rows owned by someone else.

        const now = new Date().toISOString();
        const items = (existing[arrayKey] as (AppointmentServiceItem & { status?: string })[]).map((row) => {
            if (row.id !== itemId) return row;
            const currentRank = RANK[row.status ?? "pending"] ?? 0;
            if (RANK[status] <= currentRank) {
                throw new AppError(
                    400,
                    `Cannot move this ${arrayKey === "services" ? "service" : arrayKey === "package_items" ? "package" : "membership"} row from "${row.status ?? "pending"}" to "${status}".`,
                    "VALIDATION_ERROR"
                );
            }
            return {
                ...row,
                status,
                started_at: status === "in_progress" ? now : row.started_at,
                completed_at: status === "completed" ? now : row.completed_at,
            };
        });

        await appointmentsRepository.update(appointmentId, { [arrayKey]: items } as UpdateAppointmentBody);
        if (arrayKey === "services") await bedsAppointments.setProgress(appointmentId, itemId, status).catch((e: any) => logger.error("bed progress sync failed", { appointmentId, itemId, message: e?.message }));

        if (status === "completed") {
            notifyNewlyReadyStaff(existing, { ...existing, [arrayKey]: items }, salonId).catch((err: any) => {
                logger.error("Job card next-staff notification failed", {
                    appointmentId, itemId, message: err?.message, stack: err?.stack, error: err,
                });
            });
        }

        return appointmentsService.getById(appointmentId);
    },

    async handoffItem(params: {
        appointmentId: string;
        itemId: string;
        salonId: string;
        toStaffId: string;
        requesterUserId: string;
        requesterRole?: string;
    }): Promise<Appointment> {
        const { appointmentId, itemId, salonId, toStaffId, requesterUserId, requesterRole } = params;
        const existing = await appointmentsRepository.findById(appointmentId);
        if (!existing || existing.salon_id !== salonId) {
            throw new AppError(404, "Appointment not found", "NOT_FOUND");
        }

        const arrayKey = (["services", "package_items", "membership_items"] as const)
            .find((key) => (existing[key] as { id?: string }[] | undefined)?.some((row) => row.id === itemId));
        if (!arrayKey) throw new AppError(404, "Service/package/membership row not found", "NOT_FOUND");

        // Any participating staff can assign a pending row to themselves or
        // another staff at any time (route-level requireParticipatingStaff
        // already confirmed they own SOME row in this appointment).
        void requesterUserId; void requesterRole;

        const toStaff = await staffService.getById(toStaffId, salonId);
        if (!toStaff.is_active) throw new AppError(400, "That staff member is inactive.", "VALIDATION_ERROR");
        if (!toStaff.user_id) {
            throw new AppError(400, "That staff member has no linked login — they can't receive the handoff notification.", "VALIDATION_ERROR");
        }
        const toStaffName = [toStaff.first_name, toStaff.last_name].filter(Boolean).join(" ").trim() || "Staff";

        const now = new Date().toISOString();
        const items = (existing[arrayKey] as (AppointmentServiceItem & { status?: string })[]).map((row) =>
            row.id !== itemId ? row : {
                ...row,
                staff_id: toStaffId,
                staff_name: toStaffName,
                status: "in_progress" as const,
                started_at: now,
                completed_at: null,
            });
        const handedOffItem = items.find((row) => row.id === itemId)!;

        await appointmentsRepository.update(appointmentId, { [arrayKey]: items } as UpdateAppointmentBody);

        const nt = await salonTranslator(salonId);
        notificationsService.create({
            salon_id: salonId,
            type: "appointment",
            reference_id: appointmentId,
            target_staff_user_id: toStaff.user_id,
            title: nt("notify.yourTurn.title"),
            body: nt("notify.yourTurn.body", { client: existing.client_name ?? nt("notify.walkIn"), services: handedOffItem.name }),
        }).catch((err: any) => {
            logger.error("Handoff notification failed", {
                appointmentId, itemId, toStaffId, message: err?.message, stack: err?.stack, error: err,
            });
        });

        return appointmentsService.getById(appointmentId);
    },

    async list(params: {
        salonId?: string;
        clientId?: string;
        date?: string;
        staffId?: string;
        assignedStaffId?: string;
        status?: string;
        startDate?: string;
        endDate?: string;
        page?: number;
        limit?: number;
    }): Promise<{ data: Appointment[]; totalRecords: number; totalPages: number; currentPage: number } | Appointment[]> {
        const { salonId, clientId, date, staffId, assignedStaffId, status, startDate, endDate, page, limit } = params;
        if (clientId) {
            let appts = (await appointmentsRepository.listByClientId(clientId)).map(deriveDisplayStatus);
            appts = await enrichManyWithTax(appts);
            const needsBackfill = appts.some(needsTaxBackfill);
            if (!needsBackfill || appts.length === 0) return appts;
            const activeTaxes = await getActiveTaxes(appts[0].salon_id).catch(() => []);
            const roundingUnit = await getBillRoundingUnit(appts[0].salon_id);
            return appts.map((a) => backfillTaxBreakdown(a, activeTaxes, roundingUnit));
        }
        if (!salonId) throw new AppError(400, "salon_id or client_id is required", "VALIDATION_ERROR");
        const rawResult = await appointmentsRepository.listBySalonId(salonId, {
            date, staff_id: staffId, assigned_staff_id: assignedStaffId, status,
            start_date: startDate, end_date: endDate,
            page, limit,
        });
        const enrichedData = await enrichManyWithTax(rawResult.data.map(deriveDisplayStatus));
        const result = { ...rawResult, data: enrichedData };
        const needsBackfill = result.data.some(needsTaxBackfill);
        if (!needsBackfill) return result;
        const activeTaxes = await getActiveTaxes(salonId).catch(() => []);
        const roundingUnit = await getBillRoundingUnit(salonId);
        return { ...result, data: result.data.map((a) => backfillTaxBreakdown(a, activeTaxes, roundingUnit)) };
    },

    async update(params: {
        appointmentId: string;
        requesterUserId: string;
        requesterRole?: string;
        patch: UpdateAppointmentBody;
    }): Promise<Appointment> {
        const { appointmentId } = params;
        let patch = params.patch;
        const existing = await appointmentsRepository.findById(appointmentId);
        if (!existing) throw new AppError(404, "Appointment not found", "NOT_FOUND");
        if (changesBill(existing, patch)) await assertBillNotRefunded(appointmentId, "edited");
        await assertNoNewLockedItems(existing.salon_id, patch.package_items, existing.package_items, "packages");
        await assertNoNewLockedItems(existing.salon_id, patch.membership_items, existing.membership_items, "memberships");

        // Changing the client takes the bill with it. Done before anything below
        // reads existing.client_id, so a reprice in this same save can't write the old one back.
        if (patch.client_id !== undefined && String(patch.client_id ?? "") !== String(existing.client_id ?? "")
            && !["cancelled", "deleted"].includes(existing.status)) {
            const moved = await transferBillToClient({ appointmentId, salonId: existing.salon_id, toClientId: patch.client_id ?? null });
            if (moved) existing.client_id = patch.client_id!;
        }

        // "no-show" is the one non-terminal terminal state: a reschedule (time,
        // staff, or duration change) brings it back to "booked" instead of being
        // blocked outright, since the whole point of dragging/editing it is to
        // give the client a new slot.
        const isReschedule = "scheduled_at" in patch || "staff_id" in patch || "duration_minutes" in patch;
        // Whether this patch actually changes what's owed — distinct from a
        // pure reschedule/staff-reassignment/note edit, which never needs to
        // touch payment status. Field list mirrors computeAppointmentTotals's
        // inputs exactly so this decision and the recompute below can never
        // disagree about what "changed the bill" means.
        // Only a Home Service carries a travel charge.
        if ("travel_charge" in patch && !existing.is_home_service) {
            const { travel_charge: _ignored, ...rest } = patch;
            patch = rest;
        }
        const isContentEdit = ["services", "package_items", "product_items", "membership_items",
                                "discount_value", "discount_type", "discount_applies_to",
                                "ex_charges", "travel_charge", "tip_amount", "tip_added_to_salon", "include_gst"]
                                .some((k) => k in patch);

        // Set once this edit has rewritten the bill's lines with each line's own staff.
        let saleLinesRefreshed = false;

        if (existing.status === "no-show" && isReschedule) {
            patch = { ...patch, status: "booked" };
        } else if (existing.status === "cancelled" || existing.status === "deleted") {
            throw new AppError(400, `Cannot update an appointment with status '${existing.status}'`, "BAD_REQUEST");
        } else if ((existing.status === "paid" || existing.status === "partial") && isContentEdit) {
            // Editing a paid or partially-paid appointment's actual items:
            // recompute the true bill from the merged (existing + patch)
            // inputs, using the same shared engine every other charge/preview
            // call site uses, then compare against what's already been
            // collected — never trust the frontend's own guess of the total.
            const merged = {
                services:         patch.services         ?? existing.services,
                package_items:    patch.package_items    ?? existing.package_items,
                product_items:    patch.product_items    ?? existing.product_items,
                membership_items: patch.membership_items ?? existing.membership_items,
                discount_type:    patch.discount_type     ?? existing.discount_type,
                discount_value:   patch.discount_value    ?? existing.discount_value,
                discount_applies_to: patch.discount_applies_to ?? existing.discount_applies_to,
                ex_charges:       patch.ex_charges        ?? existing.ex_charges,
                travel_charge:    patch.travel_charge     ?? existing.travel_charge,
                tip_amount:       patch.tip_amount         ?? existing.tip_amount,
                tip_added_to_salon: patch.tip_added_to_salon ?? (existing as any).tip_added_to_salon,
                include_gst:      patch.include_gst        ?? existing.include_gst,
            };
            // Products this edit adds must be in stock, or nothing about the bill or its payment changes.
            await assertStockForBill(pool, existing.salon_id, appointmentId, merged.product_items ?? [], existing.product_items ?? []);

            const activeTaxes = await getActiveTaxes(existing.salon_id).catch(() => []);
            const totals = computeAppointmentTotals(merged, activeTaxes, await getBillRoundingUnit(existing.salon_id));
            const newGrandTotal = totals.grandTotal;
            const existingPaid = await paymentsRepository.getTotalPaidForAppointment(appointmentId);
            logger.debug("[update() reprice]", {
                appointmentId, existingStatus: existing.status, isContentEdit,
                newGrandTotal, existingPaid, activeTaxesCount: activeTaxes.length,
                patchKeys: Object.keys(patch),
            });

            // Keep the linked sales row (revenue/Sales Summary reports read
            // sale_items, not the appointment's own JSONB) in step with
            // whatever was actually edited — every content edit to a
            // paid/partial appointment needs this, not just the ones that
            // move the grand total: converting a service to a package (or
            // adding one) can land within the ±0.5 "roughly equal" case
            // below and still change item_type from "service" to "package",
            // which only a sale_items rewrite (via recordTransaction) can
            // reflect. recordTransaction() is idempotent per appointment_id
            // (finds the sale this appointment's original payment already
            // created and updates it in place) — never creates a second sale
            // row. Logged, not re-thrown: a failure here must not resurrect
            // the exact "save blocked" bug this replaces.
            const refreshLinkedSale = async (logTag: string) => {
                try {
                    const existingPayment = await paymentsRepository.findByAppointmentId(appointmentId);
                    const buildItems = (): import("../transactions/transaction.types").TransactionItemInput[] => [
                        ...(merged.services ?? []).filter((s: any) => !s.is_package_service).map((s: any) => ({
                            item_type: "service" as const, item_id: s.service_id ?? undefined,
                            staff_id: s.staff_id ?? undefined, co_staff_ids: s.co_staff_ids, staff_shares: s.staff_shares, name: s.name,
                            quantity: Number(s.quantity) || Number(s.qty) || 1, unit_price: Number(s.price) || 0,
                        })),
                        ...(merged.package_items ?? []).map((p: any) => ({
                            item_type: "package" as const, item_id: p.package_id ?? undefined,
                            staff_id: p.staff_id ?? undefined, name: p.name,
                            quantity: Number(p.quantity) || Number(p.qty) || 1, unit_price: Number(p.price) || 0,
                        })),
                        ...(merged.product_items ?? []).map((pr: any) => ({
                            item_type: "product" as const, item_id: pr.product_id ?? undefined,
                            staff_id: pr.staff_id ?? undefined, name: pr.name,
                            quantity: Number(pr.quantity) || Number(pr.qty) || 1, unit_price: Number(pr.price) || 0,
                        })),
                        ...(merged.membership_items ?? []).map((m: any) => ({
                            item_type: "membership" as const, item_id: m.membership_id ?? undefined,
                            staff_id: m.staff_id ?? undefined, name: m.name,
                            quantity: Number(m.quantity) || Number(m.qty) || 1, unit_price: Number(m.price) || 0,
                        })),
                    ];
                    const { sale } = await recordTransaction({
                        salon_id: existing.salon_id,
                        client_id: existing.client_id ?? undefined,
                        appointment_id: appointmentId,
                        staff_id: existing.staff_id ?? undefined,
                        origin: "calendar_checkout",
                        updated_by: params.requesterUserId,
                        stock_shortfall: "clamp", // checked above; the payment may already be changed
                        payment_label: existingPayment?.payment_method || "cash",
                        items: buildItems(),
                        discount_amount: totals.manualDiscount,
                        tax_amount: totals.gstAmount,
                        ex_charges: Number(merged.ex_charges) || 0,
                        travel_charge: Number(merged.travel_charge) || 0,
                        tip_amount: Number(merged.tip_amount) || 0,
                        tip_added_to_salon: !!merged.tip_added_to_salon,
                        created_at: existing.scheduled_at,
                    });
                    saleLinesRefreshed = true;

                    // The reverse case: a package REMOVED on this edit (or
                    // the last one, emptying package_items entirely) leaves
                    // its client_packages row behind untouched —
                    // recordTransaction() above only rewrites sales/
                    // sale_items, which has no idea client_packages exists,
                    // and there was previously no teardown path for this at
                    // all (only whole-appointment delete and the Package
                    // Sale Report's own manual delete covered removal).
                    // Diffed by name — the only identifying key package_items
                    // entries and client_packages rows share (see
                    // findIdByAppointmentAndName, the same lookup
                    // autoCreateFromPayment's own idempotency check below
                    // uses) — so a package dropped from the bill has its
                    // assignment (and everything client-packages.service's
                    // delete() cleans up: session history, future-booked
                    // schedules, and its own slice of this sale/commission)
                    // removed to match, instead of surviving as an orphan
                    // still shown on the Package Sale Report.
                    const oldNames = new Set((existing.package_items ?? []).map((p: any) => p.name).filter(Boolean));
                    const newNames = new Set((merged.package_items ?? []).map((p: any) => p.name).filter(Boolean));
                    const removedNames = [...oldNames].filter((n) => !newNames.has(n));
                    for (const removedName of removedNames) {
                        try {
                            const removedId = await clientPackagesRepository.findIdByAppointmentAndName(
                                existing.salon_id, appointmentId, removedName as string,
                            );
                            if (removedId) await clientPackagesService.delete(removedId, existing.salon_id);
                        } catch (err) {
                            logger.error(`[${logTag}] Failed to remove client_packages row for a package dropped from the bill`, {
                                appointmentId, removedName, message: (err as any)?.message,
                            });
                        }
                    }

                    // Same removal-on-edit handling for memberships — a
                    // membership dropped from the bill must have its
                    // client_memberships row removed too, or it survives as
                    // an orphan still shown on the Membership Sale Report.
                    // Scoped to appointment_id (see
                    // findIdByAppointmentAndName's own comment) so a renewal
                    // of a pre-existing membership from a different, earlier
                    // appointment is never touched by this — only a
                    // membership this specific appointment's bill itself
                    // created.
                    const oldMembershipNames = new Set((existing.membership_items ?? []).map((m: any) => m.name).filter(Boolean));
                    const newMembershipNames = new Set((merged.membership_items ?? []).map((m: any) => m.name).filter(Boolean));
                    const removedMembershipNames = [...oldMembershipNames].filter((n) => !newMembershipNames.has(n));
                    for (const removedName of removedMembershipNames) {
                        try {
                            const removedId = await clientMembershipsRepository.findIdByAppointmentAndName(
                                existing.salon_id, appointmentId, removedName as string,
                            );
                            if (removedId) await clientMembershipsService.delete(removedId, existing.salon_id);
                        } catch (err) {
                            logger.error(`[${logTag}] Failed to remove client_memberships row for a membership dropped from the bill`, {
                                appointmentId, removedName, message: (err as any)?.message,
                            });
                        }
                    }

                    // A package added/changed on this edit needs its own
                    // client_packages row too — recordTransaction() above only
                    // refreshes sales/sale_items, which the Package Sale
                    // report never reads (it reads client_packages
                    // exclusively). autoCreateFromPayment is idempotent per
                    // (appointment, package name), so re-running this on every
                    // edit just settles the existing row instead of
                    // duplicating it — same as payments.service.ts's own
                    // repeat-payment case.
                    if (merged.package_items?.length) {
                        const isFullyPaid = newGrandTotal <= existingPaid + 0.5 || newGrandTotal < existingPaid - 0.5;
                        const paidFraction = isFullyPaid || newGrandTotal <= 0
                            ? 1
                            : Math.min(1, Math.max(0, existingPaid / newGrandTotal));
                        await autoCreatePackagesForBill(merged.package_items, {
                            salonId: existing.salon_id,
                            clientId: existing.client_id ?? undefined,
                            appointmentId,
                            gstPercent: existing.gst_percent ?? 0,
                            taxInclusive: await arePackageTaxesInclusive(existing.salon_id, (existing as any).include_gst !== false),
                            saleId: sale.id,
                            staffId: existing.staff_id ?? undefined,
                            paidFraction,
                            isFullyPaid,
                        });
                    }
                } catch (err) {
                    logger.error(`[${logTag}] Failed to refresh linked sale after editing paid appointment's bill`, {
                        appointmentId, newGrandTotal, message: (err as any)?.message,
                    });
                }
            };

            if (newGrandTotal < existingPaid - 0.5) {
                // The edit takes the bill below what's already been collected
                // (e.g. a ₹3,000 product removed, a ₹150 service added
                // instead). No refund/credit workflow — by product decision,
                // the recorded payment is corrected DOWN to the new total in
                // place (not a separate adjustment record), so total revenue,
                // client history and every report read the new figure with no
                // separate trace of the difference. Staff handle the actual
                // real-world refund themselves outside the app.
                await paymentsRepository.reduceForAppointment(appointmentId, newGrandTotal);
                await refreshLinkedSale("PAYMENT_REDUCTION");
                patch = { ...patch, status: "paid" };
            } else if (newGrandTotal > existingPaid + 0.5) {
                patch = { ...patch, status: "partial" };
                // Only a genuinely Paid booking being reopened needs the
                // stay-editable flag — a booking that was already partial
                // (a real deposit) keeps its existing lock behavior untouched.
                if (existing.status === "paid") patch = { ...patch, reopened_from_paid: true };
                await refreshLinkedSale("BILL_INCREASE");
            } else {
                patch = { ...patch, status: "paid" };
                await refreshLinkedSale("BILL_UNCHANGED");
            }
        }

        // Consumables never affect billing (stripped off before the merged
        // reprice above even sees them) and are only ever actually deducted
        // once the appointment has genuinely been paid — see the two cases
        // below. Neither is stock-validated: an out-of-stock consumable must
        // never block editing or billing an appointment. The deduction runs
        // with allowNegative (see inventory.service.ts), recording the usage
        // and flooring products.amount at 0 rather than refusing the edit.
        let newConsumableRows: AppointmentServiceConsumableRecord[] | null = null;
        let applyConsumableChange: (() => Promise<void>) | null = null;
        if (patch.package_items !== undefined) assignItemRowIds(patch.package_items);
        if (patch.membership_items !== undefined) assignItemRowIds(patch.membership_items);
        if (patch.services !== undefined) {
            assignServiceRowIds(patch.services as IncomingAppointmentServiceItem[]);
            const hadPriorDeduction = existing.status === "paid" || existing.reopened_from_paid === true;
            // patch.status was already finalized by the reprice block above
            // (if it ran) — read it synchronously rather than waiting for
            // appointmentsRepository.update()'s return value, since the
            // validation below must happen BEFORE that write.
            const intendedStatus = (patch.status as string | undefined) ?? existing.status;
            const wasFirstTimePaid = !hadPriorDeduction && intendedStatus === "paid";

            const branchId = wasFirstTimePaid || hadPriorDeduction
                ? await appointmentConsumablesService.resolveBranchId(existing.salon_id, existing.branch_id)
                : null;
            const unitContext = await buildUnitConversionContext(patch.services as IncomingAppointmentServiceItem[], existing.salon_id);
            newConsumableRows = flattenServiceConsumables(patch.services as IncomingAppointmentServiceItem[], branchId, unitContext);
            if ((patch.services as IncomingAppointmentServiceItem[]).some((s) => s.consumables === undefined)) {
                newConsumableRows.push(...keptConsumables(
                    patch.services as IncomingAppointmentServiceItem[], await appointmentsRepository.getServiceConsumables(appointmentId), branchId));
            }
            patch = { ...patch, services: stripConsumables(patch.services as IncomingAppointmentServiceItem[]) as typeof patch.services };

            if (wasFirstTimePaid && branchId) {
                const items = appointmentConsumablesService.collectServiceRowItems(newConsumableRows);
                if (items.length) {
                    applyConsumableChange = () => appointmentConsumablesService.completeAppointment(
                        { rows: newConsumableRows!, salonId: existing.salon_id, branchId, bookingId: appointmentId, userId: params.requesterUserId,
                          scheduledAt: (patch as { scheduled_at?: Date | string }).scheduled_at ?? existing.scheduled_at }
                    );
                }
            } else if (hadPriorDeduction && branchId) {
                const priorRows = await appointmentsRepository.getServiceConsumables(appointmentId);
                const { toDeduct, toRestore } = appointmentConsumablesService.computeDelta(priorRows, newConsumableRows);
                if (toDeduct.length || toRestore.length) {
                    applyConsumableChange = () => appointmentConsumablesService.applyDelta({
                        toDeduct, toRestore, salonId: existing.salon_id, branchId, bookingId: appointmentId, userId: params.requesterUserId,
                    });
                }
            }
        }

        // Overlapping appointments for the same staff are allowed (e.g. hair color
        // processing time) — no conflict check on reschedule/staff/duration changes.

        const bedsTouched = "services" in patch || "scheduled_at" in patch || "duration_minutes" in patch;
        // A move/resize that does not resend the rows (drag and drop) leaves their saved row times stale,
        // so their beds follow the appointment window instead.
        const bedRows = (rows: any[] | undefined) => "services" in patch ? rows : (rows ?? []).map((r: any) => ({ ...r, start_time: undefined, end_time: undefined }));
        if (bedsTouched) {
            await bedsAppointments.validate(existing.salon_id, bedRows(patch.services ?? existing.services),
                patch.scheduled_at ?? existing.scheduled_at, patch.duration_minutes ?? existing.duration_minutes, appointmentId);
        }
        const updated = await appointmentsRepository.update(appointmentId, patch);
        if (bedsTouched) await bedsAppointments.sync(existing.salon_id, { ...updated, services: bedRows(updated.services ?? patch.services ?? existing.services) });
        if (existing.is_home_service) await saveHomeServiceAddress(patch.client_id ?? existing.client_id, patch.home_service_address);

        // Apply the pre-validated consumable deduction/return now that the
        // core appointment write has succeeded, then persist the new
        // current-state rows. A failure here (only possible if a genuine
        // race lost stock between the pre-check above and now) is logged
        // loudly rather than silently swallowed — the appointment patch has
        // already committed at this point, matching this function's existing
        // "product_items stock adjustment is best-effort after the main
        // write" convention below, just with an upfront hard-block instead
        // of none at all.
        if (newConsumableRows !== null) {
            if (applyConsumableChange) {
                try {
                    await applyConsumableChange();
                } catch (err: any) {
                    logger.error("Consumable stock deduction/adjustment failed after appointment update committed", {
                        appointmentId, message: err?.message,
                    });
                }
            }
            await appointmentsRepository.replaceServiceConsumables(appointmentId, newConsumableRows);
        }

        // Reassigning a paid/partial appointment to a different staff member
        // (calendar drag-drop or manual edit) must also move the already-
        // recorded sale's revenue/commission credit to the new staff —
        // otherwise Staff Performance/Commission reports keep crediting
        // whoever the sale was originally attributed to, silently
        // disagreeing with what the calendar now shows. Booked/unpaid
        // appointments have no linked sale yet, so this is a no-op for them.
        if (
            patch.staff_id &&
            patch.staff_id !== existing.staff_id &&
            (existing.status === "paid" || existing.status === "partial")
        ) {
            // Awaited (still non-fatal) so the commission recalculation just below reads the sale_items
            // that already carry the new staff.
            try {
                await salesRepository.reassignStaffForAppointment(appointmentId, patch.staff_id, saleLinesRefreshed);
            } catch (err: any) {
                logger.warn("Sale staff reassignment failed (non-fatal)", {
                    appointmentId, newStaffId: patch.staff_id, err: err?.message,
                });
            }
        }

        // ── Staff changed on a paid/partial bill: move the COMMISSION too ─────
        // Changing who did a service (the appointment's staff, or any service/package/product/membership
        // line's staff) rewrites sales/sale_items, but the commission_earned rows were written at payment
        // time for the ORIGINAL staff and nothing refreshed them — Staff A kept the commission and Staff B
        // never got it. Clear the sale's pending rows and calculate again from the sale's current lines,
        // under the new staff's own commission rules. reverseForSale deletes the sale's rows before any
        // insert, so this can never leave a duplicate set. Bill amount and payments are not touched.
        // Commission already paid out / settled to Staff A is left alone (reverseForSale only clears pending rows).
        const staffSignature = (a: any): string => [
            a?.staff_id,
            ...(a?.services ?? []).map((i: any) => i?.staff_id),
            // Extra staff on shared services: adding or removing one changes the split.
            ...(a?.services ?? []).map((i: any) => (i?.co_staff_ids ?? []).join(",")),
            // Their percentages (sorted, as the database doesn't keep key order).
            ...(a?.services ?? []).map((i: any) => Object.entries(i?.staff_shares ?? {}).sort().join(";")),
            ...(a?.package_items ?? []).map((i: any) => i?.staff_id),
            ...(a?.product_items ?? []).map((i: any) => i?.staff_id),
            ...(a?.membership_items ?? []).map((i: any) => i?.staff_id),
        ].map((v) => v ?? "").join("|");
        if ((existing.status === "paid" || existing.status === "partial") && staffSignature(existing) !== staffSignature(updated)) {
            try {
                const linkedSale = await salesRepository.findByAppointmentId(appointmentId);
                if (linkedSale) {
                    const linkedItems = await salesRepository.findItemsBySaleId(linkedSale.id);
                    await commissionCalculationService.reverseForSale(linkedSale.id);
                    await commissionCalculationService.calculateForSale({
                        salonId:         existing.salon_id,
                        saleId:          linkedSale.id,
                        appointmentId,
                        fallbackStaffId: updated.staff_id ?? null,
                        items:           linkedItems,
                        packageItemIds:  new Set((updated.package_items ?? []).map((pk: any) => pk.package_id)),
                    });
                }
            } catch (err: any) {
                logger.warn("Commission recalculation after staff change failed (non-fatal)", { appointmentId, err: err?.message });
            }
        }

        // Same idea for the DATE: moving a paid/partial appointment must carry
        // its already-recorded bill with it. Reports date every row off
        // sales.created_at, which is stamped once when the sale is first
        // written and was never revised afterwards — so editing a paid bill's
        // date moved it on the calendar while every report kept reporting it
        // under the original date.
        //
        // Deliberately AWAITED, unlike the staff reassignment above. That one
        // only affects commission attribution nobody reads back in the same
        // breath, but this changes what the reports show — and the client
        // typically reloads them straight after saving. Fired-and-forgotten,
        // the response returned before the re-dating landed, so that reload
        // raced the write and still showed the old date until the user
        // refreshed again. Awaiting makes the save mean "the bill has moved".
        // Still non-fatal: a failure here must not reject an otherwise good
        // appointment update.
        if (
            patch.scheduled_at &&
            new Date(patch.scheduled_at).getTime() !== new Date(existing.scheduled_at).getTime() &&
            (existing.status === "paid" || existing.status === "partial")
        ) {
            try {
                await salesRepository.updateDateForAppointment(appointmentId, patch.scheduled_at);
            } catch (err: any) {
                logger.warn("Sale re-dating failed (non-fatal)", {
                    appointmentId, newDate: patch.scheduled_at, err: err?.message,
                });
            }
        }

        // Stock is no longer adjusted here when product_items changes —
        // checkout (stockLedgerService.deductForSale) is the single source
        // of truth for retail deduction now; see the create() comment above
        // for why the old deduct-at-booking-time/restore-on-change pair was
        // removed (it double-deducted against the checkout-time ledger).

        // ── Live calendar update ───────────────────────────────────────────────
        // create()/cancel() already push a "notification" socket event that the
        // calendar listens to for a live refresh — update() (reschedule, staff
        // reassignment, or a services edit changing what's
        // booked/its duration) never did, so any of these silently required a
        // manual page refresh to appear correctly.
        //
        // scheduled_at/staff_id are checked for an actual value change, not
        // just presence in the patch — the frontend's save() always resends
        // both on every save (it serializes current UI state wholesale, it
        // doesn't track which fields were actually touched), so a
        // presence-only check fired this push on every single save — e.g.
        // completing payment on an unedited booking — reading to staff as
        // "appointment rescheduled" when nothing had.
        //
        // duration_minutes/services are deliberately NOT part of this
        // trigger (they used to be, presence-only, which is the same bug):
        // a real content edit to services always changes the appointment's
        // total/duration/staff too, which already fires this via the checks
        // below, so the coverage lost is negligible. A duration/services
        // comparison here would need real value-equality, and services in
        // particular is a computed array (fresh timestamps, differing key
        // shape between patch and existing) that can't be compared with
        // JSON.stringify — that was tried and still false-positived on
        // every save, since the two sides are never byte-identical even
        // when nothing changed.
        const scheduledAtChanged = !!patch.scheduled_at &&
            new Date(patch.scheduled_at).getTime() !== new Date(existing.scheduled_at).getTime();
        const staffChanged = !!patch.staff_id && patch.staff_id !== existing.staff_id;
        // A new travel time moves a Home Service's departure time.
        const travelChanged = !!existing.is_home_service && !!patch.home_service_travel_minutes &&
            patch.home_service_travel_minutes !== existing.home_service_travel_minutes;
        // Home Service only: someone taken off the visit must not still travel to it.
        // "paid" counts while the visit is still ahead: a Quick Sale or prepaid booking.
        const stillToVisit = updated.status === "booked" || updated.status === "partial"
            || (updated.status === "paid" && new Date(updated.scheduled_at).getTime() > Date.now());
        const visitStaff = existing.is_home_service && stillToVisit
            ? staffChanges(existing, updated)
            : { removed: [], added: [] };
        if (visitStaff.removed.length) {
            notifyRemovedFromHomeService(existing, visitStaff.removed).catch((err: any) =>
                logger.error("Home service removal notification failed", { appointmentId, message: err?.message }));
        }
        if (scheduledAtChanged || staffChanged || travelChanged || visitStaff.added.length) {
            const nt = await salonTranslator(existing.salon_id);
            notificationsService.create({
                salon_id: existing.salon_id,
                type:     "appointment",
            reference_id: updated.id,
                title:    nt("notify.appointmentUpdated.title"),
                body:     nt("notify.appointmentLine", { client: existing.client_name ?? nt("notify.walkIn"), date: formatDate(updated.scheduled_at, await getSalonTimezone(updated.salon_id)), time: await formatTime(updated.scheduled_at, updated.salon_id) }),
                scheduled_at: updated.scheduled_at,
            }).catch((err: any) => {
                logger.error("Appointment update notification failed", {
                    appointmentId: updated.id,
                    salonId: existing.salon_id,
                    message: err?.message,
                    stack: err?.stack,
                    error: err,
                });
            });
        }

        if (String(patch.status ?? "") === "cancelled" && String(existing.status) !== "cancelled") {
            waScheduledMessagesService.cancelForReference('appointment', appointmentId)
                .catch((err: any) => logger.error("[wa-scheduled] cancel-on-status failed:", err?.message ?? err));
        }

        // ── Package linkage: keep the schedule row's denormalized date in sync ──
        // Same appointment_id, same schedule row — a reschedule never creates a
        // duplicate. No-op for any appointment not created by the package-sale
        // scheduling flow.
        if (patch.scheduled_at && new Date(patch.scheduled_at).getTime() !== new Date(existing.scheduled_at).getTime()) {
            clientPackagesService.rescheduleForAppointment(appointmentId, patch.scheduled_at)
                .catch((err: any) => logger.error("[client-packages] rescheduleForAppointment failed:", err?.message ?? err));
            // service_reminder_24h (the non-package-linked reminder) — the
            // package-linked one is handled inside rescheduleForAppointment above.
            // Re-runs scheduleAppointmentReminder() itself (the same call the
            // create() path above makes) instead of a plain UPDATE — that used
            // to be rescheduleForReference(), which only moves a row that
            // ALREADY exists. An appointment first booked too soon for a
            // reminder row (scheduleAppointmentReminder's own <24h-out guard
            // at creation) never got one, so moving it out to a future date
            // later left it with no reminder at all, invisible on Scheduled
            // Templates even though it now clearly qualifies. upsertScheduled's
            // ON CONFLICT DO UPDATE underneath this covers both "move an
            // existing row" and "create the missing one" identically.
            (async () => {
                try {
                    const full = await appointmentsRepository.findById(appointmentId);
                    if (!full || !(full as any).client_phone) return;
                    const isPackageLinked = (full.services ?? []).some((s: any) => s.is_package_service);
                    if (isPackageLinked) return;
                    await waScheduledMessagesService.scheduleAppointmentReminder({
                        salonId: full.salon_id, clientId: full.client_id,
                        phone: (full as any).client_phone, countryCode: (full as any).client_phone_code ?? null,
                        appointmentId: full.id, scheduledAt: full.scheduled_at,
                        clientName: full.client_name ?? "Valued Customer",
                        salonName: (full as any).salon_name ?? "our salon",
                        serviceName: full.services?.[0]?.name ?? full.title ?? "your service",
                        staffName: full.staff_name ?? "our team",
                    });
                } catch (err: any) {
                    logger.error("[wa-scheduled] reschedule-on-move failed:", err?.message ?? err);
                }
            })();
        }

        // ── WhatsApp Automation: Appointment Rescheduled ──────────────────────
        // Only fire if scheduled_at actually changed
        if (patch.scheduled_at && new Date(patch.scheduled_at).getTime() !== new Date(existing.scheduled_at).getTime() && existing.client_id) {
            try {
                const full = await appointmentsRepository.findById(appointmentId);
                if (full && (full as any).client_phone) {
                    whatsappAutomationService.trigger({
                        salonId:       full.salon_id,
                        eventType:     "appointment_rescheduled",
                        clientId:      full.client_id,
                        phone:         (full as any).client_phone,
                        countryCode:   (full as any).client_phone_code ?? null,
                        variables: {
                            "1": full.client_name         ?? "Valued Customer",
                            "2": (full as any).salon_name ?? "our salon",
                            "3": formatDate(existing.scheduled_at, await getSalonTimezone(existing.salon_id)),
                            "4": await formatTime(existing.scheduled_at, existing.salon_id),
                            "5": formatDate(full.scheduled_at, await getSalonTimezone(full.salon_id)),
                            "6": await clientTimeText(full),
                            "7": full.services?.[0]?.name ?? full.title ?? "your service",
                            "8": full.staff_name ?? "our team",
                        },
                        referenceId:   `${full.id}:${full.scheduled_at}`,
                        referenceType: "appointment",
                        dedupeByReference: true,
                    }).catch(() => {});
                }
            } catch (err: any) {
                logger.error("[WA-AUTO] appointment_rescheduled trigger failed:", err?.message ?? err);
            }
        }

        // Staff marked it no-show by hand (the sweep covers the automatic case).
        if (existing.status !== "no-show" && updated?.status === "no-show") {
            void appointmentsService.notifyNoShow(appointmentId);
        }

        return updated;
    },

    // Tells the client their appointment was missed. Runs for both ways an
    // appointment becomes a no-show: the 10-minute sweep (appointments.scheduler.ts)
    // and staff marking it by hand. Never throws; trigger() itself is a no-op
    // when the salon has not had this template approved, or the client opted out.
    async notifyNoShow(appointmentId: string): Promise<void> {
        try {
            const appt = await appointmentsRepository.findById(appointmentId);
            if (!appt || appt.status !== "no-show" || !appt.client_id || !(appt as any).client_phone) return;
            const tz = await getSalonTimezone(appt.salon_id);
            await whatsappAutomationService.trigger({
                salonId:       appt.salon_id,
                eventType:     "appointment_no_show",
                clientId:      appt.client_id,
                phone:         (appt as any).client_phone,
                countryCode:   (appt as any).client_phone_code ?? null,
                variables: {
                    "1": appt.client_name         ?? "Valued Customer",
                    "2": (appt as any).salon_name ?? "our salon",
                    "3": formatDate(appt.scheduled_at, tz),
                    "4": await formatTime(appt.scheduled_at, appt.salon_id),
                    "5": appt.services?.[0]?.name ?? appt.title ?? "your service",
                },
                // scheduled_at in the key: an appointment rescheduled after a
                // no-show and missed again is a new miss and gets its own message.
                referenceId:   `${appt.id}:${appt.scheduled_at}`,
                referenceType: "appointment",
                dedupeByReference: true,
            });
        } catch (err: any) {
            logger.error("[WA-AUTO] appointment_no_show trigger failed:", err?.message ?? err);
        }
    },

    async cancel(params: {
        appointmentId: string;
        requesterUserId: string;
        body: CancelAppointmentBody;
        restoreStock?: boolean;
    }): Promise<Appointment> {
        const existing = await appointmentsRepository.findById(params.appointmentId);
        if (!existing) throw new AppError(404, "Appointment not found", "NOT_FOUND");
        if (["paid", "cancelled", "deleted"].includes(existing.status))
            throw new AppError(400, `Appointment is already '${existing.status}'`, "BAD_REQUEST");
        await assertBillNotRefunded(params.appointmentId, "cancelled");

        const cancelled = await appointmentsRepository.cancelWithReason(
            params.appointmentId,
            params.body?.reason ?? null,
            params.requesterUserId || null,
            params.restoreStock ?? true
        );

        await spinRedemption.releaseForBill(params.appointmentId);

        // ── Package linkage: cancel never deducts the reserved session — the
        // service becomes reschedulable again. No-op for any appointment not
        // created by the package-sale scheduling flow.
        clientPackagesService.cancelScheduleForAppointment(params.appointmentId)
            .catch((err: any) => logger.error("[client-packages] cancelScheduleForAppointment failed:", err?.message ?? err));
        // service_reminder_24h (the non-package-linked reminder) — the
        // package-linked one is handled inside cancelScheduleForAppointment above.
        waScheduledMessagesService.cancelForReference('appointment', params.appointmentId, 'service_reminder_24h')
            .catch((err: any) => logger.error("[wa-scheduled] cancel-on-cancel failed:", err?.message ?? err));

        // ── Push Notification: Appointment Cancelled (to salon owner) ─────────
        const nt = await salonTranslator(existing.salon_id);
        notificationsService.create({
            salon_id: existing.salon_id,
            type:     "appointment",
            reference_id: existing.id,
            title:    nt("notify.appointmentCancelled.title"),
            body:     nt("notify.appointmentLine", { client: existing.client_name ?? nt("notify.walkIn"), date: formatDate(existing.scheduled_at, await getSalonTimezone(existing.salon_id)), time: await formatTime(existing.scheduled_at, existing.salon_id) }),
            event_key: "appointmentCancelled",
            scheduled_at: existing.scheduled_at,
        }).catch((err: any) => {
            logger.error("Appointment cancellation notification failed", {
                appointmentId: existing.id,
                salonId: existing.salon_id,
                message: err?.message,
                stack: err?.stack,
                error: err,
            });
        });

        // ── WhatsApp Automation: Appointment Cancelled ────────────────────────
        if (existing.client_id && (existing as any).client_phone) {
            whatsappAutomationService.trigger({
                salonId:       existing.salon_id,
                eventType:     "appointment_cancelled",
                clientId:      existing.client_id,
                phone:         (existing as any).client_phone,
                countryCode:   (existing as any).client_phone_code ?? null,
                variables: {
                    "1": existing.client_name         ?? "Valued Customer",
                    "2": (existing as any).salon_name ?? "our salon",
                    "3": formatDate(existing.scheduled_at, await getSalonTimezone(existing.salon_id)),
                    "4": await formatTime(existing.scheduled_at, existing.salon_id),
                    "5": existing.services?.[0]?.name ?? existing.title ?? "your service",
                },
                referenceId:   existing.id,
                referenceType: "appointment",
                dedupeByReference: true,
            }).catch(() => {});
        }

        // ── Email: Appointment Cancelled (to salon owner) ────────────────────
        ;(async () => {
            try {
                const ownerEmail = await salonsRepository.findOwnerEmailById(existing.salon_id);
                if (!ownerEmail) { logger.warn("[email] appointmentCancelled (owner): no owner email, skipping"); return; }
                logger.debug(`[email] appointmentCancelled (owner) → to=${ownerEmail}`);
                const allowed = await canSendEmail(existing.salon_id, "appointmentCancelled");
                if (!allowed) { logger.debug("[email] appointmentCancelled (owner): skipped (preference off)"); return; }
                await emailService.sendAppointmentCancelledOwnerEmail({
                    to:            ownerEmail,
                    salonId:       existing.salon_id,
                    salonName:     (existing as any).salon_name ?? "your salon",
                    clientName:    existing.client_name         ?? "Walk-in",
                    date:          formatDate(existing.scheduled_at, await getSalonTimezone(existing.salon_id)),
                    time:          await formatTime(existing.scheduled_at, existing.salon_id),
                    appointmentId: existing.id,
                });
                logger.debug(`[email] appointmentCancelled (owner) sent to ${ownerEmail}`);
            } catch (err: any) { logger.error("[email] appointmentCancelled (owner) failed:", err?.message ?? err); }
        })();

        // Client-facing "Appointment Cancelled" email is now sent by
        // notification-channels' dispatchNonWhatsappChannels(), fanned out
        // from the same trigger({ eventType: 'appointment_cancelled', ... })
        // call already made for this cancellation (see below/nearby) — the
        // old direct emailService.sendAppointmentCancelledEmail() IIFE that
        // used to live here was removed to avoid double-sending. The owner
        // alert above is unrelated and untouched.

        return cancelled;
    },

    async delete(appointmentId: string, requesterUserId: string | null = null, restoreStock = true): Promise<Appointment> {
        const existing = await appointmentsRepository.findById(appointmentId);
        if (!existing) throw new AppError(404, "Appointment not found", "NOT_FOUND");
        await assertBillNotRefunded(appointmentId, "deleted");
        // Product stock the bill took is given back in the same transaction (see appointmentsRepository.deleteById).
        const deleted = await appointmentsRepository.deleteById(appointmentId, requesterUserId, restoreStock);
        if (!deleted) throw new AppError(500, "Failed to delete appointment", "INTERNAL_ERROR");
        logger.info("appointmentsService.delete success", { appointmentId, restoreStock, requesterUserId });
        waScheduledMessagesService.cancelForReference('appointment', appointmentId)
            .catch((err: any) => logger.error("[wa-scheduled] cancel-on-delete failed:", err?.message ?? err));
        await spinRedemption.releaseForBill(appointmentId);

        return deleted;
    },

    // Bulk delete for the reports multi-select UI. Reuses the same per-appointment
    // delete() logic (hard delete + stock restore) so behavior stays identical to
    // deleting one at a time — just looped, with per-id failures collected instead
    // of aborting the whole batch.
    async bulkDelete(appointmentIds: string[], requesterUserId: string | null = null, restoreStock = true): Promise<{ deleted: string[]; failed: { id: string; reason: string }[] }> {
        const deleted: string[] = [];
        const failed: { id: string; reason: string }[] = [];
        for (const id of appointmentIds) {
            try {
                await this.delete(id, requesterUserId, restoreStock);
                deleted.push(id);
            } catch (err: any) {
                failed.push({ id, reason: err?.message || "Unknown error" });
            }
        }
        logger.info("appointmentsService.bulkDelete complete", { requested: appointmentIds.length, deleted: deleted.length, failed: failed.length });
        return { deleted, failed };
    },

    // On-demand "Send to WhatsApp" from the calendar's three-dot menu —
    // renders the same PDF the print button uses and returns the raw bytes,
    // for the salon owner's own (already-authenticated) browser to download
    // and hand off to WhatsApp itself (native share sheet, or a manual
    // attach) — no Meta Business API, no public hosting/PUBLIC_BASE_URL
    // dependency, works regardless of whether the salon has WhatsApp
    // connected.
    async getReceiptPdf(appointmentId: string, salonId: string): Promise<{ buffer: Buffer; filename: string }> {
        const ctx = await resolveReceiptContext(appointmentId, salonId);
        return getPurchaseReceiptPdf(ctx);
    },

    async checkout(params: {
        appointmentId: string;
        requesterUserId: string;
        requesterRole?: string;
        saleItems: any[];
        discount_amount?: number;
        tip_amount?: number;
        tip_added_to_salon?: boolean;
        tip_breakdown?: TipBreakdownEntry[];
        tax_amount?: number;
        ex_charges?: number;
        payment_method?: string;
        notes?: string;
    }): Promise<{ appointment: Appointment; saleId: string }> {
        const { appointmentId, requesterUserId, requesterRole, saleItems, ...saleExtras } = params;
        const existing = await appointmentsRepository.findById(appointmentId);
        if (!existing) throw new AppError(404, "Appointment not found", "NOT_FOUND");

        // NOTE: `existing.status` may already be "paid" here even on a first-ever
        // checkout call — payments.service.ts sets status the instant a payment
        // lands (before checkout runs), so "paid" no longer means "already
        // checked out." The real marker for that is `sale_id`, handled below via
        // the pre-existing-sale lookup (and the fallback `sale_id` guard further down).
        if (["cancelled", "deleted"].includes(existing.status))
            throw new AppError(400, `Cannot checkout a '${existing.status}' appointment`, "BAD_REQUEST");

        // ── Check if payments service already auto-created a sale for this appointment ─
        // This happens when POST /api/v1/payments runs before checkout.
        // In that case: use the existing sale, fire commission on it, mark appointment paid.
        const preExistingSale = await salesRepository.findByAppointmentId(appointmentId);
        if (preExistingSale) {
            logger.debug("appointmentsService.checkout: using pre-existing sale from payments", {
                appointmentId, saleId: preExistingSale.id,
            });

            // Link sale to appointment if not already linked
            if (!existing.sale_id) {
                await appointmentsRepository.linkSale(appointmentId, preExistingSale.id);
            }

            // Fire commission on the existing sale items.
            const saleItems = await salesRepository.findItemsBySaleId(preExistingSale.id);
            // checkout() can be re-entered whenever a second payment fully
            // settles this appointment (e.g. collecting the difference after
            // an edit) — without this, re-firing calculateForSale on the same
            // sale_id would insert a second, duplicate set of commission rows
            // instead of replacing the first. Awaited (not fire-and-forget)
            // so the clear always completes before the new calculation
            // inserts — reverseForSale only deletes rows still 'pending', so
            // any commission already paid out is left untouched.
            await commissionCalculationService.reverseForSale(preExistingSale.id).catch(() => {});
            commissionCalculationService.calculateForSale({
                salonId:         existing.salon_id,
                saleId:          preExistingSale.id,
                appointmentId,
                fallbackStaffId: existing.staff_id ?? null,
                items:           saleItems,
                packageItemIds:  new Set((existing.package_items ?? []).map(p => p.package_id)),
            }).catch(() => {});
            await tipCalculationService.reverseForSale(preExistingSale.id).catch(() => {});
            tipCalculationService.earnForSale(preExistingSale.id, existing.salon_id).catch(() => {});

            // ── Stock Ledger: deduct retail product lines (fire-and-forget) ──
            // deductForSale is idempotent per sale_id, so a re-entered checkout
            // here (same guard as the commission reverse/recalc above) safely
            // no-ops instead of double-deducting.
            stockLedgerService.deductForSale({
                salonId:       existing.salon_id,
                branchId:      existing.branch_id ?? null,
                saleId:        preExistingSale.id,
                invoiceNumber: preExistingSale.invoice_number,
                createdBy:     requesterUserId,
                items:         saleItems.map((i) => ({ item_type: i.item_type, item_id: i.item_id, quantity: Number(i.quantity) || 0 })),
            }).catch(() => {});

            // Attendance is NOT marked here. Completing a bill (or booking) used to write a
            // check-in/out row for the staff member from the appointment's times; that made
            // staff look checked in without ever punching in. Attendance now comes only
            // from the Check-in / Check-out buttons and the staff app.

            // Mark appointment as paid
            const completedAppt = await appointmentsRepository.updateStatus(appointmentId, "paid");

            // ── Package redemption: this appointment was booked from a package
            // sale's schedule-at-purchase flow — deduct the one session it was
            // reserved for now that it's actually complete. No-op for any
            // appointment not created that way. Never blocks checkout on failure.
            await clientPackagesService
                .redeemForAppointmentIfScheduled(existing.salon_id, appointmentId, existing.staff_name ?? "Staff")
                .catch((err: any) => logger.error("[client-packages] redemption on checkout failed:", err?.message ?? err));

            // ── WhatsApp: PDF purchase receipt (fallback) ──────────────────────
            // payments.service.ts already fires this at payment-creation time when it
            // auto-creates the sale — this is a safety net for when that didn't happen
            // (e.g. no client phone on file yet at payment time). Guarded against
            // payments.service.ts's own send actually having gone through for
            // this exact sale (the standard pay-then-checkout two-step call
            // order) — without this both fired unconditionally and the client
            // got the same PDF twice, only one copy carrying the bill_receipt
            // caption (whichever call happened to build it).
            if (existing.client_id && (existing as any).client_phone) {
                // ── WhatsApp Automation: Payment Received ──────────────────────
                // Calendar only — Quick Sale's bill_receipt below already
                // covers this (there's no separate "booking" to distinguish
                // from "payment" when both happen in the same transaction).
                if (existing.source !== "quick_sale") {
                    whatsappAutomationService.trigger({
                        salonId:       existing.salon_id,
                        eventType:     'payment_received',
                        clientId:      existing.client_id,
                        phone:         (existing as any).client_phone,
                        countryCode:   (existing as any).client_phone_code ?? null,
                        variables: {
                            '1': existing.client_name             ?? 'Valued Customer',
                            '2': String(preExistingSale.total_amount ?? '0'),
                            '3': (existing as any).salon_name ?? 'our salon',
                            '4': formatDate(existing.scheduled_at, await getSalonTimezone(existing.salon_id)),
                            '5': await formatTime(existing.scheduled_at, existing.salon_id),
                        },
                        referenceId:   preExistingSale.id,
                        referenceType: 'invoice',
                        dedupeByReference: true,
                    }).catch(() => {});
                }

                (async () => {
                    try {
                        const won = await whatsappAutomationRepository.guardInsertIfNotExists(`receipt-pdf-auto:${preExistingSale.id}`);
                        if (!won) return;

                        // Same redemption/tax figures resolveReceiptContext()
                        // above reads for the on-demand re-send — this fallback
                        // branch builds its own context inline rather than
                        // reusing that helper, so it needs its own fetch.
                        const fallbackPayment = await paymentsRepository.findByAppointmentId(existing.id);

                        await sendPurchaseReceipt({
                            salonId:     existing.salon_id,
                            phone:       (existing as any).client_phone,
                            countryCode: (existing as any).client_phone_code ?? null,
                            clientId:    existing.client_id,
                            clientName:  existing.client_name ?? "Valued Customer",
                            sale:        preExistingSale,
                            items:       saleItems,
                            appointment: {
                                id:              existing.id,
                                scheduledAt:     existing.scheduled_at,
                                durationMinutes: existing.duration_minutes,
                                status:          "paid",
                                notes:           existing.notes,
                            },
                            // Fully-settled sale — total_amount is revenue (tip-exclusive);
                            // what the client actually paid includes tip on top of it.
                            paidAmount:  Number(preExistingSale.total_amount ?? 0) + Number(preExistingSale.tip_amount ?? 0),
                            dueAmount:   0,
                            couponCode:  null,
                            taxBreakdown: (fallbackPayment as any)?.tax_breakdown ?? null,
                            membershipWalletUsed: Number((fallbackPayment as any)?.membership_wallet_used) || 0,
                            membershipDiscountUsed: Number((fallbackPayment as any)?.membership_discount_used) || 0,
                            ewalletUsed: Number((fallbackPayment as any)?.ewallet_used) || 0,
                            rewardPointsValue: Number((fallbackPayment as any)?.reward_points_value) || 0,
                            referralCreditUsed: Number((fallbackPayment as any)?.referral_credit_used) || 0,
                            packageCoveredAmount: Number((fallbackPayment as any)?.package_used) || 0,
                        });
                    } catch (err: any) {
                        logger.error("[WA-AUTO] preExistingSale purchase-confirmation fallback failed:", err?.message);
                    }
                })();
            }

            // Client-facing "Appointment Completed" receipt email is now sent
            // by notification-channels' dispatchNonWhatsappChannels(), fanned
            // out from the payment_received trigger() call for this checkout
            // — the old direct emailService.sendAppointmentCompletedEmail()
            // IIFE that used to live here was removed to avoid double-
            // sending. The owner alert below is unrelated and untouched.

            // ── Email: New Payment (to salon owner) ───────────────────────────
            ;(async () => {
                try {
                    const ownerEmail = await salonsRepository.findOwnerEmailById(existing.salon_id);
                    if (!ownerEmail) return;
                    const allowed = await canSendEmail(existing.salon_id, "newPayment");
                    if (!allowed) return;
                    const currency = await getSalonCurrency(existing.salon_id);
                    // The method the bill was really paid with, read from the sale (the payments service sets it server-side). The checkout
                    // request itself usually carries no payment_method, which is why this used to print "N/A".
                    const methodText = describePaymentMethod(
                        preExistingSale.payment_method || params.payment_method, preExistingSale.payment_reference,
                        await salonTranslator(existing.salon_id), currency,
                    );
                    await emailService.sendNewPaymentEmail({
                        to:            ownerEmail,
                        salonId:       existing.salon_id,
                        salonName:     (existing as any).salon_name ?? "your salon",
                        clientName:    existing.client_name         ?? "Walk-in",
                        amount:        String(preExistingSale.total_amount ?? "0"),
                        currency,
                        paymentMethod: methodText || "N/A",
                        invoiceId:     preExistingSale.invoice_number ?? "",
                    });
                } catch (err: any) { logger.error("[email] newPayment (preexisting) failed:", err?.message ?? err); }
            })();

            // ── Push Notification: Payment Complete (to salon staff) ──────────
            // Same pattern as "New Appointment Booked" — a calendar-facing push
            // so staff know a bill was just settled without needing to refresh.
            const nt = await salonTranslator(existing.salon_id);
            notificationsService.create({
                salon_id: existing.salon_id,
                type:     "payment",
                appointment_id: existing.id,
                title:    nt("notify.paymentComplete.title"),
                body:     `${existing.client_name ?? nt("notify.walkIn")} — ${await formatSalonMoney(existing.salon_id, preExistingSale.total_amount ?? 0)}`,
                event_key: "newPayment",
                scheduled_at: existing.scheduled_at,
            }).catch((err: any) => {
                logger.error("Payment complete notification failed", {
                    appointmentId, salonId: existing.salon_id, message: err?.message,
                });
            });

            return { appointment: completedAppt, saleId: preExistingSale.id };
        }

        // No pre-existing sale — standard flow
        if (existing.sale_id) {
            // A sale_id can be set but dangling — the sale it points at was
            // hard-deleted with no cleanup on this side (no FK existed before).
            // Without this check, a checkout on such an appointment would be
            // permanently stuck: it can never re-create a sale (blocked here)
            // and can never self-heal (findByAppointmentId already returned
            // null above, since that sale doesn't exist).
            const linkedSale = await salesRepository.findById(existing.sale_id);
            if (linkedSale) {
                throw new AppError(400, "Appointment already has a linked sale", "BAD_REQUEST");
            }
            logger.warn("appointmentsService.checkout: clearing dangling sale_id, falling through to re-create", {
                appointmentId, staleSaleId: existing.sale_id,
            });
            await appointmentsRepository.clearSaleId(appointmentId);
        }

        const resolvedItems = (saleItems && saleItems.length > 0)
            ? saleItems
            : [
                ...existing.services.map(s => ({
                    item_type: "service",
                    item_id: s.service_id,
                    staff_id: s.staff_id ?? undefined,
                    co_staff_ids: (s as any).co_staff_ids,
                    staff_shares: (s as any).staff_shares,
                    name: s.name,
                    quantity: Number(s.quantity) || Number((s as any).qty) || 1,
                    unit_price: s.price,
                })),
                ...existing.package_items.map(p => ({
                    item_type: "package",
                    item_id: p.package_id,
                    staff_id: p.staff_id ?? undefined,
                    name: p.name,
                    quantity: Number(p.quantity) || Number((p as any).qty) || 1,
                    unit_price: p.price,
                })),
                ...existing.product_items.map(pr => ({
                    item_type: "product",
                    item_id: pr.product_id ?? undefined,
                    staff_id: pr.staff_id ?? undefined,
                    name: pr.name,
                    quantity: Number(pr.quantity) || Number((pr as any).qty) || 1,
                    unit_price: pr.price,
                })),
                ...existing.membership_items.map(m => ({
                    item_type: "membership",
                    item_id: m.membership_id ?? undefined,
                    staff_id: m.staff_id ?? undefined,
                    name: m.name,
                    quantity: Number(m.quantity) || Number((m as any).qty) || 1,
                    unit_price: m.price,
                })),
            ];

        // This fallback path (no explicit saleItems from the caller) never ran
        // the full pricing engine per-row — unlike payments.service.ts's
        // primary checkout path, there's no per-row wallet/discount data
        // available here. Simplest safe approximation: split the one
        // aggregate tax_amount across these items by their own value share,
        // last item absorbing the rounding remainder — strictly better than
        // today's "no per-item tax at all," at zero risk to the bill total
        // itself (saleExtras.tax_amount is untouched).
        if (!(saleItems && saleItems.length > 0) && (Number(saleExtras.tax_amount) || 0) > 0) {
            const totalTax = Number(saleExtras.tax_amount) || 0;
            const values = resolvedItems.map((i: any) => (Number(i.unit_price) || 0) * (Number(i.quantity) || 1));
            const sumValues = values.reduce((s, v) => s + v, 0);
            if (sumValues > 0) {
                let allocated = 0;
                resolvedItems.forEach((item: any, i: number) => {
                    const isLast = i === resolvedItems.length - 1;
                    const share = isLast ? totalTax - allocated : Math.round(totalTax * (values[i] / sumValues) * 100) / 100;
                    allocated += share;
                    item.tax_amount = share;
                    item.taxable_amount = values[i];
                });
            }
        }

        const { sale, items } = await recordTransaction({
            created_by:      requesterUserId,
            salon_id:        existing.salon_id,
            client_id:       existing.client_id  ?? undefined,
            appointment_id:  appointmentId,
            staff_id:        existing.staff_id   ?? undefined,
            origin:          "quick_sell",
            payment_label:   saleExtras.payment_method || "",
            // Date the sale to the appointment's real scheduled time, not
            // whenever checkout happened to run — see the matching comment
            // on payments.service.ts's recordTransaction() calls.
            created_at:      existing.scheduled_at,
            discount_amount: saleExtras.discount_amount,
            tax_amount:      saleExtras.tax_amount,
            // ex_charges counts as revenue, tip_amount does not (passes through
            // to staff) — see recordTransaction()/salesRepository.create().
            // Fall back to the appointment's own stored values when the caller
            // (this fallback path) doesn't explicitly pass them.
            ex_charges:      saleExtras.ex_charges ?? existing.ex_charges,
            travel_charge:   existing.travel_charge,
            tip_amount:      saleExtras.tip_amount ?? existing.tip_amount,
            tip_added_to_salon: (saleExtras as any).tip_added_to_salon ?? (existing as any).tip_added_to_salon,
            tip_breakdown:   saleExtras.tip_breakdown ?? (existing as any).tip_breakdown,
            notes:           saleExtras.notes,
            items:           resolvedItems as any,
        });

        const appointment = await appointmentsRepository.linkSale(appointmentId, sale.id);

        // ── Package redemption: this appointment was booked from a package
        // sale's schedule-at-purchase flow — deduct the one session it was
        // reserved for now that it's actually complete. No-op for any
        // appointment not created that way. Never blocks checkout on failure.
        await clientPackagesService
            .redeemForAppointmentIfScheduled(existing.salon_id, appointmentId, existing.staff_name ?? "Staff")
            .catch((err: any) => logger.error("[client-packages] redemption on checkout failed:", err?.message ?? err));

        // ── Fire commission on the new sale items (fire-and-forget) ──────────
        commissionCalculationService.calculateForSale({
            salonId:         existing.salon_id,
            saleId:          sale.id,
            appointmentId,
            fallbackStaffId: existing.staff_id ?? null,
            items,
            packageItemIds:  new Set((existing.package_items ?? []).map(p => p.package_id)),
        }).catch(() => {});
        tipCalculationService.earnForSale(sale.id, existing.salon_id).catch(() => {});

        // ── Stock Ledger: deduct retail product lines (fire-and-forget) ──────
        stockLedgerService.deductForSale({
            salonId:       existing.salon_id,
            branchId:      existing.branch_id ?? null,
            saleId:        sale.id,
            invoiceNumber: sale.invoice_number,
            createdBy:     requesterUserId,
            items:         items.map((i: any) => ({ item_type: i.item_type, item_id: i.item_id, quantity: Number(i.quantity) || 0 })),
        }).catch(() => {});

        // Attendance is NOT marked here. Completing a bill (or booking) used to write a
        // check-in/out row for the staff member from the appointment's times; that made
        // staff look checked in without ever punching in. Attendance now comes only
        // from the Check-in / Check-out buttons and the staff app.

        // ── WhatsApp Automation: Payment Received ─────────────────────────────
        // Calendar only — see the matching comment on the preExistingSale
        // branch above.
        if (existing.client_id && (existing as any).client_phone && existing.source !== "quick_sale") {
            whatsappAutomationService.trigger({
                salonId:       existing.salon_id,
                eventType:     'payment_received',
                clientId:      existing.client_id,
                phone:         (existing as any).client_phone,
                countryCode:   (existing as any).client_phone_code ?? null,
                variables: {
                    '1': existing.client_name         ?? 'Valued Customer',
                    '2': String(sale.total_amount     ?? '0'),
                    '3': (existing as any).salon_name ?? 'our salon',
                    '4': formatDate(existing.scheduled_at, await getSalonTimezone(existing.salon_id)),
                    '5': await formatTime(existing.scheduled_at, existing.salon_id),
                },
                referenceId:   sale.id,
                referenceType: 'invoice',
                dedupeByReference: true,
            }).catch(() => {});

            // PDF receipt as a WhatsApp document attachment — best-effort, only
            // deliverable within 24h of the customer's last message. Failure here
            // is expected outside that window and never blocks the text confirmation above.
            (async () => {
                const [salonRecord, branches, staffList, clientRecord] = await Promise.all([
                    salonsRepository.findById(existing.salon_id),
                    branchesRepository.listBySalonId(existing.salon_id),
                    staffService.list(existing.salon_id, { is_active: true, limit: 100 } as any),
                    existing.client_id ? clientsRepository.findById(existing.client_id, existing.salon_id) : Promise.resolve(null),
                ]);

                const branch = branches.find((b) => b.is_main) ?? branches[0] ?? null;
                const salonAddress = branch
                    ? [branch.address_line1, branch.address_line2, branch.city, branch.state, branch.pincode].filter(Boolean).join(", ")
                    : null;

                const staffNames: Record<string, string> = {};
                for (const s of staffList.data as any[]) {
                    staffNames[s.id] = [s.first_name, s.last_name].filter(Boolean).join(" ").trim() || s.email;
                }

                await sendReceiptDocument({
                    salonId: existing.salon_id,
                    phone: (existing as any).client_phone,
                    countryCode: (existing as any).client_phone_code ?? null,
                    salon: {
                        business_name: salonRecord?.business_name ?? (existing as any).salon_name ?? "our salon",
                        logo_url: (salonRecord as any)?.logo_url ?? null,
                        email: salonRecord?.email ?? null,
                        phone: salonRecord?.phone ?? null,
                        website_url: salonRecord?.website_url ?? null,
                        gst_number: salonRecord?.gst_number ?? null,
                        timezone: (salonRecord as any)?.timezone ?? null,
                        currency: (salonRecord as any)?.currency ?? null,
                        country: (salonRecord as any)?.country ?? null,
                    },
                    salonAddress,
                    client: {
                        name: clientRecord?.full_name ?? existing.client_name ?? "Valued Customer",
                        phone: clientRecord?.phone_number ?? (existing as any).client_phone ?? null,
                        email: clientRecord?.email ?? null,
                    },
                    sale,
                    items,
                    staffNames,
                    appointment: {
                        id: existing.id,
                        scheduledAt: existing.scheduled_at,
                        durationMinutes: existing.duration_minutes,
                        status: existing.status,
                        notes: existing.notes,
                    },
                    // Fully-settled sale — total_amount is revenue (tip-exclusive); what
                    // the client actually paid includes tip on top of it.
                    paidAmount: (Number(sale.total_amount) || 0) + (Number(sale.tip_amount) || 0),
                    dueAmount: 0,
                    couponCode: null,
                });
            })().catch(() => {});
        }

        // Client-facing "Appointment Completed" receipt email is now sent by
        // notification-channels' dispatchNonWhatsappChannels(), fanned out
        // from the payment_received trigger() call for this checkout — the
        // old direct emailService.sendAppointmentCompletedEmail() IIFE that
        // used to live here was removed to avoid double-sending. The owner
        // alert below is unrelated and untouched.

        // ── Email: New Payment (to salon owner) ───────────────────────────────
        ;(async () => {
            try {
                const ownerEmail = await salonsRepository.findOwnerEmailById(existing.salon_id);
                if (!ownerEmail) { logger.warn("[email] newPayment (checkout): owner has no email, skipping"); return; }
                logger.debug(`[email] newPayment (checkout) → to=${ownerEmail}`);
                const allowed = await canSendEmail(existing.salon_id, "newPayment");
                if (!allowed) { logger.debug("[email] newPayment: skipped (preference off)"); return; }
                const currency = await getSalonCurrency(existing.salon_id);
                // The method the bill was really paid with, read from the sale; see the same note in the pre-existing-sale branch above.
                const methodText = describePaymentMethod(
                    sale.payment_method || params.payment_method, sale.payment_reference,
                    await salonTranslator(existing.salon_id), currency,
                );
                await emailService.sendNewPaymentEmail({
                    to:            ownerEmail,
                    salonId:       existing.salon_id,
                    salonName:     (existing as any).salon_name ?? "your salon",
                    clientName:    existing.client_name         ?? "Walk-in",
                    amount:        String(sale.total_amount     ?? "0"),
                    currency,
                    paymentMethod: methodText || "N/A",
                    invoiceId:     sale.invoice_number ?? "",
                });
                logger.debug(`[email] newPayment sent to ${ownerEmail}`);
            } catch (err: any) { logger.error("[email] newPayment (checkout) failed:", err?.message ?? err); }
        })();

        // ── Push Notification: Payment Complete (to salon staff) ──────────────
        const nt = await salonTranslator(existing.salon_id);
        notificationsService.create({
            salon_id: existing.salon_id,
            type:     "payment",
                appointment_id: existing.id,
            title:    nt("notify.paymentComplete.title"),
            body:     `${existing.client_name ?? nt("notify.walkIn")} — ${await formatSalonMoney(existing.salon_id, sale.total_amount ?? 0)}`,
            event_key: "newPayment",
            scheduled_at: existing.scheduled_at,
        }).catch((err: any) => {
            logger.error("Payment complete notification failed", {
                appointmentId, salonId: existing.salon_id, message: err?.message,
            });
        });

        return { appointment, saleId: sale.id };
    },

    async exportAppointments(filters: {
        salon_id?: string;
        status?: string;
        start_date?: string;
        end_date?: string;
        format: "csv" | "excel";
    }): Promise<{ buffer: Buffer; contentType: string; filename: string }> {
        const appointments = await appointmentsRepository.exportList({
            salon_id:   filters.salon_id,
            status:     filters.status,
            start_date: filters.start_date,
            end_date:   filters.end_date,
        });

        const headers = [
            "ID", "Title", "Status", "Client ID", "Staff ID", "Service ID",
            "Scheduled At", "Duration (min)", "Ends At",
            "Services", "Packages", "Products", "Memberships",
            "Sale ID", "Created At",
        ];

        const rows = appointments.map(a => [
            a.id,
            a.title                                               ?? "",
            a.status,
            a.client_id                                           ?? "Walk-in",
            a.staff_id                                            ?? "",
            a.service_id                                          ?? "",
            new Date(a.scheduled_at).toLocaleString("en-GB"),
            a.duration_minutes,
            a.ends_at ? new Date(a.ends_at).toLocaleString("en-GB") : "",
            (a.services         ?? []).map((s: any) => s.name).join(" | "),
            (a.package_items    ?? []).map((p: any) => p.name).join(" | "),
            (a.product_items    ?? []).map((p: any) => p.name).join(" | "),
            (a.membership_items ?? []).map((m: any) => m.name).join(" | "),
            a.sale_id                                             ?? "",
            new Date(a.created_at).toLocaleDateString("en-GB"),
        ]);

        if (filters.format === "csv") {
            const csvLines = [headers.join(","), ...rows.map(r => r.join(","))];
            return {
                buffer:      Buffer.from(csvLines.join("\n"), "utf-8"),
                contentType: "text/csv",
                filename:    "appointments.csv",
            };
        }

        const workbook = new ExcelJS.Workbook();
        const sheet    = workbook.addWorksheet("Appointments");
        sheet.addRow(headers).font = { bold: true };
        rows.forEach(r => sheet.addRow(r));
        sheet.columns.forEach(col => { col.width = 22; });

        const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
        return {
            buffer,
            contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            filename:    "appointments.xlsx",
        };
    },
};
