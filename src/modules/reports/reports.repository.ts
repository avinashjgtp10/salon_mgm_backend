import { listTopups, walletRevenueRows } from "../ewallet/ewallet.collections";
import { totalSaleSql } from "../ewallet/ewallet.gift";
import { safeQuery } from "../../config/database";
// Reports read bill amounts with refunds already taken off — see refunds.netPool.ts.
import pool from "../refunds/refunds.netPool";
import { STOCK_LEDGER_IN_TYPES } from "../inventory/stock-ledger.types";
import { lowStockThresholdSql } from "../inventory/low-stock.sql";
import {
    SalesSummaryReportRow,
    SalesSummaryFiltersAvailable,
    SaleDetailHeader,
    SaleDetailItem,
    SaleDetailPayment,
    SaleDetailResponse,
    DailySheetReportRow,
    DailySheetFiltersAvailable,
    ProductRetailReportRow,
    ProductRetailReportStats,
    ProductRetailFilterOption,
    ProductRetailChartFilters,
    ServiceSaleReportRow,
    ServiceSaleReportStats,
    ServiceSaleFilterOption,
    ServiceSaleChartFilters,
    GstReportRow,
    GstReportStats,
    ProductMarginReportRow,
    ProductMarginReportStats,
    RewardPointsReportRow,
    RewardPointsReportStats,
    EwalletReportRow,
    EwalletReportStats,
    ProductInventoryReportRow,
    ProductInventoryReportStats,
    ProductInventoryChartFilters,
    BrandPerformanceReportRow,
    BrandPerformanceReportStats,
    PurchaseVsSalesReportRow,
    PurchaseVsSalesReportStats,
    StockMovementReportRow,
    StockMovementReportStats,
    WaCampaignReportRow,
    WaCampaignReportStats,
    WaCampaignFiltersAvailable,
    OpenRateReportFilters,
    OpenRateReportRow,
    OpenRateReportStats,
    OpenRateTrendPoint,
    OpenRateCampaignDetail,
    OpenRateFiltersAvailable,
    ReplyRateReportRow,
    ReplyRateReportStats,
    ReplyRateCampaignDetail,
    BirthdayCampaignReportFilters,
    BirthdayCampaignReportRow,
    BirthdayCampaignReportStats,
    ProductMovementReportRow,
    ProductMovementReportStats,
    ClientRevenueReportRow,
    ClientRevenueReportStats,
    ClientRevenueChartFilters,
    AllClientsReportRow,
    AllClientsReportStats,
    AllClientsFiltersAvailable,
    BirthdayReportRow,
    BirthdayReportStats,
    AnniversaryReportRow,
    AnniversaryReportStats,
    NewClientFollowUpRow,
    NewClientFollowUpStats,
    CancellationRecoveryRow,
    CancellationRecoveryStats,
    MembershipOpportunityRow,
    MembershipOpportunityStats,
    NoShowRecoveryRow,
    NoShowRecoveryStats,
    EnquiryReportRow,
    EnquiryReportStats,
    EnquiryChartFilters,
    CustomerFrequencyReportRow,
    CustomerFrequencyReportStats,
    CustomerFrequencyChartFilters,
    LostCustomersReportRow,
    LostCustomersReportStats,
    ReferralReportRow,
    ClientSourceReportFilters,
    ClientSourceReportRow,
    ReferralReportStats,
    PaymentCollectionReportRow,
    PaymentCollectionReportStats,
    PaymentCollectionFiltersAvailable,
    PaymentCollectionChartFilters,
    PendingPaymentReportRow,
    PendingPaymentReportStats,
    PendingPaymentFiltersAvailable,
    MembershipHistoryReportRow,
    MembershipHistoryReportStats,
    MembershipHistoryFiltersAvailable,
    ServiceFrequencyReportRow,
    ServiceFrequencyReportStats,
    ServiceFrequencyChartFilters,
    CustomerSpendReportRow,
    CustomerSpendReportStats,
    StaffSalesReportRow,
    StaffSalesReportStats,
    StaffSalesChartFilters,
    StaffPerformanceReportRow,
    StaffPerformanceReportStats,
    StaffPerformanceFiltersAvailable,
    StaffPerformanceChartFilters,
    StaffItemSalesReportRow,
    StaffItemSalesReportStats,
    StaffItemSalesChartFilters,
    PackageSaleReportRow,
    PackageSaleReportStats,
    PackageSaleFilterOption,
    PackageSaleChartFilters,
    PayrollHistoryReportFilters,
    PayrollHistoryReportRow,
    PayrollHistoryReportStats,
    PayrollHistoryFilterOption,
    PackageHistoryReportRow,
    PackageHistoryReportStats,
    PackageHistoryFiltersAvailable,
    MemberSaleReportRow,
    MemberSaleReportStats,
    MemberSaleFiltersAvailable,
    MemberSaleChartFilters,
    AppointmentDetailReportRow,
    OnlineAppointmentReportRow,
    ConsumableAnalyticsReportFilters,
    ConsumableAnalyticsReportRow,
    ConsumableAnalyticsClientTotal,
    UpcomingAppointmentsReportRow,
    UpcomingAppointmentsFiltersAvailable,
    CategoryTotalsRow,
    FootfallRow,
    InvoiceAdjustmentsRow,
    SalesSummaryTableData,
    SalesSummaryTableItemDetail,
    TopItemRow,
    TopStylistRow,
    ClientRatingReportRow,
    ClientRatingReportStats,
    RebookingRateReportRow,
    RebookingRateReportStats,
    CashManagementReportFilters,
    CashManagementReportRow,
    CashManagementReportStats,
    CashManagementChartFilters,
    CashManagementFiltersAvailable,
} from "./reports.types";
import { formatSalonMoney, getSalonMoneyFormatter, getSalonDateLocale } from "../../config/currency";

// ─── WhatsApp message delivery states ────────────────────────────────────────
// Single source of truth for what each state MEANS, shared by the WA Marketing
// Campaign report and the Open Rate report so the two can never disagree about
// the same campaign's numbers.
//
// The critical rule: wa_campaign_contacts.status is TERMINAL, not cumulative.
// A message that was read carries status 'READ' and is NOT also counted under
// 'DELIVERED'. So "delivered" must mean 'DELIVERED' OR 'READ' — reading it as
// status = 'DELIVERED' alone produces an open rate above 100% the moment more
// messages are read than are sitting un-read (on dev today: 23 read vs 18
// literally 'DELIVERED', i.e. 127%).
//
// These count from wa_campaign_contacts, never from wa_campaigns' own
// sent_count/delivered_count/read_count columns — those are written once at
// insert and never updated, so they drift (dev has a campaign whose
// sent_count says 42 against 51 real contact rows).
const WA_SENT_COUNT      = `COUNT(cc.id) FILTER (WHERE cc.status IN ('SENT','DELIVERED','READ','FAILED','BLOCKED'))::int`;
const WA_DELIVERED_COUNT = `COUNT(cc.id) FILTER (WHERE cc.status IN ('DELIVERED','READ'))::int`;
const WA_READ_COUNT      = `COUNT(cc.id) FILTER (WHERE cc.status = 'READ')::int`;
const WA_FAILED_COUNT    = `COUNT(cc.id) FILTER (WHERE cc.status = 'FAILED')::int`;
const WA_BLOCKED_COUNT   = `COUNT(cc.id) FILTER (WHERE cc.status = 'BLOCKED')::int`;

// ─── Campaign reply attribution ──────────────────────────────────────────────
// Nothing links an inbound WhatsApp message back to a campaign: wa_messages
// and wa_conversations carry no campaign_id, so the only join available is
// phone + timing. A reply is therefore "an INBOUND message from this
// recipient's number, arriving after the campaign reached them and within
// WA_REPLY_WINDOW".
//
// The window is what stops a customer who messages the salon months later
// about something unrelated being counted as a reply to whatever campaign
// happened to be last. 24 hours matches WhatsApp's own customer-service
// window. Change it here and both the rate and the drill-down move together.
const WA_REPLY_WINDOW = `INTERVAL '24 hours'`;

// Phone numbers are compared digits-only: campaign contacts store E.164
// ('+919699409624') while conversation rows come from webhook payloads that
// have been seen without the '+'. Matching raw strings silently under-counts
// replies whenever the two disagree by a single character.
const PHONE_NORM = (col: string) => `regexp_replace(${col}, '\\D', '', 'g')`;

// Inbound messages for this salon, normalized ready to join against
// wa_campaign_contacts. Expects the salon id as $1, which every
// _build*Where in this file already puts there.
const WA_INBOUND_CTE = `
  inbound AS (
    SELECT ${PHONE_NORM("conv.contact_phone")} AS phone_norm, m.sent_at
    FROM wa_conversations conv
    JOIN wa_messages m ON m.conversation_id = conv.id
    WHERE conv.salon_id = $1 AND m.direction = 'INBOUND'
  )
`;

// Messages that actually went out. WA_SENT_COUNT above counts every ATTEMPT
// (it includes FAILED and BLOCKED, matching the WA Campaign report's notion of
// "sent"), which is the wrong denominator for a reply rate: a message that
// failed never reached a handset, so nobody could reply to it.
//
// This is not hypothetical — dev has a campaign whose 2 recipients both FAILED
// yet both happened to message the salon within the next 24h about something
// else. Counted naively that campaign reads "100% reply rate" off two messages
// that were never delivered.
const WA_REACHED_COUNT = `COUNT(cc.id) FILTER (WHERE cc.status IN ('SENT','DELIVERED','READ'))::int`;

// True when this contact replied inside the window. Correlated on cc, so it
// belongs inside an aggregate over wa_campaign_contacts. Gated on the same
// "actually went out" states as WA_REACHED_COUNT so numerator and denominator
// always describe the same set of messages.
const WA_REPLIED_PREDICATE = `
  cc.sent_at IS NOT NULL
  AND cc.status IN ('SENT','DELIVERED','READ')
  AND EXISTS (
    SELECT 1 FROM inbound i
    WHERE i.phone_norm = ${PHONE_NORM("cc.phone")}
      AND i.sent_at >= cc.sent_at
      AND i.sent_at < cc.sent_at + ${WA_REPLY_WINDOW}
  )
`;

const WA_REPLIED_COUNT = `COUNT(DISTINCT cc.id) FILTER (WHERE ${WA_REPLIED_PREDICATE})::int`;

// ─── Unbilled-appointment Bill Discount ──────────────────────────────────────
// Appointments with no sales row yet have no stored total, so a few reports
// estimate one from the raw appointment columns. These two snippets are the
// discount half of that estimate, kept scope-aware so the estimate agrees with
// what the bill will actually charge (pricing.engine.ts::computeBillTotals)
// about WHICH items a Bill Discount reduces.
//
// Deliberately still a coarser grain than the engine in one respect: the
// engine's percentage base is POST-tax (buckets + their exclusive GST), while
// these run pre-tax, because this query only has the single blended
// a.gst_percent to work with, not the per-bucket tax config. That
// approximation predates this and is unchanged here — only the bucket scope is
// being corrected.
//
// NULL discount_applies_to = legacy scope (percentage over everything except
// product; flat uncapped), matching the engine's undefined case exactly so a
// pre-feature appointment estimates the same way it was priced.
// "bill" scope is exclusive and means the whole items total, not a sum of
// ticked buckets — matched first so a stored ["bill"] never falls through to
// the per-bucket arithmetic below (which would score it as 0, no buckets set).
const _UNBILLED_DISCOUNTABLE_BASE = `(CASE WHEN a.discount_applies_to @> '"bill"'::jsonb THEN (
    COALESCE(it.service_total, 0)
  + COALESCE(it.package_total, 0)
  + COALESCE(it.membership_total, 0)
  + COALESCE(it.product_total, 0)
) ELSE (
    COALESCE(it.service_total, 0)
      * (CASE WHEN a.discount_applies_to IS NULL
                OR a.discount_applies_to @> '"service"'::jsonb THEN 1 ELSE 0 END)
  + COALESCE(it.package_total, 0)
      * (CASE WHEN a.discount_applies_to IS NULL
                OR a.discount_applies_to @> '"packages"'::jsonb THEN 1 ELSE 0 END)
  + COALESCE(it.membership_total, 0)
      * (CASE WHEN a.discount_applies_to IS NULL
                OR a.discount_applies_to @> '"membership"'::jsonb THEN 1 ELSE 0 END)
  + COALESCE(it.product_total, 0)
      * (CASE WHEN a.discount_applies_to IS NOT NULL
                AND a.discount_applies_to @> '"product"'::jsonb THEN 1 ELSE 0 END)
) END)`;

const _UNBILLED_MANUAL_DISCOUNT = `(
  CASE
    WHEN a.discount_type = 'percentage'
      THEN ${_UNBILLED_DISCOUNTABLE_BASE} * COALESCE(a.discount_value::numeric, 0) / 100
    WHEN a.discount_applies_to IS NULL
      THEN COALESCE(a.discount_value::numeric, 0)
    ELSE LEAST(COALESCE(a.discount_value::numeric, 0), ${_UNBILLED_DISCOUNTABLE_BASE})
  END
)`;

// ======================================================
// LEGACY REPORTS (dev) — free-standing helpers/interfaces used by the
// legacy reportsRepository methods below (mounted at /api/v1/reports).
// ======================================================

export interface ProductRevenueFilters {
    search?: string;
    from?: string;
    to?: string;
    category_id?: string;
    brand_id?: string;
    sales_person?: string;
    payment_mode?: string;
    page?: number;
    limit?: number;
}

const SALES_SUMMARY_ITEM_CTES = `
  WITH normalized_items AS (
    SELECT
      s.id AS sale_id,
      s.client_id,
      s.staff_id AS sale_staff_id,
      si.staff_id AS item_staff_id,
      CASE
        WHEN si.item_type = 'service' AND pm.package_id IS NOT NULL THEN 'package'
        ELSE si.item_type
      END AS item_type,
      COALESCE(
        pm.package_id,
        si.item_id::text,
        LOWER(COALESCE(pm.package_name, si.name, si.item_type))
      ) AS item_id,
      COALESCE(pm.package_name, si.name, 'Item') AS name,
      COALESCE(si.quantity, 1) AS quantity,
      COALESCE(si.unit_price::numeric, 0) AS unit_price,
      COALESCE(si.discount_amount::numeric, 0) AS discount_amount,
      COALESCE(si.total_price::numeric, 0) AS total_price
    FROM sales s
    JOIN sale_items si
      ON si.sale_id = s.id
    LEFT JOIN appointments a
      ON a.id = s.appointment_id
    LEFT JOIN LATERAL (
      SELECT
        NULLIF(pkg.value->>'package_id', '') AS package_id,
        COALESCE(NULLIF(pkg.value->>'name', ''), si.name, 'Package') AS package_name
      FROM jsonb_array_elements(COALESCE(a.package_items, '[]'::jsonb)) AS pkg(value)
      WHERE
        si.item_type = 'service'
        AND (
          NULLIF(pkg.value->>'package_id', '') = si.item_id::text
          OR (
            NULLIF(pkg.value->>'package_id', '') IS NULL
            AND LOWER(COALESCE(pkg.value->>'name', '')) = LOWER(COALESCE(si.name, ''))
            AND COALESCE(NULLIF(pkg.value->>'quantity', '')::int, 1) = COALESCE(si.quantity, 1)
            AND COALESCE(NULLIF(pkg.value->>'price', '')::numeric, 0) = COALESCE(si.unit_price::numeric, 0)
          )
        )
      LIMIT 1
    ) pm
      ON TRUE
  )
`;

// Was a title-text/null-client_id guess (predates the appointments.source
// column actually being populated) — every real calendar appointment with a
// client and no "walk" in its title fell through to 'Online' by default, so
// staff-booked appointments were miscounted as online bookings. Now reads the
// real tag: bookingsRepository.createAppointment() sets 'online_booking' for
// every public Online Booking submission, quick-sale checkout sets
// 'quick_sale' (a walk-in, per Quick Sale's own naming), and everything else
// is a staff-created calendar appointment — neither Walk-in nor Online, so it
// doesn't land in either of getAppointmentCards' two filtered counts.
const APPOINTMENT_SOURCE_SQL = `
  CASE a.source
    WHEN 'quick_sale' THEN 'Walk-in'
    WHEN 'online_booking' THEN 'Online'
    ELSE 'Calendar'
  END
`;

const APPOINTMENT_BASE_CTES = `
  WITH pay AS (
    SELECT
      p.appointment_id,
      COUNT(*) FILTER (WHERE p.status IN ('completed', 'partial', 'refunded')) AS pay_count,
      MAX(p.due_amount) FILTER (
        WHERE p.created_at = (
          SELECT MAX(p2.created_at)
          FROM payments p2
          WHERE p2.appointment_id = p.appointment_id
        )
      ) AS latest_due,
      MAX(p.payment_method) FILTER (
        WHERE p.created_at = (
          SELECT MAX(p2.created_at)
          FROM payments p2
          WHERE p2.appointment_id = p.appointment_id
        )
      ) AS latest_method,
      MAX(p.status) FILTER (
        WHERE p.created_at = (
          SELECT MAX(p2.created_at)
          FROM payments p2
          WHERE p2.appointment_id = p.appointment_id
        )
      ) AS latest_status
    FROM payments p
    GROUP BY p.appointment_id
  ),
  item_totals AS (
    SELECT
      a.id AS appointment_id,
      COALESCE((
        SELECT SUM(
          COALESCE(NULLIF(svc.value->>'total', '')::numeric,
            COALESCE(NULLIF(svc.value->>'price', '')::numeric, 0)
            *
            COALESCE(
              NULLIF(svc.value->>'qty', '')::numeric,
              NULLIF(svc.value->>'quantity', '')::numeric,
              1
            )
          )
        )
        FROM jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)
      ), 0) AS service_total,
      COALESCE((
        SELECT SUM(
          COALESCE(NULLIF(pkg.value->>'price', '')::numeric, 0)
          *
          COALESCE(
            NULLIF(pkg.value->>'qty', '')::numeric,
            NULLIF(pkg.value->>'quantity', '')::numeric,
            1
          )
        )
        FROM jsonb_array_elements(COALESCE(a.package_items, '[]'::jsonb)) AS pkg(value)
      ), 0) AS package_total,
      COALESCE((
        SELECT SUM(
          COALESCE(NULLIF(prod.value->>'price', '')::numeric, 0)
          *
          COALESCE(
            NULLIF(prod.value->>'qty', '')::numeric,
            NULLIF(prod.value->>'quantity', '')::numeric,
            1
          )
        )
        FROM jsonb_array_elements(COALESCE(a.product_items, '[]'::jsonb)) AS prod(value)
      ), 0) AS product_total,
      COALESCE((
        SELECT SUM(
          COALESCE(NULLIF(mem.value->>'price', '')::numeric, 0)
          *
          COALESCE(
            NULLIF(mem.value->>'qty', '')::numeric,
            NULLIF(mem.value->>'quantity', '')::numeric,
            1
          )
        )
        FROM jsonb_array_elements(COALESCE(a.membership_items, '[]'::jsonb)) AS mem(value)
      ), 0) AS membership_total
    FROM appointments a
  ),
  metrics AS (
    SELECT
      a.id,
      a.salon_id,
      a.client_id,
      a.staff_id,
      a.service_id,
      a.title,
      a.status,
      a.scheduled_at,
      a.duration_minutes,
      a.sale_id,
      a.created_at,
      a.services,
      a.package_items,
      a.product_items,
      a.membership_items,
      a.discount_value,
      a.discount_type,
      a.ex_charges,
      a.tip_amount,
      a.gst_percent,
      CASE
        WHEN pay.latest_status = 'refunded' OR s.status = 'refunded'
        THEN 'refunded'
        WHEN pay.pay_count > 0 AND COALESCE(pay.latest_due, 1) = 0
        THEN 'paid'
        WHEN pay.pay_count > 0
        THEN 'partial'
        ELSE 'unpaid'
      END AS payment_state,
      COALESCE(pay.latest_method, UPPER(COALESCE(s.payment_method, 'N/A'))) AS payment_method,
      COALESCE(
        s.total_amount::numeric,
        ROUND(
          (
            CASE
              WHEN COALESCE(it.service_total, 0)
                 + COALESCE(it.package_total, 0)
                 + COALESCE(it.product_total, 0)
                 + COALESCE(it.membership_total, 0) = 0
              THEN 0
              ELSE
                (
                  COALESCE(it.service_total, 0)
                  + COALESCE(it.package_total, 0)
                  + COALESCE(it.product_total, 0)
                  + COALESCE(it.membership_total, 0)
                )
                -
                ${_UNBILLED_MANUAL_DISCOUNT}
                + COALESCE(a.ex_charges::numeric, 0) + COALESCE(a.travel_charge::numeric, 0)
                + (
                  (
                    (
                      COALESCE(it.service_total, 0)
                      + COALESCE(it.package_total, 0)
                      + COALESCE(it.product_total, 0)
                      + COALESCE(it.membership_total, 0)
                    )
                    -
                    ${_UNBILLED_MANUAL_DISCOUNT}
                    + COALESCE(a.ex_charges::numeric, 0) + COALESCE(a.travel_charge::numeric, 0)
                  ) * COALESCE(a.gst_percent::numeric, 0) / 100
                )
                -- tip_amount deliberately excluded — never part of the bill
                -- total/revenue, same rule pricing.engine.ts's withCharges
                -- and sales.repository.ts's total now both enforce
                -- unconditionally. This fallback previously added it
                -- unconditionally too, inconsistent with even the old
                -- "Add Tip to Salon" toggle everywhere else.
            END
          ),
          2
        )
      ) AS appointment_amount,
      ${APPOINTMENT_SOURCE_SQL} AS booking_source
    FROM appointments a
    LEFT JOIN sales s
      ON s.appointment_id = a.id
    LEFT JOIN pay
      ON pay.appointment_id = a.id
    LEFT JOIN item_totals it
      ON it.appointment_id = a.id
  )
`;

const SERVICE_REMINDER_BASE_CTES = `
  WITH reminder_logs AS (
    SELECT
      l.id,
      l.salon_id,
      l.client_id,
      l.reference_id,
      l.reference_type,
      l.event_type,
      l.template_name,
      l.status AS log_status,
      -- Converted to IST once, here at the source, so every downstream
      -- TO_CHAR/DATE_TRUNC/DATE() on message_at or reminder_date (several
      -- call sites below) inherits correct IST semantics without needing
      -- its own AT TIME ZONE — wa_automation_logs' sent_at/delivered_at/
      -- read_at/created_at are all timestamptz, formatted in the UTC session
      -- otherwise (see config/database.ts).
      COALESCE(l.read_at, l.delivered_at, l.sent_at, l.created_at) AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata') AS message_at,
      DATE(COALESCE(l.sent_at, l.created_at) AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')) AS reminder_date,
      l.sent_at,
      l.delivered_at,
      l.read_at,
      l.created_at
    FROM wa_automation_logs l
    WHERE
      l.salon_id = $1
      AND l.event_type IN ('service_reminder_24h', 'package_appointment_reminder_24h')
      AND DATE(COALESCE(l.sent_at, l.created_at)) >= $2
      AND DATE(COALESCE(l.sent_at, l.created_at)) <= $3
  ),
  normalized AS (
    SELECT
      rl.id,
      a.id AS appointment_id,
      rl.salon_id,
      COALESCE(a.client_id, rl.client_id) AS client_id,
      a.staff_id,
      a.scheduled_at,
      rl.message_at,
      rl.reminder_date,
      DATE(a.scheduled_at) AS follow_up_date,
      rl.reference_type,
      rl.event_type,
      rl.template_name,
      c.full_name AS customer_name,
      COALESCE(c.phone_number, '') AS mobile,
      COALESCE(
        NULLIF(svc.value->>'name', ''),
        sv.name,
        'Unknown'
      ) AS service_name,
      COALESCE(
        CONCAT_WS(' ', st.first_name, st.last_name),
        st.first_name,
        'Unknown'
      ) AS staff_name,
      rl.log_status,
      COALESCE(
        NULLIF(svc.value->>'service_id', ''),
        a.service_id::text,
        LOWER(COALESCE(NULLIF(svc.value->>'name', ''), sv.name, 'unknown'))
      ) AS service_key
    FROM reminder_logs rl
    LEFT JOIN appointments a
      ON a.id::text = rl.reference_id
    LEFT JOIN LATERAL jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)
      ON TRUE
    LEFT JOIN services sv
      ON sv.id = COALESCE(
        NULLIF(svc.value->>'service_id', '')::uuid,
        a.service_id
      )
    LEFT JOIN clients c
      ON c.id = COALESCE(a.client_id, rl.client_id)
    LEFT JOIN staff st
      ON st.id = a.staff_id
  ),
  enriched AS (
    SELECT
      n.*,
      nv.next_visit_at,
      COUNT(*) OVER (
      PARTITION BY n.client_id, n.service_key
      ) AS visits
    FROM normalized n
    LEFT JOIN LATERAL (
      SELECT MIN(n2.scheduled_at) AS next_visit_at
      FROM normalized n2
      WHERE
        n2.client_id = n.client_id
        AND n2.service_key = n.service_key
        AND n2.scheduled_at > n.scheduled_at
    ) nv
      ON TRUE
  ),
  filtered AS (
    SELECT
      e.*,
      CASE
        WHEN e.log_status = 'READ' THEN 'Completed'
        WHEN e.log_status = 'QUEUED' THEN 'Pending'
        WHEN e.log_status IN ('FAILED', 'SKIPPED') THEN 'Expired'
        ELSE 'Sent'
      END AS status
    FROM enriched e
  ),
  reminder_counts AS (
    SELECT
      client_id,
      COUNT(*) FILTER (WHERE status = 'Completed') AS completed_reminders
    FROM filtered
    GROUP BY client_id
  )
`;

const BALANCE_RECEIVED_PAYMENT_MODE_SQL = `
  CASE
    WHEN LOWER(COALESCE(payment_method_raw, '')) = 'cash' THEN 'Cash'
    WHEN LOWER(COALESCE(payment_method_raw, '')) = 'card' THEN 'Card'
    WHEN LOWER(COALESCE(payment_method_raw, '')) = 'upi' THEN 'UPI'
    WHEN LOWER(COALESCE(payment_method_raw, '')) = 'wallet' THEN 'Wallet'
    WHEN LOWER(COALESCE(payment_method_raw, '')) IN ('bank', 'bank_transfer', 'split') THEN 'Bank'
    WHEN LOWER(COALESCE(payment_method_raw, '')) = 'gift_card' THEN 'Wallet'
    ELSE INITCAP(REPLACE(COALESCE(payment_method_raw, 'N/A'), '_', ' '))
  END
`;

const DAY_WISE_BASE_CTES = `
  WITH filtered_sales AS (
    SELECT *
    FROM sales
    WHERE
      salon_id = $1
      AND LOWER(COALESCE(status::text, '')) = 'completed'
      AND DATE(created_at) >= $4
      AND DATE(created_at) <= $3
  ),
  payment_rollup AS (
    SELECT
      p.appointment_id,
      COALESCE(SUM(p.paid_amount) FILTER (
        WHERE LOWER(COALESCE(p.status, '')) IN ('partial', 'completed')
      ), 0)::numeric AS total_paid,
      COALESCE(MAX(p.due_amount) FILTER (
        WHERE p.created_at = (
          SELECT MAX(p2.created_at)
          FROM payments p2
          WHERE p2.appointment_id = p.appointment_id
        )
      ), 0)::numeric AS latest_due,
      MAX(p.payment_method) FILTER (
        WHERE p.created_at = (
          SELECT MAX(p2.created_at)
          FROM payments p2
          WHERE p2.appointment_id = p.appointment_id
        )
      ) AS latest_method
    FROM payments p
    WHERE p.appointment_id IS NOT NULL
    GROUP BY p.appointment_id
  ),
  sale_item_rollup AS (
    SELECT
      si.sale_id,
      COALESCE(SUM(
        COALESCE(si.unit_price::numeric, 0)
        *
        COALESCE(si.quantity, 1)
      ), 0) AS gross_amount,
      COALESCE(SUM(COALESCE(si.discount_amount::numeric, 0)), 0) AS discount_amount,
      COALESCE(SUM(CASE WHEN si.item_type = 'service' THEN COALESCE(si.quantity, 1) ELSE 0 END), 0) AS service_count,
      COALESCE(SUM(CASE WHEN si.item_type = 'product' THEN COALESCE(si.quantity, 1) ELSE 0 END), 0) AS product_count,
      COALESCE(
        STRING_AGG(
          CASE
            WHEN si.item_type = 'service'
            THEN CONCAT(si.name, ' x', COALESCE(si.quantity, 1))
          END,
          ', ' ORDER BY si.created_at, si.name
        ),
        ''
      ) AS services,
      COALESCE(
        STRING_AGG(
          CASE
            WHEN si.item_type = 'product'
            THEN CONCAT(si.name, ' x', COALESCE(si.quantity, 1))
          END,
          ', ' ORDER BY si.created_at, si.name
        ),
        ''
      ) AS products
    FROM sale_items si
    JOIN filtered_sales fs
      ON fs.id = si.sale_id
    GROUP BY si.sale_id
  ),
  appointment_item_rollup AS (
    SELECT
      a.id AS appointment_id,
      COALESCE((
        SELECT SUM(
          COALESCE(NULLIF(svc.value->>'total', '')::numeric,
            COALESCE(NULLIF(svc.value->>'price', '')::numeric, 0)
            *
            COALESCE(
              NULLIF(svc.value->>'qty', '')::numeric,
              NULLIF(svc.value->>'quantity', '')::numeric,
              1
            )
          )
        )
        FROM jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)
      ), 0) AS service_gross_amount,
      COALESCE((
        SELECT SUM(
          COALESCE(NULLIF(prod.value->>'price', '')::numeric, 0)
          *
          COALESCE(
            NULLIF(prod.value->>'qty', '')::numeric,
            NULLIF(prod.value->>'quantity', '')::numeric,
            1
          )
        )
        FROM jsonb_array_elements(COALESCE(a.product_items, '[]'::jsonb)) AS prod(value)
      ), 0) AS product_gross_amount,
      COALESCE((
        SELECT SUM(
          COALESCE(
            NULLIF(svc.value->>'qty', '')::numeric,
            NULLIF(svc.value->>'quantity', '')::numeric,
            1
          )
        )
        FROM jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)
      ), 0) AS service_count,
      COALESCE((
        SELECT SUM(
          COALESCE(
            NULLIF(prod.value->>'qty', '')::numeric,
            NULLIF(prod.value->>'quantity', '')::numeric,
            1
          )
        )
        FROM jsonb_array_elements(COALESCE(a.product_items, '[]'::jsonb)) AS prod(value)
      ), 0) AS product_count,
      COALESCE((
        SELECT STRING_AGG(
          CONCAT(
            COALESCE(NULLIF(svc.value->>'name', ''), 'Service'),
            ' x',
            COALESCE(
              NULLIF(svc.value->>'qty', '')::int,
              NULLIF(svc.value->>'quantity', '')::int,
              1
            )
          ),
          ', ' ORDER BY COALESCE(NULLIF(svc.value->>'name', ''), 'Service')
        )
        FROM jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)
      ), '') AS services,
      COALESCE((
        SELECT STRING_AGG(
          CONCAT(
            COALESCE(NULLIF(prod.value->>'name', ''), 'Product'),
            ' x',
            COALESCE(
              NULLIF(prod.value->>'qty', '')::int,
              NULLIF(prod.value->>'quantity', '')::int,
              1
            )
          ),
          ', ' ORDER BY COALESCE(NULLIF(prod.value->>'name', ''), 'Product')
        )
        FROM jsonb_array_elements(COALESCE(a.product_items, '[]'::jsonb)) AS prod(value)
      ), '') AS products
    FROM appointments a
    JOIN filtered_sales fs
      ON fs.appointment_id = a.id
  ),
  appointment_staff_rollup AS (
    SELECT
      a.id AS appointment_id,
      COALESCE((
        SELECT STRING_AGG(
          DISTINCT COALESCE(NULLIF(TRIM(COALESCE(svc.value->>'staff_name', '')), ''), 'Unknown'),
          ', ' ORDER BY COALESCE(NULLIF(TRIM(COALESCE(svc.value->>'staff_name', '')), ''), 'Unknown')
        )
        FROM jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)
      ), '') AS service_staff_names,
      COALESCE(
        NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), ''),
        'Unknown'
      ) AS fallback_staff_name
    FROM appointments a
    JOIN filtered_sales fs
      ON fs.appointment_id = a.id
    LEFT JOIN staff st
      ON st.id = a.staff_id
  ),
  sale_staff_rollup AS (
    SELECT
      staff_lines.sale_id,
      COALESCE(
        STRING_AGG(DISTINCT staff_lines.staff_name, ', ' ORDER BY staff_lines.staff_name),
        'Unknown'
      ) AS staff_names
    FROM (
      SELECT
        s.id AS sale_id,
        COALESCE(
          NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), ''),
          'Unknown'
        ) AS staff_name
      FROM filtered_sales s
      LEFT JOIN sale_items si
        ON si.sale_id = s.id
      LEFT JOIN staff st
        ON st.id = COALESCE(si.staff_id, s.staff_id)
    ) staff_lines
    GROUP BY staff_lines.sale_id
  ),
  sales_base AS (
    SELECT
      s.id,
      s.salon_id,
      s.client_id,
      s.appointment_id,
      s.created_at,
      DATE(s.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')) AS sale_day,
      s.invoice_number AS invoice_no,
      COALESCE(c.full_name, 'Walk-in Client') AS customer_name,
      COALESCE(c.phone_number, '') AS mobile,
      COALESCE(
        ssr.staff_names,
        NULLIF(asr.service_staff_names, ''),
        asr.fallback_staff_name,
        NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), ''),
        'Unknown'
      ) AS staff_name,
      COALESCE(NULLIF(sir.services, ''), air.services, '') AS services,
      COALESCE(NULLIF(sir.products, ''), air.products, '') AS products,
      COALESCE(
        NULLIF(sir.gross_amount, 0),
        NULLIF(COALESCE(air.service_gross_amount, 0) + COALESCE(air.product_gross_amount, 0), 0),
        COALESCE(s.subtotal::numeric, 0)
      ) AS gross_amount,
      COALESCE(s.discount_amount::numeric, COALESCE(sir.discount_amount, 0), 0) AS discount_amount,
      COALESCE(s.tax_amount::numeric, 0) AS tax_amount,
      COALESCE(s.total_amount::numeric, 0) AS net_amount,
      CASE
        WHEN s.appointment_id IS NOT NULL AND COALESCE(pr.total_paid, 0) > 0
        THEN COALESCE(pr.total_paid, 0)
        ELSE COALESCE(s.total_amount::numeric, 0)
      END AS collected_amount,
      CASE
        WHEN s.appointment_id IS NOT NULL
        THEN GREATEST(COALESCE(pr.latest_due, 0), 0)
        ELSE 0::numeric
      END AS pending_amount,
      LOWER(COALESCE(pr.latest_method, s.payment_method, 'other')) AS payment_method_raw,
      COALESCE(s.notes, '') AS notes,
      'Completed'::text AS status
    FROM filtered_sales s
    LEFT JOIN appointments a
      ON a.id = s.appointment_id
    LEFT JOIN clients c
      ON c.id = s.client_id
    LEFT JOIN payment_rollup pr
      ON pr.appointment_id = s.appointment_id
    LEFT JOIN sale_item_rollup sir
      ON sir.sale_id = s.id
    LEFT JOIN appointment_item_rollup air
      ON air.appointment_id = s.appointment_id
    LEFT JOIN sale_staff_rollup ssr
      ON ssr.sale_id = s.id
    LEFT JOIN appointment_staff_rollup asr
      ON asr.appointment_id = s.appointment_id
    LEFT JOIN staff st
      ON st.id = s.staff_id
    WHERE
      1 = 1
  ),
  normalized_sales AS (
    SELECT
      sb.*,
      CASE
        WHEN LOWER(COALESCE(sb.payment_method_raw, '')) = 'cash' THEN 'Cash'
        WHEN LOWER(COALESCE(sb.payment_method_raw, '')) = 'card' THEN 'Card'
        WHEN LOWER(COALESCE(sb.payment_method_raw, '')) = 'upi' THEN 'UPI'
        WHEN LOWER(COALESCE(sb.payment_method_raw, '')) = 'wallet' THEN 'Wallet'
        WHEN LOWER(COALESCE(sb.payment_method_raw, '')) IN ('bank', 'bank_transfer', 'split') THEN 'Bank'
        WHEN LOWER(COALESCE(sb.payment_method_raw, '')) = 'tabby' THEN 'Tabby'
        ELSE 'Other'
      END AS payment_mode
    FROM sales_base sb
  ),
  current_sales AS (
    SELECT *
    FROM normalized_sales
    WHERE sale_day >= $2 AND sale_day <= $3
  ),
  previous_sales AS (
    SELECT *
    FROM normalized_sales
    WHERE sale_day >= $4 AND sale_day <= $5
  ),
  appointments_base AS (
    SELECT
      a.id,
      a.salon_id,
      a.client_id,
      DATE(a.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')) AS appointment_day
    FROM appointments a
    WHERE
      a.salon_id = $1
      AND DATE(a.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')) >= $4
      AND DATE(a.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')) <= $3
  ),
  current_appointments AS (
    SELECT *
    FROM appointments_base
    WHERE appointment_day >= $2 AND appointment_day <= $3
  ),
  previous_appointments AS (
    SELECT *
    FROM appointments_base
    WHERE appointment_day >= $4 AND appointment_day <= $5
  ),
  staff_productivity_base AS (
    SELECT
      DATE(s.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')) AS sale_day,
      COALESCE(
        NULLIF(asr.service_staff_names, ''),
        asr.fallback_staff_name,
        NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), ''),
        'Unknown'
      ) AS staff_name,
      COALESCE(SUM(COALESCE(si.total_price::numeric, 0)), 0) AS revenue,
      COUNT(DISTINCT s.appointment_id) FILTER (
        WHERE s.appointment_id IS NOT NULL
      ) AS appointments,
      COALESCE(SUM(CASE WHEN si.item_type = 'service' THEN COALESCE(si.quantity, 1) ELSE 0 END), 0) AS services
    FROM filtered_sales s
    JOIN sale_items si
      ON si.sale_id = s.id
    LEFT JOIN appointment_staff_rollup asr
      ON asr.appointment_id = s.appointment_id
    LEFT JOIN staff st
      ON st.id = COALESCE(si.staff_id, s.staff_id)
    WHERE
      1 = 1
    GROUP BY
      DATE(s.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')),
      COALESCE(
        NULLIF(asr.service_staff_names, ''),
        asr.fallback_staff_name,
        NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), ''),
        'Unknown'
      )
  ),
  current_staff_productivity AS (
    SELECT
      staff_name,
      COALESCE(SUM(revenue), 0) AS revenue,
      COALESCE(SUM(appointments), 0) AS appointments,
      COALESCE(SUM(services), 0) AS services
    FROM staff_productivity_base
    WHERE sale_day >= $2 AND sale_day <= $3
    GROUP BY staff_name
  )
`;

const buildDayWiseContext = (filters: {
  from?: string;
  to?: string;
  search?: string;
  page?: number;
  limit?: number;
  sort_by?: string;
  sort_order?: "asc" | "desc";
}) => {
  const from = filters.from ?? new Date().toISOString().slice(0, 10);
  const to = filters.to ?? from;
  const fromDate = new Date(`${from}T00:00:00.000Z`);
  const toDate = new Date(`${to}T00:00:00.000Z`);
  const diffDays = Math.max(
    1,
    Math.floor((toDate.getTime() - fromDate.getTime()) / (1000 * 60 * 60 * 24)) + 1
  );

  const prevToDate = new Date(fromDate);
  prevToDate.setUTCDate(prevToDate.getUTCDate() - 1);

  const prevFromDate = new Date(prevToDate);
  prevFromDate.setUTCDate(prevFromDate.getUTCDate() - diffDays + 1);

  return {
    from,
    to,
    diffDays,
    prevFrom: prevFromDate.toISOString().slice(0, 10),
    prevTo: prevToDate.toISOString().slice(0, 10),
  };
};

const buildCouponRedemptionBase = (
  salonId: string,
  filters: {
    from?: string;
    to?: string;
  }
) => {
  const values: any[] = [salonId];
  const where = [
    "s.salon_id = $1",
    "COALESCE(NULLIF(TRIM(s.coupon_code), ''), '') <> ''",
    "s.status IN ('completed', 'refunded')",
  ];

  let index = 2;

  if (filters.from) {
    where.push(`DATE(s.created_at) >= $${index}`);
    values.push(filters.from);
    index++;
  }

  if (filters.to) {
    where.push(`DATE(s.created_at) <= $${index}`);
    values.push(filters.to);
    index++;
  }

  const ctes = `
    WITH coupon_sales AS (
      SELECT
        s.id AS sale_id,
        NULLIF(s.invoice_number, '') AS invoice_no,
        UPPER(TRIM(s.coupon_code)) AS coupon_code,
        COALESCE(cp.type, 'flat') AS coupon_type,
        COALESCE(cp.value, 0)::numeric AS coupon_value,
        COALESCE(c.full_name, 'Walk-in Client') AS customer_name,
        COALESCE(c.phone_number, '') AS mobile,
        COALESCE(s.subtotal::numeric, 0) AS order_amount,
        COALESCE(s.discount_amount::numeric, 0) AS discount_amount,
        COALESCE(s.total_amount::numeric, 0) AS net_amount,
        UPPER(COALESCE(s.payment_method, 'N/A')) AS payment_method,
        COALESCE(
          NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), ''),
          'Unknown'
        ) AS staff_name,
        -- Left as a real timestamptz (not converted here) — this alias is
        -- also returned raw to the JS layer as usedAt further down; a
        -- "timestamp without time zone" (what AT TIME ZONE would produce)
        -- gets parsed by node-postgres using the server process's local
        -- clock, not IST, which would silently corrupt that field depending
        -- on the server's OS timezone. TO_CHAR/DATE_TRUNC call sites below
        -- apply the IST conversion locally instead, since their output is
        -- SQL-formatted text/dates, not a raw value handed back to JS.
        s.created_at AS used_at,
        INITCAP(COALESCE(s.status::text, 'completed')) AS status,
        c.id AS client_id
      FROM sales s
      LEFT JOIN clients c
        ON c.id = s.client_id
      LEFT JOIN staff st
        ON st.id = s.staff_id
      LEFT JOIN LATERAL (
        SELECT cpn.*
        FROM coupons cpn
        WHERE
          UPPER(cpn.code) = UPPER(TRIM(s.coupon_code))
          AND (cpn.salon_id = s.salon_id OR cpn.salon_id IS NULL)
        ORDER BY
          CASE WHEN cpn.salon_id = s.salon_id THEN 0 ELSE 1 END,
          cpn.created_at DESC
        LIMIT 1
      ) cp
        ON TRUE
      WHERE ${where.join(" AND ")}
    )
  `;

  return { values, ctes };
};

const buildProductRevenueSourceQuery = (
  salonId: string,
  filters: ProductRevenueFilters
) => {
  const values: any[] = [salonId];
  const saleWhere = [
    "s.salon_id = $1",
    "s.status IN ('draft', 'completed', 'refunded')",
    "si.item_type = 'product'",
  ];
  const appointmentWhere = [
    "a.salon_id = $1",
    "NOT EXISTS (SELECT 1 FROM sales sx WHERE sx.appointment_id = a.id)",
    "LOWER(COALESCE(a.status::text, '')) NOT IN ('cancelled', 'no-show')",
  ];

  let index = 2;

  if (filters.from) {
    saleWhere.push(`DATE(s.created_at) >= $${index}`);
    appointmentWhere.push(`DATE(a.created_at) >= $${index}`);
    values.push(filters.from);
    index++;
  }

  if (filters.to) {
    saleWhere.push(`DATE(s.created_at) <= $${index}`);
    appointmentWhere.push(`DATE(a.created_at) <= $${index}`);
    values.push(filters.to);
    index++;
  }

  const outerWhere: string[] = ["1=1"];

  if (filters.search) {
    outerWhere.push(`(
      pr.product_name ILIKE $${index}
      OR COALESCE(pr.barcode, '') ILIKE $${index}
    )`);
    values.push(`%${filters.search}%`);
    index++;
  }

  if (filters.brand_id) {
    outerWhere.push(`pr.brand_id = $${index}`);
    values.push(filters.brand_id);
    index++;
  }

  if (filters.category_id) {
    outerWhere.push(`pr.category_id = $${index}`);
    values.push(filters.category_id);
    index++;
  }

  if (filters.sales_person) {
    outerWhere.push(`COALESCE(pr.sales_person, '') ILIKE $${index}`);
    values.push(`%${filters.sales_person}%`);
    index++;
  }

  if (filters.payment_mode) {
    outerWhere.push(`UPPER(COALESCE(pr.payment_method, '')) = UPPER($${index})`);
    values.push(filters.payment_mode);
    index++;
  }

  return {
    values,
    whereClause: outerWhere.join(" AND "),
    ctes: `
      ${APPOINTMENT_BASE_CTES},
      sale_product_rows AS (
        SELECT
          p.id,
          p.brand_id,
          p.category_id,
          COALESCE(p.name, si.name, 'Product') AS product_name,
          COALESCE(p.barcode, '') AS barcode,
          COALESCE(pb.name, 'Unassigned') AS brand_name,
          COALESCE(pc.name, 'Unassigned') AS category_name,
          COALESCE(si.quantity, 1) AS quantity,
          COALESCE(si.unit_price::numeric, 0) AS unit_price,
          COALESCE(si.discount_amount::numeric, 0) AS discount,
          COALESCE(si.total_price::numeric, 0) AS total_price,
          COALESCE(p.supply_price, 0)::numeric AS supply_price,
          CASE
            WHEN COALESCE(
              NULLIF(apm.staff_name, ''),
              TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))),
              ''
            ) = ''
            THEN '-'
            ELSE COALESCE(
              NULLIF(apm.staff_name, ''),
              TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, '')))
            )
          END AS sales_person,
          'Sale'::text AS source,
          s.created_at AS sale_date,
          UPPER(COALESCE(m.payment_method, s.payment_method, 'N/A')) AS payment_method,
          CASE
            WHEN m.id IS NOT NULL THEN INITCAP(COALESCE(m.payment_state, 'unpaid'))
            WHEN LOWER(COALESCE(s.status::text, '')) = 'completed' THEN 'Paid'
            WHEN LOWER(COALESCE(s.status::text, '')) = 'draft' THEN 'Pending'
            WHEN LOWER(COALESCE(s.status::text, '')) = 'refunded' THEN 'Refunded'
            ELSE INITCAP(COALESCE(s.status::text, 'pending'))
          END AS payment_status
        FROM sale_items si
        INNER JOIN sales s
          ON s.id = si.sale_id
        LEFT JOIN metrics m
          ON m.id = s.appointment_id
        LEFT JOIN appointments a
          ON a.id = s.appointment_id
        INNER JOIN products p
          ON p.id = si.item_id
        LEFT JOIN product_brands pb
          ON pb.id = p.brand_id
        LEFT JOIN service_categories pc
          ON pc.id = p.category_id
        LEFT JOIN LATERAL (
          SELECT
            NULLIF(TRIM(COALESCE(prod.value->>'staff_name', '')), '') AS staff_name
          FROM jsonb_array_elements(COALESCE(a.product_items, '[]'::jsonb)) AS prod(value)
          WHERE
            NULLIF(prod.value->>'product_id', '') = si.item_id::text
            OR (
              LOWER(COALESCE(prod.value->>'name', '')) = LOWER(COALESCE(p.name, si.name, ''))
              AND COALESCE(NULLIF(prod.value->>'quantity', '')::int, NULLIF(prod.value->>'qty', '')::int, 1) = COALESCE(si.quantity, 1)
              AND COALESCE(NULLIF(prod.value->>'price', '')::numeric, 0) = COALESCE(si.unit_price::numeric, 0)
            )
          LIMIT 1
        ) apm
          ON TRUE
        LEFT JOIN staff st
          ON st.id = COALESCE(si.staff_id, a.staff_id, s.staff_id)
        WHERE ${saleWhere.join(" AND ")}
      ),
      appointment_product_rows AS (
        SELECT
          p.id,
          p.brand_id,
          p.category_id,
          COALESCE(p.name, NULLIF(prod.value->>'name', ''), 'Product') AS product_name,
          COALESCE(p.barcode, '') AS barcode,
          COALESCE(pb.name, 'Unassigned') AS brand_name,
          COALESCE(pc.name, 'Unassigned') AS category_name,
          COALESCE(NULLIF(prod.value->>'quantity', '')::int, NULLIF(prod.value->>'qty', '')::int, 1) AS quantity,
          COALESCE(NULLIF(prod.value->>'price', '')::numeric, 0) AS unit_price,
          0::numeric AS discount,
          COALESCE(NULLIF(prod.value->>'price', '')::numeric, 0)
            * COALESCE(NULLIF(prod.value->>'quantity', '')::int, NULLIF(prod.value->>'qty', '')::int, 1) AS total_price,
          COALESCE(p.supply_price, 0)::numeric AS supply_price,
          CASE
            WHEN COALESCE(
              NULLIF(TRIM(COALESCE(prod.value->>'staff_name', '')), ''),
              TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))),
              ''
            ) = ''
            THEN '-'
            ELSE COALESCE(
              NULLIF(TRIM(COALESCE(prod.value->>'staff_name', '')), ''),
              TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, '')))
            )
          END AS sales_person,
          'Appointment'::text AS source,
          a.created_at AS sale_date,
          UPPER(COALESCE(m.payment_method, 'N/A')) AS payment_method,
          INITCAP(COALESCE(m.payment_state, 'unpaid')) AS payment_status
        FROM appointments a
        INNER JOIN metrics m
          ON m.id = a.id
        CROSS JOIN LATERAL jsonb_array_elements(COALESCE(a.product_items, '[]'::jsonb)) AS prod(value)
        LEFT JOIN LATERAL (
          SELECT pr.*
          FROM products pr
          WHERE
            pr.id::text = NULLIF(prod.value->>'product_id', '')
            OR (
              NULLIF(prod.value->>'product_id', '') IS NULL
              AND LOWER(pr.name) = LOWER(COALESCE(prod.value->>'name', ''))
            )
          LIMIT 1
        ) p
          ON TRUE
        LEFT JOIN product_brands pb
          ON pb.id = p.brand_id
        LEFT JOIN service_categories pc
          ON pc.id = p.category_id
        LEFT JOIN staff st
          ON st.id = COALESCE(NULLIF(prod.value->>'staff_id', '')::uuid, a.staff_id)
        WHERE ${appointmentWhere.join(" AND ")}
      ),
      product_rows AS (
        SELECT * FROM sale_product_rows
        UNION ALL
        SELECT * FROM appointment_product_rows
      )
    `,
  };
};

// Stock expressed in the same unit that supply_price/retail_price are quoted
// in, for valuation only.
//
// products.amount is the canonical stock in BASE units (ml/g/pcs) — a 1000 ml
// bottle with 1.4 bottles left stores amount = 1400. But supply_price and
// retail_price are per PACKAGE (₹1000 for that 1000 ml bottle), not per ml.
// Multiplying the two directly mixes units and overstates value by exactly
// bottle_size — that's how a ₹1,400 shelf of shampoo reported as ₹14,00,000.
//
// Deliberately NOT the CEIL(...) bottle count used for the Consumable
// Inventory "Product Quantity" column: that answers "how many bottles are on
// the shelf" (1.4 → 2), whereas value wants the real fraction remaining
// (1.4 bottles → ₹1,400). Products with no bottle_size are already counted in
// the unit they're priced in, so they pass through untouched.
const STOCK_IN_PRICING_UNITS_SQL = `
  CASE WHEN p.bottle_size IS NOT NULL AND p.bottle_size > 0
       THEN COALESCE(p.amount, 0) / p.bottle_size
       ELSE COALESCE(p.amount, 0)
  END`;

const UNIT_COST_SQL = `COALESCE(NULLIF(p.supply_price, 0), p.retail_price, 0)`;

// Low stock in these reports uses the shared rule in inventory/low-stock.sql.ts:
// stock (base units) <= Low Stock Alert Product Quantity × Unit Size.

// ── Campaign eligibility for the All Clients report ───────────────────────────
// One definition, used by the stat card, the per-row flag and (via that flag)
// the Send Campaign modal's recipient list, so the three can never disagree:
// a client can be messaged when they are active, not blocked, and have a usable
// phone (>= 7 digits in phone_number — a bare country code like "+91" is not a
// phone). The phone is normalised exactly as SendCampaignModal's cleanPhone()
// does (strip spaces/dashes/dots/brackets; leading 0 -> +91; no "+" -> +91) so
// "same number on two clients" is detected on the value that is actually sent.
const ALL_CLIENTS_CAMPAIGN_RAW_PHONE_SQL = `REGEXP_REPLACE(TRIM(CONCAT(COALESCE(c.phone_country_code, ''), ' ', COALESCE(c.phone_number, ''))), '[[:space:]().-]', '', 'g')`;
const ALL_CLIENTS_CAMPAIGN_PHONE_SQL = `(CASE
    WHEN ${ALL_CLIENTS_CAMPAIGN_RAW_PHONE_SQL} LIKE '0%' THEN '+91' || SUBSTRING(${ALL_CLIENTS_CAMPAIGN_RAW_PHONE_SQL} FROM 2)
    WHEN ${ALL_CLIENTS_CAMPAIGN_RAW_PHONE_SQL} LIKE '+%' THEN ${ALL_CLIENTS_CAMPAIGN_RAW_PHONE_SQL}
    ELSE '+91' || ${ALL_CLIENTS_CAMPAIGN_RAW_PHONE_SQL}
  END)`;
const ALL_CLIENTS_CAMPAIGN_ELIGIBLE_SQL = `(c.is_active = true AND c.is_blocked = false
    AND LENGTH(REGEXP_REPLACE(COALESCE(c.phone_number, ''), '[^0-9]', '', 'g')) >= 7)`;

// ======================================================
// SALES SUMMARY REPORT (independent report API)
// POST /api/report/sales-summary — reads sales/sale_items/payments directly.
// Never calls the Appointment API/service; appointments is only ever JOINed
// (via sales.appointment_id) for wallet/reward context that lives on payments.
// ======================================================

// Shared by every Sales Summary graph-page query — same shape
// getSalesSummaryReportStats/Rows already take, minus page/limit/is_export
// (nothing here paginates; each groups the WHOLE filtered set by something).
type SalesSummaryChartFilters = {
  start_date?: string; end_date?: string; staff_id?: string; staff_ids?: string[];
  search?: string; status?: string; category_id?: string; category_ids?: string[];
  payment_mode?: string; payment_modes?: string[];
  item_type?: string; item_types?: string[];
  service_id?: string; service_ids?: string[];
  payment_status?: string; payment_statuses?: string[];
  include_gst?: boolean;
};

// The status an appointment really has right now, for the appointment reports. A booking that is still "booked" after its end time is a
// No Show: the calendar already shows it that way (appointments.service deriveDisplayStatus), but the background sweep that writes
// "no-show" into the table only runs now and then, so reading the raw column showed those bookings as "Booked" and the No Show filter
// missed them. The older "no_show" spelling in the enum counts as the same status.
// Home Service filter: "yes" -> home visits only, "no" -> everything else, anything else -> no filter. The text is fixed, never user input.
// Needs the appointment alias `a`; a sale with no booking has a NULL `a`, so it counts as a salon visit.
function homeServiceSql(value: unknown): string | null {
  if (value === "yes") return "COALESCE(a.is_home_service, FALSE) = TRUE";
  if (value === "no") return "COALESCE(a.is_home_service, FALSE) = FALSE";
  return null;
}

const EFFECTIVE_APPT_STATUS_SQL = `(CASE
    WHEN a.status::text = 'no_show' THEN 'no-show'
    WHEN a.status::text = 'booked' AND a.ends_at < NOW() AND a.deleted_at IS NULL THEN 'no-show'
    ELSE a.status::text END)`;

// A service can be shared: sale_items.staff_id is the main staff member and co_staff_ids the others. Read through
// to_jsonb so these also work on a database without add_sale_item_co_staff.sql.
const coStaffJson = (item: string) => `COALESCE(NULLIF(to_jsonb(${item}) -> 'co_staff_ids', 'null'::jsonb), '[]'::jsonb)`;

/** Everyone on a bill line as a uuid[], main first. */
const lineStaffIdsSql = (item: string, fallbackStaff: string) =>
  `(ARRAY[COALESCE(${item}.staff_id, ${fallbackStaff})] || ARRAY(SELECT jsonb_array_elements_text(${coStaffJson(item)})::uuid))`;

// One row per person on a bill line (member.staff_id). Money must be divided by LINE_SHARERS; a quantity is not
// divided, because each person counts the service once.
const splitLineJoin = (item: string, fallbackStaff: string) =>
  `CROSS JOIN LATERAL (SELECT ${lineStaffIdsSql(item, fallbackStaff)} AS ids) team
    CROSS JOIN LATERAL unnest(team.ids) WITH ORDINALITY AS member(staff_id, position)`;
const LINE_SHARERS = "cardinality(team.ids)";

// What one sale line really earned, after the bill-level discounts. A line's own total_price already has its row discount taken
// off, but the bill-level ones (manual Svc Discount, coupon, referral, membership discount) sit on the SALE (sales.discount_amount)
// and were never spread over the lines - so the Staff Sales report showed the price before them. Spread them in proportion to each
// line's share of the bill's subtotal, the same way the Sales Summary reaches its (discounted) total_amount. GST stays as stored on
// the line. Needs the sales alias `s` and a sale_items alias `sli`.
const SALE_DISCOUNT_FACTOR = "(CASE WHEN COALESCE(s.subtotal, 0) > 0 THEN GREATEST(1 - COALESCE(s.discount_amount, 0) / s.subtotal, 0) ELSE 1 END)";
const staffSalesLinePriceSql = (includeGst: boolean): string =>
  `((sli.total_price * ${SALE_DISCOUNT_FACTOR})${includeGst ? " + COALESCE(sli.tax_amount, 0)" : ""}) / ${LINE_SHARERS}`;

// An unpaid booking's amounts divided the same way. Each extra person on a shared service takes their part of it; the
// booking's main staff member keeps the rest, which for a booking with nothing shared is all of it, as before.
// "Coupon" in a report's Payment Method filter means: the bill had a coupon applied (the discount is not money collected).
const COUPON_MODE = "coupon";
const COUPON_USED_SQL = "COALESCE(NULLIF(TRIM(s.coupon_code), ''), '') <> ''";
function paymentModeSql(modes: string[], paramIndex: number): { sql: string; values: any[] } {
  const others = modes.filter((m) => m.trim().toLowerCase() !== COUPON_MODE);
  const wantsCoupon = others.length !== modes.length;
  const parts: string[] = [];
  const values: any[] = [];
  if (others.length > 0) { parts.push(`s.payment_method = ANY($${paramIndex}::text[])`); values.push(others); }
  if (wantsCoupon) parts.push(COUPON_USED_SQL);
  return { sql: `(${parts.join(" OR ")})`, values };
}

const splitUnbilledByStaffSql = (unbilledSql: string) => `
  SELECT u.id, u.created_at, u.status, u.payment_method, u.client_name, u.client_phone, u.item_description, u.item_types,
    part.staff_id,
    CASE WHEN part.is_shared
      THEN (SELECT NULLIF(TRIM(CONCAT(COALESCE(p.first_name, ''), ' ', COALESCE(p.last_name, ''))), '') FROM staff p WHERE p.id = part.staff_id)
      ELSE u.staff_name END AS staff_name,
    u.price * part.fraction AS price, u.tax_amount * part.fraction AS tax_amount,
    u.paid_amount * part.fraction AS paid_amount, u.due_amount * part.fraction AS due_amount
  FROM (${unbilledSql}) u
  CROSS JOIN LATERAL (
    WITH extra AS (
      SELECT member.staff_id, COALESCE(SUM(line.value / cardinality(line.ids)) / NULLIF(u.actual_price, 0), 0) AS fraction
      FROM appointments ap
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(ap.services, '[]'::jsonb)) AS svc(value)
      CROSS JOIN LATERAL (
        SELECT COALESCE(NULLIF(svc.value->>'price', '')::numeric, 0) * COALESCE(NULLIF(svc.value->>'quantity', '')::numeric, 1) AS value,
          ARRAY[COALESCE(NULLIF(svc.value->>'staff_id', '')::uuid, u.staff_id)]
            || ARRAY(SELECT jsonb_array_elements_text(COALESCE(svc.value->'co_staff_ids', '[]'::jsonb))::uuid) AS ids
      ) line
      CROSS JOIN LATERAL unnest(line.ids) AS member(staff_id)
      WHERE ap.id = u.id AND cardinality(line.ids) > 1 AND member.staff_id IS DISTINCT FROM u.staff_id
      GROUP BY member.staff_id
    )
    SELECT u.staff_id AS staff_id, 1 - COALESCE((SELECT SUM(fraction) FROM extra), 0) AS fraction, EXISTS (SELECT 1 FROM extra) AS is_shared
    UNION ALL
    SELECT staff_id, fraction, TRUE FROM extra
  ) part`;

/** The names on a bill line, main first, as one text such as "A, B". */
const lineStaffNamesSql = (item: string, fallbackStaff: string) => `(
  SELECT STRING_AGG(NULLIF(TRIM(CONCAT(COALESCE(person.first_name, ''), ' ', COALESCE(person.last_name, ''))), ''), ', ' ORDER BY listed.position)
  FROM unnest(${lineStaffIdsSql(item, fallbackStaff)}) WITH ORDINALITY AS listed(staff_id, position)
  JOIN staff person ON person.id = listed.staff_id
)`;

/** True when any name on a bill line matches the search text. */
const lineStaffSearchSql = (item: string, fallbackStaff: string, param: string) => `EXISTS (
  SELECT 1 FROM staff person
  WHERE person.id = ANY(${lineStaffIdsSql(item, fallbackStaff)})
    AND TRIM(CONCAT(person.first_name, ' ', person.last_name)) ILIKE ${param}
)`;

// For reports with one row per booking, which name only the booking's main staff member: everyone on its shared
// services, as uuid[]. Empty when nothing is shared, so those bookings read as they always have.
const sharedBookingStaffSql = (appt: string) => `ARRAY(
  SELECT who.id::uuid
  FROM jsonb_array_elements(COALESCE(${appt}.services, '[]'::jsonb)) AS shared(value)
  CROSS JOIN LATERAL jsonb_array_elements_text(
    CASE WHEN jsonb_array_length(COALESCE(shared.value -> 'co_staff_ids', '[]'::jsonb)) > 0
      THEN (shared.value -> 'co_staff_ids') || jsonb_build_array(shared.value ->> 'staff_id')
      ELSE '[]'::jsonb END
  ) AS who(id)
  WHERE NULLIF(who.id, '') IS NOT NULL
)`;

/** The booking's main staff member plus everyone on its shared services. */
const bookingStaffIdsSql = (appt: string) => `(ARRAY[${appt}.staff_id] || ${sharedBookingStaffSql(appt)})`;

/** Their names, main first. NULL when there is nobody. */
export const bookingStaffNamesSql = (appt: string) => `(
  SELECT STRING_AGG(NULLIF(TRIM(CONCAT_WS(' ', person.first_name, person.last_name)), ''), ', '
    ORDER BY (person.id = ${appt}.staff_id) DESC NULLS LAST, person.first_name, person.id)
  FROM staff person WHERE person.id = ANY(${bookingStaffIdsSql(appt)})
)`;

// How a whole booking's money divides between staff, for charts that total bill-level amounts. Each extra person on a
// shared service takes their part of it; the booking's main staff member keeps the rest. Gives (staff_id, fraction,
// is_shared), and a booking with nothing shared is one row: the main staff member, 1, false.
const bookingSharesSql = (appointmentId: string) => `(
  WITH booking AS (
    SELECT ap.staff_id AS main_id, COALESCE(ap.services, '[]'::jsonb) AS services,
      (SELECT SUM(COALESCE(NULLIF(item.value->>'price', '')::numeric, 0) * COALESCE(NULLIF(item.value->>'quantity', '')::numeric, 1))
         FROM jsonb_array_elements(COALESCE(ap.services, '[]'::jsonb) || COALESCE(ap.package_items, '[]'::jsonb)
           || COALESCE(ap.product_items, '[]'::jsonb) || COALESCE(ap.membership_items, '[]'::jsonb)) AS item(value)) AS total
    FROM appointments ap WHERE ap.id = ${appointmentId}
  ),
  extra AS (
    SELECT member.staff_id, COALESCE(SUM(line.value / cardinality(line.ids)) / NULLIF(MAX(booking.total), 0), 0) AS fraction
    FROM booking
    CROSS JOIN LATERAL jsonb_array_elements(booking.services) AS svc(value)
    CROSS JOIN LATERAL (
      SELECT COALESCE(NULLIF(svc.value->>'price', '')::numeric, 0) * COALESCE(NULLIF(svc.value->>'quantity', '')::numeric, 1) AS value,
        ARRAY[COALESCE(NULLIF(svc.value->>'staff_id', '')::uuid, booking.main_id)]
          || ARRAY(SELECT jsonb_array_elements_text(COALESCE(svc.value->'co_staff_ids', '[]'::jsonb))::uuid) AS ids
    ) line
    CROSS JOIN LATERAL unnest(line.ids) AS member(staff_id)
    WHERE cardinality(line.ids) > 1 AND member.staff_id IS DISTINCT FROM booking.main_id
    GROUP BY member.staff_id
  )
  SELECT booking.main_id AS staff_id, 1 - COALESCE((SELECT SUM(fraction) FROM extra), 0) AS fraction,
    EXISTS (SELECT 1 FROM extra) AS is_shared
  FROM booking
  UNION ALL
  SELECT staff_id, fraction, TRUE FROM extra
)`;

export const reportsRepository = {

_buildSalesSummaryWhere(
  salonId: string,
  filters: {
    start_date?: string;
    end_date?: string;
    staff_id?: string;
    staff_ids?: string[];
    search?: string;
    status?: string;
    category_id?: string;
    category_ids?: string[];
    payment_mode?: string;
    payment_modes?: string[];
    item_type?: string;
    item_types?: string[];
    service_id?: string;
    service_ids?: string[];
    // Filters against the same displayed-status vocabulary as _STATUS_EXPR
    // ('paid' | 'booked' | 'cancelled' | 'refunded'), NOT the raw sales.status
    // column that `status` above filters on — the two are deliberately
    // separate knobs (see getStaffSalesReport's Payment Status filter).
    // Every call site using this filter must have _APPOINTMENT_STATUS_JOIN's
    // `a` alias already joined, same requirement as _STATUS_EXPR itself.
    payment_status?: string;
    payment_statuses?: string[];
    /** "yes" = Home Service only, "no" = salon visits only. */
    home_service?: string;
  }
): { where: string; values: any[]; nextIndex: number } {
  const values: any[] = [salonId];
  const where = ["s.salon_id = $1"];
  let idx = 2;
  // Home Service filter: "yes" = home visits only, "no" = salon visits only (a walk-in sale with no booking counts as a salon visit).
  const homeServiceSql = this._homeServiceSql(filters.home_service);
  if (homeServiceSql) where.push(homeServiceSql);

  if (filters.status) {
    where.push(`s.status = $${idx++}`);
    values.push(filters.status);
  } else {
    where.push(`s.status <> 'draft'`);
  }

  // Dates by the appointment's actual scheduled visit (falling back to
  // s.created_at for walk-in sales with no linked appointment) — NOT by
  // when the sale/invoice row happened to be created. Checkout can lag the
  // visit by a day or more (pre-payment, delayed checkout, balance settled
  // later), so s.created_at alone silently misdated appointment-linked
  // sales. This also brings the billed side back in line with the unbilled
  // side (_UNBILLED_APPOINTMENT_ROWS_CTE), which has always filtered by
  // a.scheduled_at — previously the same "date" filter meant two different
  // things depending on whether a row happened to be billed yet. Every call
  // site of this WHERE-builder already joins _APPOINTMENT_STATUS_JOIN
  // (`LEFT JOIN appointments a ON a.id = s.appointment_id`), so `a` is
  // always in scope here.
  //
  // start_date/end_date are IST calendar dates (what the date picker and
  // every displayed date/time column mean) — casting a bare date literal to
  // timestamptz interprets midnight in the DB SESSION timezone (UTC), not
  // IST, silently dropping any booking/sale between 12:00 AM-5:29 AM IST
  // into the previous day's bucket. `date AT TIME ZONE zone` alone is NOT
  // the fix — that overload returns a plain (unshifted) timestamp, not a
  // converted instant; casting to ::timestamp FIRST, then AT TIME ZONE, is
  // what actually reinterprets the literal as IST wall-clock time and
  // converts it to the correct UTC instant.
  if (filters.start_date) {
    where.push(`COALESCE(a.scheduled_at, s.created_at) >= ($${idx++}::date::timestamp AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))`);
    values.push(filters.start_date);
  }
  if (filters.end_date) {
    where.push(`COALESCE(a.scheduled_at, s.created_at) < (($${idx++}::date + interval '1 day')::timestamp AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))`);
    values.push(filters.end_date);
  }
  if (filters.payment_modes && filters.payment_modes.length > 0) {
    const mode = paymentModeSql(filters.payment_modes, idx);
    where.push(mode.sql);
    values.push(...mode.values);
    idx += mode.values.length;
  } else if (filters.payment_mode) {
    where.push(`s.payment_method = $${idx++}`);
    values.push(filters.payment_mode);
  }
  // Service/Staff/Item Type/Category must all match the SAME line item, not
  // be satisfied independently by different items on a multi-item invoice
  // (e.g. "Staff=John AND Item Type=product" must not pass a sale where John
  // only did a service and someone else sold the product) — one EXISTS with
  // every line-item-level condition ANDed together inside it, rather than a
  // separate EXISTS per filter. Staff also now checks sale_items.staff_id
  // (falling back to sales.staff_id), not just sales.staff_id — sales don't
  // always carry their own staff_id (membership/package/product-only sales
  // record staff per line item instead), so filtering only on sales.staff_id
  // silently missed those.
  {
    const lineItemConditions: string[] = ["si.sale_id = s.id"];
    let needsServicesJoin = false;

    if (filters.staff_ids && filters.staff_ids.length > 0) {
      lineItemConditions.push(`(COALESCE(si.staff_id, s.staff_id) = ANY($${idx}::uuid[]) OR ${coStaffJson("si")} ?| ($${idx}::uuid[])::text[])`);
      values.push(filters.staff_ids);
      idx++;
    } else if (filters.staff_id) {
      lineItemConditions.push(`(COALESCE(si.staff_id, s.staff_id) = $${idx}::uuid OR ${coStaffJson("si")} ? ($${idx}::uuid)::text)`);
      values.push(filters.staff_id);
      idx++;
    }
    if (filters.item_types && filters.item_types.length > 0) {
      lineItemConditions.push(`si.item_type = ANY($${idx}::text[])`);
      values.push(filters.item_types);
      idx++;
    } else if (filters.item_type) {
      lineItemConditions.push(`si.item_type = $${idx}`);
      values.push(filters.item_type);
      idx++;
    }
    if (filters.service_ids && filters.service_ids.length > 0) {
      lineItemConditions.push(`si.item_type = 'service'`);
      lineItemConditions.push(`si.item_id = ANY($${idx}::uuid[])`);
      values.push(filters.service_ids);
      idx++;
    } else if (filters.service_id) {
      lineItemConditions.push(`si.item_type = 'service'`);
      lineItemConditions.push(`si.item_id = $${idx}`);
      values.push(filters.service_id);
      idx++;
    }
    if (filters.category_ids && filters.category_ids.length > 0) {
      // A sale only "belongs" to a service category if the SAME line item
      // that satisfies the other filters above is also a service in that
      // category — sales.category has no column of its own, since one
      // invoice can mix categories.
      lineItemConditions.push(`si.item_type = 'service'`);
      lineItemConditions.push(`sv.category_id = ANY($${idx}::uuid[])`);
      values.push(filters.category_ids);
      idx++;
      needsServicesJoin = true;
    } else if (filters.category_id) {
      lineItemConditions.push(`si.item_type = 'service'`);
      lineItemConditions.push(`sv.category_id = $${idx}`);
      values.push(filters.category_id);
      idx++;
      needsServicesJoin = true;
    }

    // Only add the EXISTS at all if at least one line-item-level filter was
    // actually requested — otherwise this would needlessly require the sale
    // to have any line item at all.
    if (lineItemConditions.length > 1) {
      const joinClause = needsServicesJoin
        ? "sale_items si JOIN services sv ON sv.id = si.item_id"
        : "sale_items si";
      where.push(`EXISTS (SELECT 1 FROM ${joinClause} WHERE ${lineItemConditions.join(" AND ")})`);
    }
  }
  if (filters.payment_statuses && filters.payment_statuses.length > 0) {
    where.push(`(
      CASE
        WHEN s.appointment_id IS NOT NULL THEN COALESCE(a.status::text, 'booked')
        WHEN s.status = 'completed' THEN 'paid'
        WHEN s.status = 'cancelled' THEN 'cancelled'
        WHEN s.status = 'refunded' THEN 'refunded'
        ELSE 'booked'
      END
    ) = ANY($${idx++}::text[])`);
    values.push(filters.payment_statuses);
  } else if (filters.payment_status) {
    where.push(`(
      CASE
        WHEN s.appointment_id IS NOT NULL THEN COALESCE(a.status::text, 'booked')
        WHEN s.status = 'completed' THEN 'paid'
        WHEN s.status = 'cancelled' THEN 'cancelled'
        WHEN s.status = 'refunded' THEN 'refunded'
        ELSE 'booked'
      END
    ) = $${idx++}`);
    values.push(filters.payment_status);
  }
  if (filters.search?.trim()) {
    where.push(`(
      COALESCE(s.invoice_number, '') ILIKE $${idx}
      OR COALESCE(c.full_name, '') ILIKE $${idx}
      OR COALESCE(c.client_code, '') ILIKE $${idx}
      OR COALESCE(c.phone_number, '') ILIKE $${idx}
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }

  return { where: where.join(" AND "), values, nextIndex: idx };
},

// A `sales` row only ever gets created once an appointment's balance
// reaches due_amount = 0 (see transaction-recorder.service.ts::
// recordTransaction() and payments.service.ts's "Auto-create sale record
// when calendar payment is fully completed" gate) — a partially-paid or
// not-yet-paid appointment structurally has NO sales row at all, so a
// sales-only report can never show it, regardless of any status filter.
// This CTE fills that gap: one synthetic row per appointment that (a) is
// not cancelled/deleted, (b) has no linked sales row yet (checked via
// NOT EXISTS on sales.appointment_id, not appointments.sale_id, since the
// latter is only set by the explicit checkout endpoint and can lag behind
// an actual auto-created sale). Shaped identically to the sales-side
// SELECT (same column names/order) so the two sides can UNION ALL cleanly.
// Money fields mirror appointments.repository.ts::listBySalonId()'s
// pay_agg CTE (same FILTER predicates) — the proven-correct reference the
// Calendar/Quick Sale UI itself reads.
// NOTE: does NOT take its own salonId parameter slot — it's always embedded
// in a larger query (see getSalesSummaryReportStats/Rows) where $1 is
// already bound to salonId by the sales-side query it's UNIONed with.
_UNBILLED_APPOINTMENT_ROWS_CTE(
  filters: {
    start_date?: string; end_date?: string; staff_id?: string; staff_ids?: string[]; search?: string;
    category_id?: string; category_ids?: string[];
    payment_mode?: string; payment_modes?: string[];
    item_type?: string; item_types?: string[];
    service_id?: string; service_ids?: string[];
    // Same displayed-status vocabulary as _STATUS_EXPR/_buildSalesSummaryWhere's
    // payment_status. An unbilled appointment (this CTE's whole reason for
    // being) can only ever show up here as 'booked' or 'partial' — never
    // 'paid'/'cancelled'/'refunded', since those require a real sales row —
    // so this filters directly on the raw a.status rather than needing the
    // CASE expression those other two use (there's no sales row to branch on).
    payment_status?: string; payment_statuses?: string[];
    home_service?: string;
  },
  startIdx: number,
  // Name every staff member on a shared service and let the staff filter find any of them (or any service's own staff).
  // Only for a caller that lists the whole bill once (Sales Summary) or divides it per person (Staff Sales).
  allServiceStaff = false
): { sql: string; values: any[]; nextIndex: number } {
  const values: any[] = [];
  const where = [
    "a.salon_id = $1",
    "a.deleted_at IS NULL",
    "a.status NOT IN ('cancelled', 'deleted', 'no-show')",
    "NOT EXISTS (SELECT 1 FROM sales sx WHERE sx.appointment_id = a.id)",
  ];
  let idx = startIdx;
  // Home Service filter: "yes" = home visits only, "no" = salon visits only (a walk-in sale with no booking counts as a salon visit).
  const homeServiceSql = this._homeServiceSql(filters.home_service);
  if (homeServiceSql) where.push(homeServiceSql);

  // start_date/end_date are IST calendar dates (what the report's date
  // picker and every other display column mean) — casting a bare date
  // literal to timestamptz interprets midnight in the DB SESSION timezone
  // (UTC), not IST, so a plain `a.scheduled_at >= $::date` silently dropped
  // any booking between 12:00 AM-5:29 AM IST into the previous day's
  // bucket. `date AT TIME ZONE zone` alone is NOT the fix — that overload
  // returns a plain (unshifted) timestamp, not a converted instant; casting
  // to ::timestamp FIRST, then AT TIME ZONE, is what actually reinterprets
  // the literal as IST wall-clock time and converts it to the correct UTC
  // instant.
  if (filters.start_date) {
    where.push(`a.scheduled_at >= ($${idx++}::date::timestamp AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))`);
    values.push(filters.start_date);
  }
  if (filters.end_date) {
    where.push(`a.scheduled_at < (($${idx++}::date + interval '1 day')::timestamp AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))`);
    values.push(filters.end_date);
  }
  const staffFilter = filters.staff_ids?.length ? filters.staff_ids : filters.staff_id ? [filters.staff_id] : [];
  if (allServiceStaff && staffFilter.length > 0) {
    where.push(`(a.staff_id = ANY($${idx}::uuid[]) OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)
      WHERE svc.value->>'staff_id' = ANY(($${idx}::uuid[])::text[])
         OR COALESCE(svc.value->'co_staff_ids', '[]'::jsonb) ?| ($${idx}::uuid[])::text[]
    ))`);
    values.push(staffFilter);
    idx++;
  } else if (filters.staff_ids && filters.staff_ids.length > 0) {
    where.push(`a.staff_id = ANY($${idx++}::uuid[])`);
    values.push(filters.staff_ids);
  } else if (filters.staff_id) {
    where.push(`a.staff_id = $${idx++}`);
    values.push(filters.staff_id);
  }
  if (filters.category_ids && filters.category_ids.length > 0) {
    where.push(`EXISTS (
      SELECT 1 FROM jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)
      JOIN services sv ON sv.id = NULLIF(svc.value->>'service_id', '')::uuid
      WHERE sv.category_id = ANY($${idx++}::uuid[])
    )`);
    values.push(filters.category_ids);
  } else if (filters.category_id) {
    // Unbilled appointments have no sale_items yet — match against the raw
    // services JSONB via each entry's service_id, joined to services/
    // service_categories, same category semantics as the sales_side filter.
    where.push(`EXISTS (
      SELECT 1 FROM jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)
      JOIN services sv ON sv.id = NULLIF(svc.value->>'service_id', '')::uuid
      WHERE sv.category_id = $${idx++}
    )`);
    values.push(filters.category_id);
  }
  if (filters.payment_modes && filters.payment_modes.length > 0) {
    where.push(`EXISTS (
      SELECT 1 FROM payments p
      WHERE p.appointment_id = a.id
        AND p.created_at = (SELECT MAX(p2.created_at) FROM payments p2 WHERE p2.appointment_id = a.id)
        AND p.payment_method = ANY($${idx++}::text[])
    )`);
    values.push(filters.payment_modes);
  } else if (filters.payment_mode) {
    // Unbilled appointments have no sales.payment_method yet — the closest
    // signal is the latest linked payment's method, same source the row's
    // own payment_method column (pay.latest_method) is built from below.
    where.push(`EXISTS (
      SELECT 1 FROM payments p
      WHERE p.appointment_id = a.id
        AND p.created_at = (SELECT MAX(p2.created_at) FROM payments p2 WHERE p2.appointment_id = a.id)
        AND p.payment_method = $${idx++}
    )`);
    values.push(filters.payment_mode);
  }
  // Unbilled appointments store line items across four separate JSONB
  // arrays (one per item type) rather than a unified sale_items table —
  // presence of a non-empty array for the requested type is equivalent to
  // "this bill has at least one item of this type". item_type values outside
  // service/product/membership/package (e.g. gift_card/quick) have no
  // corresponding JSONB array on appointments at all, so they always exclude
  // every unbilled row here — same as before, just extended to multi-select.
  const ITEM_TYPE_ARRAY_COL: Record<string, string> = {
    service: "a.services", product: "a.product_items",
    membership: "a.membership_items", package: "a.package_items",
  };
  if (filters.item_types && filters.item_types.length > 0) {
    const cols = filters.item_types.map((t) => ITEM_TYPE_ARRAY_COL[t]).filter((c): c is string => !!c);
    where.push(cols.length > 0
      ? `(${cols.map((c) => `jsonb_array_length(COALESCE(${c}, '[]'::jsonb)) > 0`).join(" OR ")})`
      : "FALSE");
  } else if (filters.item_type) {
    const arrayCol = ITEM_TYPE_ARRAY_COL[filters.item_type] ?? null;
    where.push(arrayCol ? `jsonb_array_length(COALESCE(${arrayCol}, '[]'::jsonb)) > 0` : "FALSE");
  }
  if (filters.service_ids && filters.service_ids.length > 0) {
    where.push(`EXISTS (
      SELECT 1 FROM jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)
      WHERE NULLIF(svc.value->>'service_id', '')::uuid = ANY($${idx++}::uuid[])
    )`);
    values.push(filters.service_ids);
  } else if (filters.service_id) {
    where.push(`EXISTS (
      SELECT 1 FROM jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)
      WHERE NULLIF(svc.value->>'service_id', '')::uuid = $${idx++}
    )`);
    values.push(filters.service_id);
  }
  if (filters.payment_statuses && filters.payment_statuses.length > 0) {
    where.push(`COALESCE(a.status::text, 'booked') = ANY($${idx++}::text[])`);
    values.push(filters.payment_statuses);
  } else if (filters.payment_status) {
    where.push(`COALESCE(a.status::text, 'booked') = $${idx++}`);
    values.push(filters.payment_status);
  }
  if (filters.search?.trim()) {
    where.push(`(
      COALESCE(c.full_name, '') ILIKE $${idx}
      OR COALESCE(c.client_code, '') ILIKE $${idx}
      OR COALESCE(c.phone_number, '') ILIKE $${idx}
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }

  const sql = `
    SELECT
      base.id, base.appointment_id, base.invoice_number, base.status, base.created_at,
      base.payment_method, base.client_name, base.client_phone, base.staff_id, base.staff_name,
      base.item_description, base.item_types, base.actual_price,
      -- Manual/coupon discount only — the membership discount is a membership
      -- benefit, grouped into membership_wallet_used below instead, not here
      -- (see the identical split in sales_side above).
      base.manual_discount AS discount_amount,
      ((GREATEST(base.items_total - base.manual_discount - base.membership_discount_used, 0) + base.travel_charge)
        * base.gst_percent / 100) AS tax_amount,
      GREATEST(
        GREATEST(base.items_total - base.manual_discount - base.membership_discount_used, 0)
          * (1 + base.gst_percent / 100)
          + base.travel_charge * (1 + base.gst_percent / 100)
          + base.ex_charges + base.tip_amount,
        0
      ) AS price,
      base.tip_amount,
      base.paid_amount, base.due_amount, base.ewallet_used,
      (base.membership_wallet_used + base.membership_discount_used) AS membership_wallet_used,
      base.package_used,
      base.reward_points_value, base.referral_credit_used
    FROM (
      SELECT
        a.id,
        a.id AS appointment_id,
        NULL::text AS invoice_number,
        a.status::text AS status,
        a.created_at,
        pay.latest_method AS payment_method,
        c.full_name AS client_name,
        c.phone_number AS client_phone,
        a.staff_id,
        -- Every distinct staff member attributed across this unbilled
        -- appointment's items — each of services/package_items/product_items/
        -- membership_items can carry its own staff_name (assigned per item at
        -- booking time), falling back to the appointment's single staff_id
        -- when an item has none. Same "don't hide the other staff" fix as
        -- sales_side above.
        COALESCE(items.staff_names, NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), '')) AS staff_name,
        COALESCE(items.item_description, '—') AS item_description,
        COALESCE(items.item_types, '—') AS item_types,
        COALESCE(items.items_total, 0) AS actual_price,
        COALESCE(items.items_total, 0) AS items_total,
        -- Mirrors totalsUtils.ts::computeTotals() at a coarser grain: taxable =
        -- items_total - discount, then GST applied on that taxable amount using
        -- the flat rate saved on the appointment at booking time
        -- (appointments.gst_percent — set from booking.gst in useAppointment.ts).
        -- The real UI computes GST per item-type bucket against configured tax
        -- rules, which isn't reproducible here without that config; gst_percent
        -- is the single stored number closest to "the rate that was actually
        -- applied to this specific bill".
        -- Scoped to this bill's "Apply to" selection, so the estimate agrees
        -- with the engine about WHICH items the discount reduces; flat is
        -- capped at that same base unless this is a legacy (NULL) bill, which
        -- keeps the uncapped subtraction it was priced under.
        (CASE
           WHEN a.discount_type = 'percentage'
             THEN COALESCE(items.discountable_total, 0) * (COALESCE(a.discount_value, 0) / 100)
           WHEN a.discount_applies_to IS NULL
             THEN COALESCE(a.discount_value, 0)
           ELSE LEAST(COALESCE(a.discount_value, 0), COALESCE(items.discountable_total, 0))
         END) AS manual_discount,
        -- Pre-tax reduction from a Discount Balance/Loyalty membership — never
        -- factored into this CTE's price at all before, so a fully
        -- membership-covered unbilled appointment both under-reported its
        -- Discount column AND over-reported price/tax (computed as if the
        -- membership discount never happened).
        COALESCE(pay.membership_discount_used, 0) AS membership_discount_used,
        COALESCE(a.gst_percent, 0) AS gst_percent,
        COALESCE(a.ex_charges, 0) AS ex_charges,
        COALESCE(a.travel_charge, 0) AS travel_charge,
        COALESCE(a.tip_amount, 0) AS tip_amount,
        COALESCE(pay.total_paid, 0) AS paid_amount,
        COALESCE(pay.latest_due, 0) AS due_amount,
        COALESCE(pay.ewallet_used, 0) AS ewallet_used,
        COALESCE(pay.membership_wallet_used, 0) AS membership_wallet_used,
        COALESCE(pay.package_used, 0) AS package_used,
        COALESCE(pay.reward_points_value, 0) AS reward_points_value,
        COALESCE(pay.referral_credit_used, 0) AS referral_credit_used
    FROM appointments a
    LEFT JOIN clients c ON a.client_id = c.id
    LEFT JOIN staff st ON st.id = a.staff_id
    LEFT JOIN LATERAL (
      SELECT
        COALESCE(SUM(p.paid_amount) FILTER (WHERE p.status IN ('completed', 'partial')), 0) AS total_paid,
        COALESCE(MAX(p.due_amount) FILTER (
          WHERE p.created_at = (SELECT MAX(p2.created_at) FROM payments p2 WHERE p2.appointment_id = a.id)
        ), 0) AS latest_due,
        MAX(p.payment_method) FILTER (
          WHERE p.created_at = (SELECT MAX(p2.created_at) FROM payments p2 WHERE p2.appointment_id = a.id)
        ) AS latest_method,
        COALESCE(SUM(p.ewallet_used) FILTER (WHERE p.status IN ('completed', 'partial')), 0) AS ewallet_used,
        COALESCE(SUM(p.membership_wallet_used) FILTER (WHERE p.status IN ('completed', 'partial')), 0) AS membership_wallet_used,
        -- MAX not SUM — cumulative per appointment, see _PAYMENT_LATERAL.
        COALESCE(MAX(p.package_used) FILTER (WHERE p.status IN ('completed', 'partial')), 0) AS package_used,
        COALESCE(SUM(p.reward_points_value) FILTER (WHERE p.status IN ('completed', 'partial')), 0) AS reward_points_value,
        COALESCE(SUM(p.referral_credit_used) FILTER (WHERE p.status IN ('completed', 'partial')), 0) AS referral_credit_used,
        -- MAX not SUM — see _PAYMENT_LATERAL's identical comment above.
        COALESCE(MAX(p.membership_discount_used) FILTER (WHERE p.status IN ('completed', 'partial')), 0) AS membership_discount_used
      FROM payments p
      WHERE p.appointment_id = a.id
    ) pay ON TRUE
    LEFT JOIN LATERAL (
      SELECT
        STRING_AGG(DISTINCT src.name, ', ') AS item_description,
        STRING_AGG(DISTINCT src.item_type, ', ') AS item_types,
        SUM(src.price * src.quantity) AS items_total,
        -- Same total, restricted to the buckets this bill's Bill Discount
        -- actually applies to — see _UNBILLED_MANUAL_DISCOUNT. NULL
        -- discount_applies_to = legacy scope (everything but product).
        -- src.item_type is singular ('package'); the stored bucket name is
        -- plural ('packages'), hence the remap.
        SUM(src.price * src.quantity) FILTER (
          WHERE CASE
            WHEN a.discount_applies_to IS NULL THEN src.item_type <> 'product'
            -- "bill" scope is exclusive: the whole total, every item type.
            WHEN a.discount_applies_to @> '"bill"'::jsonb THEN TRUE
            ELSE a.discount_applies_to @> to_jsonb(
              CASE WHEN src.item_type = 'package' THEN 'packages' ELSE src.item_type END
            )
          END
        ) AS discountable_total,
        NULLIF(STRING_AGG(DISTINCT NULLIF(TRIM(src.staff_name), ''), ', ' ORDER BY NULLIF(TRIM(src.staff_name), '')), '') AS staff_names
      FROM (
        SELECT svc.value->>'name' AS name, 'service' AS item_type,
               COALESCE(NULLIF(svc.value->>'price', '')::numeric, 0) AS price,
               COALESCE(NULLIF(svc.value->>'quantity', '')::numeric, 1) AS quantity,
               svc.value->>'staff_name' AS staff_name
        FROM jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)
        UNION ALL
        SELECT pkg.value->>'name', 'package',
               COALESCE(NULLIF(pkg.value->>'price', '')::numeric, 0),
               COALESCE(NULLIF(pkg.value->>'quantity', '')::numeric, 1),
               pkg.value->>'staff_name'
        FROM jsonb_array_elements(COALESCE(a.package_items, '[]'::jsonb)) AS pkg(value)
        UNION ALL
        SELECT prod.value->>'name', 'product',
               COALESCE(NULLIF(prod.value->>'price', '')::numeric, 0),
               COALESCE(NULLIF(prod.value->>'quantity', '')::numeric, 1),
               prod.value->>'staff_name'
        FROM jsonb_array_elements(COALESCE(a.product_items, '[]'::jsonb)) AS prod(value)
        UNION ALL
        SELECT mem.value->>'name', 'membership',
               COALESCE(NULLIF(mem.value->>'price', '')::numeric, 0),
               COALESCE(NULLIF(mem.value->>'quantity', '')::numeric, 1),
               mem.value->>'staff_name'
        FROM jsonb_array_elements(COALESCE(a.membership_items, '[]'::jsonb)) AS mem(value)
        ${allServiceStaff ? `UNION ALL
        SELECT NULL, NULL, 0, 0, NULLIF(TRIM(CONCAT(COALESCE(co.first_name, ''), ' ', COALESCE(co.last_name, ''))), '')
        FROM jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS shared(value)
        CROSS JOIN LATERAL jsonb_array_elements_text(COALESCE(shared.value->'co_staff_ids', '[]'::jsonb)) AS extra(id)
        JOIN staff co ON co.id = extra.id::uuid AND co.salon_id = a.salon_id` : ""}
      ) src
    ) items ON TRUE
    WHERE ${where.join(" AND ")}
    ) base
  `;

  return { sql, values, nextIndex: idx };
},

// Lateral join reused by both the stats and rows queries — keyed strictly on
// sales.appointment_id, since payments has no sale_id column. For walk-in
// sales (appointment_id IS NULL) this naturally yields 0 for every wallet/
// reward/referral figure — a real schema gap (payments can't be linked to an
// appointment-less sale at all), not a bug in this query.
// Mirrors appointments.repository.ts::listBySalonId()'s pay_agg CTE exactly
// (same FILTER predicates, same "latest row by created_at" due_amount
// pattern) — that query is what the Calendar/Quick Sale UI actually reads,
// so this is the proven-correct reference, not something to "simplify".
// Note: paid/wallet/reward/referral sums are FILTERed on
// ('completed','partial') only — 'refunded' is deliberately excluded here,
// matching the Appointment API precisely.
_PAYMENT_LATERAL: `
  LEFT JOIN LATERAL (
    SELECT
      COALESCE(SUM(p.paid_amount) FILTER (WHERE p.status IN ('completed', 'partial')), 0) AS paid_from_payments,
      COALESCE(MAX(p.due_amount) FILTER (
        WHERE p.created_at = (SELECT MAX(p2.created_at) FROM payments p2 WHERE p2.appointment_id = s.appointment_id)
      ), 0) AS latest_due,
      COALESCE(SUM(p.ewallet_used) FILTER (WHERE p.status IN ('completed', 'partial')), 0) AS ewallet_used,
      COALESCE(SUM(p.membership_wallet_used) FILTER (WHERE p.status IN ('completed', 'partial')), 0) AS membership_wallet_used,
      -- MAX, not SUM — package_used is cumulative per appointment (every
      -- payment row for one appointment carries the same running total), so
      -- summing across a partial + completing payment would double-count it.
      -- Same contract as membership_discount_used below.
      COALESCE(MAX(p.package_used) FILTER (WHERE p.status IN ('completed', 'partial')), 0) AS package_used,
      COALESCE(SUM(p.reward_points_value) FILTER (WHERE p.status IN ('completed', 'partial')), 0) AS reward_points_value,
      COALESCE(SUM(p.referral_credit_used) FILTER (WHERE p.status IN ('completed', 'partial')), 0) AS referral_credit_used,
      -- Pre-tax price reduction from a Discount Balance/Loyalty membership —
      -- separate column from payments.discount_amount (the manual/coupon
      -- discount) below, see applyMembershipDiscountForBooking. MAX, not SUM
      -- like the fields above: unlike an incremental delta, every payment row
      -- for the same appointment carries the SAME cumulative total (a repeat/
      -- completing call recovers and re-stores it via
      -- getMembershipDiscountForAppointment's own MAX read) — summing across
      -- multiple rows for one appointment (e.g. partial then completing
      -- payment) would double- or triple-count the identical figure.
      COALESCE(MAX(p.membership_discount_used) FILTER (WHERE p.status IN ('completed', 'partial')), 0) AS membership_discount_used,
      -- Manual/coupon discount only. NOT the same figure as sales.discount_amount
      -- (which payments.service.ts deliberately folds membership wallet +
      -- membership discount into as well, for its own subtotal-minus-discount
      -- revenue-recognition math) — this one is the customer-facing "discount
      -- applied to the bill" figure the report actually wants to show.
      COALESCE(SUM(p.discount_amount) FILTER (WHERE p.status IN ('completed', 'partial')), 0) AS manual_discount_used,
      COUNT(*) FILTER (WHERE p.status IN ('completed', 'partial')) > 0 AS has_payment
    FROM payments p
    WHERE p.appointment_id = s.appointment_id AND s.appointment_id IS NOT NULL
  ) pay ON TRUE
`,

// Every service category in this salon (not just ones with sales) — the
// ticket asks for "all available service categories" in the dropdown, same
// convention as the Product Inventory report's Category filter.
async getSalesSummaryFiltersAvailable(salonId: string): Promise<SalesSummaryFiltersAvailable> {
  const { rows } = await safeQuery(() => pool.query(
    `SELECT id, name AS label
     FROM service_categories
     WHERE salon_id = $1
     ORDER BY display_order ASC, created_at DESC`,
    [salonId]
  ));

  // Staff/services scoped to salon sales only (not the whole salon roster/
  // catalog) — same convention as getDailySheetFiltersAvailable.
  const { rows: staffRows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT st.id, TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))) AS label
     FROM sale_items si
     JOIN sales s ON s.id = si.sale_id
     JOIN staff st ON st.id = COALESCE(si.staff_id, s.staff_id)
     WHERE s.salon_id = $1 AND s.status <> 'draft'
     ORDER BY label ASC`,
    [salonId]
  ));

  const { rows: serviceRows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT si.item_id AS id, si.name AS label
     FROM sale_items si
     JOIN sales s ON s.id = si.sale_id
     WHERE s.salon_id = $1 AND s.status <> 'draft' AND si.item_type = 'service' AND si.item_id IS NOT NULL
     ORDER BY si.name ASC`,
    [salonId]
  ));

  const { rows: paymentModeRows } = await safeQuery(() => pool.query(
    `SELECT payment_method FROM (
       SELECT DISTINCT payment_method FROM sales
       WHERE salon_id = $1 AND status <> 'draft' AND payment_method IS NOT NULL
       UNION
       SELECT 'coupon' WHERE EXISTS (
         SELECT 1 FROM sales WHERE salon_id = $1 AND status <> 'draft' AND COALESCE(NULLIF(TRIM(coupon_code), ''), '') <> '')
     ) m ORDER BY payment_method ASC`,
    [salonId]
  ));

  return {
    service_categories: rows.map((r: any) => ({ id: r.id, label: r.label })),
    staff: staffRows.map((r: any) => ({ id: r.id, label: r.label })),
    services: serviceRows.map((r: any) => ({ id: r.id, label: r.label })),
    payment_modes: paymentModeRows.map((r: any) => String(r.payment_method)),
  };
},

// LEFT JOIN to appointments, keyed on sales.appointment_id — reused by
// getSalesSummaryReportRows and getDailySheetReport alongside _STATUS_EXPR.
// appointments.status is already correctly maintained by the payment flow
// (booked|partial|paid|cancelled|no-show|deleted) — same column the working
// Appointment Detail report reads directly — so we reuse it as-is rather
// than trying to recompute payment state from the payments table ourselves.
_APPOINTMENT_STATUS_JOIN: `
  LEFT JOIN appointments a ON a.id = s.appointment_id
`,

// "yes" -> only Home Service bookings, "no" -> only the rest; anything else -> no filter. Fixed text, never user input.
// Needs the appointment alias `a` (a sale with no booking has a NULL `a`, so it counts as a salon visit).
_homeServiceSql(value: unknown): string | null {
  return homeServiceSql(value);
},

// Computed status expression reused by getSalesSummaryReportRows and
// getDailySheetReport. For appointment-linked sales, trust
// appointments.status directly (already correct — see
// _APPOINTMENT_STATUS_JOIN). For walk-in sales with no appointment, fall
// back to sales.status, mapped onto the same vocabulary. Requires
// _APPOINTMENT_STATUS_JOIN's `a` alias to already be joined in the same query.
_STATUS_EXPR: `
  CASE
    WHEN s.appointment_id IS NOT NULL THEN COALESCE(a.status::text, 'booked')
    WHEN s.status = 'completed' THEN 'paid'
    WHEN s.status = 'cancelled' THEN 'cancelled'
    WHEN s.status = 'refunded' THEN 'refunded'
    ELSE 'booked'
  END
`,

async getSalesSummaryReportStats(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; staff_id?: string; staff_ids?: string[];
    search?: string; status?: string; category_id?: string; category_ids?: string[];
    payment_mode?: string; payment_modes?: string[];
    item_type?: string; item_types?: string[];
    service_id?: string; service_ids?: string[];
    payment_status?: string; payment_statuses?: string[];
    include_gst?: boolean;
  }
): Promise<{
  total_bill: number; total_sale: number; received_amount: number; total_tip: number;
  total_ewallet: number; total_membership: number; total_package: number; total_rewards: number; total_referral: number;
  total_discount: number; total_gst: number; total_gift_card: number;
}> {
  const { where, values, nextIndex } = this._buildSalesSummaryWhere(salonId, filters);
  const unbilled = this._UNBILLED_APPOINTMENT_ROWS_CTE(filters, nextIndex, true);
  // Grand Total ("price"/total_sale) is GST-inclusive by default. When the
  // GST filter is switched off, both sides subtract their own tax_amount so
  // the stat reflects the net-of-GST figure instead.
  const priceExpr = filters.include_gst === false
    ? "(s.total_amount::numeric - COALESCE(s.tax_amount, 0))"
    : "s.total_amount::numeric";
  const unbilledPriceExpr = filters.include_gst === false ? "(u.price - u.tax_amount)" : "u.price";

  // Gift card money spent on a bill was counted by the card's own bill.
  const total = await totalSaleSql(priceExpr);

  const query = `
    WITH sales_side AS (
      SELECT
        ${total.price} AS price,
        CASE
          WHEN s.appointment_id IS NOT NULL THEN pay.paid_from_payments
          WHEN s.status = 'completed' THEN s.total_amount::numeric
          ELSE 0
        END AS paid_amount,
        s.tip_amount::numeric AS tip_amount,
        pay.ewallet_used, pay.membership_wallet_used, pay.package_used,
        pay.reward_points_value, pay.referral_credit_used,
        COALESCE(s.discount_amount, 0)::numeric AS discount_amount,
        COALESCE(s.tax_amount, 0)::numeric AS tax_amount,
        ${total.paid}::numeric AS gift_paid
      FROM sales s
      LEFT JOIN clients c ON s.client_id = c.id
      ${this._PAYMENT_LATERAL}
      ${this._APPOINTMENT_STATUS_JOIN}
      WHERE ${where}
    ),
    appt_side AS (
      SELECT
        ${unbilledPriceExpr} AS price, u.paid_amount, u.tip_amount,
        u.ewallet_used, u.membership_wallet_used, u.package_used,
        u.reward_points_value, u.referral_credit_used,
        COALESCE(u.discount_amount, 0)::numeric AS discount_amount,
        COALESCE(u.tax_amount, 0)::numeric AS tax_amount,
        0::numeric AS gift_paid
      FROM (${unbilled.sql}) u
    ),
    unified AS (
      SELECT * FROM sales_side
      UNION ALL
      SELECT * FROM appt_side
    )
    SELECT
      COUNT(*)::int AS total_bill,
      COALESCE(SUM(price), 0) AS total_sale,
      COALESCE(SUM(paid_amount), 0) AS received_amount,
      COALESCE(SUM(tip_amount), 0) AS total_tip,
      COALESCE(SUM(ewallet_used), 0) AS total_ewallet,
      COALESCE(SUM(membership_wallet_used), 0) AS total_membership,
      COALESCE(SUM(package_used), 0) AS total_package,
      COALESCE(SUM(reward_points_value), 0) AS total_rewards,
      COALESCE(SUM(referral_credit_used), 0) AS total_referral,
      COALESCE(SUM(discount_amount), 0) AS total_discount,
      COALESCE(SUM(tax_amount), 0) AS total_gst,
      COALESCE(SUM(gift_paid), 0) AS total_gift_card
    FROM unified
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...unbilled.values]));
  const r = rows[0] ?? {};
  const wallet = (await this._walletRevenueByDay(salonId, filters)).reduce((sum, d) => sum + d.amount, 0);
  return {
    total_bill: Number(r.total_bill ?? 0),
    total_sale: Number(r.total_sale ?? 0),
    received_amount: Number(r.received_amount ?? 0) + wallet,
    total_tip: Number(r.total_tip ?? 0),
    total_ewallet: Number(r.total_ewallet ?? 0),
    total_membership: Number(r.total_membership ?? 0),
    total_package: Number(r.total_package ?? 0),
    total_rewards: Number(r.total_rewards ?? 0),
    total_referral: Number(r.total_referral ?? 0),
    total_discount: Number(r.total_discount ?? 0),
    total_gst: Number(r.total_gst ?? 0),
    total_gift_card: Number(r.total_gift_card ?? 0),
  };
},

// Day/week/month Total Sale, Received Amount and Due Amount for the Sales
// Summary graph page's trend chart — same filters (_buildSalesSummaryWhere)
// and same gross-vs-net-of-GST toggle as getSalesSummaryReportStats above,
// just grouped by date bucket instead of collapsed into one figure. Scoped
// to billed sales only (sales_side) — an unbilled open-partial deposit has
// no invoice date of its own to plot, and is a rare enough case that folding
// it into stats.received_amount (not this chart) is enough.
async getSalesSummaryReportChart(
  salonId: string,
  filters: SalesSummaryChartFilters,
  granularity: "day" | "week" | "month" = "day"
): Promise<{ date: string; total_bill: number; total_sale: number; received_amount: number; due_amount: number }[]> {
  const { where, values } = this._buildSalesSummaryWhere(salonId, filters);
  const priceExpr = filters.include_gst === false
    ? "(s.total_amount::numeric - COALESCE(s.tax_amount, 0))"
    : "s.total_amount::numeric";
  // Bucketed by the same IST wall-clock instant as the filter's own date
  // range, then formatted as text (not a bare date column) — node-pg parses
  // a raw "date" result relative to the driver's own local timezone setting,
  // which has already caused a real off-by-one bug elsewhere in this
  // codebase this same session (see salon-dashboard.repository.ts).
  const istInstant = `COALESCE(a.scheduled_at, s.created_at) AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')`;
  const dayExpr = granularity === "month"
    ? `TO_CHAR(date_trunc('month', ${istInstant}), 'YYYY-MM-DD')`
    : granularity === "week"
    ? `TO_CHAR(date_trunc('week', ${istInstant}), 'YYYY-MM-DD')`
    : `TO_CHAR(${istInstant}, 'YYYY-MM-DD')`;

  const total = await totalSaleSql(priceExpr);

  const query = `
    SELECT
      ${dayExpr} AS day,
      COUNT(*)::int AS total_bill,
      COALESCE(SUM(${total.price}), 0) AS total_sale,
      COALESCE(SUM(
        CASE
          WHEN s.appointment_id IS NOT NULL THEN pay.paid_from_payments
          WHEN s.status = 'completed' THEN s.total_amount::numeric
          ELSE 0
        END
      ), 0) AS received_amount,
      COALESCE(SUM(pay.latest_due), 0) AS due_amount
    FROM sales s
    LEFT JOIN clients c ON s.client_id = c.id
    ${this._PAYMENT_LATERAL}
    ${this._APPOINTMENT_STATUS_JOIN}
    WHERE ${where}
    GROUP BY day
    ORDER BY day ASC
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  const points = new Map(rows.map((r: any) => [String(r.day), {
    date: String(r.day),
    total_bill: Number(r.total_bill ?? 0),
    total_sale: Number(r.total_sale ?? 0),
    received_amount: Number(r.received_amount ?? 0),
    due_amount: Number(r.due_amount ?? 0),
  }]));
  // E-wallet money by day, in the same buckets. A day with only a top-up has no bill row yet.
  for (const w of await this._walletRevenueByDay(salonId, filters, granularity)) {
    const point = points.get(w.date) ?? { date: w.date, total_bill: 0, total_sale: 0, received_amount: 0, due_amount: 0 };
    point.received_amount += w.amount;
    points.set(w.date, point);
  }
  return [...points.values()].sort((x, y) => x.date.localeCompare(y.date));
},

// Top-ups in, wallet spend out, per salon-local day/week/month, for the Received Amount figures. Money that is not tied
// to a bill cannot be narrowed by bill filters (staff, service, method...), so any such filter leaves it out.
async _walletRevenueByDay(
  salonId: string,
  filters: Record<string, any>,
  granularity: "day" | "week" | "month" = "day"
): Promise<{ date: string; amount: number }[]> {
  const billFilters = ["staff_id", "staff_ids", "search", "status", "category_id", "category_ids", "payment_mode", "payment_modes",
    "item_type", "item_types", "service_id", "service_ids", "home_service"];
  const narrowed = billFilters.some((k) => { const v = filters[k]; return v !== "all" && (Array.isArray(v) ? v.length > 0 : !!v); });
  if (narrowed) return [];
  const tz = `COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')`;
  const values: unknown[] = [salonId];
  const where: string[] = [];
  if (filters.start_date) { values.push(filters.start_date); where.push(`(wr.event_at AT TIME ZONE ${tz})::date >= $${values.length}::date`); }
  if (filters.end_date) { values.push(filters.end_date); where.push(`(wr.event_at AT TIME ZONE ${tz})::date <= $${values.length}::date`); }
  const source = await walletRevenueRows("= $1");
  const { rows } = await safeQuery(() => pool.query(
    `SELECT TO_CHAR(date_trunc('${granularity}', wr.event_at AT TIME ZONE ${tz}), 'YYYY-MM-DD') AS day, SUM(wr.amount) AS amount
       FROM (${source}) wr
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      GROUP BY 1`,
    values,
  ));
  return rows.map((r: any) => ({ date: String(r.day), amount: Number(r.amount) || 0 }));
},

// Payment-mode split for the Sales Summary graph page's pie chart — same
// filters and same billed-sales-only scope as getSalesSummaryReportChart
// above, just grouped by sales.payment_method instead of by day. A 'split'
// bill (part-Cash, part-UPI, etc.) is its own bucket rather than decomposed
// into its legs, matching what the report's own "Payment Mode" filter
// already means (it filters on this exact column, not on split legs).
async getSalesSummaryPaymentModeBreakdown(
  salonId: string,
  filters: SalesSummaryChartFilters
): Promise<{ payment_mode: string; total_bill: number; received_amount: number }[]> {
  const { where, values } = this._buildSalesSummaryWhere(salonId, filters);

  const query = `
    SELECT
      COALESCE(s.payment_method, 'unknown') AS payment_mode,
      COUNT(*)::int AS total_bill,
      COALESCE(SUM(
        CASE
          WHEN s.appointment_id IS NOT NULL THEN pay.paid_from_payments
          WHEN s.status = 'completed' THEN s.total_amount::numeric
          ELSE 0
        END
      ), 0) AS received_amount
    FROM sales s
    LEFT JOIN clients c ON s.client_id = c.id
    ${this._PAYMENT_LATERAL}
    ${this._APPOINTMENT_STATUS_JOIN}
    WHERE ${where}
    GROUP BY payment_mode
    ORDER BY received_amount DESC
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  return rows.map((r: any) => ({
    payment_mode: String(r.payment_mode),
    total_bill: Number(r.total_bill ?? 0),
    received_amount: Number(r.received_amount ?? 0),
  }));
},

// Sales by Item Type — used by both the graph page's "Sales by Item Type"
// bar chart AND its "Revenue Composition" donut (same figures, just two
// renderings — a donut of these same total_sale values as percentages is
// exactly what "composition" means here, so there's no separate query for
// it). sale_items.total_price is the line item's own final amount (already
// net of its own discount, gross-of-tax) — Total Sale by item type doesn't
// have a GST toggle of its own the way the sale-level figures above do,
// since GST is invoice-level, not allocated per line item.
async getSalesSummaryByItemType(
  salonId: string,
  filters: SalesSummaryChartFilters
): Promise<{ item_type: string; total_sale: number }[]> {
  const { where, values } = this._buildSalesSummaryWhere(salonId, filters);

  const query = `
    SELECT li.item_type, COALESCE(SUM(li.total_price), 0) AS total_sale
    FROM sales s
    JOIN sale_items li ON li.sale_id = s.id
    LEFT JOIN clients c ON s.client_id = c.id
    ${this._APPOINTMENT_STATUS_JOIN}
    WHERE ${where}
    GROUP BY li.item_type
    ORDER BY total_sale DESC
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  return rows.map((r: any) => ({
    item_type: String(r.item_type),
    total_sale: Number(r.total_sale ?? 0),
  }));
},

// Paid vs Partial bill counts/totals — same displayed-status vocabulary as
// the report's own Payment Status filter (_buildSalesSummaryWhere's
// payment_statuses), grouped instead of filtered.
async getSalesSummaryByPaymentStatus(
  salonId: string,
  filters: SalesSummaryChartFilters
): Promise<{ payment_status: string; total_bill: number; total_sale: number }[]> {
  const { where, values } = this._buildSalesSummaryWhere(salonId, filters);
  const priceExpr = filters.include_gst === false
    ? "(s.total_amount::numeric - COALESCE(s.tax_amount, 0))"
    : "s.total_amount::numeric";

  const total = await totalSaleSql(priceExpr);

  const query = `
    SELECT
      (CASE
        WHEN s.appointment_id IS NOT NULL THEN COALESCE(a.status::text, 'booked')
        WHEN s.status = 'completed' THEN 'paid'
        WHEN s.status = 'cancelled' THEN 'cancelled'
        WHEN s.status = 'refunded' THEN 'refunded'
        ELSE 'booked'
      END) AS payment_status,
      COUNT(*)::int AS total_bill,
      COALESCE(SUM(${total.price}), 0) AS total_sale
    FROM sales s
    LEFT JOIN clients c ON s.client_id = c.id
    ${this._APPOINTMENT_STATUS_JOIN}
    WHERE ${where}
    GROUP BY payment_status
    ORDER BY total_bill DESC
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  return rows.map((r: any) => ({
    payment_status: String(r.payment_status),
    total_bill: Number(r.total_bill ?? 0),
    total_sale: Number(r.total_sale ?? 0),
  }));
},

// Top Staff by Sales — line-item-level (sale_items.staff_id, falling back
// to sales.staff_id), same convention _buildSalesSummaryWhere's own Staff
// filter already uses, since a sale's line items can each carry their own
// staff (membership/package/product-only sales record staff per line item,
// not on the sale itself).
async getSalesSummaryTopStaff(
  salonId: string,
  filters: SalesSummaryChartFilters,
  limit: number = 5
): Promise<{ staff_id: string | null; staff_name: string; total_sale: number }[]> {
  const { where, values, nextIndex } = this._buildSalesSummaryWhere(salonId, filters);

  const query = `
    SELECT
      member.staff_id AS staff_id,
      TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))) AS staff_name,
      COALESCE(SUM(li.total_price / cardinality(${lineStaffIdsSql("li", "s.staff_id")})), 0) AS total_sale
    FROM sales s
    JOIN sale_items li ON li.sale_id = s.id
    CROSS JOIN LATERAL unnest(${lineStaffIdsSql("li", "s.staff_id")}) AS member(staff_id)
    LEFT JOIN staff st ON st.id = member.staff_id
    LEFT JOIN clients c ON s.client_id = c.id
    ${this._APPOINTMENT_STATUS_JOIN}
    WHERE ${where} AND member.staff_id IS NOT NULL
    -- Grouped by the full expressions, not the "staff_id"/"staff_name"
    -- output aliases — sale_items itself has a real staff_id column, so the
    -- bare alias is ambiguous between the SELECT-list name and that column.
    GROUP BY member.staff_id, TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, '')))
    ORDER BY total_sale DESC
    LIMIT $${nextIndex}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, limit]));
  return rows.map((r: any) => ({
    staff_id: r.staff_id ? String(r.staff_id) : null,
    staff_name: r.staff_name?.trim() || "Unknown",
    total_sale: Number(r.total_sale ?? 0),
  }));
},

// Top Services by Sales — li.name is the line item's own captured name at
// time of sale (not a live join to `services`), so a since-renamed or
// deleted service still shows correctly under whatever it was called then.
async getSalesSummaryTopServices(
  salonId: string,
  filters: SalesSummaryChartFilters,
  limit: number = 5
): Promise<{ service_id: string | null; service_name: string; total_sale: number }[]> {
  const { where, values, nextIndex } = this._buildSalesSummaryWhere(salonId, filters);

  const query = `
    SELECT
      li.item_id AS service_id,
      li.name AS service_name,
      COALESCE(SUM(li.total_price), 0) AS total_sale
    FROM sales s
    JOIN sale_items li ON li.sale_id = s.id AND li.item_type = 'service'
    LEFT JOIN clients c ON s.client_id = c.id
    ${this._APPOINTMENT_STATUS_JOIN}
    WHERE ${where}
    GROUP BY li.item_id, li.name
    ORDER BY total_sale DESC
    LIMIT $${nextIndex}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, limit]));
  return rows.map((r: any) => ({
    service_id: r.service_id ? String(r.service_id) : null,
    service_name: String(r.service_name ?? "Unknown"),
    total_sale: Number(r.total_sale ?? 0),
  }));
},

// Sales by Service Category — unlike Top Services above, this needs the
// live `services`/`service_categories` join (not the line item's own
// captured name) since category membership isn't captured on the line item
// itself, only derivable from the service's current category.
async getSalesSummaryByCategory(
  salonId: string,
  filters: SalesSummaryChartFilters
): Promise<{ category_id: string; category_name: string; total_sale: number }[]> {
  const { where, values } = this._buildSalesSummaryWhere(salonId, filters);

  const query = `
    SELECT
      sc.id AS category_id,
      sc.name AS category_name,
      COALESCE(SUM(li.total_price), 0) AS total_sale
    FROM sales s
    JOIN sale_items li ON li.sale_id = s.id AND li.item_type = 'service'
    JOIN services sv ON sv.id = li.item_id
    JOIN service_categories sc ON sc.id = sv.category_id
    LEFT JOIN clients c ON s.client_id = c.id
    ${this._APPOINTMENT_STATUS_JOIN}
    WHERE ${where}
    GROUP BY sc.id, sc.name
    ORDER BY total_sale DESC
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  return rows.map((r: any) => ({
    category_id: String(r.category_id),
    category_name: String(r.category_name),
    total_sale: Number(r.total_sale ?? 0),
  }));
},

// Day-of-week × time-of-day volume matrix for the graph page's heatmap.
// Buckets are fixed thirds of the business day in IST (Morning < 12pm,
// Afternoon 12-5pm, Evening >= 5pm) — coarse on purpose, matching what the
// heatmap actually needs to show (a shape, not exact hours).
async getSalesSummaryHeatmap(
  salonId: string,
  filters: SalesSummaryChartFilters
): Promise<{ day_of_week: number; time_bucket: "morning" | "afternoon" | "evening"; total_bill: number; total_sale: number }[]> {
  const { where, values } = this._buildSalesSummaryWhere(salonId, filters);
  const priceExpr = filters.include_gst === false
    ? "(s.total_amount::numeric - COALESCE(s.tax_amount, 0))"
    : "s.total_amount::numeric";
  const istInstant = `COALESCE(a.scheduled_at, s.created_at) AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')`;

  const total = await totalSaleSql(priceExpr);

  const query = `
    SELECT
      EXTRACT(ISODOW FROM (${istInstant}))::int AS day_of_week,
      (CASE
        WHEN EXTRACT(HOUR FROM (${istInstant})) < 12 THEN 'morning'
        WHEN EXTRACT(HOUR FROM (${istInstant})) < 17 THEN 'afternoon'
        ELSE 'evening'
      END) AS time_bucket,
      COUNT(*)::int AS total_bill,
      COALESCE(SUM(${total.price}), 0) AS total_sale
    FROM sales s
    LEFT JOIN clients c ON s.client_id = c.id
    ${this._APPOINTMENT_STATUS_JOIN}
    WHERE ${where}
    GROUP BY day_of_week, time_bucket
    ORDER BY day_of_week, time_bucket
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  return rows.map((r: any) => ({
    day_of_week: Number(r.day_of_week),
    time_bucket: r.time_bucket as "morning" | "afternoon" | "evening",
    total_bill: Number(r.total_bill ?? 0),
    total_sale: Number(r.total_sale ?? 0),
  }));
},

// "Sales vs Previous Period" — same filters, shifted to the equal-length
// window immediately before the current start_date. Returns null when the
// current range has no start/end (nothing to shift relative to).
async getSalesSummaryPreviousPeriodStats(
  salonId: string,
  filters: SalesSummaryChartFilters
): Promise<{ total_bill: number; total_sale: number; received_amount: number } | null> {
  if (!filters.start_date || !filters.end_date) return null;

  // Pure calendar-date arithmetic (UTC-anchored via the "Z" suffix so it
  // never depends on the server process's own local timezone) — these are
  // "YYYY-MM-DD" strings, not real instants, so there's no IST conversion
  // to get wrong here, just day counting.
  const start = new Date(`${filters.start_date}T00:00:00Z`);
  const end = new Date(`${filters.end_date}T00:00:00Z`);
  const dayMs = 24 * 60 * 60 * 1000;
  const rangeDays = Math.max(1, Math.round((end.getTime() - start.getTime()) / dayMs) + 1);
  const prevEnd = new Date(start.getTime() - dayMs);
  const prevStart = new Date(prevEnd.getTime() - (rangeDays - 1) * dayMs);
  const toISO = (d: Date) => d.toISOString().slice(0, 10);

  const stats = await this.getSalesSummaryReportStats(salonId, {
    ...filters,
    start_date: toISO(prevStart),
    end_date: toISO(prevEnd),
  });

  return {
    total_bill: stats.total_bill,
    total_sale: stats.total_sale,
    received_amount: stats.received_amount,
  };
},

async getSalesSummaryReportRows(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; staff_id?: string; staff_ids?: string[]; search?: string;
    status?: string; category_id?: string; category_ids?: string[]; page?: number; limit?: number; is_export?: boolean;
    payment_mode?: string; payment_modes?: string[];
    item_type?: string; item_types?: string[];
    service_id?: string; service_ids?: string[];
    payment_status?: string; payment_statuses?: string[];
    include_gst?: boolean;
  }
): Promise<{
  items: SalesSummaryReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values, nextIndex } = this._buildSalesSummaryWhere(salonId, filters);
  const unbilled = this._UNBILLED_APPOINTMENT_ROWS_CTE(filters, nextIndex, true);
  let idx = unbilled.nextIndex;
  // Same GST toggle as getSalesSummaryReportStats — Grand Total switches
  // between gross (default) and net-of-GST; the GST column itself (tax_amount)
  // is left untouched either way so it keeps showing what was actually taxed.
  const priceExpr = filters.include_gst === false
    ? "(s.total_amount - COALESCE(s.tax_amount, 0))"
    : "s.total_amount";
  const unbilledPriceExpr = filters.include_gst === false ? "(u.price - u.tax_amount)" : "u.price";

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    WITH sales_side AS (
      SELECT
        s.id, s.invoice_number, s.created_at, s.payment_method, s.payment_reference,
        s.appointment_id,
        ${this._STATUS_EXPR} AS status,
        s.subtotal AS actual_price, ${priceExpr} AS price,
        -- Deliberately NOT s.discount_amount — that column is a revenue-
        -- recognition figure (payments.service.ts folds membership wallet +
        -- membership discount into it too, see its recordTransaction() call),
        -- not "the discount shown on the bill". Manual/coupon only — the
        -- membership discount belongs with membership_wallet_used below (it's
        -- a membership benefit, not a generic bill discount), not here.
        COALESCE(pay.manual_discount_used, 0) AS discount_amount,
        -- Stored on the sale itself at checkout (payments.service.ts) —
        -- retrieved here, never recomputed, per report-consistency requirement.
        s.coupon_code AS report_coupon_code,
        COALESCE(s.coupon_discount_amount, 0) AS coupon_discount_amount,
        COALESCE(s.referral_discount_amount, 0) AS referral_discount_amount,
        COALESCE(s.tax_amount, 0) AS tax_amount,
        s.tip_amount,
        c.full_name AS client_name, c.phone_number AS client_phone,
        -- Every distinct staff member attributed across this sale's line
        -- items (falling back to the sale's own staff_id per item, same
        -- COALESCE(si.staff_id, s.staff_id) convention as
        -- sales.repository.ts::findItemsBySaleId()) — a single joined staff
        -- name here used to show only whichever staff happened to be picked
        -- first, hiding every other staff member on a multi-staff sale (e.g.
        -- one staff on the service, another on a retail product).
        COALESCE(items.staff_names, '—') AS staff_name,
        COALESCE(items.item_description, '—') AS item_description,
        COALESCE(items.item_types, '—') AS item_types,
        CASE
          WHEN s.appointment_id IS NOT NULL THEN pay.paid_from_payments
          WHEN s.status = 'completed' THEN s.total_amount::numeric
          ELSE 0
        END AS paid_amount,
        COALESCE(pay.latest_due, 0) AS due_amount,
        COALESCE(pay.ewallet_used, 0) AS ewallet_used,
        -- Both membership benefits combined — wallet redemption AND discount
        -- are each "covered by their membership", one column, not split
        -- across "Membership" and "Discount".
        COALESCE(pay.membership_wallet_used, 0) + COALESCE(pay.membership_discount_used, 0) AS membership_wallet_used,
        -- ₹ of this bill covered by an already-purchased package's sessions.
        -- Its own column rather than folded into membership above: a package
        -- session and a membership benefit are different things to a salon
        -- owner reading this report.
        COALESCE(pay.package_used, 0) AS package_used,
        COALESCE(pay.reward_points_value, 0) AS reward_points_value,
        COALESCE(pay.referral_credit_used, 0) AS referral_credit_used
      FROM sales s
      LEFT JOIN clients c ON s.client_id = c.id
      ${this._PAYMENT_LATERAL}
      ${this._APPOINTMENT_STATUS_JOIN}
      LEFT JOIN LATERAL (
        SELECT
          STRING_AGG(DISTINCT si.name, ', ') AS item_description,
          STRING_AGG(DISTINCT si.item_type, ', ') AS item_types,
          STRING_AGG(DISTINCT staff_lines.staff_name, ', ' ORDER BY staff_lines.staff_name) AS staff_names
        FROM sale_items si
        LEFT JOIN LATERAL (
          SELECT NULLIF(TRIM(CONCAT(COALESCE(st2.first_name, ''), ' ', COALESCE(st2.last_name, ''))), '') AS staff_name
          FROM staff st2 WHERE st2.id = ANY(${lineStaffIdsSql("si", "s.staff_id")})
        ) staff_lines ON TRUE
        WHERE si.sale_id = s.id
      ) items ON TRUE
      WHERE ${where}
    ),
    appt_side AS (
      SELECT
        u.id, u.invoice_number, u.created_at, u.payment_method,
        NULL::text AS payment_reference,
        u.appointment_id, u.status,
        u.actual_price, ${unbilledPriceExpr} AS price, u.discount_amount,
        NULL::text AS report_coupon_code, 0::numeric AS coupon_discount_amount, 0::numeric AS referral_discount_amount,
        u.tax_amount, u.tip_amount,
        u.client_name, u.client_phone, u.staff_name,
        u.item_description, u.item_types,
        u.paid_amount, u.due_amount,
        u.ewallet_used, u.membership_wallet_used, u.package_used,
        u.reward_points_value, u.referral_credit_used
      FROM (${unbilled.sql}) u
    ),
    unified AS (
      SELECT * FROM sales_side
      UNION ALL
      SELECT * FROM appt_side
    )
    SELECT *, COUNT(*) OVER() AS total_count
    FROM unified
    ORDER BY NULLIF(regexp_replace(invoice_number, '\\D', '', 'g'), '')::bigint DESC NULLS LAST, created_at DESC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...unbilled.values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: SalesSummaryReportRow[] = rows.map((row: any) => ({
    id: row.id,
    appointment_id: row.appointment_id,
    invoice_number: row.invoice_number,
    client_name: row.client_name,
    client_phone: row.client_phone,
    item_description: row.item_description,
    item_types: row.item_types,
    actual_price: Number(row.actual_price ?? 0),
    price: Number(row.price ?? 0),
    discount_amount: Number(row.discount_amount ?? 0),
    coupon_code: row.report_coupon_code,
    coupon_discount_amount: Number(row.coupon_discount_amount ?? 0),
    referral_discount_amount: Number(row.referral_discount_amount ?? 0),
    tax_amount: Number(row.tax_amount ?? 0),
    paid_amount: Number(row.paid_amount ?? 0),
    due_amount: Number(row.due_amount ?? 0),
    tip_amount: Number(row.tip_amount ?? 0),
    ewallet_used: Number(row.ewallet_used ?? 0),
    membership_wallet_used: Number(row.membership_wallet_used ?? 0),
    package_used: Number(row.package_used ?? 0),
    reward_points_value: Number(row.reward_points_value ?? 0),
    referral_credit_used: Number(row.referral_credit_used ?? 0),
    payment_method: row.payment_method,
    payment_reference: row.payment_reference,
    status: row.status,
    created_at: row.created_at,
    staff_name: row.staff_name,
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

async getSaleDetail(salonId: string, saleId: string): Promise<SaleDetailResponse> {
  const { rows: saleRows } = await safeQuery(() => pool.query(
    `SELECT
      s.id, s.invoice_number, s.status, s.created_at, s.appointment_id,
      s.subtotal, s.discount_amount, s.tip_amount, s.tax_amount, s.ex_charges, s.travel_charge, s.total_amount,
      s.payment_method, s.payment_reference, s.notes,
      s.coupon_code, s.discount_percent, s.discount_type,
      s.manual_discount_amount, s.coupon_id, s.coupon_discount_amount, s.coupon_discount_type,
      s.referral_discount_amount, s.referral_id, s.referral_source,
      c.full_name AS client_name, c.phone_number AS client_phone,
      NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), '') AS staff_name
    FROM sales s
    LEFT JOIN clients c ON s.client_id = c.id
    LEFT JOIN staff st ON st.id = COALESCE(
      s.staff_id,
      (SELECT si.staff_id FROM sale_items si WHERE si.sale_id = s.id AND si.staff_id IS NOT NULL LIMIT 1)
    )
    WHERE s.id = $1 AND s.salon_id = $2`,
    [saleId, salonId]
  ));
  const saleRow = saleRows[0];
  if (!saleRow) {
    return { sale: null, items: [], payment: null };
  }

  const sale: SaleDetailHeader = {
    id: saleRow.id,
    invoice_number: saleRow.invoice_number,
    status: saleRow.status,
    created_at: saleRow.created_at,
    client_name: saleRow.client_name,
    client_phone: saleRow.client_phone,
    staff_name: saleRow.staff_name,
    subtotal: Number(saleRow.subtotal ?? 0),
    discount_amount: Number(saleRow.discount_amount ?? 0),
    tip_amount: Number(saleRow.tip_amount ?? 0),
    tax_amount: Number(saleRow.tax_amount ?? 0),
    ex_charges: Number(saleRow.ex_charges ?? 0),
    travel_charge: Number(saleRow.travel_charge ?? 0),
    total_amount: Number(saleRow.total_amount ?? 0),
    payment_method: saleRow.payment_method,
    payment_reference: saleRow.payment_reference,
    notes: saleRow.notes,
    coupon_code: saleRow.coupon_code,
    discount_percent: saleRow.discount_percent != null ? Number(saleRow.discount_percent) : null,
    discount_type: saleRow.discount_type,
    appointment_id: saleRow.appointment_id,
    manual_discount_amount: Number(saleRow.manual_discount_amount ?? 0),
    coupon_id: saleRow.coupon_id,
    coupon_discount_amount: Number(saleRow.coupon_discount_amount ?? 0),
    coupon_discount_type: saleRow.coupon_discount_type,
    referral_discount_amount: Number(saleRow.referral_discount_amount ?? 0),
    referral_id: saleRow.referral_id,
    referral_source: saleRow.referral_source,
  };

  const { rows: itemRows } = await safeQuery(() => pool.query(
    `SELECT
      si.id, si.item_type, si.item_id, si.name, si.quantity, si.unit_price,
      si.discount_amount, si.total_price,
      -- Everyone on the line, main staff member first.
      (SELECT STRING_AGG(NULLIF(TRIM(CONCAT(COALESCE(st2.first_name, ''), ' ', COALESCE(st2.last_name, ''))), ''), ', ' ORDER BY member.position)
         FROM unnest(${lineStaffIdsSql("si", "h.staff_id")}) WITH ORDINALITY AS member(staff_id, position)
         JOIN staff st2 ON st2.id = member.staff_id) AS staff_name
    FROM sale_items si
    JOIN sales h ON h.id = si.sale_id
    WHERE si.sale_id = $1`,
    [saleId]
  ));
  const items: SaleDetailItem[] = itemRows.map((row: any) => ({
    id: row.id,
    item_type: row.item_type,
    item_id: row.item_id,
    name: row.name,
    quantity: Number(row.quantity ?? 0),
    unit_price: Number(row.unit_price ?? 0),
    discount_amount: Number(row.discount_amount ?? 0),
    total_price: Number(row.total_price ?? 0),
    staff_name: row.staff_name,
  }));

  let payment: SaleDetailPayment | null = null;
  if (sale.appointment_id) {
    const { rows: payRows } = await safeQuery(() => pool.query(
      `SELECT
        COALESCE(SUM(p.paid_amount) FILTER (WHERE p.status IN ('completed', 'partial', 'refunded')), 0) AS paid_amount,
        COALESCE(MAX(p.due_amount) FILTER (
          WHERE p.created_at = (SELECT MAX(created_at) FROM payments WHERE appointment_id = $1)
        ), 0) AS due_amount,
        COALESCE(SUM(p.ewallet_used), 0) AS ewallet_used,
        COALESCE(SUM(p.membership_wallet_used), 0) AS membership_wallet_used,
        -- MAX, not SUM — membership_discount_used is CUMULATIVE per
        -- appointment (every payment row re-reads/re-writes the full
        -- total-so-far, not a per-call delta), same contract as every other
        -- MAX(p.membership_discount_used) read elsewhere in this file.
        COALESCE(MAX(p.membership_discount_used) FILTER (WHERE p.status IN ('completed', 'partial')), 0) AS membership_discount_used,
        COALESCE(SUM(p.reward_points_value), 0) AS reward_points_value,
        COALESCE(SUM(p.referral_credit_used), 0) AS referral_credit_used,
        (ARRAY_AGG(p.tax_breakdown ORDER BY p.created_at DESC))[1] AS tax_breakdown
      FROM payments p
      WHERE p.appointment_id = $1`,
      [sale.appointment_id]
    ));
    const payRow = payRows[0];
    if (payRow) {
      payment = {
        paid_amount: Number(payRow.paid_amount ?? 0),
        due_amount: Number(payRow.due_amount ?? 0),
        ewallet_used: Number(payRow.ewallet_used ?? 0),
        membership_wallet_used: Number(payRow.membership_wallet_used ?? 0),
        membership_discount_used: Number(payRow.membership_discount_used ?? 0),
        reward_points_value: Number(payRow.reward_points_value ?? 0),
        referral_credit_used: Number(payRow.referral_credit_used ?? 0),
        tax_breakdown: payRow.tax_breakdown ?? null,
      };
    }
  }

  return { sale, items, payment };
},

// ======================================================
// DAILY SHEET REPORT (independent report API)
// POST /api/report/daily-sheet — reads sales/sale_items directly, one row
// per line item. Never calls the Appointment API/service.
// ======================================================

// Sale-level filters go in `where` (safe against s./c. columns, which are
// never NULL-able via the sale_items join). item-level filters (service_id,
// staff_id via si., search's si.name arm) go in `saleItemsJoin` instead of
// WHERE — sale_items is now LEFT JOINed (see getDailySheetReport) so a sale
// can still surface even when it happens to have no matching/any line item;
// a WHERE on si.* would silently turn that LEFT JOIN back into an INNER
// JOIN and drop the sale entirely, same class of bug fixed for Client
// Revenue (SCRUM-1066).
_buildDailySheetWhere(
  salonId: string,
  filters: {
    date?: string;
    service_id?: string;
    service_ids?: string[];
    staff_ids?: string[];
    search?: string;
    payment_mode?: string;
    payment_modes?: string[];
    status?: string;
    statuses?: string[];
    item_type?: string;
    item_types?: string[];
    time_from?: string;
    time_to?: string;
    home_service?: string;
  }
): { where: string; saleItemsJoin: string; values: any[]; nextIndex: number } {
  const values: any[] = [salonId];
  const where = ["s.salon_id = $1", "s.status <> 'draft'"];
  const saleItemsJoin = ["si.sale_id = s.id"];
  let idx = 2;
  // Home Service filter: "yes" = home visits only, "no" = salon visits only (a walk-in sale with no booking counts as a salon visit).
  const homeServiceSql = this._homeServiceSql(filters.home_service);
  if (homeServiceSql) where.push(homeServiceSql);

  // Dates by the appointment's actual scheduled visit (falling back to
  // s.created_at for walk-in sales with no linked appointment), matching
  // _buildSalesSummaryWhere's same fix and bringing the billed side back in
  // line with the unbilled side (_UNBILLED_APPOINTMENT_DAILY_ROWS_CTE),
  // which has always filtered by scheduled_at. Both converted to IST before
  // taking DATE() — a bare `DATE(timestamptz)` reads midnight in the DB
  // SESSION timezone (UTC), not IST, so a booking between 12:00 AM-5:29 AM
  // IST would otherwise silently bucket into the previous day. Requires
  // _APPOINTMENT_STATUS_JOIN's `a` alias, already joined at every call site.
  if (filters.date) {
    where.push(`DATE(COALESCE(a.scheduled_at, s.created_at) AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')) = $${idx++}::date`);
    values.push(filters.date);
  }
  if (filters.time_from) {
    where.push(`s.created_at::time >= $${idx++}::time`);
    values.push(filters.time_from);
  }
  if (filters.time_to) {
    where.push(`s.created_at::time <= $${idx++}::time`);
    values.push(filters.time_to);
  }
  // Service/Staff/Item Type must all match the SAME line item, not be
  // satisfied independently by different items on a multi-item sale (e.g.
  // "Staff=John AND Item Type=product" must not pass a sale where John only
  // did a service and someone else sold the product). All three conditions
  // go into both `saleItemsJoin` (so the LEFT-JOINed si row displayed by the
  // outer query is the one actually matching every filter) and a single
  // combined EXISTS re-check (guards against the LEFT JOIN silently
  // admitting the sale with no matching line item at all, same reasoning as
  // the old per-filter EXISTS checks — just combined into one now).
  const lineItemConditions2: string[] = [];
  if (filters.service_ids && filters.service_ids.length > 0) {
    // Item ids are text: the line's item_id, or 'name:<name>' for lines saved
    // without one (e.g. memberships added on an appointment) — see
    // getDailySheetFiltersAvailable.
    saleItemsJoin.push(`COALESCE(si.item_id::text, 'name:' || si.name) = ANY($${idx}::text[])`);
    lineItemConditions2.push(`COALESCE(si2.item_id::text, 'name:' || si2.name) = ANY($${idx}::text[])`);
    values.push(filters.service_ids);
    idx++;
  } else if (filters.service_id) {
    saleItemsJoin.push(`si.item_id = $${idx}`);
    lineItemConditions2.push(`si2.item_id = $${idx}`);
    values.push(filters.service_id);
    idx++;
  }
  if (filters.staff_ids && filters.staff_ids.length > 0) {
    saleItemsJoin.push(`(COALESCE(si.staff_id, s.staff_id) = ANY($${idx}::uuid[]) OR ${coStaffJson("si")} ?| ($${idx}::uuid[])::text[])`);
    lineItemConditions2.push(`(COALESCE(si2.staff_id, s.staff_id) = ANY($${idx}::uuid[]) OR ${coStaffJson("si2")} ?| ($${idx}::uuid[])::text[])`);
    values.push(filters.staff_ids);
    idx++;
  }
  if (filters.item_types && filters.item_types.length > 0) {
    saleItemsJoin.push(`si.item_type = ANY($${idx}::text[])`);
    lineItemConditions2.push(`si2.item_type = ANY($${idx}::text[])`);
    values.push(filters.item_types);
    idx++;
  } else if (filters.item_type) {
    saleItemsJoin.push(`si.item_type = $${idx}`);
    lineItemConditions2.push(`si2.item_type = $${idx}`);
    values.push(filters.item_type);
    idx++;
  }
  if (lineItemConditions2.length > 0) {
    where.push(`EXISTS (SELECT 1 FROM sale_items si2 WHERE si2.sale_id = s.id AND ${lineItemConditions2.join(" AND ")})`);
  }
  if (filters.payment_modes && filters.payment_modes.length > 0) {
    const mode = paymentModeSql(filters.payment_modes, idx);
    where.push(mode.sql);
    values.push(...mode.values);
    idx += mode.values.length;
  } else if (filters.payment_mode) {
    where.push(`s.payment_method = $${idx++}`);
    values.push(filters.payment_mode);
  }
  if (filters.statuses && filters.statuses.length > 0) {
    // Mirrors _STATUS_EXPR (appointment-linked sales trust appointments.status,
    // walk-ins fall back to sales.status mapped onto the same vocabulary) —
    // filtering post-computation since the expression itself needs the
    // _APPOINTMENT_STATUS_JOIN alias `a`, already joined by the caller.
    where.push(`(${this._STATUS_EXPR}) = ANY($${idx++}::text[])`);
    values.push(filters.statuses);
  } else if (filters.status) {
    where.push(`(${this._STATUS_EXPR}) = $${idx++}`);
    values.push(filters.status);
  }
  if (filters.search?.trim()) {
    where.push(`(
      COALESCE(s.invoice_number, '') ILIKE $${idx}
      OR COALESCE(c.full_name, '') ILIKE $${idx}
      OR COALESCE(c.client_code, '') ILIKE $${idx}
      OR COALESCE(c.phone_number, '') ILIKE $${idx}
      OR COALESCE(si.name, '') ILIKE $${idx}
      OR ${lineStaffSearchSql("si", "s.staff_id", `$${idx}`)}
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }

  return { where: where.join(" AND "), saleItemsJoin: saleItemsJoin.join(" AND "), values, nextIndex: idx };
},

// Same gap as Sales Summary (see _UNBILLED_APPOINTMENT_ROWS_CTE): a
// partially-paid or not-yet-paid appointment has no sales/sale_items rows
// at all, so Daily Sheet — which reads sale_items — can never show it
// without this. One synthetic row per line item across all four JSONB
// arrays (services/package_items/product_items/membership_items), shaped
// identically to the sale_items-based SELECT so both sides UNION ALL
// cleanly. Does not take its own salonId slot — always embedded where $1
// is already bound (see getDailySheetReport).
_UNBILLED_APPOINTMENT_DAILY_ROWS_CTE(
  filters: {
    date?: string; service_id?: string; service_ids?: string[]; staff_ids?: string[]; search?: string;
    payment_mode?: string; payment_modes?: string[];
    status?: string; statuses?: string[];
    item_type?: string; item_types?: string[];
    time_from?: string; time_to?: string;
    home_service?: string;
  },
  startIdx: number
): { sql: string; values: any[]; nextIndex: number } {
  const values: any[] = [];
  const where = [
    "a.salon_id = $1",
    "a.deleted_at IS NULL",
    "a.status NOT IN ('cancelled', 'deleted', 'no-show')",
    "NOT EXISTS (SELECT 1 FROM sales sx WHERE sx.appointment_id = a.id)",
  ];
  let idx = startIdx;
  // Home Service filter: "yes" = home visits only, "no" = salon visits only (a walk-in sale with no booking counts as a salon visit).
  const homeServiceSql = this._homeServiceSql(filters.home_service);
  if (homeServiceSql) where.push(homeServiceSql);

  // IST calendar date, not the DB session's UTC — see the matching comment
  // in _buildDailySheetWhere.
  if (filters.date) {
    where.push(`DATE(a.scheduled_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')) = $${idx++}::date`);
    values.push(filters.date);
  }
  if (filters.time_from) {
    where.push(`a.created_at::time >= $${idx++}::time`);
    values.push(filters.time_from);
  }
  if (filters.time_to) {
    where.push(`a.created_at::time <= $${idx++}::time`);
    values.push(filters.time_to);
  }
  if (filters.service_ids && filters.service_ids.length > 0) {
    where.push(`COALESCE(src.item_id, 'name:' || src.name) = ANY($${idx++}::text[])`);
    values.push(filters.service_ids);
  } else if (filters.service_id) {
    where.push(`src.item_id = $${idx++}`);
    values.push(filters.service_id);
  }
  if (filters.staff_ids && filters.staff_ids.length > 0) {
    where.push(`(COALESCE(src.staff_id, a.staff_id) = ANY($${idx}::uuid[]) OR src.co_staff_ids ?| ($${idx}::uuid[])::text[])`);
    idx++;
    values.push(filters.staff_ids);
  }
  if (filters.payment_modes && filters.payment_modes.length > 0) {
    where.push(`pay.latest_method = ANY($${idx++}::text[])`);
    values.push(filters.payment_modes);
  } else if (filters.payment_mode) {
    where.push(`pay.latest_method = $${idx++}`);
    values.push(filters.payment_mode);
  }
  if (filters.item_types && filters.item_types.length > 0) {
    where.push(`src.item_type = ANY($${idx++}::text[])`);
    values.push(filters.item_types);
  } else if (filters.item_type) {
    where.push(`src.item_type = $${idx++}`);
    values.push(filters.item_type);
  }
  if (filters.statuses && filters.statuses.length > 0) {
    where.push(`a.status::text = ANY($${idx++}::text[])`);
    values.push(filters.statuses);
  } else if (filters.status) {
    where.push(`a.status::text = $${idx++}`);
    values.push(filters.status);
  }
  if (filters.search?.trim()) {
    where.push(`(
      COALESCE(c.full_name, '') ILIKE $${idx}
      OR COALESCE(c.client_code, '') ILIKE $${idx}
      OR COALESCE(c.phone_number, '') ILIKE $${idx}
      OR COALESCE(src.name, '') ILIKE $${idx}
      OR EXISTS (
        SELECT 1 FROM staff person
        WHERE (person.id = COALESCE(src.staff_id, a.staff_id) OR src.co_staff_ids ? person.id::text)
          AND person.salon_id = $1 AND TRIM(CONCAT(person.first_name, ' ', person.last_name)) ILIKE $${idx}
      )
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }

  const sql = `
    SELECT
      a.appointment_id,
      NULL::uuid AS sale_id,
      a.date,
      a.booking_time,
      -- Not yet invoiced — there is no bill time until checkout creates a sale.
      NULL::text AS bill_time,
      a.ticket_no,
      a.client_id,
      c.full_name AS client_name,
      src.item_id AS service_id,
      src.name AS service,
      src.item_type,
      st.id AS staff_id,
      NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), '') AS staff,
      -- Invoice-level Grand Total (tax/ex-charges-inclusive), NOT
      -- src.price * src.quantity — that's one line item's pre-tax net
      -- amount, so it undercounts a multi-item or qty>1 unbilled
      -- appointment's true total the same way sales_side's si.total_price
      -- did before. Mirrors _UNBILLED_APPOINTMENT_ROWS_CTE's formula
      -- (Sales Summary's equivalent), using the bill-level (unscoped)
      -- discount since Daily Sheet has no per-item-type discount display
      -- to keep consistent with.
      GREATEST(
        GREATEST(a.items_total - a.manual_discount - a.membership_discount_used, 0)
          * (1 + a.gst_percent / 100)
          + a.travel_charge * (1 + a.gst_percent / 100)
          + a.ex_charges + a.tip_amount,
        0
      ) AS amount,
      pay.latest_method AS payment_method,
      a.status::text AS status,
      pay.total_paid,
      pay.latest_due
    FROM (
      SELECT a.id, a.id AS appointment_id, a.salon_id, a.client_id, a.staff_id, a.status,
             a.created_at, a.scheduled_at, a.deleted_at, a.services,
             a.package_items, a.product_items, a.membership_items,
             a.is_home_service,
             TO_CHAR(a.scheduled_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'DD-MM-YYYY') AS date,
             TO_CHAR(a.scheduled_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'HH12:MI AM') AS booking_time,
             NULL::text AS ticket_no,
             COALESCE(a.gst_percent, 0) AS gst_percent,
             COALESCE(a.ex_charges, 0) AS ex_charges,
             COALESCE(a.travel_charge, 0) AS travel_charge,
             COALESCE(a.tip_amount, 0) AS tip_amount,
             COALESCE(items_totals.items_total, 0) AS items_total,
             CASE
               WHEN a.discount_type = 'percentage'
                 THEN COALESCE(items_totals.items_total, 0) * (COALESCE(a.discount_value, 0) / 100)
               ELSE COALESCE(a.discount_value, 0)
             END AS manual_discount,
             COALESCE(pay_discount.membership_discount_used, 0) AS membership_discount_used
      FROM appointments a
      LEFT JOIN LATERAL (
        SELECT SUM(src2.price * src2.quantity) AS items_total
        FROM (
          SELECT COALESCE(NULLIF(svc.value->>'price', '')::numeric, 0) AS price,
                 COALESCE(NULLIF(svc.value->>'quantity', '')::numeric, 1) AS quantity
          FROM jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)
          UNION ALL
          SELECT COALESCE(NULLIF(pkg.value->>'price', '')::numeric, 0),
                 COALESCE(NULLIF(pkg.value->>'quantity', '')::numeric, 1)
          FROM jsonb_array_elements(COALESCE(a.package_items, '[]'::jsonb)) AS pkg(value)
          UNION ALL
          SELECT COALESCE(NULLIF(prod.value->>'price', '')::numeric, 0),
                 COALESCE(NULLIF(prod.value->>'quantity', '')::numeric, 1)
          FROM jsonb_array_elements(COALESCE(a.product_items, '[]'::jsonb)) AS prod(value)
          UNION ALL
          SELECT COALESCE(NULLIF(mem.value->>'price', '')::numeric, 0),
                 COALESCE(NULLIF(mem.value->>'quantity', '')::numeric, 1)
          FROM jsonb_array_elements(COALESCE(a.membership_items, '[]'::jsonb)) AS mem(value)
        ) src2
      ) items_totals ON TRUE
      LEFT JOIN LATERAL (
        SELECT COALESCE(MAX(p.membership_discount_used) FILTER (WHERE p.status IN ('completed', 'partial')), 0) AS membership_discount_used
        FROM payments p WHERE p.appointment_id = a.id
      ) pay_discount ON TRUE
    ) a
    LEFT JOIN clients c ON a.client_id = c.id
    LEFT JOIN LATERAL (
      SELECT svc.value->>'name' AS name, svc.value->>'service_id' AS item_id,
             NULLIF(svc.value->>'staff_id', '')::uuid AS staff_id,
             COALESCE(NULLIF(svc.value->>'price', '')::numeric, 0) AS price,
             COALESCE(NULLIF(svc.value->>'quantity', '')::numeric, 1) AS quantity,
             'service' AS item_type,
             COALESCE(svc.value->'co_staff_ids', '[]'::jsonb) AS co_staff_ids
      FROM jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)
      UNION ALL
      SELECT pkg.value->>'name', pkg.value->>'package_id',
             NULLIF(pkg.value->>'staff_id', '')::uuid,
             COALESCE(NULLIF(pkg.value->>'price', '')::numeric, 0),
             COALESCE(NULLIF(pkg.value->>'quantity', '')::numeric, 1),
             'package', '[]'::jsonb
      FROM jsonb_array_elements(COALESCE(a.package_items, '[]'::jsonb)) AS pkg(value)
      UNION ALL
      SELECT prod.value->>'name', prod.value->>'product_id',
             NULLIF(prod.value->>'staff_id', '')::uuid,
             COALESCE(NULLIF(prod.value->>'price', '')::numeric, 0),
             COALESCE(NULLIF(prod.value->>'quantity', '')::numeric, 1),
             'product', '[]'::jsonb
      FROM jsonb_array_elements(COALESCE(a.product_items, '[]'::jsonb)) AS prod(value)
      UNION ALL
      SELECT mem.value->>'name', mem.value->>'membership_id',
             NULLIF(mem.value->>'staff_id', '')::uuid,
             COALESCE(NULLIF(mem.value->>'price', '')::numeric, 0),
             COALESCE(NULLIF(mem.value->>'quantity', '')::numeric, 1),
             'membership', '[]'::jsonb
      FROM jsonb_array_elements(COALESCE(a.membership_items, '[]'::jsonb)) AS mem(value)
    ) src ON TRUE
    LEFT JOIN staff st ON st.id = ANY(
      ARRAY[COALESCE(src.staff_id, a.staff_id)] || ARRAY(SELECT jsonb_array_elements_text(src.co_staff_ids)::uuid)
    )
    LEFT JOIN LATERAL (
      SELECT
        MAX(p.payment_method) FILTER (
          WHERE p.created_at = (SELECT MAX(p2.created_at) FROM payments p2 WHERE p2.appointment_id = a.appointment_id)
        ) AS latest_method,
        -- A "partial" appointment (paid something, not yet fully checked
        -- out/invoiced) has real payments rows even with no sales row yet —
        -- same source Sales Summary's own unbilled CTE uses
        -- (_UNBILLED_APPOINTMENT_ROWS_CTE's pay.total_paid/latest_due), so
        -- this reconciles instead of always showing "$0 paid, fully due".
        COALESCE(SUM(p.paid_amount) FILTER (WHERE p.status IN ('completed', 'partial')), 0) AS total_paid,
        COALESCE(MAX(p.due_amount) FILTER (
          WHERE p.created_at = (SELECT MAX(p2.created_at) FROM payments p2 WHERE p2.appointment_id = a.appointment_id)
        ), 0) AS latest_due
      FROM payments p
      WHERE p.appointment_id = a.appointment_id
    ) pay ON TRUE
    WHERE src.name IS NOT NULL AND ${where.join(" AND ")}
  `;

  return { sql, values, nextIndex: idx };
},

async getDailySheetReport(
  salonId: string,
  filters: {
    date?: string; service_id?: string; service_ids?: string[]; staff_ids?: string[]; search?: string;
    payment_mode?: string; payment_modes?: string[];
    status?: string; statuses?: string[];
    item_type?: string; item_types?: string[];
    time_from?: string; time_to?: string;
    home_service?: string;
    page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: DailySheetReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
  total_amount: number;
  total_paid: number;
  total_due: number;
  invoice_count: number;
  client_count: number;
  staff_count: number;
  items_count: number;
  pending_payment_count: number;
  fully_paid_count: number;
}> {
  const { where, saleItemsJoin, values, nextIndex } = this._buildDailySheetWhere(salonId, filters);
  const unbilled = this._UNBILLED_APPOINTMENT_DAILY_ROWS_CTE(filters, nextIndex);
  let idx = unbilled.nextIndex;

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    WITH sales_side AS (
      SELECT
        s.appointment_id,
        s.id AS sale_id,
        TO_CHAR(s.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'DD-MM-YYYY') AS date,
        -- Booking Time: the appointment's actual scheduled slot, not when it
        -- was billed. Walk-in sales (no linked appointment) have no slot to
        -- show, so this falls back to the bill time itself.
        TO_CHAR(COALESCE(bk.scheduled_at, s.created_at) AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'HH12:MI AM') AS booking_time,
        -- Bill Time: when the invoice was actually created — always present
        -- for this side (every sales_side row has a sale).
        TO_CHAR(s.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'HH12:MI AM') AS bill_time,
        s.invoice_number AS ticket_no,
        s.client_id,
        c.full_name AS client_name,
        si.item_id::text AS service_id,
        si.name AS service,
        si.item_type,
        st.id AS staff_id,
        NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), '') AS staff,
        -- Invoice-level Grand Total (tax/ex-charges-inclusive), NOT
        -- si.total_price — that column is each line's pre-tax/pre-ex-charges
        -- net amount (quantity * unit_price - discount), so summing it across
        -- a multi-item invoice (or a qty>1 line) undercounts the true total
        -- by the invoice's tax_amount + ex_charges. Same constant-per-line
        -- convention as paid_amount/due_amount below, collapsed back to one
        -- row per invoice via MAX (a no-op on a constant) instead of SUM.
        s.total_amount::numeric AS amount,
        -- Sale-level paid/due, exactly as Sales Summary computes it (same
        -- _PAYMENT_LATERAL fields, same branches) — NOT prorated per line
        -- item. Every line item of the same sale carries the identical
        -- invoice-level figure; the grouped CTE re-collapses to one row per
        -- invoice via MIN/MAX (a no-op on a constant), so this always
        -- reconciles exactly with Sales Summary instead of drifting from
        -- proration rounding (si.total_price / s.subtotal can be lossy).
        CASE
          WHEN s.appointment_id IS NOT NULL THEN pay.paid_from_payments
          WHEN s.status = 'completed' THEN s.total_amount::numeric
          ELSE 0
        END AS paid_amount,
        COALESCE(pay.latest_due, 0) AS due_amount,
        s.payment_method,
        s.payment_reference,
        NULLIF(TRIM(s.coupon_code), '') AS coupon_code,
        COALESCE(s.coupon_discount_amount, 0) AS coupon_discount_amount,
        ${this._STATUS_EXPR} AS status,
        s.created_at AS sort_at
      FROM sales s
      LEFT JOIN sale_items si ON ${saleItemsJoin}
      LEFT JOIN clients c ON s.client_id = c.id
      LEFT JOIN staff st ON st.id = ANY(${lineStaffIdsSql("si", "s.staff_id")})
      LEFT JOIN appointments bk ON bk.id = s.appointment_id
      ${this._PAYMENT_LATERAL}
      ${this._APPOINTMENT_STATUS_JOIN}
      WHERE ${where}
    ),
    appt_side AS (
      SELECT
        u.appointment_id, u.sale_id, u.date, u.booking_time, u.bill_time, u.ticket_no, u.client_id, u.client_name,
        u.service_id, u.service, u.item_type, u.staff_id, u.staff, u.amount,
        -- Real payments can exist on an appointment before it's ever invoiced
        -- (a "partial" checkout) — same source as Sales Summary's own
        -- unbilled CTE (pay.total_paid/latest_due), not hardcoded to
        -- "$0 paid, fully due" like before. Appointment-level constant
        -- (same on every line item row), so grouped's MAX() is a no-op here
        -- too, same as sales_side.
        COALESCE(u.total_paid, 0) AS paid_amount,
        COALESCE(u.latest_due, 0) AS due_amount,
        u.payment_method, NULL::text AS payment_reference,
        NULL::text AS coupon_code, 0::numeric AS coupon_discount_amount, u.status,
        (SELECT a2.created_at FROM appointments a2 WHERE a2.id = u.appointment_id) AS sort_at
      FROM (${unbilled.sql}) u
    ),
    unified AS (
      SELECT * FROM sales_side
      UNION ALL
      SELECT * FROM appt_side
    ),
    -- One row per invoice/appointment (not per line item) — multi-item sales
    -- (e.g. a service + a membership on the same bill) used to surface as
    -- separate rows sharing an invoice number, which read as duplicates.
    -- Items/staff are combined into one display string per invoice; amount
    -- and tax are summed back up to the invoice total.
    grouped AS (
      SELECT
        COALESCE(sale_id::text, appointment_id::text) AS group_key,
        MIN(appointment_id::text)::uuid AS appointment_id,
        MIN(sale_id::text)::uuid AS sale_id,
        MIN(date) AS date,
        MIN(booking_time) AS booking_time,
        MIN(bill_time) AS bill_time,
        MIN(ticket_no) AS ticket_no,
        MIN(client_id::text)::uuid AS client_id,
        MIN(client_name) AS client_name,
        STRING_AGG(DISTINCT service, ', ') AS service,
        STRING_AGG(DISTINCT item_type, ', ') AS item_type,
        STRING_AGG(DISTINCT staff, ', ') AS staff,
        -- amount is now an invoice-level constant too (s.total_amount /
        -- the unbilled CTE's own invoice-level price), same as paid/due
        -- below — MAX collapses the fan-out from the LEFT JOIN sale_items
        -- (one row per line item) back to one row without re-summing it
        -- once per line item, which previously double/triple-counted a
        -- multi-item invoice's total.
        MAX(amount) AS amount,
        -- paid/due are a constant per invoice/appointment (every line item
        -- row of the same group carries the identical value), so MAX is a
        -- no-op collapse back to one row, not a real aggregation.
        MAX(paid_amount) AS paid_amount,
        MAX(due_amount) AS due_amount,
        MIN(payment_method) AS payment_method,
        MIN(payment_reference) AS payment_reference,
        MIN(coupon_code) AS coupon_code,
        MAX(coupon_discount_amount) AS coupon_discount_amount,
        MIN(status) AS status,
        MIN(sort_at) AS sort_at
      FROM unified
      GROUP BY COALESCE(sale_id::text, appointment_id::text)
    ),
    -- COUNT(DISTINCT ...) can't be a window function in Postgres, so these
    -- distinct counts over the WHOLE filtered set are computed as a single
    -- scalar-aggregate CTE and cross-joined onto every row instead.
    aggregates AS (
      SELECT
        COUNT(DISTINCT COALESCE(sale_id::text, appointment_id::text)) AS invoice_count,
        COUNT(DISTINCT client_id) AS client_count,
        COUNT(DISTINCT staff_id) AS staff_count
      FROM unified
    )
    SELECT grouped.*,
      SUM(amount) OVER() AS total_amount_sum,
      SUM(paid_amount) OVER() AS total_paid_sum,
      SUM(due_amount) OVER() AS total_due_sum,
      COUNT(*) FILTER (WHERE due_amount > 0.01) OVER() AS pending_payment_count,
      COUNT(*) FILTER (WHERE due_amount <= 0.01) OVER() AS fully_paid_count,
      COUNT(*) OVER() AS total_count,
      aggregates.invoice_count,
      aggregates.client_count,
      aggregates.staff_count
    FROM grouped, aggregates
    ORDER BY sort_at ASC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...unbilled.values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const totalAmount = rows.length ? Number(rows[0].total_amount_sum ?? 0) : 0;
  const totalPaid = rows.length ? Number(rows[0].total_paid_sum ?? 0) : 0;
  const totalDue = rows.length ? Number(rows[0].total_due_sum ?? 0) : 0;
  const invoiceCount = rows.length ? Number(rows[0].invoice_count ?? 0) : 0;
  const clientCount = rows.length ? Number(rows[0].client_count ?? 0) : 0;
  const staffCount = rows.length ? Number(rows[0].staff_count ?? 0) : 0;
  const pendingPaymentCount = rows.length ? Number(rows[0].pending_payment_count ?? 0) : 0;
  const fullyPaidCount = rows.length ? Number(rows[0].fully_paid_count ?? 0) : 0;
  const items: DailySheetReportRow[] = rows.map((row: any) => ({
    appointment_id: row.appointment_id,
    sale_id: row.sale_id,
    date: row.date,
    booking_time: row.booking_time,
    bill_time: row.bill_time,
    ticket_no: row.ticket_no,
    client_id: row.client_id,
    client_name: row.client_name,
    // One row per invoice now (grouped from potentially several line items),
    // so a single service_id/staff_id is no longer meaningful — `service`/
    // `staff` are comma-joined display strings instead.
    service_id: null,
    service: row.service,
    item_type: row.item_type,
    staff_id: null,
    staff: row.staff,
    amount: Number(row.amount ?? 0),
    paid_amount: Number(row.paid_amount ?? 0),
    due_amount: Number(row.due_amount ?? 0),
    payment_method: row.payment_method,
    payment_reference: row.payment_reference,
    coupon_code: row.coupon_code ?? null,
    coupon_discount_amount: Number(row.coupon_discount_amount ?? 0),
    status: row.status,
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
    total_amount: totalAmount,
    total_paid: totalPaid,
    total_due: totalDue,
    invoice_count: invoiceCount,
    client_count: clientCount,
    staff_count: staffCount,
    items_count: total,
    pending_payment_count: pendingPaymentCount,
    fully_paid_count: fullyPaidCount,
  };
},

// Distinct services/staff that have EVER appeared in this salon's sales —
// scoped only to salon_id, not the current date/filters, so the dropdown
// options stay complete and stable no matter what's currently selected.
// Zero separate /services or /staff API calls needed on the frontend.
async getDailySheetFiltersAvailable(salonId: string): Promise<DailySheetFiltersAvailable> {
  const { rows: serviceRows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT COALESCE(si.item_id::text, 'name:' || si.name) AS id, si.name AS label
     FROM sale_items si
     JOIN sales s ON s.id = si.sale_id
     WHERE s.salon_id = $1 AND s.status <> 'draft' AND si.name IS NOT NULL
     ORDER BY si.name ASC`,
    [salonId]
  ));

  const { rows: staffRows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT st.id, TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))) AS label
     FROM sale_items si
     JOIN sales s ON s.id = si.sale_id
     JOIN staff st ON st.id = ANY(${lineStaffIdsSql("si", "s.staff_id")})
     WHERE s.salon_id = $1 AND s.status <> 'draft'
     ORDER BY label ASC`,
    [salonId]
  ));

  const { rows: paymentModeRows } = await safeQuery(() => pool.query(
    `SELECT payment_method FROM (
       SELECT DISTINCT payment_method FROM sales
       WHERE salon_id = $1 AND status <> 'draft' AND payment_method IS NOT NULL
       UNION
       SELECT 'coupon' WHERE EXISTS (
         SELECT 1 FROM sales WHERE salon_id = $1 AND status <> 'draft' AND COALESCE(NULLIF(TRIM(coupon_code), ''), '') <> '')
     ) m ORDER BY payment_method ASC`,
    [salonId]
  ));

  return {
    services: serviceRows.map((r: any) => ({ id: r.id, label: r.label })),
    staff: staffRows.map((r: any) => ({ id: r.id, label: r.label })),
    payment_modes: paymentModeRows.map((r: any) => String(r.payment_method)),
  };
},

// ======================================================
// PRODUCT RETAIL REPORT (independent report API)
// POST /api/report/product-retail — reads sales/sale_items directly
// (item_type = 'product'), one row per line item. Never calls the
// Appointment API/service.
// ======================================================

_buildProductRetailWhere(
  salonId: string,
  filters: {
    start_date?: string;
    end_date?: string;
    product_id?: string;
    search?: string;
    staff_ids?: string[];
    brand_id?: string;
    brand_ids?: string[];
    category_id?: string;
    category_ids?: string[];
    min_price?: number;
    max_price?: number;
  }
): { where: string; values: any[]; nextIndex: number } {
  const values: any[] = [salonId];
  const where = ["s.salon_id = $1", "s.status <> 'draft'", "si.item_type = 'product'"];
  let idx = 2;

  if (filters.start_date) {
    where.push(`s.created_at >= $${idx++}::date`);
    values.push(filters.start_date);
  }
  if (filters.end_date) {
    where.push(`s.created_at < ($${idx++}::date + interval '1 day')`);
    values.push(filters.end_date);
  }
  if (filters.product_id) {
    where.push(`si.item_id = $${idx++}`);
    values.push(filters.product_id);
  }
  if (filters.staff_ids && filters.staff_ids.length > 0) {
    where.push(`COALESCE(si.staff_id, s.staff_id) = ANY($${idx++}::uuid[])`);
    values.push(filters.staff_ids);
  }
  if (filters.brand_ids && filters.brand_ids.length > 0) {
    where.push(`p.brand_id = ANY($${idx++}::uuid[])`);
    values.push(filters.brand_ids);
  } else if (filters.brand_id) {
    where.push(`p.brand_id = $${idx++}`);
    values.push(filters.brand_id);
  }
  if (filters.category_ids && filters.category_ids.length > 0) {
    where.push(`p.category_id = ANY($${idx++}::uuid[])`);
    values.push(filters.category_ids);
  } else if (filters.category_id) {
    where.push(`p.category_id = $${idx++}`);
    values.push(filters.category_id);
  }
  if (filters.min_price !== undefined) {
    where.push(`si.unit_price >= $${idx++}`);
    values.push(filters.min_price);
  }
  if (filters.max_price !== undefined) {
    where.push(`si.unit_price <= $${idx++}`);
    values.push(filters.max_price);
  }
  if (filters.search?.trim()) {
    where.push(`(
      COALESCE(s.invoice_number, '') ILIKE $${idx}
      OR COALESCE(c.full_name, '') ILIKE $${idx}
      OR COALESCE(c.client_code, '') ILIKE $${idx}
      OR COALESCE(c.phone_number, '') ILIKE $${idx}
      OR COALESCE(si.name, '') ILIKE $${idx}
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }

  return { where: where.join(" AND "), values, nextIndex: idx };
},

async getProductRetailReportStats(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; product_id?: string; search?: string;
    staff_ids?: string[]; brand_id?: string; brand_ids?: string[]; category_id?: string; category_ids?: string[]; min_price?: number; max_price?: number;
  }
): Promise<ProductRetailReportStats> {
  const { where, values } = this._buildProductRetailWhere(salonId, filters);

  const query = `
    SELECT
      COALESCE(SUM(si.quantity), 0)::int AS total_quantity,
      -- Actually collected (paid_amount), not the tax-inclusive billed
      -- amount — matches the Paid Amount column now shown on this report
      -- instead of Bill/GST. Same _PAYMENT_LATERAL proration as
      -- getProductRetailReportRows.
      COALESCE(SUM(
        CASE WHEN COALESCE(s.subtotal, 0) > 0
          THEN (CASE WHEN s.appointment_id IS NOT NULL THEN pay.paid_from_payments
                     WHEN s.status = 'completed' THEN s.total_amount::numeric
                     ELSE 0 END) * (si.total_price / s.subtotal)
          ELSE 0
        END
      ), 0) AS total_revenue,
      COUNT(DISTINCT si.item_id)::int AS unique_products,
      COUNT(*)::int AS line_items
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
    LEFT JOIN clients c ON s.client_id = c.id
    LEFT JOIN products p ON p.id = si.item_id
    ${this._PAYMENT_LATERAL}
    WHERE ${where}
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  const r = rows[0] ?? {};
  return {
    total_quantity: Number(r.total_quantity ?? 0),
    // Rounded to a whole number — SUM() over prorated paid_amount otherwise
    // leaves long floating-point tails/paise in the raw API response.
    total_revenue: Math.round(Number(r.total_revenue ?? 0)),
    unique_products: Number(r.unique_products ?? 0),
    line_items: Number(r.line_items ?? 0),
  };
},

async getProductRetailReportRows(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; product_id?: string; search?: string;
    staff_ids?: string[]; brand_id?: string; brand_ids?: string[]; category_id?: string; category_ids?: string[]; min_price?: number; max_price?: number;
    page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: ProductRetailReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values, nextIndex } = this._buildProductRetailWhere(salonId, filters);
  let idx = nextIndex;

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    SELECT
      s.id AS sale_id,
      TO_CHAR(s.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'YYYY-MM-DD') AS date,
      s.invoice_number AS invoice_no,
      s.client_id,
      c.full_name AS client_name,
      c.phone_number AS client_phone,
      st.id AS staff_id,
      NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), '') AS staff_name,
      si.item_id AS product_id,
      si.name AS product_name,
      p.brand_id, pb.name AS brand_name,
      p.category_id, sc.name AS category_name,
      si.quantity,
      si.unit_price AS price,
      si.total_price AS total,
      si.tax_amount, si.taxable_amount,
      s.payment_method,
      s.status,
      -- Sale-level paid/due (same _PAYMENT_LATERAL source as Sales Summary/
      -- Daily Sheet), prorated across this sale's line items by price share —
      -- safe here since each row is displayed as its own distinct line item,
      -- never re-grouped/re-summed back into one invoice afterward.
      CASE
        WHEN COALESCE(s.subtotal, 0) > 0
          THEN (CASE WHEN s.appointment_id IS NOT NULL THEN pay.paid_from_payments
                     WHEN s.status = 'completed' THEN s.total_amount::numeric
                     ELSE 0 END) * (si.total_price / s.subtotal)
        ELSE 0
      END AS paid_amount,
      CASE
        WHEN COALESCE(s.subtotal, 0) > 0
          THEN COALESCE(pay.latest_due, 0) * (si.total_price / s.subtotal)
        ELSE 0
      END AS due_amount,
      COUNT(*) OVER() AS total_count
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
    LEFT JOIN clients c ON s.client_id = c.id
    LEFT JOIN staff st ON st.id = COALESCE(si.staff_id, s.staff_id)
    LEFT JOIN products p ON p.id = si.item_id
    LEFT JOIN product_brands pb ON pb.id = p.brand_id
    LEFT JOIN service_categories sc ON sc.id = p.category_id
    ${this._PAYMENT_LATERAL}
    WHERE ${where}
    ORDER BY s.created_at DESC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: ProductRetailReportRow[] = rows.map((row: any) => ({
    sale_id: row.sale_id,
    date: row.date,
    invoice_no: row.invoice_no,
    client_id: row.client_id,
    client_name: row.client_name,
    client_phone: row.client_phone,
    staff_id: row.staff_id,
    staff_name: row.staff_name,
    product_id: row.product_id,
    product_name: row.product_name,
    brand_id: row.brand_id,
    brand_name: row.brand_name,
    category_id: row.category_id,
    category_name: row.category_name,
    quantity: Number(row.quantity ?? 0),
    price: Number(row.price ?? 0),
    total: Number(row.total ?? 0),
    tax_amount: Number(row.tax_amount ?? 0),
    taxable_amount: Number(row.taxable_amount ?? 0),
    // Rounded to a whole number — the proration division (× si.total_price /
    // s.subtotal) otherwise leaves long floating-point tails/paise.
    paid_amount: Math.round(Number(row.paid_amount ?? 0)),
    due_amount: Math.round(Number(row.due_amount ?? 0)),
    payment_method: row.payment_method,
    status: row.status,
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// Per-product units-sold + tax-inclusive revenue, for the "Sales" column on
// the Product Inventory report. Grouped by si.item_id (the real product row),
// not by name — same tables/tax-proration logic as getProductRetailReportRows,
// just aggregated instead of returned as line items.
async getProductInventorySales(
  salonId: string,
  filters: { start_date?: string; end_date?: string }
): Promise<Record<string, { quantity: number; revenue: number }>> {
  const { where, values } = this._buildProductRetailWhere(salonId, filters);

  const query = `
    SELECT
      si.item_id AS product_id,
      SUM(si.quantity) AS quantity,
      SUM(
        si.total_price + (
          CASE WHEN COALESCE(s.subtotal, 0) > 0
               THEN COALESCE(s.tax_amount, 0) * (si.total_price / s.subtotal)
               ELSE 0
          END
        )
      ) AS revenue
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
    WHERE ${where} AND si.item_id IS NOT NULL
    GROUP BY si.item_id
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  const result: Record<string, { quantity: number; revenue: number }> = {};
  for (const row of rows) {
    result[String(row.product_id)] = {
      quantity: Number(row.quantity ?? 0),
      revenue: Number(row.revenue ?? 0),
    };
  }
  return result;
},

// Distinct products that have EVER been sold in this salon — scoped only to
// salon_id, not the current date/filters, so the dropdown stays complete.
// Zero separate /products API call needed on the frontend.
async getProductRetailFiltersAvailable(salonId: string): Promise<{
  products: ProductRetailFilterOption[];
  staff: ProductRetailFilterOption[];
  brands: ProductRetailFilterOption[];
  categories: ProductRetailFilterOption[];
}> {
  const { rows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT si.item_id AS id, si.name AS label
     FROM sale_items si
     JOIN sales s ON s.id = si.sale_id
     WHERE s.salon_id = $1 AND s.status <> 'draft' AND si.item_type = 'product' AND si.item_id IS NOT NULL
     ORDER BY si.name ASC`,
    [salonId]
  ));

  const { rows: staffRows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT st.id, TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))) AS label
     FROM sale_items si
     JOIN sales s ON s.id = si.sale_id
     JOIN staff st ON st.id = COALESCE(si.staff_id, s.staff_id)
     WHERE s.salon_id = $1 AND s.status <> 'draft' AND si.item_type = 'product'
     ORDER BY label ASC`,
    [salonId]
  ));

  // LEFT (not INNER) JOINs throughout — a sold product with no brand_id/
  // category_id assigned must not silently vanish the whole row from these
  // option lists; it's just excluded by the trailing IS NOT NULL instead.
  const { rows: brandRows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT pb.id, pb.name AS label
     FROM sale_items si
     JOIN sales s ON s.id = si.sale_id
     LEFT JOIN products p ON p.id = si.item_id
     LEFT JOIN product_brands pb ON pb.id = p.brand_id
     WHERE s.salon_id = $1 AND s.status <> 'draft' AND si.item_type = 'product' AND pb.id IS NOT NULL
     ORDER BY label ASC`,
    [salonId]
  ));

  const { rows: categoryRows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT sc.id, sc.name AS label
     FROM sale_items si
     JOIN sales s ON s.id = si.sale_id
     LEFT JOIN products p ON p.id = si.item_id
     LEFT JOIN service_categories sc ON sc.id = p.category_id
     WHERE s.salon_id = $1 AND s.status <> 'draft' AND si.item_type = 'product' AND sc.id IS NOT NULL
     ORDER BY label ASC`,
    [salonId]
  ));

  return {
    products: rows.map((r: any) => ({ id: r.id, label: r.label })),
    staff: staffRows.map((r: any) => ({ id: r.id, label: r.label })),
    brands: brandRows.map((r: any) => ({ id: r.id, label: r.label })),
    categories: categoryRows.map((r: any) => ({ id: r.id, label: r.label })),
  };
},

// Same prorated-paid-amount expression getProductRetailReportStats/Rows use
// (an appointment-linked sale's collected total via _PAYMENT_LATERAL, or a
// walk-in sale's own total_amount once completed — never the billed/taxed
// amount) — a line item's share is its own total_price against the sale's
// subtotal. Reused across every Product Retail graph query below so "Revenue"
// means the exact same thing on the graph as it does on the table/stat cards.
_PRODUCT_RETAIL_REVENUE_EXPR: `
  CASE WHEN COALESCE(s.subtotal, 0) > 0
    THEN (CASE WHEN s.appointment_id IS NOT NULL THEN pay.paid_from_payments
               WHEN s.status = 'completed' THEN s.total_amount::numeric
               ELSE 0 END) * (si.total_price / s.subtotal)
    ELSE 0
  END
`,

// Powers the Product Retail report's Graph page — Quantity/Revenue trend,
// same day/week/month bucketing as getSalesSummaryReportChart.
async getProductRetailChartTrend(
  salonId: string,
  filters: ProductRetailChartFilters,
  granularity: "day" | "week" | "month" = "day"
): Promise<{ date: string; quantity: number; revenue: number }[]> {
  const { where, values } = this._buildProductRetailWhere(salonId, filters);
  const revenueExpr = this._PRODUCT_RETAIL_REVENUE_EXPR;
  // Text-formatted (not a bare date column) — node-pg parses a raw "date"
  // result relative to the driver's own local timezone, which has already
  // caused a real off-by-one bug elsewhere in this codebase this session.
  const istInstant = `s.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')`;
  const dayExpr = granularity === "month"
    ? `TO_CHAR(date_trunc('month', ${istInstant}), 'YYYY-MM-DD')`
    : granularity === "week"
    ? `TO_CHAR(date_trunc('week', ${istInstant}), 'YYYY-MM-DD')`
    : `TO_CHAR(${istInstant}, 'YYYY-MM-DD')`;

  const query = `
    SELECT
      ${dayExpr} AS day,
      COALESCE(SUM(si.quantity), 0)::int AS quantity,
      COALESCE(SUM(${revenueExpr}), 0) AS revenue
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
    LEFT JOIN clients c ON s.client_id = c.id
    LEFT JOIN products p ON p.id = si.item_id
    ${this._PAYMENT_LATERAL}
    WHERE ${where}
    GROUP BY day
    ORDER BY day ASC
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  return rows.map((r: any) => ({
    date: String(r.day),
    quantity: Number(r.quantity ?? 0),
    revenue: Math.round(Number(r.revenue ?? 0)),
  }));
},

// Payment-mode split for the graph page's pie chart — same revenue
// definition as the trend above, grouped by sales.payment_method instead of
// by day.
async getProductRetailPaymentModeBreakdown(
  salonId: string,
  filters: ProductRetailChartFilters
): Promise<{ payment_mode: string; revenue: number }[]> {
  const { where, values } = this._buildProductRetailWhere(salonId, filters);
  const revenueExpr = this._PRODUCT_RETAIL_REVENUE_EXPR;

  const query = `
    SELECT
      COALESCE(s.payment_method, 'unknown') AS payment_mode,
      COALESCE(SUM(${revenueExpr}), 0) AS revenue
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
    LEFT JOIN clients c ON s.client_id = c.id
    LEFT JOIN products p ON p.id = si.item_id
    ${this._PAYMENT_LATERAL}
    WHERE ${where}
    GROUP BY payment_mode
    ORDER BY revenue DESC
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  return rows.map((r: any) => ({
    payment_mode: String(r.payment_mode),
    revenue: Math.round(Number(r.revenue ?? 0)),
  }));
},

// Top Products by Revenue — si.item_id/si.name (the line item's own captured
// name at time of sale), so a since-renamed or deleted product still shows
// correctly under whatever it was called then, same convention
// getSalesSummaryTopServices uses for services.
async getProductRetailTopProducts(
  salonId: string,
  filters: ProductRetailChartFilters,
  limit: number = 5
): Promise<{ product_id: string | null; product_name: string; quantity: number; revenue: number }[]> {
  const { where, values, nextIndex } = this._buildProductRetailWhere(salonId, filters);
  const revenueExpr = this._PRODUCT_RETAIL_REVENUE_EXPR;

  const query = `
    SELECT
      si.item_id AS product_id,
      si.name AS product_name,
      COALESCE(SUM(si.quantity), 0)::int AS quantity,
      COALESCE(SUM(${revenueExpr}), 0) AS revenue
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
    LEFT JOIN clients c ON s.client_id = c.id
    LEFT JOIN products p ON p.id = si.item_id
    ${this._PAYMENT_LATERAL}
    WHERE ${where}
    GROUP BY si.item_id, si.name
    ORDER BY revenue DESC
    LIMIT $${nextIndex}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, limit]));
  return rows.map((r: any) => ({
    product_id: r.product_id ? String(r.product_id) : null,
    product_name: String(r.product_name ?? "Unknown"),
    quantity: Number(r.quantity ?? 0),
    revenue: Math.round(Number(r.revenue ?? 0)),
  }));
},

// Top Brands by Revenue — LEFT JOIN product_brands, excluding products with
// no brand assigned (same "just drop unassigned rows" convention
// getProductRetailFiltersAvailable's brand list uses) rather than lumping
// them into a misleading "Unknown" bucket.
async getProductRetailTopBrands(
  salonId: string,
  filters: ProductRetailChartFilters,
  limit: number = 5
): Promise<{ brand_id: string | null; brand_name: string; revenue: number }[]> {
  const { where, values, nextIndex } = this._buildProductRetailWhere(salonId, filters);
  const revenueExpr = this._PRODUCT_RETAIL_REVENUE_EXPR;

  const query = `
    SELECT
      pb.id AS brand_id,
      pb.name AS brand_name,
      COALESCE(SUM(${revenueExpr}), 0) AS revenue
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
    LEFT JOIN clients c ON s.client_id = c.id
    LEFT JOIN products p ON p.id = si.item_id
    LEFT JOIN product_brands pb ON pb.id = p.brand_id
    ${this._PAYMENT_LATERAL}
    WHERE ${where} AND pb.id IS NOT NULL
    GROUP BY pb.id, pb.name
    ORDER BY revenue DESC
    LIMIT $${nextIndex}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, limit]));
  return rows.map((r: any) => ({
    brand_id: r.brand_id ? String(r.brand_id) : null,
    brand_name: String(r.brand_name ?? "Unknown"),
    revenue: Math.round(Number(r.revenue ?? 0)),
  }));
},

// Top Categories by Revenue — same live products.category_id ->
// service_categories join getProductRetailReportRows/FiltersAvailable use
// (category membership isn't captured on the line item itself).
async getProductRetailTopCategories(
  salonId: string,
  filters: ProductRetailChartFilters,
  limit: number = 5
): Promise<{ category_id: string | null; category_name: string; revenue: number }[]> {
  const { where, values, nextIndex } = this._buildProductRetailWhere(salonId, filters);
  const revenueExpr = this._PRODUCT_RETAIL_REVENUE_EXPR;

  const query = `
    SELECT
      sc.id AS category_id,
      sc.name AS category_name,
      COALESCE(SUM(${revenueExpr}), 0) AS revenue
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
    LEFT JOIN clients c ON s.client_id = c.id
    LEFT JOIN products p ON p.id = si.item_id
    LEFT JOIN service_categories sc ON sc.id = p.category_id
    ${this._PAYMENT_LATERAL}
    WHERE ${where} AND sc.id IS NOT NULL
    GROUP BY sc.id, sc.name
    ORDER BY revenue DESC
    LIMIT $${nextIndex}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, limit]));
  return rows.map((r: any) => ({
    category_id: r.category_id ? String(r.category_id) : null,
    category_name: String(r.category_name ?? "Unknown"),
    revenue: Math.round(Number(r.revenue ?? 0)),
  }));
},

// Top Staff by Product Sales Revenue — line-item-level staff (si.staff_id,
// falling back to s.staff_id), same convention _buildProductRetailWhere's
// own Staff filter and getProductRetailFiltersAvailable's staff list use.
async getProductRetailTopStaff(
  salonId: string,
  filters: ProductRetailChartFilters,
  limit: number = 5
): Promise<{ staff_id: string | null; staff_name: string; revenue: number }[]> {
  const { where, values, nextIndex } = this._buildProductRetailWhere(salonId, filters);
  const revenueExpr = this._PRODUCT_RETAIL_REVENUE_EXPR;

  const query = `
    SELECT
      COALESCE(si.staff_id, s.staff_id) AS staff_id,
      TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))) AS staff_name,
      COALESCE(SUM(${revenueExpr}), 0) AS revenue
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
    LEFT JOIN staff st ON st.id = COALESCE(si.staff_id, s.staff_id)
    LEFT JOIN clients c ON s.client_id = c.id
    LEFT JOIN products p ON p.id = si.item_id
    ${this._PAYMENT_LATERAL}
    WHERE ${where} AND COALESCE(si.staff_id, s.staff_id) IS NOT NULL
    -- Grouped by the full expressions, not the "staff_id"/"staff_name" output
    -- aliases — sale_items itself has a real staff_id column, so the bare
    -- alias is ambiguous between the SELECT-list name and that column.
    GROUP BY COALESCE(si.staff_id, s.staff_id), TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, '')))
    ORDER BY revenue DESC
    LIMIT $${nextIndex}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, limit]));
  return rows.map((r: any) => ({
    staff_id: r.staff_id ? String(r.staff_id) : null,
    staff_name: r.staff_name?.trim() || "Unknown",
    revenue: Math.round(Number(r.revenue ?? 0)),
  }));
},

// ======================================================
// SERVICE SALE REPORT (independent report API)
// POST /api/report/service-sale — reads sales/sale_items directly
// (item_type = 'service'), one row per line item. Never calls the
// Appointment API/service.
// ======================================================

_buildServiceSaleWhere(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; staff_ids?: string[]; search?: string;
    category_id?: string; category_ids?: string[];
    service_id?: string; service_ids?: string[];
    min_price?: number; max_price?: number;
    payment_method?: string; payment_methods?: string[];
  }
): { where: string; values: any[]; nextIndex: number } {
  const values: any[] = [salonId];
  const where = ["s.salon_id = $1", "s.status <> 'draft'", "si.item_type = 'service'"];
  let idx = 2;

  if (filters.start_date) {
    where.push(`s.created_at >= $${idx++}::date`);
    values.push(filters.start_date);
  }
  if (filters.end_date) {
    where.push(`s.created_at < ($${idx++}::date + interval '1 day')`);
    values.push(filters.end_date);
  }
  if (filters.staff_ids && filters.staff_ids.length > 0) {
    where.push(`(COALESCE(si.staff_id, s.staff_id) = ANY($${idx}::uuid[]) OR ${coStaffJson("si")} ?| ($${idx}::uuid[])::text[])`);
    idx++;
    values.push(filters.staff_ids);
  }
  if (filters.service_ids && filters.service_ids.length > 0) {
    where.push(`si.item_id = ANY($${idx++}::uuid[])`);
    values.push(filters.service_ids);
  } else if (filters.service_id) {
    where.push(`si.item_id = $${idx++}`);
    values.push(filters.service_id);
  }
  if (filters.category_ids && filters.category_ids.length > 0) {
    where.push(`sv.category_id = ANY($${idx++}::uuid[])`);
    values.push(filters.category_ids);
  } else if (filters.category_id) {
    where.push(`sv.category_id = $${idx++}`);
    values.push(filters.category_id);
  }
  if (filters.min_price !== undefined) {
    where.push(`si.unit_price >= $${idx++}`);
    values.push(filters.min_price);
  }
  if (filters.max_price !== undefined) {
    where.push(`si.unit_price <= $${idx++}`);
    values.push(filters.max_price);
  }
  if (filters.payment_methods && filters.payment_methods.length > 0) {
    where.push(`s.payment_method = ANY($${idx++}::text[])`);
    values.push(filters.payment_methods);
  } else if (filters.payment_method) {
    where.push(`s.payment_method = $${idx++}`);
    values.push(filters.payment_method);
  }
  if (filters.search?.trim()) {
    where.push(`(
      COALESCE(s.invoice_number, '') ILIKE $${idx}
      OR COALESCE(si.name, '') ILIKE $${idx}
      OR COALESCE(c.full_name, '') ILIKE $${idx}
      OR ${lineStaffSearchSql("si", "s.staff_id", `$${idx}`)}
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }

  return { where: where.join(" AND "), values, nextIndex: idx };
},

async getServiceSaleReportStats(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; staff_ids?: string[]; search?: string;
    category_id?: string; category_ids?: string[];
    service_id?: string; service_ids?: string[];
    min_price?: number; max_price?: number;
    payment_method?: string; payment_methods?: string[];
  }
): Promise<ServiceSaleReportStats> {
  const { where, values } = this._buildServiceSaleWhere(salonId, filters);

  const query = `
    SELECT
      COUNT(*)::int AS services_sold,
      -- Actually collected (paid_amount), not the pre-tax billed amount —
      -- matches the Paid Amount column now shown on this report instead of
      -- Bill/GST. Same _PAYMENT_LATERAL proration as getServiceSaleReportRows.
      COALESCE(SUM(
        CASE WHEN COALESCE(s.subtotal, 0) > 0
          THEN (CASE WHEN s.appointment_id IS NOT NULL THEN pay.paid_from_payments
                     WHEN s.status = 'completed' THEN s.total_amount::numeric
                     ELSE 0 END) * (si.total_price / s.subtotal)
          ELSE 0
        END
      ), 0) AS total_revenue,
      COUNT(DISTINCT si.name)::int AS unique_services
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
    LEFT JOIN clients c ON s.client_id = c.id
    LEFT JOIN staff st ON st.id = COALESCE(si.staff_id, s.staff_id)
    LEFT JOIN services sv ON sv.id = si.item_id
    ${this._PAYMENT_LATERAL}
    WHERE ${where}
  `;

  const topServiceQuery = `
    SELECT si.name AS name, COUNT(*)::int AS count
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
    LEFT JOIN clients c ON s.client_id = c.id
    LEFT JOIN staff st ON st.id = COALESCE(si.staff_id, s.staff_id)
    LEFT JOIN services sv ON sv.id = si.item_id
    WHERE ${where}
    GROUP BY si.name
    ORDER BY COUNT(*) DESC, si.name ASC
    LIMIT 1
  `;

  const [{ rows }, { rows: topRows }] = await Promise.all([
    safeQuery(() => pool.query(query, values)),
    safeQuery(() => pool.query(topServiceQuery, values)),
  ]);
  const r = rows[0] ?? {};
  const services_sold = Number(r.services_sold ?? 0);
  // Rounded to a whole number — SUM() over prorated paid_amount otherwise
  // leaves long floating-point tails/paise in the raw API response.
  const total_revenue = Math.round(Number(r.total_revenue ?? 0));
  const topRow = topRows[0];
  return {
    services_sold,
    total_revenue,
    avg_ticket: services_sold > 0 ? Math.round(total_revenue / services_sold) : 0,
    unique_services: Number(r.unique_services ?? 0),
    top_service: topRow ? { name: String(topRow.name), count: Number(topRow.count ?? 0) } : null,
  };
},

async getServiceSaleReportRows(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; staff_ids?: string[]; search?: string;
    category_id?: string; category_ids?: string[];
    service_id?: string; service_ids?: string[];
    min_price?: number; max_price?: number;
    payment_method?: string; payment_methods?: string[];
    sort_by?: "date" | "invoice_no" | "service_name" | "staff_name" | "price" | "total";
    sort_dir?: "asc" | "desc";
    page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: ServiceSaleReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values, nextIndex } = this._buildServiceSaleWhere(salonId, filters);
  let idx = nextIndex;

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  // Total = line's own tax-inclusive price. "total" sort key matches the
  // Total column shown on the frontend (unit price + its own GST).
  const sortColumns: Record<string, string> = {
    date: "s.created_at",
    invoice_no: "s.invoice_number",
    service_name: "si.name",
    staff_name: "staff_name",
    price: "si.total_price",
    total: "(si.total_price + si.tax_amount)",
  };
  const sortColumn = sortColumns[filters.sort_by ?? "date"] ?? sortColumns.date;
  const sortDir = filters.sort_dir === "asc" ? "ASC" : "DESC";
  const orderClause = filters.sort_by
    ? `ORDER BY ${sortColumn} ${sortDir}, s.created_at DESC`
    : `ORDER BY s.created_at DESC`;

  const query = `
    SELECT
      s.id AS sale_id,
      TO_CHAR(s.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'YYYY-MM-DD') AS date,
      s.invoice_number AS invoice_no,
      s.client_id,
      c.full_name AS client_name,
      c.phone_number AS client_phone,
      st.id AS staff_id,
      ${lineStaffNamesSql("si", "s.staff_id")} AS staff_name,
      si.item_id AS service_id,
      si.name AS service_name,
      sv.category_id, sc.name AS category_name,
      si.total_price AS price,
      si.tax_amount, si.taxable_amount,
      s.payment_method,
      s.status,
      -- Sale-level paid/due (same _PAYMENT_LATERAL source as Sales Summary/
      -- Daily Sheet), prorated across this sale's line items by price share —
      -- safe here since each row is displayed as its own distinct line item,
      -- never re-grouped/re-summed back into one invoice afterward (unlike
      -- Daily Sheet, where that re-summing is what caused proration drift).
      CASE
        WHEN COALESCE(s.subtotal, 0) > 0
          THEN (CASE WHEN s.appointment_id IS NOT NULL THEN pay.paid_from_payments
                     WHEN s.status = 'completed' THEN s.total_amount::numeric
                     ELSE 0 END) * (si.total_price / s.subtotal)
        ELSE 0
      END AS paid_amount,
      CASE
        WHEN COALESCE(s.subtotal, 0) > 0
          THEN COALESCE(pay.latest_due, 0) * (si.total_price / s.subtotal)
        ELSE 0
      END AS due_amount,
      COUNT(*) OVER() AS total_count
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
    LEFT JOIN clients c ON s.client_id = c.id
    LEFT JOIN staff st ON st.id = COALESCE(si.staff_id, s.staff_id)
    LEFT JOIN services sv ON sv.id = si.item_id
    LEFT JOIN service_categories sc ON sc.id = sv.category_id
    ${this._PAYMENT_LATERAL}
    WHERE ${where}
    ${orderClause}
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: ServiceSaleReportRow[] = rows.map((row: any) => ({
    sale_id: row.sale_id,
    date: row.date,
    invoice_no: row.invoice_no,
    client_id: row.client_id,
    client_name: row.client_name,
    client_phone: row.client_phone,
    staff_id: row.staff_id,
    staff_name: row.staff_name,
    service_id: row.service_id,
    service_name: row.service_name,
    category_id: row.category_id,
    category_name: row.category_name,
    price: Number(row.price ?? 0),
    tax_amount: Number(row.tax_amount ?? 0),
    taxable_amount: Number(row.taxable_amount ?? 0),
    // Rounded to a whole number — the proration division (× si.total_price /
    // s.subtotal) otherwise leaves long floating-point tails/paise.
    paid_amount: Math.round(Number(row.paid_amount ?? 0)),
    due_amount: Math.round(Number(row.due_amount ?? 0)),
    payment_method: row.payment_method,
    status: row.status,
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// Distinct staff that have EVER sold a service in this salon — scoped only
// to salon_id, not the current date/filters, so the dropdown stays complete.
async getServiceSaleFiltersAvailable(salonId: string): Promise<{
  staff: ServiceSaleFilterOption[];
}> {
  const { rows: staffRows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT st.id, TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))) AS label
     FROM sale_items si
     JOIN sales s ON s.id = si.sale_id
     JOIN staff st ON st.id = ANY(${lineStaffIdsSql("si", "s.staff_id")})
     WHERE s.salon_id = $1 AND s.status <> 'draft' AND si.item_type = 'service'
     ORDER BY label ASC`,
    [salonId]
  ));

  return {
    staff: staffRows.map((r: any) => ({ id: r.id, label: r.label })),
  };
},

// Same prorated-paid-amount expression getServiceSaleReportStats/Rows use —
// reused across every Service Sale graph query below so "Revenue" means the
// exact same thing on the graph as it does on the table/stat cards.
_SERVICE_SALE_REVENUE_EXPR: `
  CASE WHEN COALESCE(s.subtotal, 0) > 0
    THEN (CASE WHEN s.appointment_id IS NOT NULL THEN pay.paid_from_payments
               WHEN s.status = 'completed' THEN s.total_amount::numeric
               ELSE 0 END) * (si.total_price / s.subtotal)
    ELSE 0
  END
`,

// Powers the Service Sale report's Graph page — Count/Revenue trend, same
// day/week/month bucketing as getSalesSummaryReportChart.
async getServiceSaleChartTrend(
  salonId: string,
  filters: ServiceSaleChartFilters,
  granularity: "day" | "week" | "month" = "day"
): Promise<{ date: string; count: number; revenue: number }[]> {
  const { where, values } = this._buildServiceSaleWhere(salonId, filters);
  const revenueExpr = this._SERVICE_SALE_REVENUE_EXPR;
  const istInstant = `s.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')`;
  const dayExpr = granularity === "month"
    ? `TO_CHAR(date_trunc('month', ${istInstant}), 'YYYY-MM-DD')`
    : granularity === "week"
    ? `TO_CHAR(date_trunc('week', ${istInstant}), 'YYYY-MM-DD')`
    : `TO_CHAR(${istInstant}, 'YYYY-MM-DD')`;

  const query = `
    SELECT
      ${dayExpr} AS day,
      COUNT(*)::int AS count,
      COALESCE(SUM(${revenueExpr}), 0) AS revenue
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
    LEFT JOIN clients c ON s.client_id = c.id
    LEFT JOIN staff st ON st.id = COALESCE(si.staff_id, s.staff_id)
    LEFT JOIN services sv ON sv.id = si.item_id
    ${this._PAYMENT_LATERAL}
    WHERE ${where}
    GROUP BY day
    ORDER BY day ASC
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  return rows.map((r: any) => ({
    date: String(r.day),
    count: Number(r.count ?? 0),
    revenue: Math.round(Number(r.revenue ?? 0)),
  }));
},

// Payment-mode split for the graph page's pie chart.
async getServiceSalePaymentModeBreakdown(
  salonId: string,
  filters: ServiceSaleChartFilters
): Promise<{ payment_mode: string; revenue: number }[]> {
  const { where, values } = this._buildServiceSaleWhere(salonId, filters);
  const revenueExpr = this._SERVICE_SALE_REVENUE_EXPR;

  const query = `
    SELECT
      COALESCE(s.payment_method, 'unknown') AS payment_mode,
      COALESCE(SUM(${revenueExpr}), 0) AS revenue
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
    LEFT JOIN clients c ON s.client_id = c.id
    LEFT JOIN staff st ON st.id = COALESCE(si.staff_id, s.staff_id)
    LEFT JOIN services sv ON sv.id = si.item_id
    ${this._PAYMENT_LATERAL}
    WHERE ${where}
    GROUP BY payment_mode
    ORDER BY revenue DESC
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  return rows.map((r: any) => ({
    payment_mode: String(r.payment_mode),
    revenue: Math.round(Number(r.revenue ?? 0)),
  }));
},

// Top Services by Revenue — si.item_id/si.name (the line item's own captured
// name at time of sale), same convention getSalesSummaryTopServices uses.
async getServiceSaleTopServices(
  salonId: string,
  filters: ServiceSaleChartFilters,
  limit: number = 5
): Promise<{ service_id: string | null; service_name: string; revenue: number }[]> {
  const { where, values, nextIndex } = this._buildServiceSaleWhere(salonId, filters);
  const revenueExpr = this._SERVICE_SALE_REVENUE_EXPR;

  const query = `
    SELECT
      si.item_id AS service_id,
      si.name AS service_name,
      COALESCE(SUM(${revenueExpr}), 0) AS revenue
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
    LEFT JOIN clients c ON s.client_id = c.id
    LEFT JOIN staff st ON st.id = COALESCE(si.staff_id, s.staff_id)
    LEFT JOIN services sv ON sv.id = si.item_id
    ${this._PAYMENT_LATERAL}
    WHERE ${where}
    GROUP BY si.item_id, si.name
    ORDER BY revenue DESC
    LIMIT $${nextIndex}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, limit]));
  return rows.map((r: any) => ({
    service_id: r.service_id ? String(r.service_id) : null,
    service_name: String(r.service_name ?? "Unknown"),
    revenue: Math.round(Number(r.revenue ?? 0)),
  }));
},

// Top Categories by Revenue — live services.category_id -> service_categories
// join (category membership isn't captured on the line item itself), same
// convention getSalesSummaryByCategory uses.
async getServiceSaleTopCategories(
  salonId: string,
  filters: ServiceSaleChartFilters,
  limit: number = 5
): Promise<{ category_id: string | null; category_name: string; revenue: number }[]> {
  const { where, values, nextIndex } = this._buildServiceSaleWhere(salonId, filters);
  const revenueExpr = this._SERVICE_SALE_REVENUE_EXPR;

  const query = `
    SELECT
      sc.id AS category_id,
      sc.name AS category_name,
      COALESCE(SUM(${revenueExpr}), 0) AS revenue
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
    LEFT JOIN clients c ON s.client_id = c.id
    LEFT JOIN staff st ON st.id = COALESCE(si.staff_id, s.staff_id)
    LEFT JOIN services sv ON sv.id = si.item_id
    LEFT JOIN service_categories sc ON sc.id = sv.category_id
    ${this._PAYMENT_LATERAL}
    WHERE ${where} AND sc.id IS NOT NULL
    GROUP BY sc.id, sc.name
    ORDER BY revenue DESC
    LIMIT $${nextIndex}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, limit]));
  return rows.map((r: any) => ({
    category_id: r.category_id ? String(r.category_id) : null,
    category_name: String(r.category_name ?? "Unknown"),
    revenue: Math.round(Number(r.revenue ?? 0)),
  }));
},

// Top Staff by Service Sales Revenue — same COALESCE(si.staff_id, s.staff_id)
// convention _buildServiceSaleWhere's own Staff filter uses.
async getServiceSaleTopStaff(
  salonId: string,
  filters: ServiceSaleChartFilters,
  limit: number = 5
): Promise<{ staff_id: string | null; staff_name: string; revenue: number }[]> {
  const { where, values, nextIndex } = this._buildServiceSaleWhere(salonId, filters);
  const revenueExpr = this._SERVICE_SALE_REVENUE_EXPR;

  const query = `
    SELECT
      member.staff_id AS staff_id,
      TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))) AS staff_name,
      COALESCE(SUM((${revenueExpr}) / ${LINE_SHARERS}), 0) AS revenue
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
    ${splitLineJoin("si", "s.staff_id")}
    LEFT JOIN staff st ON st.id = member.staff_id
    LEFT JOIN clients c ON s.client_id = c.id
    LEFT JOIN services sv ON sv.id = si.item_id
    ${this._PAYMENT_LATERAL}
    WHERE ${where} AND member.staff_id IS NOT NULL
    GROUP BY member.staff_id, TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, '')))
    ORDER BY revenue DESC
    LIMIT $${nextIndex}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, limit]));
  return rows.map((r: any) => ({
    staff_id: r.staff_id ? String(r.staff_id) : null,
    staff_name: r.staff_name?.trim() || "Unknown",
    revenue: Math.round(Number(r.revenue ?? 0)),
  }));
},

// ======================================================
// GST / TAXES REPORT (independent report API)
// POST /api/report/gst — reads sales directly, one row per invoice. Only
// sales with tax_amount > 0 are included (equivalent of the old report's
// "skip appointments with no tax_breakdown" rule). Never calls the
// Appointment API/service.
// ======================================================

_buildGstWhere(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; staff_ids?: string[]; search?: string;
    // Any invoice with at least one line item of the selected type(s) —
    // matches what the report's own Service/Product/Package/Membership
    // Amount columns already break the invoice down by.
    item_types?: string[];
    payment_methods?: string[];
    gst_mode?: "gst" | "non_gst";
  }
): { where: string; values: any[]; nextIndex: number } {
  const values: any[] = [salonId];
  // GST report = invoices that carry GST; Non-GST report = invoices with none.
  const where = ["s.salon_id = $1", "s.status <> 'draft'", filters.gst_mode === "non_gst" ? "COALESCE(s.tax_amount::numeric, 0) = 0" : "s.tax_amount::numeric > 0"];
  let idx = 2;

  if (filters.start_date) {
    where.push(`s.created_at >= $${idx++}::date`);
    values.push(filters.start_date);
  }
  if (filters.end_date) {
    where.push(`s.created_at < ($${idx++}::date + interval '1 day')`);
    values.push(filters.end_date);
  }
  if (filters.staff_ids && filters.staff_ids.length > 0) {
    const staffParam = `$${idx++}::uuid[]`;
    where.push(`(s.staff_id = ANY(${staffParam}) OR EXISTS (
      SELECT 1 FROM sale_items shared
      WHERE shared.sale_id = s.id AND jsonb_array_length(${coStaffJson("shared")}) > 0
        AND ${lineStaffIdsSql("shared", "s.staff_id")} && ${staffParam}
    ))`);
    values.push(filters.staff_ids);
  }
  if (filters.item_types && filters.item_types.length > 0) {
    where.push(`EXISTS (
      SELECT 1 FROM sale_items si2
      WHERE si2.sale_id = s.id AND si2.item_type = ANY($${idx++}::text[])
    )`);
    values.push(filters.item_types);
  }
  if (filters.payment_methods && filters.payment_methods.length > 0) {
    where.push(`s.payment_method = ANY($${idx++}::text[])`);
    values.push(filters.payment_methods);
  }
  if (filters.search?.trim()) {
    where.push(`(
      COALESCE(s.invoice_number, '') ILIKE $${idx}
      OR COALESCE(c.full_name, '') ILIKE $${idx}
      OR COALESCE(c.client_code, '') ILIKE $${idx}
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }

  return { where: where.join(" AND "), values, nextIndex: idx };
},

async getGstReportStats(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; staff_ids?: string[]; search?: string;
    item_types?: string[]; payment_methods?: string[]; gst_mode?: "gst" | "non_gst";
  }
): Promise<GstReportStats> {
  const { where, values } = this._buildGstWhere(salonId, filters);

  const query = `
    SELECT
      COUNT(*)::int AS invoices_with_tax,
      COALESCE(SUM(s.tax_amount::numeric), 0) AS total_tax_collected,
      COALESCE(SUM(s.total_amount::numeric), 0) AS total_amount_collected
    FROM sales s
    LEFT JOIN clients c ON s.client_id = c.id
    WHERE ${where}
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  const r = rows[0] ?? {};
  return {
    invoices_with_tax: Number(r.invoices_with_tax ?? 0),
    total_tax_collected: Number(r.total_tax_collected ?? 0),
    total_amount_collected: Number(r.total_amount_collected ?? 0),
  };
},

async getGstReportRows(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; staff_ids?: string[]; search?: string;
    item_types?: string[]; payment_methods?: string[]; gst_mode?: "gst" | "non_gst";
    page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: GstReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values, nextIndex } = this._buildGstWhere(salonId, filters);
  let idx = nextIndex;

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    SELECT
      s.id AS sale_id,
      s.appointment_id,
      TO_CHAR(s.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'YYYY-MM-DD') AS date,
      s.invoice_number AS invoice_no,
      c.full_name AS client_name,
      COALESCE(items.service_amount, 0) AS service_amount,
      COALESCE(items.product_amount, 0) AS product_amount,
      COALESCE(items.package_amount, 0) AS package_amount,
      COALESCE(items.membership_amount, 0) AS membership_amount,
      GREATEST(s.subtotal::numeric - s.discount_amount::numeric, 0) AS taxable_amount,
      COALESCE(s.tax_amount::numeric, 0) AS tax_amount,
      s.total_amount::numeric AS total,
      COUNT(*) OVER() AS total_count
    FROM sales s
    LEFT JOIN clients c ON s.client_id = c.id
    LEFT JOIN LATERAL (
      SELECT
        SUM(si.taxable_amount) FILTER (WHERE si.item_type = 'service') AS service_amount,
        SUM(si.taxable_amount) FILTER (WHERE si.item_type = 'product') AS product_amount,
        SUM(si.taxable_amount) FILTER (WHERE si.item_type = 'package') AS package_amount,
        SUM(si.taxable_amount) FILTER (WHERE si.item_type = 'membership') AS membership_amount
      FROM sale_items si
      WHERE si.sale_id = s.id
    ) items ON TRUE
    WHERE ${where}
    ORDER BY s.created_at DESC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: GstReportRow[] = rows.map((row: any) => ({
    sale_id: row.sale_id,
    appointment_id: row.appointment_id ?? null,
    date: row.date,
    invoice_no: row.invoice_no,
    client_name: row.client_name,
    service_amount: Number(row.service_amount ?? 0),
    product_amount: Number(row.product_amount ?? 0),
    package_amount: Number(row.package_amount ?? 0),
    membership_amount: Number(row.membership_amount ?? 0),
    taxable_amount: Number(row.taxable_amount ?? 0),
    tax_amount: Number(row.tax_amount ?? 0),
    total: Number(row.total ?? 0),
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// ======================================================
// PRODUCT MARGIN REPORT (independent report API)
// POST /api/report/product-margin — reads sale_items (item_type = 'product')
// joined against products.supply_price for cost, aggregated by product name.
// Never calls the Appointment API/service.
// ======================================================

_buildProductMarginWhere(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; search?: string;
    brand_ids?: string[]; category_ids?: string[];
  }
): { where: string; values: any[]; nextIndex: number } {
  const values: any[] = [salonId];
  const where = ["s.salon_id = $1", "s.status <> 'draft'", "si.item_type = 'product'"];
  let idx = 2;

  if (filters.start_date) {
    where.push(`s.created_at >= $${idx++}::date`);
    values.push(filters.start_date);
  }
  if (filters.end_date) {
    where.push(`s.created_at < ($${idx++}::date + interval '1 day')`);
    values.push(filters.end_date);
  }
  if (filters.search?.trim()) {
    where.push(`si.name ILIKE $${idx++}`);
    values.push(`%${filters.search.trim()}%`);
  }
  // Brand/Category are product attributes, not sale_items columns — matched
  // via si.item_id same as the cost lookup below. A line item whose
  // product_id no longer resolves (deleted/renamed product) can't be
  // attributed to a brand/category, so it's correctly excluded when either
  // filter is active (same edge case the cost lookup's name-fallback below
  // already accepts for cost purposes only, not filtering).
  if (filters.brand_ids && filters.brand_ids.length > 0) {
    where.push(`EXISTS (SELECT 1 FROM products p2 WHERE p2.id = si.item_id AND p2.brand_id = ANY($${idx++}::uuid[]))`);
    values.push(filters.brand_ids);
  }
  if (filters.category_ids && filters.category_ids.length > 0) {
    where.push(`EXISTS (SELECT 1 FROM products p2 WHERE p2.id = si.item_id AND p2.category_id = ANY($${idx++}::uuid[]))`);
    values.push(filters.category_ids);
  }

  return { where: where.join(" AND "), values, nextIndex: idx };
},

// Shared aggregation CTE — groups sale_items by product name, joining
// products.supply_price by item_id first, falling back to a case-insensitive
// name match for line items whose product_id no longer resolves (e.g. a
// deleted/renamed product), same fallback style already used elsewhere in
// this module for staff attribution.
_PRODUCT_MARGIN_AGG(where: string): string {
  return `
    WITH margin_agg AS (
      SELECT
        si.name AS product_name,
        SUM(si.quantity) AS quantity,
        SUM(si.total_price) AS revenue,
        SUM(
          COALESCE(
            (SELECT p.supply_price FROM products p WHERE p.id = si.item_id),
            (SELECT p.supply_price FROM products p WHERE p.salon_id = s.salon_id AND LOWER(p.name) = LOWER(si.name) LIMIT 1),
            0
          )::numeric * si.quantity
        ) AS cost
      FROM sale_items si
      JOIN sales s ON s.id = si.sale_id
      WHERE ${where}
      GROUP BY si.name
    )
  `;
},

async getProductMarginReportStats(
  salonId: string,
  filters: { start_date?: string; end_date?: string; search?: string; brand_ids?: string[]; category_ids?: string[] }
): Promise<ProductMarginReportStats> {
  const { where, values } = this._buildProductMarginWhere(salonId, filters);

  const query = `
    ${this._PRODUCT_MARGIN_AGG(where)}
    SELECT
      COALESCE(SUM(revenue), 0) AS total_revenue,
      COALESCE(SUM(cost), 0) AS total_cost,
      COALESCE(SUM(revenue - cost), 0) AS total_profit
    FROM margin_agg
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  const r = rows[0] ?? {};
  const total_revenue = Number(r.total_revenue ?? 0);
  const total_profit = Number(r.total_profit ?? 0);
  return {
    total_revenue,
    total_cost: Number(r.total_cost ?? 0),
    total_profit,
    avg_margin_pct: total_revenue > 0 ? Math.round((total_profit / total_revenue) * 1000) / 10 : 0,
  };
},

async getProductMarginReportRows(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; search?: string; brand_ids?: string[]; category_ids?: string[];
    page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: ProductMarginReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values, nextIndex } = this._buildProductMarginWhere(salonId, filters);
  let idx = nextIndex;

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    ${this._PRODUCT_MARGIN_AGG(where)}
    SELECT
      product_name, quantity, revenue, cost, (revenue - cost) AS profit,
      COUNT(*) OVER() AS total_count
    FROM margin_agg
    ORDER BY (revenue - cost) DESC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: ProductMarginReportRow[] = rows.map((row: any) => {
    const revenue = Number(row.revenue ?? 0);
    const profit = Number(row.profit ?? 0);
    return {
      product_name: row.product_name,
      quantity: Number(row.quantity ?? 0),
      revenue: Math.round(revenue),
      cost: Math.round(Number(row.cost ?? 0)),
      profit: Math.round(profit),
      margin_pct: revenue > 0 ? Math.round((profit / revenue) * 1000) / 10 : 0,
    };
  });
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// ======================================================
// REWARD POINTS REPORT (independent report API)
// POST /api/report/reward-points — reads clients.reward_points_balance and
// reward_points_ledger directly, one row per client. Never calls the
// Appointment API/service.
// ======================================================

_buildRewardPointsWhere(
  salonId: string,
  filters: {
    search?: string; start_date?: string; end_date?: string; status?: string;
    points_available_min?: number; points_available_max?: number;
    points_redeemed_min?: number; points_redeemed_max?: number;
  }
): { clientWhere: string; ledgerWhere: string; postAggWhere: string; values: any[]; nextIndex: number } {
  const values: any[] = [salonId];
  let idx = 2;
  const clientWhere = ["c.salon_id = $1"];
  const ledgerWhere: string[] = [];
  const postAggWhere: string[] = [];

  if (filters.search?.trim()) {
    clientWhere.push(`(
      COALESCE(c.full_name, '') ILIKE $${idx}
      OR COALESCE(c.client_code, '') ILIKE $${idx}
      OR COALESCE(c.phone_number, '') ILIKE $${idx}
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }
  if (filters.start_date) {
    ledgerWhere.push(`rl.created_at >= $${idx++}::date`);
    values.push(filters.start_date);
  }
  if (filters.end_date) {
    ledgerWhere.push(`rl.created_at < ($${idx++}::date + interval '1 day')`);
    values.push(filters.end_date);
  }
  if (filters.status === "active") {
    postAggWhere.push(`points_available > 0`);
  } else if (filters.status === "inactive") {
    postAggWhere.push(`points_available = 0`);
  }
  if (filters.points_available_min != null) {
    postAggWhere.push(`points_available >= $${idx++}`);
    values.push(filters.points_available_min);
  }
  if (filters.points_available_max != null) {
    postAggWhere.push(`points_available <= $${idx++}`);
    values.push(filters.points_available_max);
  }
  if (filters.points_redeemed_min != null) {
    postAggWhere.push(`points_redeemed >= $${idx++}`);
    values.push(filters.points_redeemed_min);
  }
  if (filters.points_redeemed_max != null) {
    postAggWhere.push(`points_redeemed <= $${idx++}`);
    values.push(filters.points_redeemed_max);
  }

  return {
    clientWhere: clientWhere.join(" AND "),
    ledgerWhere: ledgerWhere.length ? `WHERE ${ledgerWhere.join(" AND ")}` : "",
    postAggWhere: postAggWhere.length ? `WHERE ${postAggWhere.join(" AND ")}` : "",
    values,
    nextIndex: idx,
  };
},

// Shared aggregation CTE — only clients with a reward-points ledger entry
// IN THE FILTERED DATE RANGE are included (matches the old report's "only
// clients with reward-points history" scope, now date-scoped the same way
// every other date-filtered report in this app works: earned/redeemed/
// last-activity are period aggregates). points_available is deliberately
// NOT date-scoped — it's the live current balance, a snapshot rather than
// something that accrues within a window.
_REWARD_POINTS_AGG(clientWhere: string, ledgerWhere: string, postAggWhere: string): string {
  return `
    WITH ledger_agg AS (
      SELECT
        rl.client_id,
        COALESCE(SUM(rl.points) FILTER (WHERE rl.type = 'earn'), 0) AS points_earned,
        COALESCE(SUM(-rl.points) FILTER (WHERE rl.type = 'redeem'), 0) AS points_redeemed,
        MAX(rl.created_at) AS last_activity_at
      FROM reward_points_ledger rl
      ${ledgerWhere}
      GROUP BY rl.client_id
    ),
    reward_agg AS (
      SELECT
        c.id AS client_id,
        c.full_name AS client_name,
        c.phone_number AS mobile,
        COALESCE(c.reward_points_balance, 0) AS points_available,
        COALESCE(la.points_earned, 0) AS points_earned,
        COALESCE(la.points_redeemed, 0) AS points_redeemed,
        la.last_activity_at
      FROM clients c
      JOIN ledger_agg la ON la.client_id = c.id
      WHERE ${clientWhere}
    ),
    filtered AS (
      SELECT * FROM reward_agg
      ${postAggWhere}
    )
  `;
},

async getRewardPointsReportStats(
  salonId: string,
  filters: {
    search?: string; start_date?: string; end_date?: string; status?: string;
    points_available_min?: number; points_available_max?: number;
    points_redeemed_min?: number; points_redeemed_max?: number;
  }
): Promise<RewardPointsReportStats> {
  const { clientWhere, ledgerWhere, postAggWhere, values } = this._buildRewardPointsWhere(salonId, filters);

  const query = `
    ${this._REWARD_POINTS_AGG(clientWhere, ledgerWhere, postAggWhere)}
    SELECT
      COALESCE(SUM(points_available), 0) AS points_available,
      COALESCE(SUM(points_earned), 0) AS total_points_earned,
      COALESCE(SUM(points_redeemed), 0) AS total_points_redeemed,
      COUNT(*)::int AS active_reward_clients
    FROM filtered
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  const r = rows[0] ?? {};
  return {
    points_available: Number(r.points_available ?? 0),
    total_points_earned: Number(r.total_points_earned ?? 0),
    total_points_redeemed: Number(r.total_points_redeemed ?? 0),
    active_reward_clients: Number(r.active_reward_clients ?? 0),
  };
},

async getRewardPointsReportRows(
  salonId: string,
  filters: {
    search?: string; start_date?: string; end_date?: string; status?: string;
    points_available_min?: number; points_available_max?: number;
    points_redeemed_min?: number; points_redeemed_max?: number;
    page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: RewardPointsReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { clientWhere, ledgerWhere, postAggWhere, values, nextIndex } = this._buildRewardPointsWhere(salonId, filters);
  let idx = nextIndex;

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    ${this._REWARD_POINTS_AGG(clientWhere, ledgerWhere, postAggWhere)}
    SELECT
      client_id, client_name, mobile, points_available, points_earned,
      points_redeemed, last_activity_at,
      COUNT(*) OVER() AS total_count
    FROM filtered
    ORDER BY points_available DESC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: RewardPointsReportRow[] = rows.map((row: any) => ({
    client_id: row.client_id,
    client_name: row.client_name,
    mobile: row.mobile,
    points_available: Number(row.points_available ?? 0),
    points_earned: Number(row.points_earned ?? 0),
    points_redeemed: Number(row.points_redeemed ?? 0),
    last_activity_at: row.last_activity_at,
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// ======================================================
// E-WALLET REPORT (independent report API)
// POST /api/report/ewallet — reads clients.ewallet_balance directly, one
// row per client. Never calls the Appointment API/service. Row-click
// drill-down (breakdown/ledger) keeps using the existing dedicated
// /api/v1/ewallet/:clientId/breakdown and /ledger endpoints.
// ======================================================

_buildEwalletWhere(
  salonId: string,
  filters: {
    search?: string; as_of_date?: string; start_date?: string; end_date?: string; status?: string;
    balance_min?: number; balance_max?: number;
  }
): { where: string; values: any[]; nextIndex: number; balanceExpr: string } {
  const values: any[] = [salonId];
  const where = ["c.salon_id = $1"];
  let idx = 2;

  // Date range = wallet ACTIVITY in the period: only clients with at least one e-wallet ledger entry
  // (top-up, redemption, adjustment) between start_date and end_date are listed, and their balance is
  // the balance as of the END of the range, read from the ledger's running balance_after. Previously
  // the range only trimmed clients by sign-up date and always showed today's live balance, so picking
  // a different range appeared to do nothing. A blank range ("All time") applies no date filter.
  // as_of_date (the old single-date knob) still works as an end date with no start.
  const startDate = filters.start_date || undefined;
  const endDate = filters.end_date || filters.as_of_date || undefined;

  if (endDate) {
    where.push(`c.created_at < (($${idx++}::date + interval '1 day')::timestamp AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))`);
    values.push(endDate);
  }
  if (startDate || endDate) {
    const conds: string[] = ["l.client_id = c.id"];
    if (startDate) { conds.push(`l.created_at >= ($${idx++}::date::timestamp AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))`); values.push(startDate); }
    if (endDate)   { conds.push(`l.created_at < (($${idx++}::date + interval '1 day')::timestamp AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))`); values.push(endDate); }
    where.push(`EXISTS (SELECT 1 FROM ewallet_ledger l WHERE ${conds.join(" AND ")})`);
  }

  // Balance as of the end of the range. Today / no end date = the live balance. A past end date reads the
  // last ledger row up to that day (0 when the client had no ledger activity by then).
  const todayIso = new Date().toISOString().slice(0, 10);
  let balanceExpr = "COALESCE(c.ewallet_balance, 0)";
  if (endDate && endDate < todayIso) {
    balanceExpr = `COALESCE((
      SELECT l2.balance_after FROM ewallet_ledger l2
      WHERE l2.client_id = c.id AND l2.created_at < (($${idx++}::date + interval '1 day')::timestamp AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))
      ORDER BY l2.created_at DESC LIMIT 1
    ), 0)`;
    values.push(endDate);
  }

  // Same has-balance/no-balance split as the stats card's with_balance count.
  if (filters.status === "with_balance") {
    where.push(`${balanceExpr} > 0`);
  } else if (filters.status === "no_balance") {
    where.push(`${balanceExpr} = 0`);
  }
  if (filters.balance_min != null) {
    where.push(`${balanceExpr} >= $${idx++}`);
    values.push(filters.balance_min);
  }
  if (filters.balance_max != null) {
    where.push(`${balanceExpr} <= $${idx++}`);
    values.push(filters.balance_max);
  }
  if (filters.search?.trim()) {
    where.push(`(
      COALESCE(c.full_name, '') ILIKE $${idx}
      OR COALESCE(c.client_code, '') ILIKE $${idx}
      OR COALESCE(c.phone_number, '') ILIKE $${idx}
      OR COALESCE(c.email, '') ILIKE $${idx}
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }

  return { where: where.join(" AND "), values, nextIndex: idx, balanceExpr };
},

async getEwalletReportStats(
  salonId: string,
  filters: { search?: string; as_of_date?: string; start_date?: string; end_date?: string; status?: string; balance_min?: number; balance_max?: number }
): Promise<EwalletReportStats> {
  const { where, values, balanceExpr } = this._buildEwalletWhere(salonId, filters);

  const query = `
    SELECT
      COUNT(*)::int AS total_clients,
      COUNT(*) FILTER (WHERE ${balanceExpr} > 0)::int AS with_balance,
      COALESCE(SUM(${balanceExpr}), 0) AS total_wallet_value
    FROM clients c
    WHERE ${where}
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  const r = rows[0] ?? {};
  const total_wallet_value = Number(r.total_wallet_value ?? 0);
  const with_balance = Number(r.with_balance ?? 0);
  return {
    total_clients: Number(r.total_clients ?? 0),
    with_balance,
    total_wallet_value,
    avg_balance: with_balance > 0 ? total_wallet_value / with_balance : 0,
  };
},

async getEwalletReportRows(
  salonId: string,
  filters: {
    search?: string; as_of_date?: string; start_date?: string; end_date?: string; status?: string;
    balance_min?: number; balance_max?: number;
    page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: EwalletReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values, nextIndex, balanceExpr } = this._buildEwalletWhere(salonId, filters);
  let idx = nextIndex;

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    SELECT
      c.id AS client_id,
      COALESCE(NULLIF(TRIM(c.full_name), ''), '—') AS client_name,
      COALESCE(NULLIF(TRIM(CONCAT(COALESCE(c.phone_country_code, ''), ' ', COALESCE(c.phone_number, ''))), ''), '—') AS phone,
      COALESCE(NULLIF(c.email, ''), '—') AS email,
      ${balanceExpr} AS balance,
      COUNT(*) OVER() AS total_count
    FROM clients c
    WHERE ${where}
    ORDER BY ${balanceExpr} DESC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: EwalletReportRow[] = rows.map((row: any) => ({
    client_id: row.client_id,
    client_name: row.client_name,
    phone: row.phone,
    email: row.email,
    balance: Number(row.balance ?? 0),
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// ======================================================
// PRODUCT INVENTORY REPORT (independent report API)
// POST /api/report/product-inventory — reads products directly (brand/
// category joined by name), one row per product. Never calls the
// Appointment API/service.
// ======================================================

_buildProductInventoryWhere(
  salonId: string,
  filters: {
    search?: string; category_id?: string; category_ids?: string[]; brand_id?: string; brand_ids?: string[];
    stock_status?: "in_stock" | "low_stock" | "out_of_stock";
    date_from?: string; date_to?: string;
    // Separate from date_from/date_to above (which filter p.created_at, the
    // "Date Added" column) — these filter p.expiry_date instead, so both
    // date filters can be applied together without conflicting.
    expiry_from?: string; expiry_to?: string;
  }
): { where: string; values: any[]; nextIndex: number } {
  const values: any[] = [salonId];
  const where = ["p.salon_id = $1"];
  let idx = 2;

  if (filters.search?.trim()) {
    where.push(`(
      p.name ILIKE $${idx}
      OR COALESCE(p.barcode, '') ILIKE $${idx}
      OR EXISTS (SELECT 1 FROM product_brands pb_search WHERE pb_search.id = p.brand_id AND pb_search.name ILIKE $${idx})
      OR EXISTS (SELECT 1 FROM service_categories sc_search WHERE sc_search.id = p.category_id AND sc_search.name ILIKE $${idx})
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }
  if (filters.category_ids && filters.category_ids.length > 0) {
    where.push(`p.category_id = ANY($${idx++}::uuid[])`);
    values.push(filters.category_ids);
  } else if (filters.category_id) {
    where.push(`p.category_id = $${idx++}`);
    values.push(filters.category_id);
  }
  if (filters.brand_ids && filters.brand_ids.length > 0) {
    where.push(`p.brand_id = ANY($${idx++}::uuid[])`);
    values.push(filters.brand_ids);
  } else if (filters.brand_id) {
    where.push(`p.brand_id = $${idx++}`);
    values.push(filters.brand_id);
  }
  if (filters.stock_status === "low_stock") {
    where.push(`(p.amount > 0 AND COALESCE(p.amount, 0) <= ${lowStockThresholdSql("p")})`);
  } else if (filters.stock_status === "out_of_stock") {
    where.push(`p.amount = 0`);
  } else if (filters.stock_status === "in_stock") {
    where.push(`COALESCE(p.amount, 0) > ${lowStockThresholdSql("p")}`);
  }
  if (filters.date_from) {
    where.push(`p.created_at >= $${idx++}::date`);
    values.push(filters.date_from);
  }
  if (filters.date_to) {
    where.push(`p.created_at < ($${idx++}::date + interval '1 day')`);
    values.push(filters.date_to);
  }
  if (filters.expiry_from) {
    where.push(`p.expiry_date >= $${idx++}::date`);
    values.push(filters.expiry_from);
  }
  if (filters.expiry_to) {
    where.push(`p.expiry_date < ($${idx++}::date + interval '1 day')`);
    values.push(filters.expiry_to);
  }

  return { where: where.join(" AND "), values, nextIndex: idx };
},

async getProductInventoryReportStats(
  salonId: string,
  filters: {
    search?: string; category_id?: string; category_ids?: string[]; brand_id?: string; brand_ids?: string[];
    stock_status?: "in_stock" | "low_stock" | "out_of_stock";
    date_from?: string; date_to?: string;
    expiry_from?: string; expiry_to?: string;
  }
): Promise<ProductInventoryReportStats> {
  const { where, values } = this._buildProductInventoryWhere(salonId, filters);

  const query = `
    SELECT
      COUNT(*)::int AS total_products,
      COALESCE(SUM((${STOCK_IN_PRICING_UNITS_SQL}) * ${UNIT_COST_SQL}), 0) AS total_stock_value,
      COUNT(*) FILTER (WHERE p.amount > 0 AND COALESCE(p.amount, 0) <= ${lowStockThresholdSql("p")})::int AS low_stock_items,
      COUNT(*) FILTER (WHERE p.amount = 0)::int AS out_of_stock_items
    FROM products p
    WHERE ${where}
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  const r = rows[0] ?? {};
  return {
    total_products: Number(r.total_products ?? 0),
    total_stock_value: Number(r.total_stock_value ?? 0),
    low_stock_items: Number(r.low_stock_items ?? 0),
    out_of_stock_items: Number(r.out_of_stock_items ?? 0),
  };
},

async getProductInventoryReportRows(
  salonId: string,
  filters: {
    search?: string; category_id?: string; category_ids?: string[]; brand_id?: string; brand_ids?: string[];
    stock_status?: "in_stock" | "low_stock" | "out_of_stock";
    date_from?: string; date_to?: string;
    expiry_from?: string; expiry_to?: string;
    page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: ProductInventoryReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values, nextIndex } = this._buildProductInventoryWhere(salonId, filters);
  let idx = nextIndex;

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  // "Sales" reuses the exact same per-product units-sold + tax-inclusive
  // revenue aggregate already computed for the standalone
  // /product-inventory-sales endpoint, so the two stay consistent.
  const query = `
    SELECT
      p.id AS product_id,
      p.name AS product_name,
      COALESCE(sc.name, '—') AS category_name,
      COALESCE(pb.name, '—') AS brand_name,
      COALESCE(p.barcode, '—') AS sku,
      p.created_at AS date_added,
      p.expiry_date AS expiry_date,
      (${STOCK_IN_PRICING_UNITS_SQL}) AS current_stock,
      COALESCE(p.qty_alert, 0) AS reorder_level,
      ${UNIT_COST_SQL} AS unit_cost,
      (${STOCK_IN_PRICING_UNITS_SQL}) * ${UNIT_COST_SQL} AS total_value,
      COALESCE(sales_agg.quantity, 0) AS sales_qty,
      COALESCE(sales_agg.revenue, 0) AS sales_revenue,
      CASE
        WHEN COALESCE(p.amount, 0) = 0 THEN 'out_of_stock'
        WHEN COALESCE(p.amount, 0) <= ${lowStockThresholdSql("p")} THEN 'low_stock'
        ELSE 'in_stock'
      END AS status,
      COUNT(*) OVER() AS total_count
    FROM products p
    LEFT JOIN product_brands pb ON p.brand_id = pb.id
    LEFT JOIN service_categories sc ON p.category_id = sc.id
    LEFT JOIN (
      SELECT
        si.item_id AS product_id,
        SUM(si.quantity) AS quantity,
        SUM(
          si.total_price + (
            CASE WHEN COALESCE(s.subtotal, 0) > 0
                 THEN COALESCE(s.tax_amount, 0) * (si.total_price / s.subtotal)
                 ELSE 0
            END
          )
        ) AS revenue
      FROM sale_items si
      JOIN sales s ON s.id = si.sale_id
      WHERE s.salon_id = $1 AND s.status <> 'draft' AND si.item_type = 'product' AND si.item_id IS NOT NULL
      GROUP BY si.item_id
    ) sales_agg ON sales_agg.product_id = p.id
    WHERE ${where}
    ORDER BY p.created_at DESC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: ProductInventoryReportRow[] = rows.map((row: any) => ({
    product_id: row.product_id,
    product_name: row.product_name,
    category_name: row.category_name,
    brand_name: row.brand_name,
    sku: row.sku,
    date_added: row.date_added,
    expiry_date: row.expiry_date ?? null,
    current_stock: Number(row.current_stock ?? 0),
    reorder_level: Number(row.reorder_level ?? 0),
    unit_cost: Number(row.unit_cost ?? 0),
    total_value: Number(row.total_value ?? 0),
    sales_qty: Number(row.sales_qty ?? 0),
    sales_revenue: Number(row.sales_revenue ?? 0),
    status: row.status,
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// Powers the Product Inventory report's Graph page. Snapshot aggregates over
// the whole filtered set — no date-series trend (inventory is a point-in-
// time snapshot, not a stream of events).
async getProductInventoryChartByStatus(
  salonId: string,
  filters: ProductInventoryChartFilters
): Promise<{ status: "in_stock" | "low_stock" | "out_of_stock"; count: number; value: number }[]> {
  const { where, values } = this._buildProductInventoryWhere(salonId, filters);

  const query = `
    SELECT
      CASE
        WHEN COALESCE(p.amount, 0) = 0 THEN 'out_of_stock'
        WHEN COALESCE(p.amount, 0) <= ${lowStockThresholdSql("p")} THEN 'low_stock'
        ELSE 'in_stock'
      END AS status,
      COUNT(*)::int AS count,
      COALESCE(SUM((${STOCK_IN_PRICING_UNITS_SQL}) * ${UNIT_COST_SQL}), 0) AS value
    FROM products p
    WHERE ${where}
    GROUP BY status
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  return rows.map((r: any) => ({
    status: r.status,
    count: Number(r.count ?? 0),
    value: Math.round(Number(r.value ?? 0)),
  }));
},

async getProductInventoryChartByCategory(
  salonId: string,
  filters: ProductInventoryChartFilters,
  limit: number = 5
): Promise<{ category_name: string; value: number }[]> {
  const { where, values, nextIndex } = this._buildProductInventoryWhere(salonId, filters);

  const query = `
    SELECT
      COALESCE(sc.name, '—') AS category_name,
      COALESCE(SUM((${STOCK_IN_PRICING_UNITS_SQL}) * ${UNIT_COST_SQL}), 0) AS value
    FROM products p
    LEFT JOIN service_categories sc ON p.category_id = sc.id
    WHERE ${where}
    GROUP BY category_name
    ORDER BY value DESC
    LIMIT $${nextIndex}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, limit]));
  return rows.map((r: any) => ({
    category_name: String(r.category_name ?? "—"),
    value: Math.round(Number(r.value ?? 0)),
  }));
},

async getProductInventoryChartTopProducts(
  salonId: string,
  filters: ProductInventoryChartFilters,
  limit: number = 5
): Promise<{ product_name: string; value: number; current_stock: number }[]> {
  const { where, values, nextIndex } = this._buildProductInventoryWhere(salonId, filters);

  const query = `
    SELECT
      p.name AS product_name,
      (${STOCK_IN_PRICING_UNITS_SQL}) * ${UNIT_COST_SQL} AS value,
      (${STOCK_IN_PRICING_UNITS_SQL}) AS current_stock
    FROM products p
    WHERE ${where}
    ORDER BY value DESC
    LIMIT $${nextIndex}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, limit]));
  return rows.map((r: any) => ({
    product_name: String(r.product_name ?? "—"),
    value: Math.round(Number(r.value ?? 0)),
    current_stock: Number(r.current_stock ?? 0),
  }));
},

// ======================================================
// SLOW MOVING / FAST MOVING PRODUCTS REPORTS (independent report APIs)
// POST /api/report/slow-moving-products, POST /api/report/fast-moving-products
// Same underlying query for both — sales aggregated from sale_items/sales
// WITHIN THE SELECTED DATE RANGE (unlike Product Inventory Report's
// sales_agg, which is lifetime and filters on p.created_at instead). Only
// the default sort direction differs between the two callers.
// ======================================================

_buildProductMovementWhere(
  salonId: string,
  filters: { search?: string; category_id?: string; category_ids?: string[]; brand_id?: string; brand_ids?: string[] }
): { where: string; values: any[]; nextIndex: number } {
  const values: any[] = [salonId];
  const where = ["p.salon_id = $1"];
  let idx = 2;

  if (filters.search?.trim()) {
    where.push(`(
      p.name ILIKE $${idx}
      OR COALESCE(p.barcode, '') ILIKE $${idx}
      OR EXISTS (SELECT 1 FROM product_brands pb_search WHERE pb_search.id = p.brand_id AND pb_search.name ILIKE $${idx})
      OR EXISTS (SELECT 1 FROM service_categories sc_search WHERE sc_search.id = p.category_id AND sc_search.name ILIKE $${idx})
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }
  if (filters.category_ids && filters.category_ids.length > 0) {
    where.push(`p.category_id = ANY($${idx++}::uuid[])`);
    values.push(filters.category_ids);
  } else if (filters.category_id) {
    where.push(`p.category_id = $${idx++}`);
    values.push(filters.category_id);
  }
  if (filters.brand_ids && filters.brand_ids.length > 0) {
    where.push(`p.brand_id = ANY($${idx++}::uuid[])`);
    values.push(filters.brand_ids);
  } else if (filters.brand_id) {
    where.push(`p.brand_id = $${idx++}`);
    values.push(filters.brand_id);
  }

  return { where: where.join(" AND "), values, nextIndex: idx };
},

// The sales_agg subquery's date range is built separately from the main
// WHERE (rather than reusing _buildProductMovementWhere's values) because it
// filters `sales.created_at`, a different table than the rest of the WHERE
// clause — folding it into one values array would misalign placeholders
// between the outer query and the subquery.
_productMovementSalesDateConds(
  filters: { date_from?: string; date_to?: string },
  startIdx: number
): { conds: string[]; values: any[]; nextIndex: number } {
  const conds: string[] = ["s.salon_id = $1", "s.status <> 'draft'", "si.item_type = 'product'", "si.item_id IS NOT NULL"];
  const values: any[] = [];
  let idx = startIdx;
  if (filters.date_from) {
    conds.push(`s.created_at >= $${idx++}::date`);
    values.push(filters.date_from);
  }
  if (filters.date_to) {
    conds.push(`s.created_at < ($${idx++}::date + interval '1 day')`);
    values.push(filters.date_to);
  }
  return { conds, values, nextIndex: idx };
},

async getProductMovementReportStats(
  salonId: string,
  filters: { search?: string; category_id?: string; category_ids?: string[]; brand_id?: string; brand_ids?: string[]; date_from?: string; date_to?: string }
): Promise<ProductMovementReportStats> {
  const { where, values, nextIndex } = this._buildProductMovementWhere(salonId, filters);
  const { conds: salesDateConds, values: dateValues } = this._productMovementSalesDateConds(filters, nextIndex);

  const query = `
    SELECT
      COUNT(*)::int AS total_products,
      COUNT(*) FILTER (WHERE COALESCE(sales_agg.quantity, 0) = 0)::int AS products_with_no_sales,
      COALESCE(SUM(sales_agg.quantity), 0)::int AS total_units_sold,
      COALESCE(SUM(sales_agg.revenue), 0) AS total_sales_revenue
    FROM products p
    LEFT JOIN (
      SELECT
        si.item_id AS product_id,
        SUM(si.quantity) AS quantity,
        SUM(
          si.total_price + (
            CASE WHEN COALESCE(s.subtotal, 0) > 0
                 THEN COALESCE(s.tax_amount, 0) * (si.total_price / s.subtotal)
                 ELSE 0
            END
          )
        ) AS revenue
      FROM sale_items si
      JOIN sales s ON s.id = si.sale_id
      WHERE ${salesDateConds.join(" AND ")}
      GROUP BY si.item_id
    ) sales_agg ON sales_agg.product_id = p.id
    WHERE ${where}
  `;
  const { rows } = await safeQuery(() => pool.query(query, [...values, ...dateValues]));
  const r = rows[0] ?? {};
  return {
    total_products: Number(r.total_products ?? 0),
    products_with_no_sales: Number(r.products_with_no_sales ?? 0),
    total_units_sold: Number(r.total_units_sold ?? 0),
    total_sales_revenue: Number(r.total_sales_revenue ?? 0),
  };
},

async getProductMovementReportRows(
  salonId: string,
  filters: {
    search?: string; category_id?: string; category_ids?: string[]; brand_id?: string; brand_ids?: string[];
    date_from?: string; date_to?: string;
    page?: number; limit?: number; is_export?: boolean;
    sort_by?: string; sort_dir?: "asc" | "desc";
  },
  defaultSortDir: "asc" | "desc"
): Promise<{
  items: ProductMovementReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values, nextIndex } = this._buildProductMovementWhere(salonId, filters);
  const { conds: salesDateConds, values: dateValues, nextIndex: afterDateIdx } = this._productMovementSalesDateConds(filters, nextIndex);
  let idx = afterDateIdx;

  const SORTABLE: Record<string, string> = {
    product_name: "p.name", sales_qty: "sales_qty", sales_revenue: "sales_revenue",
    current_stock: "current_stock", days_since_last_sale: "days_since_last_sale",
  };
  const sortCol = SORTABLE[filters.sort_by ?? ""] ?? "sales_qty";
  const sortDir = filters.sort_dir === "asc" ? "ASC" : filters.sort_dir === "desc" ? "DESC" : defaultSortDir.toUpperCase();
  // NULLS LAST regardless of direction — a product that has genuinely never
  // sold belongs at the bottom of "days since last sale", not silently
  // sorted to the top by NULL's default ordering.
  const nullsClause = sortCol === "days_since_last_sale" ? "NULLS LAST" : "";

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    SELECT
      p.id AS product_id,
      p.name AS product_name,
      COALESCE(sc.name, '—') AS category_name,
      COALESCE(pb.name, '—') AS brand_name,
      COALESCE(p.barcode, '—') AS sku,
      (${STOCK_IN_PRICING_UNITS_SQL}) AS current_stock,
      ${UNIT_COST_SQL} AS unit_cost,
      (${STOCK_IN_PRICING_UNITS_SQL}) * ${UNIT_COST_SQL} AS stock_value,
      COALESCE(sales_agg.quantity, 0) AS sales_qty,
      COALESCE(sales_agg.revenue, 0) AS sales_revenue,
      sales_agg.last_sale_date,
      CASE WHEN sales_agg.last_sale_date IS NOT NULL
           THEN (CURRENT_DATE - sales_agg.last_sale_date::date)
           ELSE NULL
      END AS days_since_last_sale,
      COUNT(*) OVER() AS total_count
    FROM products p
    LEFT JOIN product_brands pb ON p.brand_id = pb.id
    LEFT JOIN service_categories sc ON p.category_id = sc.id
    LEFT JOIN (
      SELECT
        si.item_id AS product_id,
        SUM(si.quantity) AS quantity,
        SUM(
          si.total_price + (
            CASE WHEN COALESCE(s.subtotal, 0) > 0
                 THEN COALESCE(s.tax_amount, 0) * (si.total_price / s.subtotal)
                 ELSE 0
            END
          )
        ) AS revenue,
        MAX(s.created_at) AS last_sale_date
      FROM sale_items si
      JOIN sales s ON s.id = si.sale_id
      WHERE ${salesDateConds.join(" AND ")}
      GROUP BY si.item_id
    ) sales_agg ON sales_agg.product_id = p.id
    WHERE ${where}
    ORDER BY ${sortCol} ${sortDir} ${nullsClause}, p.name ASC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...dateValues, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: ProductMovementReportRow[] = rows.map((row: any) => ({
    product_id: row.product_id,
    product_name: row.product_name,
    category_name: row.category_name,
    brand_name: row.brand_name,
    sku: row.sku,
    current_stock: Number(row.current_stock ?? 0),
    unit_cost: Number(row.unit_cost ?? 0),
    stock_value: Number(row.stock_value ?? 0),
    sales_qty: Number(row.sales_qty ?? 0),
    sales_revenue: Number(row.sales_revenue ?? 0),
    last_sale_date: row.last_sale_date,
    days_since_last_sale: row.days_since_last_sale !== null && row.days_since_last_sale !== undefined ? Number(row.days_since_last_sale) : null,
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// ======================================================
// BRAND PERFORMANCE REPORT (independent report API)
// POST /api/report/brand-performance — reads products/product_brands
// directly, one row per brand (sales aggregated from sale_items/sales).
// Never calls the Appointment API/service.
// ======================================================

_buildBrandPerformanceWhere(
  salonId: string,
  filters: { search?: string; brand_id?: string; brand_ids?: string[] }
): { where: string; values: any[]; nextIndex: number } {
  const values: any[] = [salonId];
  const where = ["pb.salon_id = $1"];
  let idx = 2;

  if (filters.search?.trim()) {
    where.push(`pb.name ILIKE $${idx++}`);
    values.push(`%${filters.search.trim()}%`);
  }
  if (filters.brand_ids && filters.brand_ids.length > 0) {
    where.push(`pb.id = ANY($${idx++}::uuid[])`);
    values.push(filters.brand_ids);
  } else if (filters.brand_id) {
    where.push(`pb.id = $${idx++}`);
    values.push(filters.brand_id);
  }

  return { where: where.join(" AND "), values, nextIndex: idx };
},

async getBrandPerformanceReportStats(
  salonId: string,
  filters: { search?: string; brand_id?: string; brand_ids?: string[]; date_from?: string; date_to?: string }
): Promise<BrandPerformanceReportStats> {
  const { where, values, nextIndex } = this._buildBrandPerformanceWhere(salonId, filters);
  let idx = nextIndex;

  const dateConds: string[] = ["s.salon_id = $1", "s.status <> 'draft'", "si.item_type = 'product'", "si.item_id IS NOT NULL"];
  const dateValues: any[] = [];
  if (filters.date_from) { dateConds.push(`s.created_at >= $${idx++}::date`); dateValues.push(filters.date_from); }
  if (filters.date_to) { dateConds.push(`s.created_at < ($${idx++}::date + interval '1 day')`); dateValues.push(filters.date_to); }

  const query = `
    SELECT
      COUNT(DISTINCT pb.id)::int AS total_brands,
      COALESCE(SUM(sales_agg.quantity), 0) AS total_units_sold,
      COALESCE(SUM(sales_agg.revenue), 0) AS total_sales_revenue,
      COALESCE(SUM(stock_agg.stock_value), 0) AS total_stock_value
    FROM product_brands pb
    LEFT JOIN (
      SELECT p.brand_id, SUM((${STOCK_IN_PRICING_UNITS_SQL}) * ${UNIT_COST_SQL}) AS stock_value
      FROM products p
      WHERE p.salon_id = $1
      GROUP BY p.brand_id
    ) stock_agg ON stock_agg.brand_id = pb.id
    LEFT JOIN (
      SELECT p2.brand_id, SUM(si.quantity) AS quantity, SUM(si.total_price) AS revenue
      FROM sale_items si
      JOIN sales s ON s.id = si.sale_id
      JOIN products p2 ON p2.id = si.item_id
      WHERE ${dateConds.join(" AND ")}
      GROUP BY p2.brand_id
    ) sales_agg ON sales_agg.brand_id = pb.id
    WHERE ${where}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...dateValues]));
  const r = rows[0] ?? {};
  return {
    total_brands: Number(r.total_brands ?? 0),
    total_units_sold: Number(r.total_units_sold ?? 0),
    total_sales_revenue: Number(r.total_sales_revenue ?? 0),
    total_stock_value: Number(r.total_stock_value ?? 0),
  };
},

async getBrandPerformanceReportRows(
  salonId: string,
  filters: {
    search?: string; brand_id?: string; brand_ids?: string[];
    date_from?: string; date_to?: string;
    page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: BrandPerformanceReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values, nextIndex } = this._buildBrandPerformanceWhere(salonId, filters);
  let idx = nextIndex;

  const dateConds: string[] = ["s.salon_id = $1", "s.status <> 'draft'", "si.item_type = 'product'", "si.item_id IS NOT NULL"];
  const dateValues: any[] = [];
  if (filters.date_from) { dateConds.push(`s.created_at >= $${idx++}::date`); dateValues.push(filters.date_from); }
  if (filters.date_to) { dateConds.push(`s.created_at < ($${idx++}::date + interval '1 day')`); dateValues.push(filters.date_to); }

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    SELECT
      pb.id AS brand_id,
      pb.name AS brand_name,
      COALESCE(stock_agg.product_count, 0) AS product_count,
      COALESCE(stock_agg.current_stock, 0) AS current_stock,
      COALESCE(stock_agg.stock_value, 0) AS stock_value,
      COALESCE(sales_agg.quantity, 0) AS units_sold,
      COALESCE(sales_agg.revenue, 0) AS sales_revenue,
      CASE WHEN COALESCE(sales_agg.quantity, 0) > 0
           THEN COALESCE(sales_agg.revenue, 0) / sales_agg.quantity
           ELSE 0
      END AS avg_selling_price,
      COUNT(*) OVER() AS total_count
    FROM product_brands pb
    LEFT JOIN (
      SELECT
        p.brand_id,
        COUNT(*)::int AS product_count,
        SUM(${STOCK_IN_PRICING_UNITS_SQL}) AS current_stock,
        SUM((${STOCK_IN_PRICING_UNITS_SQL}) * ${UNIT_COST_SQL}) AS stock_value
      FROM products p
      WHERE p.salon_id = $1
      GROUP BY p.brand_id
    ) stock_agg ON stock_agg.brand_id = pb.id
    LEFT JOIN (
      SELECT p2.brand_id, SUM(si.quantity) AS quantity, SUM(si.total_price) AS revenue
      FROM sale_items si
      JOIN sales s ON s.id = si.sale_id
      JOIN products p2 ON p2.id = si.item_id
      WHERE ${dateConds.join(" AND ")}
      GROUP BY p2.brand_id
    ) sales_agg ON sales_agg.brand_id = pb.id
    WHERE ${where}
    ORDER BY sales_revenue DESC, pb.name ASC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...dateValues, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: BrandPerformanceReportRow[] = rows.map((row: any) => ({
    brand_id: row.brand_id,
    brand_name: row.brand_name,
    product_count: Number(row.product_count ?? 0),
    current_stock: Number(row.current_stock ?? 0),
    stock_value: Number(row.stock_value ?? 0),
    units_sold: Number(row.units_sold ?? 0),
    sales_revenue: Number(row.sales_revenue ?? 0),
    avg_selling_price: Number(row.avg_selling_price ?? 0),
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// ======================================================
// PURCHASE VS SALES INVENTORY REPORT (independent report API)
// POST /api/report/purchase-vs-sales — one row per product, comparing stock
// coming IN (stock_movements, movement_type='in' — purchases/restocks) with
// stock going OUT via client sales (sale_items/sales, same monetary
// aggregate as the Product Inventory report) and via internal consumption
// (consumable_usage — back-bar usage during services, valued at unit cost
// since that ledger carries no price snapshot of its own). Never calls the
// Appointment API/service.
// ======================================================

_buildPurchaseVsSalesWhere(
  salonId: string,
  filters: { search?: string; category_id?: string; category_ids?: string[]; brand_id?: string; brand_ids?: string[] }
): { where: string; values: any[]; nextIndex: number } {
  const values: any[] = [salonId];
  const where = ["p.salon_id = $1"];
  let idx = 2;

  if (filters.search?.trim()) {
    where.push(`(
      p.name ILIKE $${idx}
      OR EXISTS (SELECT 1 FROM product_brands pb_search WHERE pb_search.id = p.brand_id AND pb_search.name ILIKE $${idx})
      OR EXISTS (SELECT 1 FROM service_categories sc_search WHERE sc_search.id = p.category_id AND sc_search.name ILIKE $${idx})
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }
  if (filters.category_ids && filters.category_ids.length > 0) {
    where.push(`p.category_id = ANY($${idx++}::uuid[])`);
    values.push(filters.category_ids);
  } else if (filters.category_id) {
    where.push(`p.category_id = $${idx++}`);
    values.push(filters.category_id);
  }
  if (filters.brand_ids && filters.brand_ids.length > 0) {
    where.push(`p.brand_id = ANY($${idx++}::uuid[])`);
    values.push(filters.brand_ids);
  } else if (filters.brand_id) {
    where.push(`p.brand_id = $${idx++}`);
    values.push(filters.brand_id);
  }

  return { where: where.join(" AND "), values, nextIndex: idx };
},

async getPurchaseVsSalesReportStats(
  salonId: string,
  filters: { search?: string; category_id?: string; category_ids?: string[]; brand_id?: string; brand_ids?: string[]; date_from?: string; date_to?: string }
): Promise<PurchaseVsSalesReportStats> {
  const { where, values, nextIndex } = this._buildPurchaseVsSalesWhere(salonId, filters);
  let idx = nextIndex;

  const purchaseDateConds: string[] = [];
  const salesDateConds: string[] = ["s.salon_id = $1", "s.status <> 'draft'", "si.item_type = 'product'", "si.item_id IS NOT NULL"];
  const usageDateConds: string[] = ["cu.salon_id = $1"];
  const dateValues: any[] = [];
  if (filters.date_from) {
    purchaseDateConds.push(`sm.created_at >= $${idx}::date`);
    salesDateConds.push(`s.created_at >= $${idx}::date`);
    usageDateConds.push(`cu.created_at >= $${idx}::date`);
    dateValues.push(filters.date_from);
    idx++;
  }
  if (filters.date_to) {
    purchaseDateConds.push(`sm.created_at < ($${idx}::date + interval '1 day')`);
    salesDateConds.push(`s.created_at < ($${idx}::date + interval '1 day')`);
    usageDateConds.push(`cu.created_at < ($${idx}::date + interval '1 day')`);
    dateValues.push(filters.date_to);
    idx++;
  }
  const purchaseWhere = purchaseDateConds.length ? ` AND ${purchaseDateConds.join(" AND ")}` : "";
  const usageWhere = usageDateConds.length > 1 ? ` AND ${usageDateConds.slice(1).join(" AND ")}` : "";

  const query = `
    SELECT
      COALESCE(SUM(purchase_agg.value), 0) AS total_purchase_value,
      COALESCE(SUM(sales_agg.revenue), 0) AS total_sales_value,
      COALESCE(SUM(usage_agg.value), 0) AS total_consumption_value
    FROM products p
    LEFT JOIN (
      SELECT sm.product_id, SUM(COALESCE(sm.total_amount, sm.quantity * COALESCE(sm.unit_price, 0))) AS value
      FROM stock_movements sm
      JOIN products p3 ON p3.id = sm.product_id
      WHERE p3.salon_id = $1 AND sm.movement_type = 'in'${purchaseWhere}
      GROUP BY sm.product_id
    ) purchase_agg ON purchase_agg.product_id = p.id
    LEFT JOIN (
      SELECT si.item_id AS product_id, SUM(si.total_price) AS revenue
      FROM sale_items si
      JOIN sales s ON s.id = si.sale_id
      WHERE ${salesDateConds.join(" AND ")}
      GROUP BY si.item_id
    ) sales_agg ON sales_agg.product_id = p.id
    LEFT JOIN (
      SELECT cu.product_id, SUM((CASE WHEN cu.direction = 'return' THEN -cu.qty ELSE cu.qty END) * ${UNIT_COST_SQL.replace(/\bp\./g, "p4.")}) AS value
      FROM consumable_usage cu
      JOIN products p4 ON p4.id = cu.product_id
      WHERE cu.salon_id = $1${usageWhere}
      GROUP BY cu.product_id
    ) usage_agg ON usage_agg.product_id = p.id
    WHERE ${where}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...dateValues]));
  const r = rows[0] ?? {};
  const totalPurchaseValue = Number(r.total_purchase_value ?? 0);
  const totalSalesValue = Number(r.total_sales_value ?? 0);
  const totalConsumptionValue = Number(r.total_consumption_value ?? 0);
  return {
    total_purchase_value: totalPurchaseValue,
    total_sales_value: totalSalesValue,
    total_consumption_value: totalConsumptionValue,
    net_inventory_change: totalPurchaseValue - totalSalesValue - totalConsumptionValue,
    overall_turnover_ratio: totalPurchaseValue > 0 ? (totalSalesValue + totalConsumptionValue) / totalPurchaseValue : 0,
  };
},

async getPurchaseVsSalesReportRows(
  salonId: string,
  filters: {
    search?: string; category_id?: string; category_ids?: string[]; brand_id?: string; brand_ids?: string[];
    date_from?: string; date_to?: string;
    page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: PurchaseVsSalesReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values, nextIndex } = this._buildPurchaseVsSalesWhere(salonId, filters);
  let idx = nextIndex;

  const purchaseDateConds: string[] = [];
  const salesDateConds: string[] = ["s.salon_id = $1", "s.status <> 'draft'", "si.item_type = 'product'", "si.item_id IS NOT NULL"];
  const usageDateConds: string[] = [];
  const dateValues: any[] = [];
  if (filters.date_from) {
    purchaseDateConds.push(`sm.created_at >= $${idx}::date`);
    salesDateConds.push(`s.created_at >= $${idx}::date`);
    usageDateConds.push(`cu.created_at >= $${idx}::date`);
    dateValues.push(filters.date_from);
    idx++;
  }
  if (filters.date_to) {
    purchaseDateConds.push(`sm.created_at < ($${idx}::date + interval '1 day')`);
    salesDateConds.push(`s.created_at < ($${idx}::date + interval '1 day')`);
    usageDateConds.push(`cu.created_at < ($${idx}::date + interval '1 day')`);
    dateValues.push(filters.date_to);
    idx++;
  }
  const purchaseWhere = purchaseDateConds.length ? ` AND ${purchaseDateConds.join(" AND ")}` : "";
  const usageWhere = usageDateConds.length ? ` AND ${usageDateConds.join(" AND ")}` : "";

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    SELECT
      p.id AS product_id,
      p.name AS product_name,
      COALESCE(sc.name, '—') AS category_name,
      COALESCE(pb.name, '—') AS brand_name,
      (${STOCK_IN_PRICING_UNITS_SQL}) AS current_stock,
      COALESCE(purchase_agg.qty, 0) AS purchase_qty,
      COALESCE(purchase_agg.value, 0) AS purchase_value,
      COALESCE(sales_agg.qty, 0) AS sales_qty,
      COALESCE(sales_agg.revenue, 0) AS sales_value,
      COALESCE(usage_agg.qty, 0) AS consumption_qty,
      COALESCE(usage_agg.value, 0) AS consumption_value,
      (COALESCE(purchase_agg.qty, 0) - COALESCE(sales_agg.qty, 0) - COALESCE(usage_agg.qty, 0)) AS net_movement,
      CASE WHEN COALESCE(purchase_agg.value, 0) > 0
           THEN (COALESCE(sales_agg.revenue, 0) + COALESCE(usage_agg.value, 0)) / purchase_agg.value
           ELSE 0
      END AS turnover_ratio,
      COUNT(*) OVER() AS total_count
    FROM products p
    LEFT JOIN product_brands pb ON p.brand_id = pb.id
    LEFT JOIN service_categories sc ON p.category_id = sc.id
    LEFT JOIN (
      SELECT sm.product_id, SUM(sm.quantity) AS qty, SUM(COALESCE(sm.total_amount, sm.quantity * COALESCE(sm.unit_price, 0))) AS value
      FROM stock_movements sm
      JOIN products p3 ON p3.id = sm.product_id
      WHERE p3.salon_id = $1 AND sm.movement_type = 'in'${purchaseWhere}
      GROUP BY sm.product_id
    ) purchase_agg ON purchase_agg.product_id = p.id
    LEFT JOIN (
      SELECT si.item_id AS product_id, SUM(si.quantity) AS qty, SUM(si.total_price) AS revenue
      FROM sale_items si
      JOIN sales s ON s.id = si.sale_id
      WHERE ${salesDateConds.join(" AND ")}
      GROUP BY si.item_id
    ) sales_agg ON sales_agg.product_id = p.id
    LEFT JOIN (
      SELECT cu.product_id,
             SUM(CASE WHEN cu.direction = 'return' THEN -cu.qty ELSE cu.qty END) AS qty,
             SUM((CASE WHEN cu.direction = 'return' THEN -cu.qty ELSE cu.qty END) * ${UNIT_COST_SQL.replace(/\bp\./g, "p4.")}) AS value
      FROM consumable_usage cu
      JOIN products p4 ON p4.id = cu.product_id
      WHERE cu.salon_id = $1${usageWhere}
      GROUP BY cu.product_id
    ) usage_agg ON usage_agg.product_id = p.id
    WHERE ${where}
    ORDER BY purchase_value DESC, p.name ASC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...dateValues, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: PurchaseVsSalesReportRow[] = rows.map((row: any) => ({
    product_id: row.product_id,
    product_name: row.product_name,
    category_name: row.category_name,
    brand_name: row.brand_name,
    current_stock: Number(row.current_stock ?? 0),
    purchase_qty: Number(row.purchase_qty ?? 0),
    purchase_value: Number(row.purchase_value ?? 0),
    sales_qty: Number(row.sales_qty ?? 0),
    sales_value: Number(row.sales_value ?? 0),
    consumption_qty: Number(row.consumption_qty ?? 0),
    consumption_value: Number(row.consumption_value ?? 0),
    net_movement: Number(row.net_movement ?? 0),
    turnover_ratio: Number(row.turnover_ratio ?? 0),
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// ======================================================
// STOCK MOVEMENT REPORT (independent report API)
// POST /api/report/stock-movement — reads stock_ledger directly, one row per
// individual transaction (never merged/aggregated across entries): opening
// balance immediately before that entry, the quantity it added or removed,
// and the closing balance immediately after. Never calls the Appointment
// API/service.
// ======================================================

_buildStockMovementWhere(
  salonId: string,
  filters: {
    search?: string; category_id?: string; category_ids?: string[]; brand_id?: string; brand_ids?: string[];
    stock_status?: "in_stock" | "low_stock" | "out_of_stock"; product_type?: "retail" | "consumable" | "both";
    branch_id?: string; product_id?: string; product_ids?: string[];
  }
): { where: string; values: any[]; nextIndex: number } {
  const values: any[] = [salonId];
  const where = ["sl.salon_id = $1"];
  let idx = 2;

  if (filters.branch_id) {
    where.push(`sl.branch_id = $${idx++}`);
    values.push(filters.branch_id);
  }
  if (filters.product_ids && filters.product_ids.length > 0) {
    // Every ticked product, not just the first one.
    where.push(`sl.product_id = ANY($${idx++}::uuid[])`);
    values.push(filters.product_ids);
  } else if (filters.product_id) {
    where.push(`sl.product_id = $${idx++}`);
    values.push(filters.product_id);
  }
  if (filters.category_ids && filters.category_ids.length > 0) {
    where.push(`p.category_id = ANY($${idx++}::uuid[])`);
    values.push(filters.category_ids);
  } else if (filters.category_id) {
    where.push(`p.category_id = $${idx++}`);
    values.push(filters.category_id);
  }
  if (filters.brand_ids && filters.brand_ids.length > 0) {
    where.push(`p.brand_id = ANY($${idx++}::uuid[])`);
    values.push(filters.brand_ids);
  } else if (filters.brand_id) {
    where.push(`p.brand_id = $${idx++}`);
    values.push(filters.brand_id);
  }
  if (filters.product_type) {
    where.push(`p.product_type = $${idx++}`);
    values.push(filters.product_type);
  }
  if (filters.stock_status === "low_stock") {
    where.push(`(p.amount > 0 AND COALESCE(p.amount, 0) <= ${lowStockThresholdSql("p")})`);
  } else if (filters.stock_status === "out_of_stock") {
    where.push(`p.amount = 0`);
  } else if (filters.stock_status === "in_stock") {
    where.push(`COALESCE(p.amount, 0) > ${lowStockThresholdSql("p")}`);
  }
  if (filters.search?.trim()) {
    where.push(`p.name ILIKE $${idx++}`);
    values.push(`%${filters.search.trim()}%`);
  }

  return { where: where.join(" AND "), values, nextIndex: idx };
},

async getStockMovementReportStats(
  salonId: string,
  filters: {
    search?: string; category_id?: string; category_ids?: string[]; brand_id?: string; brand_ids?: string[];
    stock_status?: "in_stock" | "low_stock" | "out_of_stock"; product_type?: "retail" | "consumable" | "both";
    branch_id?: string; product_id?: string; product_ids?: string[]; date_from?: string; date_to?: string;
  }
): Promise<StockMovementReportStats> {
  const { where, values, nextIndex } = this._buildStockMovementWhere(salonId, filters);
  let idx = nextIndex;

  const dateConds: string[] = [];
  const dateValues: any[] = [];
  if (filters.date_from) { dateConds.push(`sl.created_at >= $${idx++}::date`); dateValues.push(filters.date_from); }
  if (filters.date_to) { dateConds.push(`sl.created_at < ($${idx++}::date + interval '1 day')`); dateValues.push(filters.date_to); }
  const dateWhere = dateConds.length ? ` AND ${dateConds.join(" AND ")}` : "";

  const inTypesList = STOCK_LEDGER_IN_TYPES.map((t) => `'${t}'`).join(", ");

  const query = `
    SELECT
      COUNT(DISTINCT sl.product_id) AS total_products,
      COALESCE(SUM(sl.quantity) FILTER (WHERE sl.transaction_type IN (${inTypesList})), 0) AS total_stock_in,
      COALESCE(ABS(SUM(sl.quantity) FILTER (WHERE sl.transaction_type NOT IN (${inTypesList}))), 0) AS total_stock_out
    FROM stock_ledger sl
    JOIN products p ON p.id = sl.product_id
    WHERE ${where}${dateWhere}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...dateValues]));
  const r = rows[0] ?? {};
  const totalIn = Number(r.total_stock_in ?? 0);
  const totalOut = Number(r.total_stock_out ?? 0);
  return {
    total_products: parseInt(r.total_products, 10) || 0,
    total_stock_in: totalIn,
    total_stock_out: totalOut,
    net_change: totalIn - totalOut,
  };
},

async getStockMovementReportRows(
  salonId: string,
  filters: {
    search?: string; category_id?: string; category_ids?: string[]; brand_id?: string; brand_ids?: string[];
    stock_status?: "in_stock" | "low_stock" | "out_of_stock"; product_type?: "retail" | "consumable" | "both";
    branch_id?: string; product_id?: string; product_ids?: string[];
    date_from?: string; date_to?: string;
    page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: StockMovementReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values, nextIndex } = this._buildStockMovementWhere(salonId, filters);
  let idx = nextIndex;

  const dateConds: string[] = [];
  const dateValues: any[] = [];
  if (filters.date_from) { dateConds.push(`sl.created_at >= $${idx++}::date`); dateValues.push(filters.date_from); }
  if (filters.date_to) { dateConds.push(`sl.created_at < ($${idx++}::date + interval '1 day')`); dateValues.push(filters.date_to); }
  const dateWhere = dateConds.length ? ` AND ${dateConds.join(" AND ")}` : "";

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  // One row per individual stock_ledger entry — never merged across entries,
  // even for the same product on the same day. balance_after already holds
  // the running balance right after that entry, so this row's opening
  // balance is just balance_after minus its own signed quantity (i.e. the
  // balance immediately before it was applied); no separate running-total
  // computation or grouping needed.
  const inTypesList = STOCK_LEDGER_IN_TYPES.map((t) => `'${t}'`).join(", ");
  const query = `
    SELECT
      sl.id,
      sl.product_id,
      sl.created_at AS movement_date,
      (sl.balance_after - sl.quantity) AS opening_stock,
      sl.balance_after AS closing_stock,
      CASE WHEN sl.transaction_type IN (${inTypesList}) THEN sl.quantity ELSE 0 END AS stock_in,
      CASE WHEN sl.transaction_type IN (${inTypesList}) THEN 0 ELSE ABS(sl.quantity) END AS stock_out,
      p.name AS product_name,
      COALESCE(sc.name, '—') AS category_name,
      p.measure_unit,
      p.bottle_size,
      COUNT(*) OVER() AS total_count
    FROM stock_ledger sl
    JOIN products p ON p.id = sl.product_id
    LEFT JOIN service_categories sc ON sc.id = p.category_id
    WHERE ${where}${dateWhere}
    ORDER BY sl.created_at DESC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...dateValues, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: StockMovementReportRow[] = rows.map((row: any) => ({
    id: row.id,
    product_id: row.product_id,
    product_name: row.product_name,
    category_name: row.category_name,
    measure_unit: row.measure_unit ?? null,
    bottle_size: row.bottle_size !== null && row.bottle_size !== undefined ? Number(row.bottle_size) : null,
    movement_date: row.movement_date instanceof Date ? row.movement_date.toISOString() : String(row.movement_date),
    opening_stock: Number(row.opening_stock ?? 0),
    stock_in: Number(row.stock_in ?? 0),
    stock_out: Number(row.stock_out ?? 0),
    closing_stock: Number(row.closing_stock ?? 0),
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// ======================================================
// CLIENT REVENUE REPORT (independent report API)
// POST /api/report/client-revenue — reads sales/clients directly, grouped
// per client (by client_id when known, else name+phone for walk-ins), one
// row per client. Only status = 'completed' sales count. Never calls the
// Appointment API/service.
// ======================================================

// Client-driven: every registered client must appear (even with zero sales),
// so filters that only make sense against a sale (date range, "completed"
// status) belong in the LEFT JOIN's ON clause, not WHERE — a WHERE on s.*
// would silently discard NULL-sale rows and turn this back into an INNER
// JOIN, which is the exact bug being fixed here.
_buildClientRevenueWhere(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; search?: string;
    staff_ids?: string[]; gender?: string; membership_status?: string;
  }
): { where: string; saleJoin: string; values: any[]; nextIndex: number } {
  const values: any[] = [salonId];
  const where = ["c.salon_id = $1"];
  const saleJoin = ["s.client_id = c.id", "s.status = 'completed'"];
  let idx = 2;

  if (filters.start_date) {
    saleJoin.push(`s.created_at >= $${idx++}::date`);
    values.push(filters.start_date);
  }
  if (filters.end_date) {
    saleJoin.push(`s.created_at < ($${idx++}::date + interval '1 day')`);
    values.push(filters.end_date);
  }
  if (filters.staff_ids && filters.staff_ids.length > 0) {
    // Matches if ANY line item's resolved staff (its own staff_id, falling
    // back to the sale's) is one of the picked staff — same convention used
    // by the staff-sales report's staff_ids filter.
    saleJoin.push(`EXISTS (
      SELECT 1 FROM sale_items si2
      WHERE si2.sale_id = s.id AND ${lineStaffIdsSql("si2", "s.staff_id")} && $${idx++}::uuid[]
    )`);
    values.push(filters.staff_ids);
  }
  if (filters.search?.trim()) {
    where.push(`(
      COALESCE(c.full_name, '') ILIKE $${idx}
      OR COALESCE(c.client_code, '') ILIKE $${idx}
      OR COALESCE(c.phone_number, '') ILIKE $${idx}
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }
  if (filters.gender && filters.gender !== "all") {
    where.push(`LOWER(c.gender) = $${idx++}`);
    values.push(filters.gender.toLowerCase());
  }
  if (filters.membership_status === "member") {
    where.push(`EXISTS (
      SELECT 1 FROM client_memberships cm
      WHERE cm.client_id = c.id AND cm.salon_id = c.salon_id AND cm.status = 'active'
    )`);
  } else if (filters.membership_status === "non_member") {
    where.push(`NOT EXISTS (
      SELECT 1 FROM client_memberships cm
      WHERE cm.client_id = c.id AND cm.salon_id = c.salon_id AND cm.status = 'active'
    )`);
  }

  return { where: where.join(" AND "), saleJoin: saleJoin.join(" AND "), values, nextIndex: idx };
},

// Shared aggregation CTE — one row per registered client (LEFT JOIN sales,
// so a client with zero completed sales in the filtered range still shows
// up, with visits/total_spend/last_visit all zero/null rather than the
// client vanishing from the report entirely). `having` applies the optional
// "last visit" date-range filter, which must run per-client on the
// aggregated MAX(created_at), so it can't live in the WHERE/saleJoin.
_CLIENT_REVENUE_AGG(where: string, saleJoin: string, having: string): string {
  return `
    WITH review_stats AS (
      SELECT
        client_id,
        ROUND(AVG(rating), 1) AS avg_rating,
        COUNT(*)::int AS review_count
      FROM reviews
      WHERE salon_id = $1 AND is_visible = true
      GROUP BY client_id
    ),
    revenue_agg AS (
      SELECT
        c.id AS client_id,
        COALESCE(NULLIF(TRIM(c.full_name), ''), 'Walk-in') AS client_name,
        COALESCE(NULLIF(TRIM(CONCAT(COALESCE(c.phone_country_code, ''), ' ', COALESCE(c.phone_number, ''))), ''), '—') AS contact,
        COUNT(s.id) AS visits,
        COALESCE(SUM(s.total_amount::numeric), 0) AS total_spend,
        -- The actual appointment date/time, not when the sale/invoice record
        -- was created (checkout can happen well after the visit) — falls
        -- back to sales.created_at only for walk-in sales with no linked
        -- appointment, which have no other timestamp to use.
        MAX(TO_CHAR(COALESCE(a.scheduled_at, s.created_at) AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'YYYY-MM-DD')) AS last_visit,
        rs.avg_rating,
        COALESCE(rs.review_count, 0) AS review_count
      FROM clients c
      LEFT JOIN sales s ON ${saleJoin}
      LEFT JOIN appointments a ON a.id = s.appointment_id
      LEFT JOIN review_stats rs ON rs.client_id = c.id
      WHERE ${where}
      GROUP BY c.id, c.full_name, c.phone_number, c.phone_country_code, rs.avg_rating, rs.review_count
      ${having}
    )
  `;
},

// ======================================================
// CUSTOMER SPEND SEGMENTS REPORT (independent report API)
// POST /api/report/customer-spend — classifies each client as VIP / Regular
// / Low against two owner-set ₹ thresholds, and reports how revenue is
// distributed across those bands.
//
// Reads clients/sales directly, never the Appointment API. Spend is
// SUM(sales.total_amount) WHERE status='completed' — the same expression
// Client Revenue, Customer Frequency and Lost Customers use, so all four
// reports agree with each other.
//
// LEFT JOIN onto sales (like Client Revenue, unlike Lost Customers): clients
// who have never purchased are kept and land in 'low', by design.
// ======================================================

// Defaults are starting points only — a ₹ threshold that suits one salon
// suits no other, so these exist to make the report render before the owner
// sets their own.
_CUSTOMER_SPEND_DEFAULT_VIP_MIN: 25000,
_CUSTOMER_SPEND_DEFAULT_LOW_MAX: 2000,

// Clamped together so the bands can never overlap. If low_max were allowed
// above vip_min, every client between them would match both arms of the CASE
// and 'vip' would silently win, emptying Regular without explanation.
_resolveSpendThresholds(filters: { vip_min_spend?: number; low_max_spend?: number }): { vipMin: number; lowMax: number } {
  const vipMin = Math.max(0, Number(filters.vip_min_spend ?? this._CUSTOMER_SPEND_DEFAULT_VIP_MIN));
  const rawLow = Math.max(0, Number(filters.low_max_spend ?? this._CUSTOMER_SPEND_DEFAULT_LOW_MAX));
  return { vipMin, lowMax: Math.min(rawLow, vipMin) };
},

_buildCustomerSpendWhere(
  salonId: string,
  filters: { start_date?: string; end_date?: string; search?: string; staff_ids?: string[] }
): { where: string; saleJoin: string; values: any[]; nextIndex: number } {
  // Same WHERE/JOIN shape as _buildClientRevenueWhere — kept as its own copy
  // (the local convention) so the two reports' filter sets can diverge
  // without one silently changing the other.
  const values: any[] = [salonId];
  const where = ["c.salon_id = $1"];
  const saleJoin = ["s.client_id = c.id", "s.status = 'completed'"];
  let idx = 2;

  // Date bounds belong on the JOIN, not the WHERE: on a LEFT JOIN a WHERE
  // predicate against `s` would discard clients with no sale in range
  // entirely, defeating the point of including zero-spend clients.
  if (filters.start_date) {
    saleJoin.push(`s.created_at >= $${idx++}::date`);
    values.push(filters.start_date);
  }
  if (filters.end_date) {
    saleJoin.push(`s.created_at < ($${idx++}::date + interval '1 day')`);
    values.push(filters.end_date);
  }
  if (filters.staff_ids && filters.staff_ids.length > 0) {
    saleJoin.push(`EXISTS (
      SELECT 1 FROM sale_items si2
      WHERE si2.sale_id = s.id AND ${lineStaffIdsSql("si2", "s.staff_id")} && $${idx++}::uuid[]
    )`);
    values.push(filters.staff_ids);
  }
  if (filters.search?.trim()) {
    where.push(`(
      COALESCE(c.full_name, '') ILIKE $${idx}
      OR COALESCE(c.client_code, '') ILIKE $${idx}
      OR COALESCE(c.phone_number, '') ILIKE $${idx}
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }

  return { where: where.join(" AND "), saleJoin: saleJoin.join(" AND "), values, nextIndex: idx };
},

// Shared aggregation CTE — stats and rows both build on this so they can
// never disagree about which band a client falls in.
_CUSTOMER_SPEND_AGG(where: string, saleJoin: string, vipIdx: number, lowIdx: number): string {
  return `
    WITH revenue_agg AS (
      SELECT
        c.id AS client_id,
        COALESCE(NULLIF(TRIM(c.full_name), ''), 'Walk-in') AS client_name,
        COALESCE(NULLIF(TRIM(CONCAT(COALESCE(c.phone_country_code, ''), ' ', COALESCE(c.phone_number, ''))), ''), '—') AS contact,
        COUNT(s.id)::int AS visits,
        COALESCE(SUM(s.total_amount::numeric), 0) AS total_spend,
        -- Appointment date/time, not sale/checkout time — see the matching
        -- comment on _CLIENT_REVENUE_AGG.
        MIN(TO_CHAR(COALESCE(a.scheduled_at, s.created_at) AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'YYYY-MM-DD')) AS first_visit,
        MAX(TO_CHAR(COALESCE(a.scheduled_at, s.created_at) AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'YYYY-MM-DD')) AS last_visit
      FROM clients c
      -- LEFT, so a client with no completed sale still produces a row with
      -- total_spend = 0 and is classified 'low'.
      LEFT JOIN sales s ON ${saleJoin}
      LEFT JOIN appointments a ON a.id = s.appointment_id
      WHERE ${where}
      GROUP BY c.id, c.full_name, c.phone_number, c.phone_country_code
    ),
    segmented AS (
      SELECT *,
        CASE
          WHEN total_spend >= $${vipIdx}::numeric THEN 'vip'
          WHEN total_spend <  $${lowIdx}::numeric THEN 'low'
          ELSE 'regular'
        END AS spend_segment,
        -- NULL rather than a number for a client who has never visited —
        -- "0 days since last visit" would read as "came in today".
        CASE WHEN last_visit IS NULL THEN NULL
             ELSE (CURRENT_DATE - last_visit::date)::int
        END AS days_since_last_visit
      FROM revenue_agg
    )
  `;
},

async getCustomerSpendReportStats(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; search?: string; staff_ids?: string[];
    segments?: string[]; vip_min_spend?: number; low_max_spend?: number; min_visits?: number;
  }
): Promise<CustomerSpendReportStats> {
  const { where, saleJoin, values, nextIndex } = this._buildCustomerSpendWhere(salonId, filters);
  let idx = nextIndex;
  const { vipMin, lowMax } = this._resolveSpendThresholds(filters);
  const vipIdx = idx++;
  const lowIdx = idx++;

  const extra: any[] = [vipMin, lowMax];
  const postClauses: string[] = [];
  if (filters.segments && filters.segments.length > 0) {
    postClauses.push(`spend_segment = ANY($${idx++}::text[])`);
    extra.push(filters.segments);
  }
  if (filters.min_visits !== undefined) {
    postClauses.push(`visits >= $${idx++}::int`);
    extra.push(filters.min_visits);
  }
  const segmentClause = postClauses.length ? `WHERE ${postClauses.join(" AND ")}` : "";

  const query = `
    ${this._CUSTOMER_SPEND_AGG(where, saleJoin, vipIdx, lowIdx)}
    , filtered AS (SELECT * FROM segmented ${segmentClause})
    SELECT
      COUNT(*) FILTER (WHERE spend_segment = 'vip')::int     AS vip_clients,
      COUNT(*) FILTER (WHERE spend_segment = 'regular')::int AS regular_clients,
      COUNT(*) FILTER (WHERE spend_segment = 'low')::int     AS low_clients,
      COALESCE(SUM(total_spend), 0)                          AS total_revenue,
      COALESCE(SUM(total_spend) FILTER (WHERE spend_segment = 'vip'), 0) AS vip_revenue
    FROM filtered
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...extra]));
  const r = rows[0] ?? {};
  const totalRevenue = Number(r.total_revenue ?? 0);
  const vipRevenue = Number(r.vip_revenue ?? 0);
  return {
    vip_clients: Number(r.vip_clients ?? 0),
    regular_clients: Number(r.regular_clients ?? 0),
    low_clients: Number(r.low_clients ?? 0),
    total_revenue: Math.round(totalRevenue),
    // Guarded: a filtered set with no revenue at all must read 0%, not NaN.
    vip_revenue_share: totalRevenue > 0
      ? Math.round((vipRevenue / totalRevenue) * 1000) / 10
      : 0,
  };
},

async getCustomerSpendReportRows(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; search?: string; staff_ids?: string[];
    segments?: string[]; vip_min_spend?: number; low_max_spend?: number; min_visits?: number;
    page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: CustomerSpendReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, saleJoin, values, nextIndex } = this._buildCustomerSpendWhere(salonId, filters);
  let idx = nextIndex;
  const { vipMin, lowMax } = this._resolveSpendThresholds(filters);
  const vipIdx = idx++;
  const lowIdx = idx++;

  const extra: any[] = [vipMin, lowMax];
  const postClauses: string[] = [];
  if (filters.segments && filters.segments.length > 0) {
    postClauses.push(`spend_segment = ANY($${idx++}::text[])`);
    extra.push(filters.segments);
  }
  if (filters.min_visits !== undefined) {
    postClauses.push(`visits >= $${idx++}::int`);
    extra.push(filters.min_visits);
  }
  const segmentClause = postClauses.length ? `WHERE ${postClauses.join(" AND ")}` : "";

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    ${this._CUSTOMER_SPEND_AGG(where, saleJoin, vipIdx, lowIdx)}
    SELECT
      client_id, client_name, contact, spend_segment,
      visits, total_spend, first_visit, last_visit, days_since_last_visit,
      COUNT(*) OVER() AS total_count
    FROM segmented
    ${segmentClause}
    -- Biggest spenders first: the VIPs are the point of the report.
    ORDER BY total_spend DESC, client_name ASC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...extra, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: CustomerSpendReportRow[] = rows.map((row: any) => {
    const visits = Number(row.visits ?? 0);
    const spend = Math.round(Number(row.total_spend ?? 0));
    return {
      client_id: row.client_id ? String(row.client_id) : null,
      client_name: row.client_name,
      contact: row.contact,
      spend_segment: row.spend_segment,
      visits,
      total_spend: spend,
      // Same derivation as Client Revenue's — a 1-visit and a 20-visit client
      // can share a total but are very different businesses.
      avg_ticket: visits > 0 ? Math.round(spend / visits) : 0,
      first_visit: row.first_visit ?? null,
      last_visit: row.last_visit ?? null,
      days_since_last_visit: row.days_since_last_visit === null || row.days_since_last_visit === undefined
        ? null
        : Number(row.days_since_last_visit),
    };
  });
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// "Last visit" is a separate date range from the report's main start/end
// date filter — it narrows to clients whose most recent completed sale
// (already aggregated as MAX(created_at) above) falls in this window, so it
// must be a HAVING clause against the aggregate, not a per-row WHERE.
_buildClientRevenueHaving(
  filters: { last_visit_from?: string; last_visit_to?: string },
  startIdx: number
): { having: string; values: any[]; nextIndex: number } {
  const clauses: string[] = [];
  const values: any[] = [];
  let idx = startIdx;

  if (filters.last_visit_from) {
    clauses.push(`MAX(s.created_at) >= $${idx++}::date`);
    values.push(filters.last_visit_from);
  }
  if (filters.last_visit_to) {
    clauses.push(`MAX(s.created_at) < ($${idx++}::date + interval '1 day')`);
    values.push(filters.last_visit_to);
  }

  return { having: clauses.length ? `HAVING ${clauses.join(" AND ")}` : "", values, nextIndex: idx };
},

async getClientRevenueReportStats(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; search?: string;
    staff_ids?: string[]; gender?: string; membership_status?: string;
    last_visit_from?: string; last_visit_to?: string;
  }
): Promise<ClientRevenueReportStats> {
  const { where, saleJoin, values, nextIndex } = this._buildClientRevenueWhere(salonId, filters);
  const { having, values: havingValues } = this._buildClientRevenueHaving(filters, nextIndex);
  const allValues = [...values, ...havingValues];

  const query = `
    ${this._CLIENT_REVENUE_AGG(where, saleJoin, having)}
    SELECT
      COUNT(*)::int AS total_clients,
      COALESCE(SUM(total_spend), 0) AS total_revenue,
      (SELECT client_name FROM revenue_agg WHERE total_spend > 0 ORDER BY total_spend DESC LIMIT 1) AS top_client
    FROM revenue_agg
  `;

  const { rows } = await safeQuery(() => pool.query(query, allValues));
  const r = rows[0] ?? {};
  const total_clients = Number(r.total_clients ?? 0);
  const total_revenue = Number(r.total_revenue ?? 0);
  return {
    total_clients,
    total_revenue,
    avg_spend_per_client: total_clients > 0 ? total_revenue / total_clients : 0,
    top_client: r.top_client ?? "—",
  };
},

async getClientRevenueReportRows(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; search?: string;
    staff_ids?: string[]; gender?: string; membership_status?: string;
    last_visit_from?: string; last_visit_to?: string;
    sort_by?: string; sort_dir?: "asc" | "desc";
    page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: ClientRevenueReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, saleJoin, values, nextIndex } = this._buildClientRevenueWhere(salonId, filters);
  const { having, values: havingValues, nextIndex: afterHavingIdx } = this._buildClientRevenueHaving(filters, nextIndex);
  let idx = afterHavingIdx;

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const sortColumns: Record<string, string> = {
    total_spend: "total_spend",
    visits: "visits",
    avg_ticket: "(CASE WHEN visits > 0 THEN total_spend::numeric / visits ELSE 0 END)",
    last_visit: "last_visit",
    client_name: "client_name",
  };
  const sortColumn = sortColumns[filters.sort_by ?? "last_visit"] ?? sortColumns.last_visit;
  const sortDir = filters.sort_dir === "asc" ? "ASC" : "DESC";
  const orderClause = filters.sort_by === "client_name"
    ? `ORDER BY client_name ${sortDir}`
    : `ORDER BY ${sortColumn} ${sortDir} NULLS LAST, client_name ASC`;

  const query = `
    ${this._CLIENT_REVENUE_AGG(where, saleJoin, having)}
    SELECT
      client_id, client_name, contact, visits, total_spend, last_visit, avg_rating, review_count,
      COUNT(*) OVER() AS total_count
    FROM revenue_agg
    ${orderClause}
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...havingValues, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: ClientRevenueReportRow[] = rows.map((row: any) => {
    const visits = Number(row.visits ?? 0);
    const total_spend = Number(row.total_spend ?? 0);
    return {
      client_id: row.client_id,
      client_name: row.client_name,
      contact: row.contact,
      visits,
      total_spend: Math.round(total_spend),
      avg_ticket: visits > 0 ? Math.round(total_spend / visits) : 0,
      last_visit: row.last_visit,
      avg_rating: row.avg_rating !== null && row.avg_rating !== undefined ? Number(row.avg_rating) : null,
      review_count: Number(row.review_count ?? 0),
    };
  });
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// Powers the Client Revenue report's Graph page — revenue bucketed by each
// client's own last-visit date (same semantic the table's "Last Visit"
// column already uses; not a per-transaction date), same day/week/month
// bucketing as getSalesSummaryReportChart. Built on the exact same
// _CLIENT_REVENUE_AGG CTE the table/stats already use, so the graph can
// never disagree with them about who a "client" or their "total_spend" is.
async getClientRevenueChartTrend(
  salonId: string,
  filters: ClientRevenueChartFilters,
  granularity: "day" | "week" | "month" = "day"
): Promise<{ date: string; revenue: number; clients: number }[]> {
  const { where, saleJoin, values, nextIndex } = this._buildClientRevenueWhere(salonId, filters);
  const { having, values: havingValues } = this._buildClientRevenueHaving(filters, nextIndex);
  const allValues = [...values, ...havingValues];

  const dayExpr = granularity === "month"
    ? `TO_CHAR(date_trunc('month', last_visit::date), 'YYYY-MM-DD')`
    : granularity === "week"
    ? `TO_CHAR(date_trunc('week', last_visit::date), 'YYYY-MM-DD')`
    : `last_visit`;

  const query = `
    ${this._CLIENT_REVENUE_AGG(where, saleJoin, having)}
    SELECT
      ${dayExpr} AS day,
      COALESCE(SUM(total_spend), 0) AS revenue,
      COUNT(*)::int AS clients
    FROM revenue_agg
    WHERE last_visit IS NOT NULL AND total_spend > 0
    GROUP BY day
    ORDER BY day ASC
  `;

  const { rows } = await safeQuery(() => pool.query(query, allValues));
  return rows.map((r: any) => ({
    date: String(r.day),
    revenue: Math.round(Number(r.revenue ?? 0)),
    clients: Number(r.clients ?? 0),
  }));
},

// Revenue by Gender — direct clients/sales aggregation (revenue_agg has no
// gender column), same where/saleJoin _buildClientRevenueWhere already
// scopes for every other Client Revenue query.
async getClientRevenueByGender(
  salonId: string,
  filters: ClientRevenueChartFilters
): Promise<{ gender: string; revenue: number }[]> {
  const { where, saleJoin, values } = this._buildClientRevenueWhere(salonId, filters);

  const query = `
    SELECT
      COALESCE(NULLIF(LOWER(c.gender), ''), 'unknown') AS gender,
      COALESCE(SUM(s.total_amount::numeric), 0) AS revenue
    FROM clients c
    LEFT JOIN sales s ON ${saleJoin}
    WHERE ${where}
    GROUP BY gender
    ORDER BY revenue DESC
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  return rows.map((r: any) => ({
    gender: String(r.gender),
    revenue: Math.round(Number(r.revenue ?? 0)),
  }));
},

// Revenue by Membership Status — same "has an active client_memberships
// row" EXISTS check _buildClientRevenueWhere's own membership_status filter
// uses, grouped instead of filtered.
async getClientRevenueByMembership(
  salonId: string,
  filters: ClientRevenueChartFilters
): Promise<{ status: string; revenue: number }[]> {
  const { where, saleJoin, values } = this._buildClientRevenueWhere(salonId, filters);

  // Per-client status/revenue grouped by c.id first (a correlated EXISTS
  // referencing c.id in the SELECT list can't sit alongside a GROUP BY that
  // doesn't include c.id — Postgres rejects it as an "ungrouped column"),
  // then re-aggregated to status in the outer query.
  const query = `
    SELECT status, COALESCE(SUM(revenue), 0) AS revenue
    FROM (
      SELECT
        c.id,
        (CASE WHEN EXISTS (
          SELECT 1 FROM client_memberships cm
          WHERE cm.client_id = c.id AND cm.salon_id = c.salon_id AND cm.status = 'active'
        ) THEN 'member' ELSE 'non_member' END) AS status,
        COALESCE(SUM(s.total_amount::numeric), 0) AS revenue
      FROM clients c
      LEFT JOIN sales s ON ${saleJoin}
      WHERE ${where}
      GROUP BY c.id
    ) per_client
    GROUP BY status
    ORDER BY revenue DESC
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  return rows.map((r: any) => ({
    status: String(r.status),
    revenue: Math.round(Number(r.revenue ?? 0)),
  }));
},

// Top Clients by Revenue — same revenue_agg source the table's own
// "Highest Revenue" sort uses, just capped to the top N.
async getClientRevenueTopClients(
  salonId: string,
  filters: ClientRevenueChartFilters,
  limit: number = 5
): Promise<{ client_id: string | null; client_name: string; revenue: number }[]> {
  const { where, saleJoin, values, nextIndex } = this._buildClientRevenueWhere(salonId, filters);
  const { having, values: havingValues, nextIndex: limitIdx } = this._buildClientRevenueHaving(filters, nextIndex);
  const allValues = [...values, ...havingValues];

  const query = `
    ${this._CLIENT_REVENUE_AGG(where, saleJoin, having)}
    SELECT client_id, client_name, total_spend AS revenue
    FROM revenue_agg
    WHERE total_spend > 0
    ORDER BY total_spend DESC
    LIMIT $${limitIdx}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...allValues, limit]));
  return rows.map((r: any) => ({
    client_id: r.client_id ? String(r.client_id) : null,
    client_name: String(r.client_name ?? "Walk-in"),
    revenue: Math.round(Number(r.revenue ?? 0)),
  }));
},

// ======================================================
// ALL CLIENTS REPORT (independent report API)
// POST /api/report/all-clients — pure client-profile listing, deliberately
// carrying NO revenue/visit figures (that's Client Revenue's job). Reads
// clients directly, never the Appointment API. Filter semantics (birth
// month, spend range, has_membership/has_package, last-visit range,
// customer_type) intentionally mirror clientsRepository's own
// _buildCampaignFilterSql so "has an active membership" etc. can never mean
// something different here than it does for campaign targeting — but this
// report does NOT reuse that function directly, since it hard-requires
// is_active=true and a non-blank phone (both wrong for a general listing
// that must also surface blocked clients via its own status filter).
// ======================================================

_buildAllClientsWhere(
  salonId: string,
  filters: {
    search?: string; genders?: string[]; client_source?: string;
    birth_month?: number; joined_from?: string; joined_to?: string;
    total_spend_min?: number; total_spend_max?: number;
    has_membership?: boolean; has_package?: boolean;
    last_visit_from?: string; last_visit_to?: string;
    customer_type?: "new" | "repetitive"; status?: "active" | "blocked";
  }
): { joinSql: string; where: string; values: any[]; nextIndex: number } {
  const values: any[] = [salonId];
  const where = ["c.salon_id = $1"];
  const joins: string[] = [];
  let idx = 2;

  if (filters.status === "active") where.push("c.is_active = true AND c.is_blocked = false");
  else if (filters.status === "blocked") where.push("c.is_blocked = true");

  if (filters.search?.trim()) {
    where.push(`(
      COALESCE(c.full_name, '') ILIKE $${idx}
      OR COALESCE(c.client_code, '') ILIKE $${idx}
      OR COALESCE(c.phone_number, '') ILIKE $${idx}
      OR COALESCE(c.email, '') ILIKE $${idx}
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }
  if (filters.genders && filters.genders.length > 0) {
    where.push(`LOWER(c.gender) = ANY($${idx++}::text[])`);
    values.push(filters.genders.map(g => g.toLowerCase()));
  }
  if (filters.client_source && filters.client_source !== "all") {
    // Case/whitespace-insensitive so a client stored as "walk-in" or
    // "Walk-in " still matches the trimmed, deduped "Walk-in" option the
    // filters-available query offers.
    where.push(`LOWER(TRIM(c.client_source)) = LOWER($${idx++})`);
    values.push(filters.client_source);
  }
  if (filters.birth_month) {
    // Same CASE-guarded parse as _buildCampaignFilterSql: malformed
    // birthday_day_month values (a full date instead of "MM-DD") must parse
    // to NULL per-row rather than throwing and aborting the whole query.
    where.push(`
      EXTRACT(MONTH FROM (
        CASE WHEN c.birthday_day_month ~ '^\\d{2}-\\d{2}$'
             THEN TO_DATE(c.birthday_day_month, 'MM-DD')
             ELSE NULL
        END
      )) = $${idx++}
    `);
    values.push(filters.birth_month);
  }
  if (filters.joined_from) { where.push(`c.created_at::date >= $${idx++}::date`); values.push(filters.joined_from); }
  if (filters.joined_to)   { where.push(`c.created_at::date <= $${idx++}::date`); values.push(filters.joined_to); }

  if (filters.has_membership === true) {
    where.push(`EXISTS (SELECT 1 FROM client_memberships cm WHERE cm.client_id = c.id AND LOWER(cm.status) = 'active')`);
  } else if (filters.has_membership === false) {
    where.push(`NOT EXISTS (SELECT 1 FROM client_memberships cm WHERE cm.client_id = c.id AND LOWER(cm.status) = 'active')`);
  }
  if (filters.has_package === true) {
    where.push(`EXISTS (SELECT 1 FROM client_packages cp WHERE cp.client_id = c.id AND LOWER(cp.status) = 'active')`);
  } else if (filters.has_package === false) {
    where.push(`NOT EXISTS (SELECT 1 FROM client_packages cp WHERE cp.client_id = c.id AND LOWER(cp.status) = 'active')`);
  }

  // Spend range / last-visit range / customer_type all read off the same
  // computed join — pulled in once, only when any of those three filters
  // is actually in play.
  if (
    filters.total_spend_min != null || filters.total_spend_max != null ||
    filters.last_visit_from || filters.last_visit_to || filters.customer_type
  ) {
    joins.push(`
      LEFT JOIN (
        SELECT client_id,
               MAX(scheduled_at) FILTER (WHERE status = 'paid') AS last_visit_at,
               COUNT(*)          FILTER (WHERE status = 'paid') AS completed_count
        FROM appointments
        WHERE salon_id = $1 AND deleted_at IS NULL
        GROUP BY client_id
      ) av ON av.client_id = c.id
    `);
  }
  if (filters.total_spend_min != null || filters.total_spend_max != null) {
    joins.push(`
      LEFT JOIN (
        SELECT client_id, COALESCE(SUM(amount), 0) AS total_spend
        FROM (
          SELECT s.client_id, s.total_amount AS amount
          FROM sales s
          LEFT JOIN appointments a ON a.id = s.appointment_id
          WHERE s.salon_id = $1
            AND s.status = 'completed'
            AND s.client_id IS NOT NULL
            AND (a.id IS NULL OR (a.status IN ('paid', 'partial') AND a.deleted_at IS NULL))
          UNION ALL
          SELECT p.client_id, GREATEST(0, p.paid_amount - COALESCE(p.ewallet_used, 0) - COALESCE(p.membership_wallet_used, 0)) AS amount
          FROM payments p
          JOIN appointments a ON a.id = p.appointment_id
          WHERE p.salon_id = $1
            AND p.status = 'partial'
            AND p.client_id IS NOT NULL
            AND a.deleted_at IS NULL
            AND a.status NOT IN ('cancelled', 'no-show')
            AND NOT EXISTS (
              SELECT 1 FROM sales s2
              WHERE s2.appointment_id = p.appointment_id AND s2.status = 'completed'
            )
        ) combined
        GROUP BY client_id
      ) ps ON ps.client_id = c.id
    `);
    if (filters.total_spend_min != null) { where.push(`COALESCE(ps.total_spend, 0) >= $${idx++}`); values.push(filters.total_spend_min); }
    if (filters.total_spend_max != null) { where.push(`COALESCE(ps.total_spend, 0) <= $${idx++}`); values.push(filters.total_spend_max); }
  }
  if (filters.last_visit_from) { where.push(`av.last_visit_at::date >= $${idx++}::date`); values.push(filters.last_visit_from); }
  if (filters.last_visit_to)   { where.push(`av.last_visit_at::date <= $${idx++}::date`); values.push(filters.last_visit_to); }
  if (filters.customer_type === "new") where.push(`COALESCE(av.completed_count, 0) = 0`);
  else if (filters.customer_type === "repetitive") where.push(`COALESCE(av.completed_count, 0) > 0`);

  return { joinSql: joins.join("\n"), where: where.join(" AND "), values, nextIndex: idx };
},

async getAllClientsReportStats(
  salonId: string,
  filters: {
    search?: string; genders?: string[]; client_source?: string;
    birth_month?: number; joined_from?: string; joined_to?: string;
    total_spend_min?: number; total_spend_max?: number;
    has_membership?: boolean; has_package?: boolean;
    last_visit_from?: string; last_visit_to?: string;
    customer_type?: "new" | "repetitive"; status?: "active" | "blocked";
  }
): Promise<AllClientsReportStats> {
  const { joinSql, where, values } = this._buildAllClientsWhere(salonId, filters);
  const query = `
    SELECT
      COUNT(*)::int                                                                       AS total_clients,
      COUNT(*) FILTER (WHERE c.is_active = true AND c.is_blocked = false)::int             AS active_clients,
      COUNT(*) FILTER (WHERE c.is_blocked = true)::int                                     AS blocked_clients,
      COUNT(*) FILTER (WHERE c.created_at >= date_trunc('month', CURRENT_DATE))::int        AS new_this_month,
      COUNT(DISTINCT ${ALL_CLIENTS_CAMPAIGN_PHONE_SQL}) FILTER (WHERE ${ALL_CLIENTS_CAMPAIGN_ELIGIBLE_SQL})::int AS campaign_recipients
    FROM clients c
    ${joinSql}
    WHERE ${where}
  `;
  const { rows } = await safeQuery(() => pool.query(query, values));
  const r = rows[0] ?? {};
  return {
    total_clients: Number(r.total_clients ?? 0),
    active_clients: Number(r.active_clients ?? 0),
    blocked_clients: Number(r.blocked_clients ?? 0),
    new_this_month: Number(r.new_this_month ?? 0),
    campaign_recipients: Number(r.campaign_recipients ?? 0),
  };
},

async getAllClientsReportRows(
  salonId: string,
  filters: {
    search?: string; genders?: string[]; client_source?: string;
    birth_month?: number; joined_from?: string; joined_to?: string;
    total_spend_min?: number; total_spend_max?: number;
    has_membership?: boolean; has_package?: boolean;
    last_visit_from?: string; last_visit_to?: string;
    customer_type?: "new" | "repetitive"; status?: "active" | "blocked";
    page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: AllClientsReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { joinSql, where, values, nextIndex } = this._buildAllClientsWhere(salonId, filters);
  let idx = nextIndex;

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    SELECT
      c.id AS client_id,
      NULLIF(TRIM(c.client_code), '') AS client_code,
      COALESCE(NULLIF(TRIM(c.full_name), ''), 'Unnamed Client') AS client_name,
      COALESCE(NULLIF(TRIM(CONCAT(COALESCE(c.phone_country_code, ''), ' ', COALESCE(c.phone_number, ''))), ''), '—') AS contact,
      NULLIF(TRIM(c.email), '') AS email,
      NULLIF(TRIM(c.gender), '') AS gender,
      c.birthday_day_month AS birthday,
      NULLIF(TRIM(c.address), '') AS address,
      NULLIF(TRIM(c.client_source), '') AS client_source,
      CASE WHEN c.is_blocked = true THEN 'Blocked' ELSE 'Active' END AS status,
      TO_CHAR(c.created_at, 'YYYY-MM-DD') AS joined_date,
      (${ALL_CLIENTS_CAMPAIGN_ELIGIBLE_SQL}) AS can_receive_campaign,
      CASE WHEN ${ALL_CLIENTS_CAMPAIGN_ELIGIBLE_SQL} THEN ${ALL_CLIENTS_CAMPAIGN_PHONE_SQL} END AS campaign_phone,
      COUNT(*) OVER() AS total_count
    FROM clients c
    ${joinSql}
    WHERE ${where}
    ORDER BY c.created_at DESC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: AllClientsReportRow[] = rows.map((row: any) => ({
    client_id: row.client_id,
    client_code: row.client_code ?? null,
    client_name: row.client_name,
    contact: row.contact,
    email: row.email,
    gender: row.gender,
    birthday: row.birthday,
    address: row.address,
    client_source: row.client_source,
    status: row.status,
    joined_date: row.joined_date,
    can_receive_campaign: row.can_receive_campaign === true,
    campaign_phone: row.campaign_phone ?? null,
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// Filter dropdown options for the All Clients report — client_source
// values actually present on this salon's clients, not a hardcoded list.
// DISTINCT ON the lower-cased, trimmed value collapses case/whitespace
// variants (e.g. "Walk-in" vs "walk-in ") into one option.
async getAllClientsFiltersAvailable(salonId: string): Promise<AllClientsFiltersAvailable> {
  const { rows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT ON (LOWER(TRIM(client_source))) TRIM(client_source) AS id, TRIM(client_source) AS label
     FROM clients
     WHERE salon_id = $1 AND client_source IS NOT NULL AND TRIM(client_source) <> ''
     ORDER BY LOWER(TRIM(client_source)) ASC, TRIM(client_source) ASC`,
    [salonId]
  ));
  return {
    client_sources: rows.map((r: any) => ({ id: r.id, label: r.label })),
  };
},

// ======================================================
// BIRTHDAY REPORT (independent report API)
// POST /api/report/birthday — one row per client with a birthday on file
// (clients.birthday_day_month, "MM-DD"), NEXT occurrence computed
// server-side (this year's date if it hasn't passed yet, otherwise next
// year's) — same "MM-DD guarded parse" convention _buildAllClientsWhere's
// birth_month filter uses. Never calls the Appointment API/service.
// ======================================================

_buildBirthdayWhere(
  salonId: string,
  filters: { search?: string; genders?: string[]; status?: "active" | "blocked"; birth_month?: number }
): { where: string; values: any[]; nextIndex: number } {
  const values: any[] = [salonId];
  // Only clients with a well-formed "MM-DD" birthday are ever eligible —
  // malformed/legacy values (e.g. a full date) are excluded rather than
  // silently parsed wrong.
  const where = ["c.salon_id = $1", `c.birthday_day_month ~ '^\\d{2}-\\d{2}$'`];
  let idx = 2;

  if (filters.status === "active") where.push("c.is_active = true AND c.is_blocked = false");
  else if (filters.status === "blocked") where.push("c.is_blocked = true");

  if (filters.search?.trim()) {
    where.push(`(
      COALESCE(c.full_name, '') ILIKE $${idx}
      OR COALESCE(c.client_code, '') ILIKE $${idx}
      OR COALESCE(c.phone_number, '') ILIKE $${idx}
      OR COALESCE(c.email, '') ILIKE $${idx}
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }
  if (filters.genders && filters.genders.length > 0) {
    where.push(`LOWER(c.gender) = ANY($${idx++}::text[])`);
    values.push(filters.genders.map(g => g.toLowerCase()));
  }
  if (filters.birth_month) {
    where.push(`EXTRACT(MONTH FROM TO_DATE(c.birthday_day_month, 'MM-DD')) = $${idx++}`);
    values.push(filters.birth_month);
  }

  return { where: where.join(" AND "), values, nextIndex: idx };
},

// Shared by stats/rows below — wraps the filtered client set with each
// row's computed next birthday occurrence. Building the occurrence date via
// "first of month + (day - 1) days" rather than make_date(year, month, day)
// directly means a Feb 29 birthday never throws in a non-leap target year —
// it rolls over to Mar 1 instead of erroring the whole query.
_BIRTHDAY_OCCURRENCE_CTE(where: string): string {
  return `
    WITH base AS (
      SELECT c.*, TO_DATE(c.birthday_day_month, 'MM-DD') AS bday_md
      FROM clients c
      WHERE ${where}
    ),
    occ AS (
      SELECT *,
        (
          MAKE_DATE(EXTRACT(YEAR FROM CURRENT_DATE)::int, EXTRACT(MONTH FROM bday_md)::int, 1)
          + (EXTRACT(DAY FROM bday_md)::int - 1) * INTERVAL '1 day'
        )::date AS occ_this_year
      FROM base
    ),
    next_occ AS (
      SELECT *,
        CASE
          WHEN occ_this_year >= CURRENT_DATE THEN occ_this_year
          ELSE (
            MAKE_DATE(EXTRACT(YEAR FROM CURRENT_DATE)::int + 1, EXTRACT(MONTH FROM bday_md)::int, 1)
            + (EXTRACT(DAY FROM bday_md)::int - 1) * INTERVAL '1 day'
          )::date
        END AS next_occurrence
      FROM occ
    )
  `;
},

async getBirthdayReportStats(
  salonId: string,
  filters: { search?: string; genders?: string[]; status?: "active" | "blocked"; birth_month?: number }
): Promise<BirthdayReportStats> {
  const { where, values } = this._buildBirthdayWhere(salonId, filters);
  const query = `
    ${this._BIRTHDAY_OCCURRENCE_CTE(where)}
    SELECT
      COUNT(*)::int AS total_with_birthday,
      COUNT(*) FILTER (WHERE next_occurrence = CURRENT_DATE)::int AS birthdays_today,
      COUNT(*) FILTER (WHERE next_occurrence BETWEEN CURRENT_DATE AND CURRENT_DATE + INTERVAL '6 days')::int AS birthdays_this_week,
      COUNT(*) FILTER (WHERE EXTRACT(MONTH FROM bday_md) = EXTRACT(MONTH FROM CURRENT_DATE))::int AS birthdays_this_month
    FROM next_occ
  `;
  const { rows } = await safeQuery(() => pool.query(query, values));
  const r = rows[0] ?? {};
  return {
    total_with_birthday: Number(r.total_with_birthday ?? 0),
    birthdays_today: Number(r.birthdays_today ?? 0),
    birthdays_this_week: Number(r.birthdays_this_week ?? 0),
    birthdays_this_month: Number(r.birthdays_this_month ?? 0),
  };
},

async getBirthdayReportRows(
  salonId: string,
  filters: {
    search?: string; genders?: string[]; status?: "active" | "blocked"; birth_month?: number;
    upcoming_within_days?: number; page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: BirthdayReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values, nextIndex } = this._buildBirthdayWhere(salonId, filters);
  let idx = nextIndex;

  const extraWhere: string[] = [];
  if (filters.upcoming_within_days != null) {
    extraWhere.push(`next_occurrence <= CURRENT_DATE + $${idx++} * INTERVAL '1 day'`);
    values.push(Math.max(0, Math.floor(filters.upcoming_within_days)));
  }
  const outerWhere = extraWhere.length > 0 ? `WHERE ${extraWhere.join(" AND ")}` : "";

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    ${this._BIRTHDAY_OCCURRENCE_CTE(where)}
    SELECT
      id AS client_id,
      COALESCE(NULLIF(TRIM(full_name), ''), 'Unnamed Client') AS client_name,
      COALESCE(NULLIF(TRIM(CONCAT(COALESCE(phone_country_code, ''), ' ', COALESCE(phone_number, ''))), ''), '—') AS contact,
      NULLIF(TRIM(email), '') AS email,
      NULLIF(TRIM(gender), '') AS gender,
      birthday_day_month AS birthday,
      birthday_year,
      CASE WHEN birthday_year IS NOT NULL THEN EXTRACT(YEAR FROM next_occurrence)::int - birthday_year ELSE NULL END AS turning_age,
      TO_CHAR(next_occurrence, 'YYYY-MM-DD') AS next_occurrence,
      (next_occurrence - CURRENT_DATE)::int AS days_until_next,
      NULLIF(TRIM(client_source), '') AS client_source,
      CASE WHEN is_blocked = true THEN 'Blocked' ELSE 'Active' END AS status,
      COUNT(*) OVER() AS total_count
    FROM next_occ
    ${outerWhere}
    ORDER BY next_occurrence ASC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: BirthdayReportRow[] = rows.map((row: any) => ({
    client_id: row.client_id,
    client_name: row.client_name,
    contact: row.contact,
    email: row.email,
    gender: row.gender,
    birthday: row.birthday,
    birthday_year: row.birthday_year != null ? Number(row.birthday_year) : null,
    turning_age: row.turning_age != null ? Number(row.turning_age) : null,
    next_occurrence: row.next_occurrence,
    days_until_next: Number(row.days_until_next ?? 0),
    client_source: row.client_source,
    status: row.status,
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// ======================================================
// ANNIVERSARY REPORT (independent report API)
// POST /api/report/anniversary — one row per client with an anniversary on
// file (clients.anniversary, a full date). Same NEXT-occurrence computation
// as the Birthday Report above, minus the "MM-DD" text parsing since
// anniversary is already a real date column. Never calls the Appointment
// API/service.
// ======================================================

_buildAnniversaryWhere(
  salonId: string,
  filters: { search?: string; status?: "active" | "blocked"; anniversary_month?: number }
): { where: string; values: any[]; nextIndex: number } {
  const values: any[] = [salonId];
  const where = ["c.salon_id = $1", "c.anniversary IS NOT NULL"];
  let idx = 2;

  if (filters.status === "active") where.push("c.is_active = true AND c.is_blocked = false");
  else if (filters.status === "blocked") where.push("c.is_blocked = true");

  if (filters.search?.trim()) {
    where.push(`(
      COALESCE(c.full_name, '') ILIKE $${idx}
      OR COALESCE(c.client_code, '') ILIKE $${idx}
      OR COALESCE(c.phone_number, '') ILIKE $${idx}
      OR COALESCE(c.email, '') ILIKE $${idx}
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }
  if (filters.anniversary_month) {
    where.push(`EXTRACT(MONTH FROM c.anniversary) = $${idx++}`);
    values.push(filters.anniversary_month);
  }

  return { where: where.join(" AND "), values, nextIndex: idx };
},

_ANNIVERSARY_OCCURRENCE_CTE(where: string): string {
  return `
    WITH base AS (
      SELECT c.* FROM clients c
      WHERE ${where}
    ),
    occ AS (
      SELECT *,
        (
          MAKE_DATE(EXTRACT(YEAR FROM CURRENT_DATE)::int, EXTRACT(MONTH FROM anniversary)::int, 1)
          + (EXTRACT(DAY FROM anniversary)::int - 1) * INTERVAL '1 day'
        )::date AS occ_this_year
      FROM base
    ),
    next_occ AS (
      SELECT *,
        CASE
          WHEN occ_this_year >= CURRENT_DATE THEN occ_this_year
          ELSE (
            MAKE_DATE(EXTRACT(YEAR FROM CURRENT_DATE)::int + 1, EXTRACT(MONTH FROM anniversary)::int, 1)
            + (EXTRACT(DAY FROM anniversary)::int - 1) * INTERVAL '1 day'
          )::date
        END AS next_occurrence
      FROM occ
    )
  `;
},

async getAnniversaryReportStats(
  salonId: string,
  filters: { search?: string; status?: "active" | "blocked"; anniversary_month?: number }
): Promise<AnniversaryReportStats> {
  const { where, values } = this._buildAnniversaryWhere(salonId, filters);
  const query = `
    ${this._ANNIVERSARY_OCCURRENCE_CTE(where)}
    SELECT
      COUNT(*)::int AS total_with_anniversary,
      COUNT(*) FILTER (WHERE next_occurrence = CURRENT_DATE)::int AS anniversaries_today,
      COUNT(*) FILTER (WHERE next_occurrence BETWEEN CURRENT_DATE AND CURRENT_DATE + INTERVAL '6 days')::int AS anniversaries_this_week,
      COUNT(*) FILTER (WHERE EXTRACT(MONTH FROM anniversary) = EXTRACT(MONTH FROM CURRENT_DATE))::int AS anniversaries_this_month
    FROM next_occ
  `;
  const { rows } = await safeQuery(() => pool.query(query, values));
  const r = rows[0] ?? {};
  return {
    total_with_anniversary: Number(r.total_with_anniversary ?? 0),
    anniversaries_today: Number(r.anniversaries_today ?? 0),
    anniversaries_this_week: Number(r.anniversaries_this_week ?? 0),
    anniversaries_this_month: Number(r.anniversaries_this_month ?? 0),
  };
},

async getAnniversaryReportRows(
  salonId: string,
  filters: {
    search?: string; status?: "active" | "blocked"; anniversary_month?: number;
    upcoming_within_days?: number; page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: AnniversaryReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values, nextIndex } = this._buildAnniversaryWhere(salonId, filters);
  let idx = nextIndex;

  const extraWhere: string[] = [];
  if (filters.upcoming_within_days != null) {
    extraWhere.push(`next_occurrence <= CURRENT_DATE + $${idx++} * INTERVAL '1 day'`);
    values.push(Math.max(0, Math.floor(filters.upcoming_within_days)));
  }
  const outerWhere = extraWhere.length > 0 ? `WHERE ${extraWhere.join(" AND ")}` : "";

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    ${this._ANNIVERSARY_OCCURRENCE_CTE(where)}
    SELECT
      id AS client_id,
      COALESCE(NULLIF(TRIM(full_name), ''), 'Unnamed Client') AS client_name,
      COALESCE(NULLIF(TRIM(CONCAT(COALESCE(phone_country_code, ''), ' ', COALESCE(phone_number, ''))), ''), '—') AS contact,
      NULLIF(TRIM(email), '') AS email,
      TO_CHAR(anniversary, 'YYYY-MM-DD') AS anniversary,
      (EXTRACT(YEAR FROM next_occurrence)::int - EXTRACT(YEAR FROM anniversary)::int) AS years_count,
      TO_CHAR(next_occurrence, 'YYYY-MM-DD') AS next_occurrence,
      (next_occurrence - CURRENT_DATE)::int AS days_until_next,
      NULLIF(TRIM(client_source), '') AS client_source,
      CASE WHEN is_blocked = true THEN 'Blocked' ELSE 'Active' END AS status,
      COUNT(*) OVER() AS total_count
    FROM next_occ
    ${outerWhere}
    ORDER BY next_occurrence ASC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: AnniversaryReportRow[] = rows.map((row: any) => ({
    client_id: row.client_id,
    client_name: row.client_name,
    contact: row.contact,
    email: row.email,
    anniversary: row.anniversary,
    years_count: Number(row.years_count ?? 0),
    next_occurrence: row.next_occurrence,
    days_until_next: Number(row.days_until_next ?? 0),
    client_source: row.client_source,
    status: row.status,
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// ======================================================
// NEW CLIENT FOLLOW-UP REPORT (independent report API)
// POST /api/report/new-client-follow-up — clients who joined within the
// trailing `new_within_days` window and have never had a completed/paid
// appointment yet. Reuses the exact same "completed_count = 0" convention
// as All Clients' customer_type=new filter (av.completed_count join above)
// so "new, no follow-up" can never quietly diverge from what "new" already
// means elsewhere in Reports.
// ======================================================

_buildNewClientFollowUpWhere(
  salonId: string,
  filters: { new_within_days?: number; search?: string }
): { joinSql: string; where: string; values: any[]; nextIndex: number } {
  const values: any[] = [salonId];
  const where = ["c.salon_id = $1", "c.is_active = true"];
  let idx = 2;

  const days = Math.max(1, Number(filters.new_within_days ?? 7));
  where.push(`c.created_at >= NOW() - ($${idx++} || ' days')::interval`);
  values.push(days);

  if (filters.search?.trim()) {
    where.push(`(
      COALESCE(c.full_name, '') ILIKE $${idx}
      OR COALESCE(c.client_code, '') ILIKE $${idx}
      OR COALESCE(c.phone_number, '') ILIKE $${idx}
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }

  const joinSql = `
    LEFT JOIN (
      SELECT client_id, COUNT(*) FILTER (WHERE status = 'paid') AS completed_count
      FROM appointments
      WHERE salon_id = $1 AND deleted_at IS NULL
      GROUP BY client_id
    ) av ON av.client_id = c.id
  `;
  where.push(`COALESCE(av.completed_count, 0) = 0`);

  return { joinSql, where: where.join(" AND "), values, nextIndex: idx };
},

async getNewClientFollowUpStats(
  salonId: string,
  filters: { new_within_days?: number; search?: string }
): Promise<NewClientFollowUpStats> {
  const { joinSql, where, values } = this._buildNewClientFollowUpWhere(salonId, filters);
  const query = `
    SELECT COUNT(*)::int AS total_eligible
    FROM clients c
    ${joinSql}
    WHERE ${where}
  `;
  const { rows } = await safeQuery(() => pool.query(query, values));
  return { total_eligible: Number(rows[0]?.total_eligible ?? 0) };
},

async getNewClientFollowUpRows(
  salonId: string,
  filters: { new_within_days?: number; search?: string; page?: number; limit?: number; is_export?: boolean }
): Promise<{
  items: NewClientFollowUpRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { joinSql, where, values, nextIndex } = this._buildNewClientFollowUpWhere(salonId, filters);
  let idx = nextIndex;

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    SELECT
      c.id AS client_id,
      COALESCE(NULLIF(TRIM(c.full_name), ''), 'Unnamed Client') AS client_name,
      COALESCE(NULLIF(TRIM(CONCAT(COALESCE(c.phone_country_code, ''), ' ', COALESCE(c.phone_number, ''))), ''), '—') AS contact,
      TO_CHAR(c.created_at, 'YYYY-MM-DD') AS joined_date,
      EXTRACT(DAY FROM NOW() - c.created_at)::int AS days_since_joined,
      COUNT(*) OVER() AS total_count
    FROM clients c
    ${joinSql}
    WHERE ${where}
    ORDER BY c.created_at DESC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: NewClientFollowUpRow[] = rows.map((row: any) => ({
    client_id: row.client_id,
    client_name: row.client_name,
    contact: row.contact,
    joined_date: row.joined_date,
    days_since_joined: Number(row.days_since_joined ?? 0),
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// ======================================================
// CANCELLATION RECOVERY REPORT (independent report API)
// POST /api/report/cancellation-recovery — one row per client whose most
// recent appointment was cancelled within the trailing window, AND who has
// had no appointment of any kind since (booked, paid, partial, or another
// cancellation) — i.e. the cancellation was never followed up with a
// rebooking. Ranks each client's appointments by scheduled_at DESC to find
// "most recent", same DISTINCT ON convention the Payment Collection Report
// uses for "latest payment per appointment".
// ======================================================

_buildCancellationRecoveryWhere(
  salonId: string,
  filters: { cancelled_within_days?: number; search?: string }
): { where: string; values: any[]; nextIndex: number; days: number } {
  const values: any[] = [salonId];
  let idx = 2;

  const days = Math.max(1, Number(filters.cancelled_within_days ?? 30));
  values.push(days);
  idx++;

  const where: string[] = [];
  if (filters.search?.trim()) {
    where.push(`(
      COALESCE(c.full_name, '') ILIKE $${idx}
      OR COALESCE(c.client_code, '') ILIKE $${idx}
      OR COALESCE(c.phone_number, '') ILIKE $${idx}
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }

  return { where: where.length ? `AND ${where.join(" AND ")}` : "", values, nextIndex: idx, days };
},

async getCancellationRecoveryStats(
  salonId: string,
  filters: { cancelled_within_days?: number; search?: string }
): Promise<CancellationRecoveryStats> {
  const { where, values } = this._buildCancellationRecoveryWhere(salonId, filters);
  const query = `
    WITH latest_appt AS (
      SELECT DISTINCT ON (a.client_id)
        a.client_id, a.status, a.scheduled_at
      FROM appointments a
      WHERE a.salon_id = $1 AND a.deleted_at IS NULL AND a.client_id IS NOT NULL
      ORDER BY a.client_id, a.scheduled_at DESC
    )
    SELECT COUNT(*)::int AS total_eligible
    FROM latest_appt la
    JOIN clients c ON c.id = la.client_id
    WHERE la.status = 'cancelled'
      AND la.scheduled_at >= NOW() - ($2 || ' days')::interval
      ${where}
  `;
  const { rows } = await safeQuery(() => pool.query(query, values));
  return { total_eligible: Number(rows[0]?.total_eligible ?? 0) };
},

async getCancellationRecoveryRows(
  salonId: string,
  filters: { cancelled_within_days?: number; search?: string; page?: number; limit?: number; is_export?: boolean }
): Promise<{
  items: CancellationRecoveryRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values, nextIndex } = this._buildCancellationRecoveryWhere(salonId, filters);
  let idx = nextIndex;

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    WITH latest_appt AS (
      SELECT DISTINCT ON (a.client_id)
        a.id, a.client_id, a.status, a.scheduled_at, a.services
      FROM appointments a
      WHERE a.salon_id = $1 AND a.deleted_at IS NULL AND a.client_id IS NOT NULL
      ORDER BY a.client_id, a.scheduled_at DESC
    )
    SELECT
      c.id AS client_id,
      COALESCE(NULLIF(TRIM(c.full_name), ''), 'Unnamed Client') AS client_name,
      COALESCE(NULLIF(TRIM(CONCAT(COALESCE(c.phone_country_code, ''), ' ', COALESCE(c.phone_number, ''))), ''), '—') AS contact,
      (
        SELECT STRING_AGG(NULLIF(svc.value->>'name', ''), ', ')
        FROM jsonb_array_elements(COALESCE(la.services, '[]'::jsonb)) AS svc(value)
      ) AS service_name,
      s.invoice_number AS invoice_number,
      TO_CHAR(la.scheduled_at, 'YYYY-MM-DD') AS cancelled_date,
      EXTRACT(DAY FROM NOW() - la.scheduled_at)::int AS days_since_cancelled,
      COUNT(*) OVER() AS total_count
    FROM latest_appt la
    JOIN clients c ON c.id = la.client_id
    LEFT JOIN sales s ON s.appointment_id = la.id
    WHERE la.status = 'cancelled'
      AND la.scheduled_at >= NOW() - ($2 || ' days')::interval
      ${where}
    ORDER BY la.scheduled_at DESC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: CancellationRecoveryRow[] = rows.map((row: any) => ({
    client_id: row.client_id,
    client_name: row.client_name,
    contact: row.contact,
    service_name: row.service_name || null,
    invoice_number: row.invoice_number || null,
    cancelled_date: row.cancelled_date,
    days_since_cancelled: Number(row.days_since_cancelled ?? 0),
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// ======================================================
// MEMBERSHIP OPPORTUNITY REPORT (independent report API)
// POST /api/report/membership-opportunity — clients with at least
// `min_visits` completed appointments in the trailing `window_days` window
// who do NOT currently have an active membership. Reuses the exact
// NOT EXISTS(client_memberships ... status='active') convention All
// Clients' has_membership filter already uses.
// ======================================================

_buildMembershipOpportunityWhere(
  salonId: string,
  filters: {
    window_days?: number; min_visits?: number; search?: string; has_membership?: "has" | "no";
    last_visit_from?: string; last_visit_to?: string;
    genders?: string[]; client_source?: string;
  }
): { joinSql: string; where: string; values: any[]; nextIndex: number } {
  const values: any[] = [salonId];
  let idx = 2;

  const days = Math.max(1, Number(filters.window_days ?? 90));
  const minVisits = Math.max(0, Number(filters.min_visits ?? 0));
  values.push(days);
  idx++;

  const where = ["c.salon_id = $1", "c.is_active = true", `COALESCE(av.visit_count, 0) >= $${idx}`];
  values.push(minVisits);
  idx++;

  // Unset by default — the report shows both, until the user manually ticks
  // one. "no" narrows to frequent visitors not yet converted (this report's
  // core purpose); "has" lets it double as a renewal/upgrade list.
  if (filters.has_membership === "has") {
    where.push(`EXISTS (SELECT 1 FROM client_memberships cm WHERE cm.client_id = c.id AND LOWER(cm.status) = 'active')`);
  } else if (filters.has_membership === "no") {
    where.push(`NOT EXISTS (SELECT 1 FROM client_memberships cm WHERE cm.client_id = c.id AND LOWER(cm.status) = 'active')`);
  }

  // Same last-visit range convention as All Clients' last_visit_from/to —
  // narrows to clients whose last visit falls in this range, layered on top
  // of the window_days/min_visits eligibility above rather than replacing it.
  if (filters.last_visit_from) { where.push(`av.last_visit_at::date >= $${idx++}::date`); values.push(filters.last_visit_from); }
  if (filters.last_visit_to)   { where.push(`av.last_visit_at::date <= $${idx++}::date`); values.push(filters.last_visit_to); }

  // Gender / client source — same columns and semantics as All Clients'
  // own filters, just layered under this report's eligibility criteria.
  if (filters.genders && filters.genders.length > 0) {
    where.push(`LOWER(c.gender) = ANY($${idx++}::text[])`);
    values.push(filters.genders.map((g) => g.toLowerCase()));
  }
  if (filters.client_source && filters.client_source !== "all") {
    // Case/whitespace-insensitive so a client stored as "walk-in" or
    // "Walk-in " still matches the trimmed, deduped "Walk-in" option the
    // filters-available query offers.
    where.push(`LOWER(TRIM(c.client_source)) = LOWER($${idx++})`);
    values.push(filters.client_source);
  }

  if (filters.search?.trim()) {
    where.push(`(
      COALESCE(c.full_name, '') ILIKE $${idx}
      OR COALESCE(c.client_code, '') ILIKE $${idx}
      OR COALESCE(c.phone_number, '') ILIKE $${idx}
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }

  const joinSql = `
    LEFT JOIN (
      SELECT client_id,
             COUNT(*) FILTER (WHERE status = 'paid') AS visit_count,
             MAX(scheduled_at) FILTER (WHERE status = 'paid') AS last_visit_at
      FROM appointments
      WHERE salon_id = $1 AND deleted_at IS NULL
        AND scheduled_at >= NOW() - ($2 || ' days')::interval
      GROUP BY client_id
    ) av ON av.client_id = c.id
  `;

  return { joinSql, where: where.join(" AND "), values, nextIndex: idx };
},

async getMembershipOpportunityStats(
  salonId: string,
  filters: {
    window_days?: number; min_visits?: number; search?: string; has_membership?: "has" | "no";
    last_visit_from?: string; last_visit_to?: string;
    genders?: string[]; client_source?: string;
  }
): Promise<MembershipOpportunityStats> {
  const { joinSql, where, values } = this._buildMembershipOpportunityWhere(salonId, filters);
  const query = `
    SELECT COUNT(*)::int AS total_eligible
    FROM clients c
    ${joinSql}
    WHERE ${where}
  `;
  const { rows } = await safeQuery(() => pool.query(query, values));
  return { total_eligible: Number(rows[0]?.total_eligible ?? 0) };
},

async getMembershipOpportunityRows(
  salonId: string,
  filters: {
    window_days?: number; min_visits?: number; search?: string; has_membership?: "has" | "no";
    last_visit_from?: string; last_visit_to?: string;
    genders?: string[]; client_source?: string;
    page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: MembershipOpportunityRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { joinSql, where, values, nextIndex } = this._buildMembershipOpportunityWhere(salonId, filters);
  let idx = nextIndex;

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    SELECT
      c.id AS client_id,
      COALESCE(NULLIF(TRIM(c.full_name), ''), 'Unnamed Client') AS client_name,
      COALESCE(NULLIF(TRIM(CONCAT(COALESCE(c.phone_country_code, ''), ' ', COALESCE(c.phone_number, ''))), ''), '—') AS contact,
      COALESCE(av.visit_count, 0)::int AS visit_count,
      TO_CHAR(av.last_visit_at, 'YYYY-MM-DD') AS last_visit_date,
      EXISTS (SELECT 1 FROM client_memberships cm WHERE cm.client_id = c.id AND LOWER(cm.status) = 'active') AS has_membership,
      COUNT(*) OVER() AS total_count
    FROM clients c
    ${joinSql}
    WHERE ${where}
    ORDER BY av.visit_count DESC, c.created_at DESC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: MembershipOpportunityRow[] = rows.map((row: any) => ({
    client_id: row.client_id,
    client_name: row.client_name,
    contact: row.contact,
    visit_count: Number(row.visit_count ?? 0),
    has_membership: Boolean(row.has_membership),
    last_visit_date: row.last_visit_date || null,
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// Filter dropdown options for the Membership Opportunity report —
// client_source values actually present on this salon's clients, same
// pattern as All Clients' own filters-available query. DISTINCT ON the
// lower-cased, trimmed value collapses case/whitespace variants (e.g.
// "Walk-in" vs "walk-in ") into one option instead of listing each raw
// variant separately.
async getMembershipOpportunityFiltersAvailable(salonId: string): Promise<{ client_sources: { id: string; label: string }[] }> {
  const { rows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT ON (LOWER(TRIM(client_source))) TRIM(client_source) AS id, TRIM(client_source) AS label
     FROM clients
     WHERE salon_id = $1 AND client_source IS NOT NULL AND TRIM(client_source) <> ''
     ORDER BY LOWER(TRIM(client_source)) ASC, TRIM(client_source) ASC`,
    [salonId]
  ));
  return { client_sources: rows.map((r: any) => ({ id: r.id, label: r.label })) };
},

// ======================================================
// NO-SHOW RECOVERY REPORT (independent report API)
// POST /api/report/no-show-recovery — one row per no-show appointment
// (a.status = 'no-show') within the filtered window. Unlike Cancellation
// Recovery (latest appointment only, one row per client), every no-show
// appointment matching the filters gets its own row, since a client can
// no-show more than once and each is independently recoverable.
// ======================================================

_buildNoShowRecoveryWhere(
  salonId: string,
  filters: { start_date?: string; end_date?: string; staff_ids?: string[]; service_ids?: string[]; search?: string }
): { where: string; values: any[]; nextIndex: number } {
  const values: any[] = [salonId];
  const where = ["a.salon_id = $1", "a.deleted_at IS NULL", "a.status = 'no-show'", "a.client_id IS NOT NULL"];
  let idx = 2;

  if (filters.start_date) {
    where.push(`a.scheduled_at >= ($${idx++}::date::timestamp AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))`);
    values.push(filters.start_date);
  }
  if (filters.end_date) {
    where.push(`a.scheduled_at < (($${idx++}::date + interval '1 day')::timestamp AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))`);
    values.push(filters.end_date);
  }
  if (filters.staff_ids && filters.staff_ids.length > 0) {
    where.push(`(a.staff_id = ANY($${idx}::uuid[]) OR ${sharedBookingStaffSql("a")} && $${idx}::uuid[])`);
    idx++;
    values.push(filters.staff_ids);
  }
  if (filters.service_ids && filters.service_ids.length > 0) {
    where.push(`EXISTS (
      SELECT 1 FROM jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)
      WHERE NULLIF(svc.value->>'service_id', '')::uuid = ANY($${idx++}::uuid[])
    )`);
    values.push(filters.service_ids);
  }
  if (filters.search?.trim()) {
    where.push(`(
      COALESCE(c.full_name, '') ILIKE $${idx}
      OR COALESCE(c.client_code, '') ILIKE $${idx}
      OR COALESCE(c.phone_number, '') ILIKE $${idx}
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }

  return { where: where.join(" AND "), values, nextIndex: idx };
},

async getNoShowRecoveryStats(
  salonId: string,
  filters: { start_date?: string; end_date?: string; staff_ids?: string[]; service_ids?: string[]; search?: string }
): Promise<NoShowRecoveryStats> {
  const { where, values } = this._buildNoShowRecoveryWhere(salonId, filters);
  const query = `
    SELECT COUNT(*)::int AS total_no_shows
    FROM appointments a
    JOIN clients c ON c.id = a.client_id
    WHERE ${where}
  `;
  const { rows } = await safeQuery(() => pool.query(query, values));
  return { total_no_shows: Number(rows[0]?.total_no_shows ?? 0) };
},

async getNoShowRecoveryRows(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; staff_ids?: string[]; service_ids?: string[]; search?: string;
    page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: NoShowRecoveryRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values, nextIndex } = this._buildNoShowRecoveryWhere(salonId, filters);
  let idx = nextIndex;

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    SELECT
      a.id AS appointment_id,
      c.id AS client_id,
      COALESCE(NULLIF(TRIM(c.full_name), ''), 'Unnamed Client') AS client_name,
      COALESCE(NULLIF(TRIM(CONCAT(COALESCE(c.phone_country_code, ''), ' ', COALESCE(c.phone_number, ''))), ''), '—') AS contact,
      (
        SELECT STRING_AGG(NULLIF(svc.value->>'name', ''), ', ')
        FROM jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)
      ) AS service_name,
      COALESCE(${bookingStaffNamesSql("a")}, 'Unassigned') AS staff_name,
      TO_CHAR(a.scheduled_at, 'YYYY-MM-DD') AS scheduled_date,
      EXTRACT(DAY FROM NOW() - a.scheduled_at)::int AS days_since,
      COUNT(*) OVER() AS total_count
    FROM appointments a
    JOIN clients c ON c.id = a.client_id
    WHERE ${where}
    ORDER BY a.scheduled_at DESC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: NoShowRecoveryRow[] = rows.map((row: any) => ({
    appointment_id: row.appointment_id,
    client_id: row.client_id,
    client_name: row.client_name,
    contact: row.contact,
    service_name: row.service_name || null,
    staff_name: row.staff_name || null,
    scheduled_date: row.scheduled_date,
    days_since: Number(row.days_since ?? 0),
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// Filter dropdown options for the No-Show Recovery report — staff and
// services actually present on this salon's no-show appointments, not a
// hardcoded or salon-wide list, so the dropdowns only ever offer choices
// that can actually narrow the result set.
async getNoShowRecoveryFiltersAvailable(salonId: string): Promise<{ staff: { id: string; label: string }[]; services: { id: string; label: string }[] }> {
  const [staffResult, servicesResult] = await Promise.all([
    safeQuery(() => pool.query(
      `SELECT DISTINCT st.id, TRIM(CONCAT_WS(' ', st.first_name, st.last_name)) AS label
       FROM appointments a
       JOIN staff st ON st.id = ANY(${bookingStaffIdsSql("a")})
       WHERE a.salon_id = $1 AND a.status = 'no-show' AND a.deleted_at IS NULL
       ORDER BY label ASC`,
      [salonId]
    )),
    safeQuery(() => pool.query(
      `SELECT DISTINCT sv.id, sv.name AS label
       FROM appointments a
       JOIN jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value) ON true
       JOIN services sv ON sv.id = NULLIF(svc.value->>'service_id', '')::uuid
       WHERE a.salon_id = $1 AND a.status = 'no-show' AND a.deleted_at IS NULL
       ORDER BY label ASC`,
      [salonId]
    )),
  ]);
  return {
    staff: staffResult.rows.map((r: any) => ({ id: r.id, label: r.label })),
    services: servicesResult.rows.map((r: any) => ({ id: r.id, label: r.label })),
  };
},

// ======================================================
// ENQUIRY REPORT (independent report API)
// POST /api/report/enquiries — reads the enquiries table directly (the same
// rows the Add Enquiry form / EnquiriesListPage already create and manage).
// "Pending Follow-ups" = any enquiry not yet in a resolved state (Converted/
// Closed/Lost) — i.e. still New, Contacted, or Follow-up.
// ======================================================

_buildEnquiryReportWhere(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; staff_ids?: string[]; service_ids?: string[];
    statuses?: string[]; sources?: string[]; follow_up_date?: string; search?: string;
  }
): { where: string; values: any[]; nextIndex: number } {
  const values: any[] = [salonId];
  const where = ["e.salon_id = $1"];
  let idx = 2;

  if (filters.start_date) { where.push(`e.created_at >= $${idx++}::date`); values.push(filters.start_date); }
  if (filters.end_date)   { where.push(`e.created_at < ($${idx++}::date + interval '1 day')`); values.push(filters.end_date); }

  if (filters.staff_ids && filters.staff_ids.length > 0) {
    where.push(`e.staff_id = ANY($${idx++}::uuid[])`);
    values.push(filters.staff_ids);
  }
  if (filters.service_ids && filters.service_ids.length > 0) {
    where.push(`e.service_id = ANY($${idx++}::uuid[])`);
    values.push(filters.service_ids);
  }
  if (filters.statuses && filters.statuses.length > 0) {
    where.push(`e.status = ANY($${idx++}::text[])`);
    values.push(filters.statuses);
  }
  if (filters.sources && filters.sources.length > 0) {
    where.push(`e.source = ANY($${idx++}::text[])`);
    values.push(filters.sources);
  }
  if (filters.follow_up_date) {
    where.push(`e.follow_up_at::date = $${idx++}::date`);
    values.push(filters.follow_up_date);
  }
  if (filters.search?.trim()) {
    where.push(`(e.name ILIKE $${idx} OR e.phone ILIKE $${idx})`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }

  return { where: where.join(" AND "), values, nextIndex: idx };
},

async getEnquiryReportStats(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; staff_ids?: string[]; service_ids?: string[];
    statuses?: string[]; sources?: string[]; follow_up_date?: string; search?: string;
  }
): Promise<EnquiryReportStats> {
  const { where, values } = this._buildEnquiryReportWhere(salonId, filters);
  const query = `
    SELECT
      COUNT(*)::int AS total_enquiries,
      COUNT(*) FILTER (WHERE e.status = 'New')::int AS new_enquiries,
      COUNT(*) FILTER (WHERE e.status IN ('New', 'Contacted', 'Follow-up'))::int AS pending_follow_ups,
      COUNT(*) FILTER (WHERE e.status = 'Converted')::int AS converted_enquiries,
      COUNT(*) FILTER (WHERE e.status IN ('Lost', 'Closed'))::int AS lost_enquiries
    FROM enquiries e
    WHERE ${where}
  `;
  const { rows } = await safeQuery(() => pool.query(query, values));
  const r = rows[0] ?? {};
  const total = Number(r.total_enquiries ?? 0);
  const converted = Number(r.converted_enquiries ?? 0);
  return {
    total_enquiries: total,
    new_enquiries: Number(r.new_enquiries ?? 0),
    pending_follow_ups: Number(r.pending_follow_ups ?? 0),
    converted_enquiries: converted,
    lost_enquiries: Number(r.lost_enquiries ?? 0),
    conversion_rate: total > 0 ? Math.round((converted / total) * 1000) / 10 : 0,
  };
},

async getEnquiryReportRows(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; staff_ids?: string[]; service_ids?: string[];
    statuses?: string[]; sources?: string[]; follow_up_date?: string; search?: string;
    page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: EnquiryReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values, nextIndex } = this._buildEnquiryReportWhere(salonId, filters);
  let idx = nextIndex;

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    SELECT
      e.id AS enquiry_id,
      e.enquiry_no,
      e.name,
      e.phone,
      e.service_id,
      sv.name AS service_name,
      e.staff_id,
      NULLIF(TRIM(CONCAT_WS(' ', st.first_name, st.last_name)), '') AS staff_name,
      e.status,
      e.source,
      e.follow_up_at,
      e.notes,
      e.created_at,
      COUNT(*) OVER() AS total_count
    FROM enquiries e
    LEFT JOIN services sv ON sv.id = e.service_id
    LEFT JOIN staff st ON st.id = e.staff_id
    WHERE ${where}
    ORDER BY e.created_at DESC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: EnquiryReportRow[] = rows.map((row: any) => ({
    enquiry_id: row.enquiry_id,
    enquiry_no: Number(row.enquiry_no),
    name: row.name,
    phone: row.phone,
    service_id: row.service_id,
    service_name: row.service_name || null,
    staff_id: row.staff_id,
    staff_name: row.staff_name || null,
    status: row.status,
    source: row.source || null,
    follow_up_at: row.follow_up_at,
    notes: row.notes || null,
    created_at: row.created_at,
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// Filter dropdown options for the Enquiry Report — staff/services/sources
// actually present on this salon's enquiries, not a hardcoded list.
async getEnquiryReportFiltersAvailable(salonId: string): Promise<{
  staff: { id: string; label: string }[];
  services: { id: string; label: string }[];
  sources: { id: string; label: string }[];
}> {
  const [staffResult, servicesResult, sourcesResult] = await Promise.all([
    safeQuery(() => pool.query(
      `SELECT DISTINCT st.id, TRIM(CONCAT_WS(' ', st.first_name, st.last_name)) AS label
       FROM enquiries e
       JOIN staff st ON st.id = e.staff_id
       WHERE e.salon_id = $1
       ORDER BY label ASC`,
      [salonId]
    )),
    safeQuery(() => pool.query(
      `SELECT DISTINCT sv.id, sv.name AS label
       FROM enquiries e
       JOIN services sv ON sv.id = e.service_id
       WHERE e.salon_id = $1
       ORDER BY label ASC`,
      [salonId]
    )),
    safeQuery(() => pool.query(
      `SELECT DISTINCT ON (LOWER(TRIM(source))) TRIM(source) AS id, TRIM(source) AS label
       FROM enquiries
       WHERE salon_id = $1 AND source IS NOT NULL AND TRIM(source) <> ''
       ORDER BY LOWER(TRIM(source)) ASC, TRIM(source) ASC`,
      [salonId]
    )),
  ]);
  return {
    staff: staffResult.rows.map((r: any) => ({ id: r.id, label: r.label })),
    services: servicesResult.rows.map((r: any) => ({ id: r.id, label: r.label })),
    sources: sourcesResult.rows.map((r: any) => ({ id: r.id, label: r.label })),
  };
},

// Powers the Enquiry Report's Graph page — enquiries/conversions trend, same
// day/week/month bucketing as getSalesSummaryReportChart. e.created_at is
// bucketed with a plain ::date cast, matching _buildEnquiryReportWhere's own
// e.created_at filter exactly (no IST zone conversion anywhere else in this
// report, so the graph must not introduce one either or its buckets could
// disagree with the table's own date filter by a day).
async getEnquiryChartTrend(
  salonId: string,
  filters: EnquiryChartFilters,
  granularity: "day" | "week" | "month" = "day"
): Promise<{ date: string; total: number; converted: number }[]> {
  const { where, values } = this._buildEnquiryReportWhere(salonId, filters);
  const dayExpr = granularity === "month"
    ? `TO_CHAR(date_trunc('month', e.created_at::date), 'YYYY-MM-DD')`
    : granularity === "week"
    ? `TO_CHAR(date_trunc('week', e.created_at::date), 'YYYY-MM-DD')`
    : `TO_CHAR(e.created_at::date, 'YYYY-MM-DD')`;

  const query = `
    SELECT
      ${dayExpr} AS day,
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE e.status = 'Converted')::int AS converted
    FROM enquiries e
    WHERE ${where}
    GROUP BY day
    ORDER BY day ASC
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  return rows.map((r: any) => ({
    date: String(r.day),
    total: Number(r.total ?? 0),
    converted: Number(r.converted ?? 0),
  }));
},

// Enquiry count by Status — same vocabulary the table's own Status filter
// dropdown (STATUS_OPTIONS) uses, grouped instead of filtered.
async getEnquiryChartByStatus(
  salonId: string,
  filters: EnquiryChartFilters
): Promise<{ status: string; count: number }[]> {
  const { where, values } = this._buildEnquiryReportWhere(salonId, filters);

  const query = `
    SELECT e.status, COUNT(*)::int AS count
    FROM enquiries e
    WHERE ${where}
    GROUP BY e.status
    ORDER BY count DESC
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  return rows.map((r: any) => ({
    status: String(r.status),
    count: Number(r.count ?? 0),
  }));
},

// Enquiry count by Source — blank/NULL sources folded into "Unknown" so the
// pie always accounts for the full filtered total.
async getEnquiryChartBySource(
  salonId: string,
  filters: EnquiryChartFilters
): Promise<{ source: string; count: number }[]> {
  const { where, values } = this._buildEnquiryReportWhere(salonId, filters);

  const query = `
    SELECT COALESCE(NULLIF(TRIM(e.source), ''), 'Unknown') AS source, COUNT(*)::int AS count
    FROM enquiries e
    WHERE ${where}
    GROUP BY source
    ORDER BY count DESC
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  return rows.map((r: any) => ({
    source: String(r.source),
    count: Number(r.count ?? 0),
  }));
},

// Top Staff by Enquiries Handled — who's actually fielding the most
// enquiries, to help balance follow-up load.
async getEnquiryChartTopStaff(
  salonId: string,
  filters: EnquiryChartFilters,
  limit: number = 5
): Promise<{ staff_id: string | null; staff_name: string; count: number }[]> {
  const { where, values, nextIndex } = this._buildEnquiryReportWhere(salonId, filters);

  const query = `
    SELECT
      e.staff_id,
      COALESCE(NULLIF(TRIM(CONCAT_WS(' ', st.first_name, st.last_name)), ''), 'Unassigned') AS staff_name,
      COUNT(*)::int AS count
    FROM enquiries e
    LEFT JOIN staff st ON st.id = e.staff_id
    WHERE ${where}
    GROUP BY e.staff_id, staff_name
    ORDER BY count DESC
    LIMIT $${nextIndex}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, limit]));
  return rows.map((r: any) => ({
    staff_id: r.staff_id ? String(r.staff_id) : null,
    staff_name: String(r.staff_name ?? "Unassigned"),
    count: Number(r.count ?? 0),
  }));
},

// ======================================================
// CUSTOMER FREQUENCY REPORT (independent report API)
// POST /api/report/customer-frequency — reads clients/sales directly, never
// the Appointment API. One row per registered client (LEFT JOIN sales, same
// convention as _CLIENT_REVENUE_AGG, so a client with zero completed sales
// still shows up instead of vanishing from the report).
// ======================================================

_buildCustomerFrequencyWhere(
  salonId: string,
  filters: { search?: string; staff_ids?: string[] }
): { where: string; saleJoin: string; values: any[]; nextIndex: number } {
  const values: any[] = [salonId];
  const where = ["c.salon_id = $1"];
  const saleJoin = ["s.client_id = c.id", "s.status = 'completed'"];
  let idx = 2;

  if (filters.staff_ids && filters.staff_ids.length > 0) {
    saleJoin.push(`EXISTS (
      SELECT 1 FROM sale_items si2
      WHERE si2.sale_id = s.id AND ${lineStaffIdsSql("si2", "s.staff_id")} && $${idx++}::uuid[]
    )`);
    values.push(filters.staff_ids);
  }
  if (filters.search?.trim()) {
    where.push(`(
      COALESCE(c.full_name, '') ILIKE $${idx}
      OR COALESCE(c.client_code, '') ILIKE $${idx}
      OR COALESCE(c.phone_number, '') ILIKE $${idx}
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }

  return { where: where.join(" AND "), saleJoin: saleJoin.join(" AND "), values, nextIndex: idx };
},

// Shared aggregation CTE — one row per registered client, with first/last
// completed-sale timestamps and a visitor_type/customer_type derived from
// them. `startDateIdx`/`endDateIdx` are the bound params for the report's
// date-range filter (the window "New" is evaluated against); LOST_DAYS is a
// fixed 90-day-since-last-visit cutoff, independent of that range, per the
// same convention _buildClientRevenueHaving uses for "last visit" being a
// separate knob from the main date filter.
_CUSTOMER_FREQUENCY_AGG(where: string, saleJoin: string, startDateIdx: number | null, endDateIdx: number | null): string {
  // A client with no completed sale at all has first_visit/last_visit both
  // NULL — such a client can never be "new" (no visit to be new about) and
  // is bucketed as 'old' rather than 'lost' (never visited isn't the same
  // as "used to visit, stopped").
  const newExpr = startDateIdx
    ? `first_visit IS NOT NULL AND first_visit >= $${startDateIdx}::date${endDateIdx ? ` AND first_visit < ($${endDateIdx}::date + interval '1 day')` : ""}`
    : `first_visit IS NOT NULL AND first_visit >= (CURRENT_DATE - INTERVAL '30 days')`;

  return `
    WITH revenue_agg AS (
      SELECT
        c.id AS client_id,
        COALESCE(NULLIF(TRIM(c.full_name), ''), 'Walk-in') AS client_name,
        COALESCE(NULLIF(TRIM(CONCAT(COALESCE(c.phone_country_code, ''), ' ', COALESCE(c.phone_number, ''))), ''), '—') AS contact,
        COUNT(s.id) AS visits,
        COALESCE(SUM(s.total_amount::numeric), 0) AS total_spend,
        -- Appointment date/time, not sale/checkout time — see the matching
        -- comment on _CLIENT_REVENUE_AGG.
        MIN(COALESCE(a.scheduled_at, s.created_at) AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')) AS first_visit_ts,
        MAX(COALESCE(a.scheduled_at, s.created_at) AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')) AS last_visit_ts,
        MIN(TO_CHAR(COALESCE(a.scheduled_at, s.created_at) AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'YYYY-MM-DD'))::date AS first_visit,
        MAX(TO_CHAR(COALESCE(a.scheduled_at, s.created_at) AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'YYYY-MM-DD'))::date AS last_visit
      FROM clients c
      LEFT JOIN sales s ON ${saleJoin}
      LEFT JOIN appointments a ON a.id = s.appointment_id
      WHERE ${where}
      GROUP BY c.id, c.full_name, c.phone_number, c.phone_country_code
    ),
    segmented AS (
      SELECT *,
        CASE WHEN ${newExpr} THEN 'new' ELSE 'returning' END AS visitor_type,
        CASE
          WHEN first_visit IS NULL THEN 'old'
          WHEN ${newExpr} THEN 'new'
          WHEN last_visit < (CURRENT_DATE - INTERVAL '90 days') THEN 'lost'
          ELSE 'old'
        END AS customer_type
      FROM revenue_agg
    )
  `;
},

async getCustomerFrequencyReportStats(
  salonId: string,
  filters: { start_date?: string; end_date?: string; search?: string; staff_ids?: string[] }
): Promise<CustomerFrequencyReportStats> {
  const { where, saleJoin, values, nextIndex } = this._buildCustomerFrequencyWhere(salonId, filters);
  const dateValues: any[] = [];
  let startDateIdx: number | null = null;
  let endDateIdx: number | null = null;
  let idx = nextIndex;
  if (filters.start_date) {
    startDateIdx = idx++;
    dateValues.push(filters.start_date);
  }
  if (filters.end_date) {
    endDateIdx = idx++;
    dateValues.push(filters.end_date);
  }

  const query = `
    ${this._CUSTOMER_FREQUENCY_AGG(where, saleJoin, startDateIdx, endDateIdx)}
    SELECT
      COUNT(*)::int AS total_clients,
      COUNT(*) FILTER (WHERE visitor_type = 'new')::int AS new_clients,
      COUNT(*) FILTER (WHERE visitor_type = 'returning')::int AS returning_clients,
      COUNT(*) FILTER (WHERE customer_type = 'lost')::int AS lost_clients
    FROM segmented
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...dateValues]));
  const r = rows[0] ?? {};
  return {
    total_clients: Number(r.total_clients ?? 0),
    new_clients: Number(r.new_clients ?? 0),
    returning_clients: Number(r.returning_clients ?? 0),
    lost_clients: Number(r.lost_clients ?? 0),
  };
},

async getCustomerFrequencyReportRows(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; search?: string; staff_ids?: string[];
    customer_type?: "most_frequent" | "least_frequent" | "most_spending" | "least_spending" | "new" | "old" | "lost";
    page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: CustomerFrequencyReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, saleJoin, values, nextIndex } = this._buildCustomerFrequencyWhere(salonId, filters);
  const dateValues: any[] = [];
  let startDateIdx: number | null = null;
  let endDateIdx: number | null = null;
  let idx = nextIndex;
  if (filters.start_date) {
    startDateIdx = idx++;
    dateValues.push(filters.start_date);
  }
  if (filters.end_date) {
    endDateIdx = idx++;
    dateValues.push(filters.end_date);
  }

  // 'most_frequent'/'least_frequent' and 'most_spending'/'least_spending'
  // are a sort, not a bucket filter (see CustomerFrequencyReportFilters) —
  // they only change ORDER BY. 'new'/'old'/'lost' filter to that
  // customer_type segment instead.
  const segmentFilter = ["new", "old", "lost"].includes(filters.customer_type ?? "")
    ? `WHERE customer_type = $${idx}`
    : "";
  const segmentValues: any[] = segmentFilter ? [filters.customer_type] : [];
  if (segmentFilter) idx++;

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const orderClause = filters.customer_type === "least_frequent"
    ? "ORDER BY visits ASC, client_name ASC"
    : filters.customer_type === "most_frequent"
    ? "ORDER BY visits DESC, client_name ASC"
    : filters.customer_type === "least_spending"
    ? "ORDER BY total_spend ASC, client_name ASC"
    : filters.customer_type === "most_spending"
    ? "ORDER BY total_spend DESC, client_name ASC"
    : "ORDER BY last_visit DESC NULLS LAST, client_name ASC";

  const query = `
    ${this._CUSTOMER_FREQUENCY_AGG(where, saleJoin, startDateIdx, endDateIdx)}
    SELECT
      client_id, client_name, contact, visits, total_spend,
      first_visit, last_visit, visitor_type, customer_type,
      COUNT(*) OVER() AS total_count
    FROM segmented
    ${segmentFilter}
    ${orderClause}
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...dateValues, ...segmentValues, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: CustomerFrequencyReportRow[] = rows.map((row: any) => ({
    client_id: row.client_id,
    client_name: row.client_name,
    contact: row.contact,
    visits: Number(row.visits ?? 0),
    total_spend: Math.round(Number(row.total_spend ?? 0)),
    first_visit: row.first_visit,
    last_visit: row.last_visit,
    visitor_type: row.visitor_type,
    customer_type: row.customer_type,
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// Shared date/segment param setup every Customer Frequency chart query
// below needs — same startDateIdx/endDateIdx _CUSTOMER_FREQUENCY_AGG takes,
// plus the same single-value customer_type segment filter
// getCustomerFrequencyReportRows applies (new/old/lost only — the
// most/least_frequent|spending values are a *sort*, not a segment, and have
// no meaning against an aggregate breakdown, so they're deliberately
// ignored here exactly like getCustomerFrequencyReportRows's own
// segmentFilter check does).
_customerFrequencyChartParams(
  filters: CustomerFrequencyChartFilters,
  nextIndex: number
): { startDateIdx: number | null; endDateIdx: number | null; dateValues: any[]; segmentFilter: string; segmentValues: any[]; nextIndex: number } {
  let idx = nextIndex;
  const dateValues: any[] = [];
  let startDateIdx: number | null = null;
  let endDateIdx: number | null = null;
  if (filters.start_date) { startDateIdx = idx++; dateValues.push(filters.start_date); }
  if (filters.end_date)   { endDateIdx   = idx++; dateValues.push(filters.end_date); }

  const segmentFilter = ["new", "old", "lost"].includes(filters.customer_type ?? "")
    ? `WHERE customer_type = $${idx}`
    : "";
  const segmentValues: any[] = segmentFilter ? [filters.customer_type] : [];
  if (segmentFilter) idx++;

  return { startDateIdx, endDateIdx, dateValues, segmentFilter, segmentValues, nextIndex: idx };
},

// Powers the Client Frequency report's Graph page — clients/visits bucketed
// by each client's own last-visit date (same semantic Client Revenue's own
// trend uses), same day/week/month bucketing as getSalesSummaryReportChart.
async getCustomerFrequencyChartTrend(
  salonId: string,
  filters: CustomerFrequencyChartFilters,
  granularity: "day" | "week" | "month" = "day"
): Promise<{ date: string; clients: number; visits: number }[]> {
  const { where, saleJoin, values, nextIndex } = this._buildCustomerFrequencyWhere(salonId, filters);
  const { startDateIdx, endDateIdx, dateValues, segmentFilter, segmentValues } =
    this._customerFrequencyChartParams(filters, nextIndex);

  const dayExpr = granularity === "month"
    ? `TO_CHAR(date_trunc('month', last_visit), 'YYYY-MM-DD')`
    : granularity === "week"
    ? `TO_CHAR(date_trunc('week', last_visit), 'YYYY-MM-DD')`
    : `TO_CHAR(last_visit, 'YYYY-MM-DD')`;

  const query = `
    ${this._CUSTOMER_FREQUENCY_AGG(where, saleJoin, startDateIdx, endDateIdx)}
    SELECT
      ${dayExpr} AS day,
      COUNT(*)::int AS clients,
      COALESCE(SUM(visits), 0)::int AS visits
    FROM segmented
    ${segmentFilter ? `${segmentFilter} AND last_visit IS NOT NULL` : "WHERE last_visit IS NOT NULL"}
    GROUP BY day
    ORDER BY day ASC
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...dateValues, ...segmentValues]));
  return rows.map((r: any) => ({
    date: String(r.day),
    clients: Number(r.clients ?? 0),
    visits: Number(r.visits ?? 0),
  }));
},

// Client count by Client Type (New/Old/Lost) — same segmentation
// _CUSTOMER_FREQUENCY_AGG's own `segmented.customer_type` computes.
async getCustomerFrequencyByType(
  salonId: string,
  filters: CustomerFrequencyChartFilters
): Promise<{ type: string; count: number }[]> {
  const { where, saleJoin, values, nextIndex } = this._buildCustomerFrequencyWhere(salonId, filters);
  const { startDateIdx, endDateIdx, dateValues, segmentFilter, segmentValues } =
    this._customerFrequencyChartParams(filters, nextIndex);

  const query = `
    ${this._CUSTOMER_FREQUENCY_AGG(where, saleJoin, startDateIdx, endDateIdx)}
    SELECT customer_type AS type, COUNT(*)::int AS count
    FROM segmented
    ${segmentFilter}
    GROUP BY type
    ORDER BY count DESC
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...dateValues, ...segmentValues]));
  return rows.map((r: any) => ({
    type: String(r.type),
    count: Number(r.count ?? 0),
  }));
},

// Client count by Visitor Type (New/Returning) — same segmentation
// _CUSTOMER_FREQUENCY_AGG's own `segmented.visitor_type` computes.
async getCustomerFrequencyByVisitorType(
  salonId: string,
  filters: CustomerFrequencyChartFilters
): Promise<{ type: string; count: number }[]> {
  const { where, saleJoin, values, nextIndex } = this._buildCustomerFrequencyWhere(salonId, filters);
  const { startDateIdx, endDateIdx, dateValues, segmentFilter, segmentValues } =
    this._customerFrequencyChartParams(filters, nextIndex);

  const query = `
    ${this._CUSTOMER_FREQUENCY_AGG(where, saleJoin, startDateIdx, endDateIdx)}
    SELECT visitor_type AS type, COUNT(*)::int AS count
    FROM segmented
    ${segmentFilter}
    GROUP BY type
    ORDER BY count DESC
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...dateValues, ...segmentValues]));
  return rows.map((r: any) => ({
    type: String(r.type),
    count: Number(r.count ?? 0),
  }));
},

// Top Clients by Visits — same revenue_agg/segmented source the table's own
// "Most Frequent" sort uses, just capped to the top N.
async getCustomerFrequencyTopClients(
  salonId: string,
  filters: CustomerFrequencyChartFilters,
  limit: number = 5
): Promise<{ client_id: string | null; client_name: string; visits: number }[]> {
  const { where, saleJoin, values, nextIndex } = this._buildCustomerFrequencyWhere(salonId, filters);
  const { startDateIdx, endDateIdx, dateValues, segmentFilter, segmentValues, nextIndex: limitIdx } =
    this._customerFrequencyChartParams(filters, nextIndex);

  const whereClause = segmentFilter ? `${segmentFilter} AND visits > 0` : "WHERE visits > 0";

  const query = `
    ${this._CUSTOMER_FREQUENCY_AGG(where, saleJoin, startDateIdx, endDateIdx)}
    SELECT client_id, client_name, visits
    FROM segmented
    ${whereClause}
    ORDER BY visits DESC
    LIMIT $${limitIdx}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...dateValues, ...segmentValues, limit]));
  return rows.map((r: any) => ({
    client_id: r.client_id ? String(r.client_id) : null,
    client_name: String(r.client_name ?? "Walk-in"),
    visits: Number(r.visits ?? 0),
  }));
},

// ======================================================
// SERVICE FREQUENCY REPORT (independent report API)
// POST /api/report/service-frequency — one row per CLIENT + SERVICE pair,
// answering "how often does this client come back for this service".
//
// Reads sale_items -> sales -> clients directly, never the Appointment API.
// See the banner in reports.types.ts for the two judgement calls this
// encodes (status = 'completed', and grouping on item_id while displaying
// the current service name).
// ======================================================

_buildServiceFrequencyWhere(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; search?: string;
    service_ids?: string[]; category_ids?: string[]; staff_ids?: string[];
  }
): { where: string; values: any[]; nextIndex: number } {
  const values: any[] = [salonId];
  const where = [
    "s.salon_id = $1",
    "si.item_type = 'service'",
    // A frequency report counts completed visits, not drafts/pending — the
    // Customer Frequency / Lost Customers convention, NOT Service Sale's
    // `<> 'draft'`. This is why the two reports' totals differ slightly.
    "s.status = 'completed'",
    // Walk-ins can't be attributed to a client's history; without this every
    // one of them would collapse into a single NULL-keyed pseudo-client.
    "s.client_id IS NOT NULL",
    // Ad-hoc/quick-sale lines carry no service FK. Excluding them keeps the
    // grain honest (they'd otherwise all group into one NULL "service") and
    // matches the universe the service dropdown offers.
    "si.item_id IS NOT NULL",
  ];
  let idx = 2;

  if (filters.start_date) {
    where.push(`s.created_at >= $${idx++}::date`);
    values.push(filters.start_date);
  }
  if (filters.end_date) {
    // Half-open upper bound, the house convention for timestamp ranges.
    where.push(`s.created_at < ($${idx++}::date + interval '1 day')`);
    values.push(filters.end_date);
  }
  if (filters.service_ids && filters.service_ids.length > 0) {
    where.push(`si.item_id = ANY($${idx++}::uuid[])`);
    values.push(filters.service_ids);
  }
  if (filters.category_ids && filters.category_ids.length > 0) {
    where.push(`sv.category_id = ANY($${idx++}::uuid[])`);
    values.push(filters.category_ids);
  }
  if (filters.staff_ids && filters.staff_ids.length > 0) {
    // EXISTS, not a predicate on the joined row: filtering the line itself
    // would drop a client's other visits for the same service and understate
    // their visit count. This asks "did any of these staff serve this sale".
    where.push(`EXISTS (
      SELECT 1 FROM sale_items si2
      WHERE si2.sale_id = s.id
        AND ${lineStaffIdsSql("si2", "s.staff_id")} && $${idx++}::uuid[]
    )`);
    values.push(filters.staff_ids);
  }
  if (filters.search?.trim()) {
    where.push(`(
      COALESCE(c.full_name, '') ILIKE $${idx}
      OR COALESCE(c.client_code, '') ILIKE $${idx}
      OR COALESCE(c.phone_number, '') ILIKE $${idx}
      OR COALESCE(sv.name, si.name, '') ILIKE $${idx}
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }

  return { where: where.join(" AND "), values, nextIndex: idx };
},

// Shared aggregation CTE — stats and rows both build on this so they can
// never disagree about what a "pair" is.
_SERVICE_FREQUENCY_AGG(where: string): string {
  return `
    WITH pair_agg AS (
      SELECT
        c.id AS client_id,
        COALESCE(NULLIF(TRIM(c.full_name), ''), 'Walk-in') AS client_name,
        COALESCE(NULLIF(TRIM(CONCAT(COALESCE(c.phone_country_code, ''), ' ', COALESCE(c.phone_number, ''))), ''), '—') AS contact,
        si.item_id AS service_id,
        -- Current catalog name, falling back to the sale-time snapshot for a
        -- service that has since been deleted.
        COALESCE(sv.name, si.name) AS service_name,
        COALESCE(NULLIF(TRIM(sc.name), ''), '—') AS category_name,
        COUNT(*)::int AS visits,
        COALESCE(SUM(si.quantity), 0)::int AS total_qty,
        COALESCE(SUM(si.total_price::numeric), 0) AS total_spend,
        -- Appointment date/time, not sale/checkout time — see the matching
        -- comment on _CLIENT_REVENUE_AGG.
        MIN(TO_CHAR(COALESCE(a.scheduled_at, s.created_at) AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'YYYY-MM-DD')) AS first_visit,
        MAX(TO_CHAR(COALESCE(a.scheduled_at, s.created_at) AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'YYYY-MM-DD')) AS last_visit
      FROM sale_items si
      JOIN sales s ON s.id = si.sale_id
      -- INNER on clients: a pair only exists if it belongs to someone.
      JOIN clients c ON c.id = s.client_id
      LEFT JOIN appointments a ON a.id = s.appointment_id
      LEFT JOIN services sv ON sv.id = si.item_id
      LEFT JOIN service_categories sc ON sc.id = sv.category_id
      WHERE ${where}
      GROUP BY c.id, c.full_name, c.phone_country_code, c.phone_number,
               si.item_id, COALESCE(sv.name, si.name), sc.name
    ),
    scored AS (
      SELECT *,
        (CURRENT_DATE - last_visit::date)::int AS days_since_last_visit
      FROM pair_agg
    )
  `;
},

async getServiceFrequencyReportStats(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; search?: string;
    service_ids?: string[]; category_ids?: string[]; staff_ids?: string[];
  }
): Promise<ServiceFrequencyReportStats> {
  const { where, values } = this._buildServiceFrequencyWhere(salonId, filters);

  const query = `
    ${this._SERVICE_FREQUENCY_AGG(where)}
    SELECT
      COUNT(*)::int AS total_pairs,
      -- The point of the report: pairs the client came back for.
      COUNT(*) FILTER (WHERE visits > 1)::int AS repeat_pairs,
      COALESCE(SUM(visits), 0)::int AS total_visits,
      COALESCE(SUM(total_spend), 0) AS total_revenue
    FROM scored
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  const r = rows[0] ?? {};
  const totalPairs = Number(r.total_pairs ?? 0);
  const totalVisits = Number(r.total_visits ?? 0);
  return {
    total_pairs: totalPairs,
    repeat_pairs: Number(r.repeat_pairs ?? 0),
    total_visits: totalVisits,
    total_revenue: Math.round(Number(r.total_revenue ?? 0)),
    // Guarded against divide-by-zero when nothing matches the filters.
    avg_visits_per_pair: totalPairs > 0 ? Math.round((totalVisits / totalPairs) * 10) / 10 : 0,
  };
},

async getServiceFrequencyReportRows(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; search?: string;
    service_ids?: string[]; category_ids?: string[]; staff_ids?: string[];
    page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: ServiceFrequencyReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values, nextIndex } = this._buildServiceFrequencyWhere(salonId, filters);
  let idx = nextIndex;

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    ${this._SERVICE_FREQUENCY_AGG(where)}
    SELECT
      client_id, client_name, contact,
      service_id, service_name, category_name,
      visits, total_qty, total_spend,
      first_visit, last_visit, days_since_last_visit,
      COUNT(*) OVER() AS total_count
    FROM scored
    -- Most-frequent pairs first: the rows a salon can actually act on.
    ORDER BY visits DESC, last_visit DESC NULLS LAST, client_name ASC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: ServiceFrequencyReportRow[] = rows.map((row: any) => ({
    client_id: row.client_id ? String(row.client_id) : null,
    client_name: row.client_name,
    contact: row.contact,
    service_id: row.service_id ? String(row.service_id) : null,
    service_name: row.service_name,
    category_name: row.category_name,
    visits: Number(row.visits ?? 0),
    total_qty: Number(row.total_qty ?? 0),
    total_spend: Math.round(Number(row.total_spend ?? 0)),
    first_visit: row.first_visit ?? null,
    last_visit: row.last_visit ?? null,
    days_since_last_visit: Number(row.days_since_last_visit ?? 0),
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// Powers the Service Frequency report's Graph page — Visits/Revenue trend,
// same day/week/month bucketing as getSalesSummaryReportChart. s.created_at
// is bucketed with a plain ::date cast, matching _buildServiceFrequencyWhere's
// own s.created_at filter exactly (no IST zone conversion in that WHERE, so
// the graph must not introduce one either or its buckets could disagree with
// the table's own date filter by a day). Queried directly off sale_items
// rather than the _SERVICE_FREQUENCY_AGG CTE, since that CTE collapses each
// client+service pair down to a single first/last visit and can't reproduce
// a per-transaction daily trend.
async getServiceFrequencyChartTrend(
  salonId: string,
  filters: ServiceFrequencyChartFilters,
  granularity: "day" | "week" | "month" = "day"
): Promise<{ date: string; visits: number; revenue: number }[]> {
  const { where, values } = this._buildServiceFrequencyWhere(salonId, filters);
  const dayExpr = granularity === "month"
    ? `TO_CHAR(date_trunc('month', s.created_at::date), 'YYYY-MM-DD')`
    : granularity === "week"
    ? `TO_CHAR(date_trunc('week', s.created_at::date), 'YYYY-MM-DD')`
    : `TO_CHAR(s.created_at::date, 'YYYY-MM-DD')`;

  const query = `
    SELECT
      ${dayExpr} AS day,
      COUNT(*)::int AS visits,
      COALESCE(SUM(si.total_price::numeric), 0) AS revenue
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
    JOIN clients c ON c.id = s.client_id
    LEFT JOIN services sv ON sv.id = si.item_id
    LEFT JOIN service_categories sc ON sc.id = sv.category_id
    WHERE ${where}
    GROUP BY day
    ORDER BY day ASC
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  return rows.map((r: any) => ({
    date: String(r.day),
    visits: Number(r.visits ?? 0),
    revenue: Math.round(Number(r.revenue ?? 0)),
  }));
},

// One-time vs repeat client+service pairs — same `visits > 1` cutoff
// getServiceFrequencyReportStats's own repeat_pairs stat uses.
async getServiceFrequencyChartPairFrequency(
  salonId: string,
  filters: ServiceFrequencyChartFilters
): Promise<{ type: "one_time" | "repeat"; count: number }[]> {
  const { where, values } = this._buildServiceFrequencyWhere(salonId, filters);

  const query = `
    ${this._SERVICE_FREQUENCY_AGG(where)}
    SELECT
      CASE WHEN visits > 1 THEN 'repeat' ELSE 'one_time' END AS type,
      COUNT(*)::int AS count
    FROM scored
    GROUP BY type
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  return rows.map((r: any) => ({
    type: r.type === "repeat" ? "repeat" : "one_time",
    count: Number(r.count ?? 0),
  }));
},

// Visits by service Category — same category_name grain the table's own
// Category column and filter use.
async getServiceFrequencyChartByCategory(
  salonId: string,
  filters: ServiceFrequencyChartFilters
): Promise<{ category: string; visits: number }[]> {
  const { where, values } = this._buildServiceFrequencyWhere(salonId, filters);

  const query = `
    ${this._SERVICE_FREQUENCY_AGG(where)}
    SELECT category_name AS category, COALESCE(SUM(visits), 0)::int AS visits
    FROM scored
    GROUP BY category
    ORDER BY visits DESC
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  return rows.map((r: any) => ({
    category: String(r.category),
    visits: Number(r.visits ?? 0),
  }));
},

// Top Services by Visits — same scored source the table itself reads,
// re-aggregated across clients and capped to the top N.
async getServiceFrequencyChartTopServices(
  salonId: string,
  filters: ServiceFrequencyChartFilters,
  limit: number = 5
): Promise<{ service_id: string | null; service_name: string; visits: number }[]> {
  const { where, values, nextIndex } = this._buildServiceFrequencyWhere(salonId, filters);

  const query = `
    ${this._SERVICE_FREQUENCY_AGG(where)}
    SELECT service_id, service_name, COALESCE(SUM(visits), 0)::int AS visits
    FROM scored
    GROUP BY service_id, service_name
    ORDER BY visits DESC
    LIMIT $${nextIndex}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, limit]));
  return rows.map((r: any) => ({
    service_id: r.service_id ? String(r.service_id) : null,
    service_name: String(r.service_name ?? "—"),
    visits: Number(r.visits ?? 0),
  }));
},

// ======================================================
// LOST CUSTOMERS REPORT (independent report API)
// POST /api/report/lost-customers — standalone report, separate from
// Customer Frequency's fixed 90-day "lost" bucket. The inactivity cutoff is
// user-configurable (lost_days, default 90) and start_date/end_date filter
// directly on last_visit (which past window of "went quiet" clients to
// show), not on first_visit like Customer Frequency's range does. Reads
// clients/sales directly, never the Appointment API.
// ======================================================

_buildLostCustomersWhere(
  salonId: string,
  filters: { search?: string; staff_ids?: string[] }
): { where: string; saleJoin: string; values: any[]; nextIndex: number } {
  // Same WHERE/JOIN builder as Customer Frequency's — kept as a separate
  // copy (rather than shared) so the two reports' filter sets can diverge
  // independently without one report's change silently affecting the other.
  const values: any[] = [salonId];
  const where = ["c.salon_id = $1"];
  const saleJoin = ["s.client_id = c.id", "s.status = 'completed'"];
  let idx = 2;

  if (filters.staff_ids && filters.staff_ids.length > 0) {
    saleJoin.push(`EXISTS (
      SELECT 1 FROM sale_items si2
      WHERE si2.sale_id = s.id AND ${lineStaffIdsSql("si2", "s.staff_id")} && $${idx++}::uuid[]
    )`);
    values.push(filters.staff_ids);
  }
  if (filters.search?.trim()) {
    where.push(`(
      COALESCE(c.full_name, '') ILIKE $${idx}
      OR COALESCE(c.client_code, '') ILIKE $${idx}
      OR COALESCE(c.phone_number, '') ILIKE $${idx}
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }

  return { where: where.join(" AND "), saleJoin: saleJoin.join(" AND "), values, nextIndex: idx };
},

// Shared aggregation CTE — one row per client that has at least one
// completed sale (INNER, unlike Customer Frequency's LEFT JOIN: a client
// with zero visits was never "active" in the first place, so they can't be
// "lost"), filtered down to those inactive for >= lostDaysIdx days AND
// (optionally) whose last visit falls inside the start/end date range.
_LOST_CUSTOMERS_AGG(where: string, saleJoin: string, lostDaysIdx: number, startDateIdx: number | null, endDateIdx: number | null): string {
  const rangeClause = startDateIdx
    ? `AND last_visit >= $${startDateIdx}::date${endDateIdx ? ` AND last_visit < ($${endDateIdx}::date + interval '1 day')` : ""}`
    : "";

  return `
    WITH visit_agg AS (
      SELECT
        c.id AS client_id,
        COALESCE(NULLIF(TRIM(c.full_name), ''), 'Walk-in') AS client_name,
        COALESCE(NULLIF(TRIM(CONCAT(COALESCE(c.phone_country_code, ''), ' ', COALESCE(c.phone_number, ''))), ''), '—') AS contact,
        COUNT(s.id) AS visits,
        COALESCE(SUM(s.total_amount::numeric), 0) AS total_spend,
        -- Appointment date/time, not sale/checkout time — a booking made
        -- weeks ago that only gets paid/checked-out today must still count
        -- as a visit back then, not "just visited today". Falls back to
        -- sales.created_at only for walk-in sales with no linked appointment.
        MIN(TO_CHAR(COALESCE(a.scheduled_at, s.created_at) AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'YYYY-MM-DD'))::date AS first_visit,
        MAX(TO_CHAR(COALESCE(a.scheduled_at, s.created_at) AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'YYYY-MM-DD'))::date AS last_visit
      FROM clients c
      INNER JOIN sales s ON ${saleJoin}
      LEFT JOIN appointments a ON a.id = s.appointment_id
      WHERE ${where}
      GROUP BY c.id, c.full_name, c.phone_number, c.phone_country_code
    ),
    lost AS (
      SELECT *,
        (CURRENT_DATE - last_visit)::int AS days_since_last_visit
      FROM visit_agg
      WHERE last_visit < (CURRENT_DATE - ($${lostDaysIdx}::int * INTERVAL '1 day'))
      ${rangeClause}
    )
  `;
},

async getLostCustomersReportStats(
  salonId: string,
  filters: { start_date?: string; end_date?: string; search?: string; staff_ids?: string[]; lost_days?: number }
): Promise<LostCustomersReportStats> {
  const { where, saleJoin, values, nextIndex } = this._buildLostCustomersWhere(salonId, filters);
  let idx = nextIndex;
  const lostDaysIdx = idx++;
  const lostDaysValue = Math.max(1, Number(filters.lost_days ?? 90));

  const dateValues: any[] = [];
  let startDateIdx: number | null = null;
  let endDateIdx: number | null = null;
  if (filters.start_date) {
    startDateIdx = idx++;
    dateValues.push(filters.start_date);
  }
  if (filters.end_date) {
    endDateIdx = idx++;
    dateValues.push(filters.end_date);
  }

  const query = `
    ${this._LOST_CUSTOMERS_AGG(where, saleJoin, lostDaysIdx, startDateIdx, endDateIdx)}
    SELECT
      COUNT(*)::int AS total_lost_clients,
      COALESCE(SUM(total_spend), 0) AS total_spend_when_active
    FROM lost
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, lostDaysValue, ...dateValues]));
  const r = rows[0] ?? {};
  return {
    total_lost_clients: Number(r.total_lost_clients ?? 0),
    total_spend_when_active: Math.round(Number(r.total_spend_when_active ?? 0)),
  };
},

async getLostCustomersReportRows(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; search?: string; staff_ids?: string[];
    lost_days?: number; page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: LostCustomersReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, saleJoin, values, nextIndex } = this._buildLostCustomersWhere(salonId, filters);
  let idx = nextIndex;
  const lostDaysIdx = idx++;
  const lostDaysValue = Math.max(1, Number(filters.lost_days ?? 90));

  const dateValues: any[] = [];
  let startDateIdx: number | null = null;
  let endDateIdx: number | null = null;
  if (filters.start_date) {
    startDateIdx = idx++;
    dateValues.push(filters.start_date);
  }
  if (filters.end_date) {
    endDateIdx = idx++;
    dateValues.push(filters.end_date);
  }

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    ${this._LOST_CUSTOMERS_AGG(where, saleJoin, lostDaysIdx, startDateIdx, endDateIdx)}
    SELECT
      client_id, client_name, contact, visits, total_spend,
      first_visit, last_visit, days_since_last_visit,
      COUNT(*) OVER() AS total_count
    FROM lost
    ORDER BY last_visit ASC NULLS LAST, client_name ASC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, lostDaysValue, ...dateValues, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: LostCustomersReportRow[] = rows.map((row: any) => ({
    client_id: row.client_id,
    client_name: row.client_name,
    contact: row.contact,
    visits: Number(row.visits ?? 0),
    total_spend: Math.round(Number(row.total_spend ?? 0)),
    first_visit: row.first_visit,
    last_visit: row.last_visit,
    days_since_last_visit: Number(row.days_since_last_visit ?? 0),
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// ======================================================
// REFERRAL REPORT (independent report API)
// POST /api/report/referral — one row per referred client (a clients row
// carrying referred_by_client_id), joined back to the referrer. Reads
// clients/sales/referral_ledger directly, never the Appointment API.
//
// Two money columns that are easy to conflate:
//   revenue_generated — SUM of the REFERRED client's completed sales.
//   reward_earned     — what the REFERRER was actually credited, read from
//                       referral_ledger (source_type = 'referral_payout',
//                       source_id = the referred client). Reading the ledger
//                       rather than referral_config means a reward that never
//                       fired shows ₹0 instead of the configured amount.
// ======================================================

_buildReferralWhere(
  salonId: string,
  filters: { search?: string; staff_ids?: string[]; reward_status?: string }
): { where: string; values: any[]; nextIndex: number; staffIdsIdx: number | null } {
  // `c` = the referred client, `r` = the referrer.
  const values: any[] = [salonId];
  const where = ["c.salon_id = $1", "c.referred_by_client_id IS NOT NULL"];
  let idx = 2;
  let staffIdsIdx: number | null = null;

  if (filters.reward_status === "rewarded" || filters.reward_status === "pending") {
    // referral_reward_status is NULL until a code is linked and 'pending'
    // thereafter, so anything that isn't 'completed' counts as pending.
    where.push(
      filters.reward_status === "rewarded"
        ? `c.referral_reward_status = 'completed'`
        : `COALESCE(c.referral_reward_status, 'pending') <> 'completed'`
    );
  }
  if (filters.staff_ids && filters.staff_ids.length > 0) {
    // Staff who served the REFERRED client on any completed sale.
    staffIdsIdx = idx++;
    where.push(`EXISTS (
      SELECT 1 FROM sales s2
      JOIN sale_items si2 ON si2.sale_id = s2.id
      WHERE s2.client_id = c.id AND s2.status = 'completed'
        AND ${lineStaffIdsSql("si2", "s2.staff_id")} && $${staffIdsIdx}::uuid[]
    )`);
    values.push(filters.staff_ids);
  }
  if (filters.search?.trim()) {
    where.push(`(
      COALESCE(c.full_name, '') ILIKE $${idx}
      OR COALESCE(r.full_name, '') ILIKE $${idx}
      OR COALESCE(c.phone_number, '') ILIKE $${idx}
      OR COALESCE(r.referral_code, '') ILIKE $${idx}
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }

  return { where: where.join(" AND "), values, nextIndex: idx, staffIdsIdx };
},

// Shared aggregation CTE — one row per referral link. The date range filters
// on the referral date (when the referred client was created), which is the
// column the report is sorted and reported on.
_REFERRAL_AGG(where: string, startDateIdx: number | null, endDateIdx: number | null, staffIdsIdx: number | null = null): string {
  const rangeClause = startDateIdx
    ? `AND ((c.created_at AT TIME ZONE 'UTC') AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))::date >= $${startDateIdx}::date${
        endDateIdx ? ` AND ((c.created_at AT TIME ZONE 'UTC') AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))::date <= $${endDateIdx}::date` : ""
      }`
    : "";

  return `
    WITH referral_base AS (
      SELECT
        c.id   AS referred_client_id,
        r.id   AS referrer_client_id,
        COALESCE(NULLIF(TRIM(r.full_name), ''), 'Walk-in') AS referrer_name,
        COALESCE(NULLIF(TRIM(c.full_name), ''), 'Walk-in') AS referred_name,
        r.phone_number AS referrer_phone,
        c.phone_number AS referred_phone,
        -- clients.created_at is a naive timestamp (unlike sales.created_at,
        -- which is timestamptz), and the session runs at UTC — so it must be
        -- stamped AT TIME ZONE 'UTC' first to become an instant, then
        -- converted to IST. Converting directly would reinterpret the UTC
        -- wall-clock as IST and shift the date back by 5.5 hours.
        -- Emitted as TEXT ('YYYY-MM-DD'), not date: the pg driver has no
        -- parser registered for OID 1082, so a bare date value comes back as a JS
        -- Date at IST-shifted UTC ("...T18:30:00Z") and the frontend's
        -- new Date() would render it as the FOLLOWING day.
        TO_CHAR((c.created_at AT TIME ZONE 'UTC') AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'YYYY-MM-DD') AS referral_date,
        CASE WHEN c.referral_reward_status = 'completed' THEN 'rewarded' ELSE 'pending' END AS reward_status
      FROM clients c
      INNER JOIN clients r ON r.id = c.referred_by_client_id
      WHERE ${where}
      ${rangeClause}
    ),
    sale_agg AS (
      SELECT
        s.client_id,
        COUNT(*)::int AS total_visits,
        COALESCE(SUM(s.total_amount::numeric), 0) AS revenue_generated,
        -- Kept as TEXT for the same reason as referral_date above.
        MIN(TO_CHAR(s.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'YYYY-MM-DD')) AS first_visit
      FROM sales s
      WHERE s.status = 'completed'
        AND s.client_id IN (SELECT referred_client_id FROM referral_base)
      GROUP BY s.client_id
    ),
    reward_agg AS (
      -- Sum rather than pick one row: an adjustment written against the same
      -- referral must net off the original payout, not be ignored.
      SELECT source_id::uuid AS referred_client_id,
             COALESCE(SUM(amount::numeric), 0) AS reward_earned
      FROM referral_ledger
      WHERE source_type = 'referral_payout' AND source_id IS NOT NULL
      GROUP BY source_id
    ),
    -- The staff member on the referred client's most recent completed sale —
    -- "who is serving this referred customer", not every staff who ever did.
    -- When a staff filter is active, a row was only included because SOME
    -- sale matched that staff (see _buildReferralWhere's EXISTS check) — so
    -- the displayed name must come from that same matching sale, not just
    -- whichever sale happens to be most recent overall (which could be a
    -- different, unrelated staff member and contradict the filter).
    staff_pick AS (
      SELECT DISTINCT ON (s.client_id)
        s.client_id,
        COALESCE(${lineStaffNamesSql("si", "s.staff_id")}, '—') AS staff_name
      FROM sales s
      LEFT JOIN sale_items si ON si.sale_id = s.id
      WHERE s.status = 'completed'
        AND s.client_id IN (SELECT referred_client_id FROM referral_base)
        ${staffIdsIdx ? `AND ${lineStaffIdsSql("si", "s.staff_id")} && $${staffIdsIdx}::uuid[]` : ""}
      ORDER BY s.client_id, s.created_at DESC, jsonb_array_length(${coStaffJson("si")}) DESC
    ),
    referrals AS (
      SELECT
        b.*,
        COALESCE(sa.total_visits, 0)       AS total_visits,
        COALESCE(sa.revenue_generated, 0)  AS revenue_generated,
        sa.first_visit                     AS first_visit,
        GREATEST(COALESCE(ra.reward_earned, 0), 0) AS reward_earned,
        COALESCE(sp.staff_name, '—')       AS staff_name
      FROM referral_base b
      LEFT JOIN sale_agg   sa ON sa.client_id = b.referred_client_id
      LEFT JOIN reward_agg ra ON ra.referred_client_id = b.referred_client_id
      LEFT JOIN staff_pick sp ON sp.client_id = b.referred_client_id
    )
  `;
},

async getReferralReportStats(
  salonId: string,
  filters: { start_date?: string; end_date?: string; search?: string; staff_ids?: string[]; reward_status?: string }
): Promise<ReferralReportStats> {
  const { where, values, nextIndex, staffIdsIdx } = this._buildReferralWhere(salonId, filters);
  let idx = nextIndex;

  const dateValues: any[] = [];
  let startDateIdx: number | null = null;
  let endDateIdx: number | null = null;
  if (filters.start_date) {
    startDateIdx = idx++;
    dateValues.push(filters.start_date);
  }
  if (filters.end_date) {
    endDateIdx = idx++;
    dateValues.push(filters.end_date);
  }

  const query = `
    ${this._REFERRAL_AGG(where, startDateIdx, endDateIdx, staffIdsIdx)}
    SELECT
      COUNT(*)::int AS total_referrals,
      COUNT(*) FILTER (WHERE reward_status = 'rewarded')::int AS rewarded_referrals,
      COALESCE(SUM(revenue_generated), 0) AS total_revenue_generated,
      COALESCE(SUM(reward_earned), 0) AS total_reward_earned
    FROM referrals
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...dateValues]));
  const r = rows[0] ?? {};
  return {
    total_referrals: Number(r.total_referrals ?? 0),
    rewarded_referrals: Number(r.rewarded_referrals ?? 0),
    total_revenue_generated: Math.round(Number(r.total_revenue_generated ?? 0)),
    total_reward_earned: Math.round(Number(r.total_reward_earned ?? 0)),
  };
},

async getReferralReportRows(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; search?: string; staff_ids?: string[];
    reward_status?: string; page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: ReferralReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values, nextIndex, staffIdsIdx } = this._buildReferralWhere(salonId, filters);
  let idx = nextIndex;

  const dateValues: any[] = [];
  let startDateIdx: number | null = null;
  let endDateIdx: number | null = null;
  if (filters.start_date) {
    startDateIdx = idx++;
    dateValues.push(filters.start_date);
  }
  if (filters.end_date) {
    endDateIdx = idx++;
    dateValues.push(filters.end_date);
  }

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    ${this._REFERRAL_AGG(where, startDateIdx, endDateIdx, staffIdsIdx)}
    SELECT
      referred_client_id, referrer_client_id, referrer_name, referred_name,
      referrer_phone, referred_phone,
      referral_date, first_visit, total_visits, revenue_generated,
      reward_earned, reward_status, staff_name,
      COUNT(*) OVER() AS total_count
    FROM referrals
    ORDER BY referral_date DESC NULLS LAST, referrer_name ASC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...dateValues, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: ReferralReportRow[] = rows.map((row: any) => ({
    referred_client_id: row.referred_client_id,
    referrer_client_id: row.referrer_client_id,
    referrer_name: row.referrer_name,
    referred_name: row.referred_name,
    referrer_phone: row.referrer_phone,
    referred_phone: row.referred_phone,
    referral_date: row.referral_date,
    first_visit: row.first_visit,
    total_visits: Number(row.total_visits ?? 0),
    revenue_generated: Math.round(Number(row.revenue_generated ?? 0)),
    reward_earned: Math.round(Number(row.reward_earned ?? 0)),
    reward_status: row.reward_status === "rewarded" ? "rewarded" : "pending",
    staff_name: row.staff_name,
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// ======================================================
// CLIENT SOURCE REPORT (independent report API)
// POST /api/report/client-source — one row per client_source. Clients are
// counted by when they were created (IST date, same convention as the
// Referral report); visits and revenue are those clients' completed sales.
// ======================================================

async getClientSourceReportRows(
  salonId: string,
  filters: ClientSourceReportFilters
): Promise<ClientSourceReportRow[]> {
  const values: any[] = [salonId];
  const where = ["c.salon_id = $1", "c.is_active = true"];
  let idx = 2;

  // clients.created_at is a naive UTC timestamp — stamp it UTC, then convert to
  // IST, or the date shifts back 5.5 hours (see _REFERRAL_AGG).
  const istDate = `((c.created_at AT TIME ZONE 'UTC') AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))::date`;
  if (filters.start_date) { where.push(`${istDate} >= $${idx++}::date`); values.push(filters.start_date); }
  if (filters.end_date)   { where.push(`${istDate} <= $${idx++}::date`); values.push(filters.end_date); }

  const sourceExpr = `COALESCE(NULLIF(LOWER(TRIM(c.client_source)), ''), 'not_set')`;
  if (filters.sources && filters.sources.length > 0) {
    where.push(`${sourceExpr} = ANY($${idx++}::text[])`);
    values.push(filters.sources.map((s) => String(s).toLowerCase().trim()));
  }

  const { rows } = await safeQuery(() => pool.query(`
    WITH base AS (
      SELECT c.id, ${sourceExpr} AS source
      FROM clients c
      WHERE ${where.join(" AND ")}
    ),
    sale_agg AS (
      SELECT s.client_id,
             COUNT(*)::int AS visits,
             COALESCE(SUM(s.total_amount::numeric), 0) AS revenue
      FROM sales s
      WHERE s.status = 'completed'
        AND s.client_id IN (SELECT id FROM base)
      GROUP BY s.client_id
    )
    SELECT b.source,
           COUNT(*)::int AS clients,
           COALESCE(SUM(sa.visits), 0)::int AS total_visits,
           COALESCE(SUM(sa.revenue), 0) AS revenue
    FROM base b
    LEFT JOIN sale_agg sa ON sa.client_id = b.id
    GROUP BY b.source
    ORDER BY clients DESC, b.source ASC
  `, values));

  return rows.map((r: any) => ({
    source: r.source,
    clients: Number(r.clients ?? 0),
    total_visits: Number(r.total_visits ?? 0),
    revenue: Math.round(Number(r.revenue ?? 0)),
  }));
},

// ======================================================
// PAYMENT COLLECTION REPORT (independent report API)
// POST /api/report/payment-collection — one row per billed appointment,
// showing amount billed / collected / still due.
//
// Sourced from appointments + payments, NEVER from sales: `sales` has no
// due/paid column and no sales row exists at all until a bill is fully
// settled, so a sales-based query can structurally never see an unpaid
// balance. payments links via appointment_id (there is no sale_id column).
//
// THE critical rule: payments.due_amount is a cumulative snapshot of the
// balance remaining as of each row, so it is read from the LATEST row per
// appointment. SUMming it adds up the same shrinking debt repeatedly — on
// real data that overstated outstanding by 71% AND reported debt against 11
// bills the customers had already paid off in full. paid_amount is a genuine
// per-row delta, so that one IS SUMmed. Mixing the two up in either
// direction produces wrong money.
// ======================================================

_buildPaymentCollectionWhere(
  salonId: string,
  filters: { search?: string; staff_ids?: string[]; payment_statuses?: string[]; payment_methods?: string[]; home_service?: string }
): { where: string; values: any[]; nextIndex: number } {
  const values: any[] = [salonId];
  const where = [
    "a.salon_id = $1",
    "a.deleted_at IS NULL",
    // status is a PG enum, so cast to text before comparing against literals.
    "a.status::text NOT IN ('cancelled', 'deleted', 'no-show')",
  ];
  let idx = 2;
  const homeServiceCondition = homeServiceSql(filters.home_service);
  if (homeServiceCondition) where.push(homeServiceCondition);

  if (filters.staff_ids && filters.staff_ids.length > 0) {
    where.push(`${bookingStaffIdsSql("a")} && $${idx++}::uuid[]`);
    values.push(filters.staff_ids);
  }
  if (filters.search?.trim()) {
    where.push(`(
      COALESCE(c.full_name, '') ILIKE $${idx}
      OR COALESCE(c.client_code, '') ILIKE $${idx}
      OR COALESCE(c.phone_number, '') ILIKE $${idx}
      OR COALESCE(sl.invoice_number, '') ILIKE $${idx}
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }

  return { where: where.join(" AND "), values, nextIndex: idx };
},

// Shared aggregation CTE — one row per appointment that has at least one
// payment row. Filters that depend on the LATERAL's output (payment status,
// method, date) are applied in the outer SELECT, since they can't be
// referenced from inside the FROM clause that produces them.
_PAYMENT_COLLECTION_AGG(
  where: string,
  startDateIdx: number | null,
  endDateIdx: number | null,
  statusIdx: number | null,
  methodIdx: number | null
): string {
  // These filter the `collection` CTE's already-projected output columns, so
  // they reference payment_date/payment_status/payment_method — not the raw
  // LATERAL columns, which are no longer in scope at this point.
  //
  // payment_date is already IST-normalised 'YYYY-MM-DD' TEXT (see the CTE
  // below), and that format compares correctly against a date both
  // lexicographically and after a ::date cast, so filtering and display can
  // never disagree.
  const outer: string[] = [];
  if (startDateIdx) {
    outer.push(`payment_date::date >= $${startDateIdx}::date`);
    if (endDateIdx) outer.push(`payment_date::date <= $${endDateIdx}::date`);
  }
  // 'paid' vs 'partial' is derived from the latest row's remaining balance.
  if (statusIdx) {
    outer.push(`payment_status = ANY($${statusIdx}::text[])`);
  }
  // payment_method is free text with inconsistent casing in real data
  // ('cash' and 'Cash' both occur), so match case-insensitively.
  if (methodIdx) {
    outer.push(`LOWER(payment_method) = ANY($${methodIdx}::text[])`);
  }
  const outerWhere = outer.length ? `WHERE ${outer.join(" AND ")}` : "";

  return `
    WITH collection AS (
      SELECT
        a.id AS appointment_id,
        a.client_id,
        TO_CHAR((latest.created_at AT TIME ZONE 'UTC') AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'YYYY-MM-DD') AS payment_date,
        COALESCE(NULLIF(TRIM(c.full_name), ''), 'Walk-in') AS customer_name,
        COALESCE(NULLIF(TRIM(CONCAT(COALESCE(c.phone_country_code, ''), ' ', COALESCE(c.phone_number, ''))), ''), '—') AS contact,
        COALESCE(NULLIF(TRIM(sl.invoice_number), ''), '—') AS invoice_number,
        -- Bill total follows the Sales Summary report's convention exactly, so
        -- the same bill can never show two different totals across the two
        -- reports. Two cases, mirroring that report's two UNIONed sides:
        --   1. A sales row exists -> its stored total_amount IS the invoice.
        --   2. No sales row (every partially-paid bill, since a sale is only
        --      written once the balance clears) -> reconstruct from the
        --      appointment's line items using the same formula as
        --      _UNBILLED_APPOINTMENT_ROWS_CTE: (items - manual discount -
        --      membership discount), GST applied on that taxable base, plus
        --      extra charges. Falls back to the payment's net_amount only if
        --      the appointment has no items at all.
        corrected.total_amount AS total_amount,
        -- Same as Sales Summary: paid comes from the payment rows whenever the
        -- bill is tied to an appointment (always true here).
        COALESCE(agg.paid_amount, 0)   AS paid_amount,
        GREATEST(corrected.total_amount - COALESCE(agg.paid_amount, 0), 0) AS due_amount,
        COALESCE(NULLIF(TRIM(latest.payment_method), ''), '—') AS payment_method,
        CASE WHEN corrected.total_amount - COALESCE(agg.paid_amount, 0) > 0.5 THEN 'partial' ELSE 'paid' END AS payment_status,
        COALESCE(${bookingStaffNamesSql("a")}, '—') AS staff_name
      FROM appointments a
      LEFT JOIN clients c ON c.id = a.client_id
      LEFT JOIN sales   sl ON sl.appointment_id = a.id
      -- INNER, not LEFT: an appointment with no payment row at all is a
      -- never-paid "booked" appointment, which this report excludes by design.
      INNER JOIN LATERAL (
        SELECT p.net_amount, p.due_amount, p.payment_method, p.created_at,
               COALESCE(p.membership_discount_used, 0) AS membership_discount_used
        FROM payments p
        WHERE p.appointment_id = a.id
          AND p.status <> 'refunded'
        -- Tie-break on status when two rows share a created_at timestamp (it
        -- happens — a completing payment written in the same second as the
        -- partial it settles). Without this the winner is arbitrary and a
        -- fully-settled bill can surface the stale 'partial' row's balance,
        -- reporting money as owed that the customer already paid.
        ORDER BY p.created_at DESC, (p.status = 'completed') DESC, p.due_amount ASC
        LIMIT 1
      ) latest ON TRUE
      LEFT JOIN LATERAL (
        -- Additive, unlike due_amount above: each row's paid_amount is the
        -- money taken in that transaction. 'refunded' excluded to match the
        -- Appointment API's own FILTER predicates.
        SELECT COALESCE(SUM(p.paid_amount) FILTER (WHERE p.status IN ('completed', 'partial')), 0) AS paid_amount
        FROM payments p
        WHERE p.appointment_id = a.id
      ) agg ON TRUE
      -- Reconstructed bill total for appointments with no sales row, using the
      -- same formula as _UNBILLED_APPOINTMENT_ROWS_CTE so Sales Summary and
      -- this report agree on those bills too. Only read when sl.total_amount
      -- is NULL (see the COALESCE above).
      LEFT JOIN LATERAL (
        SELECT GREATEST(
          GREATEST(
            COALESCE(it.items_total, 0)
              - (CASE
                   WHEN a.discount_type = 'percentage'
                     THEN COALESCE(it.discountable_total, 0) * (COALESCE(a.discount_value, 0) / 100)
                   WHEN a.discount_applies_to IS NULL
                     THEN COALESCE(a.discount_value, 0)
                   ELSE LEAST(COALESCE(a.discount_value, 0), COALESCE(it.discountable_total, 0))
                 END)
              - COALESCE(latest.membership_discount_used, 0),
            0
          ) * (1 + COALESCE(a.gst_percent, 0) / 100)
            + COALESCE(a.ex_charges, 0)
            + COALESCE(a.travel_charge, 0) * (1 + COALESCE(a.gst_percent, 0) / 100)
            -- Tip is included here only because _UNBILLED_APPOINTMENT_ROWS_CTE
            -- includes it in its price, and matching that report exactly is
            -- the point. (Note the billed side differs: sales.total_amount
            -- excludes tip — an inconsistency that predates this report.)
            + COALESCE(a.tip_amount, 0),
          0
        ) AS price
        FROM (
          SELECT
            SUM(src.price * src.quantity) AS items_total,
            SUM(src.price * src.quantity) FILTER (
              WHERE CASE
                WHEN a.discount_applies_to IS NULL THEN src.item_type <> 'product'
                WHEN a.discount_applies_to @> '"bill"'::jsonb THEN TRUE
                ELSE a.discount_applies_to @> to_jsonb(
                  CASE WHEN src.item_type = 'package' THEN 'packages' ELSE src.item_type END
                )
              END
            ) AS discountable_total
          FROM (
            SELECT 'service' AS item_type,
                   COALESCE(NULLIF(svc.value->>'price', '')::numeric, 0) AS price,
                   COALESCE(NULLIF(svc.value->>'quantity', '')::numeric, 1) AS quantity
            FROM jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)
            UNION ALL
            SELECT 'package',
                   COALESCE(NULLIF(pkg.value->>'price', '')::numeric, 0),
                   COALESCE(NULLIF(pkg.value->>'quantity', '')::numeric, 1)
            FROM jsonb_array_elements(COALESCE(a.package_items, '[]'::jsonb)) AS pkg(value)
            UNION ALL
            SELECT 'product',
                   COALESCE(NULLIF(prod.value->>'price', '')::numeric, 0),
                   COALESCE(NULLIF(prod.value->>'quantity', '')::numeric, 1)
            FROM jsonb_array_elements(COALESCE(a.product_items, '[]'::jsonb)) AS prod(value)
            UNION ALL
            SELECT 'membership',
                   COALESCE(NULLIF(mem.value->>'price', '')::numeric, 0),
                   COALESCE(NULLIF(mem.value->>'quantity', '')::numeric, 1)
            FROM jsonb_array_elements(COALESCE(a.membership_items, '[]'::jsonb)) AS mem(value)
          ) src
        ) it
      ) unb ON TRUE
      -- The bill actually owed right now. sl.total_amount is a snapshot taken
      -- the moment the bill was first fully settled — editing a paid/partial
      -- appointment afterwards (add a service, bump a price) updates the
      -- appointment's own line items but nothing ever writes that change back
      -- onto the old sales row (salesRepository.update() is never called) or
      -- onto a fresh payments row (no payment has happened yet). So a
      -- reopened appointment (a.status = 'partial') must use the LIVE
      -- reconstruction from its current items instead of trusting the stale
      -- sales snapshot — otherwise the extra amount owed never surfaces here
      -- even though the calendar (which always computes live) already shows
      -- it. A currently-'paid' appointment has no such gap: its sales row IS
      -- the live truth, so it's used unchanged.
      LEFT JOIN LATERAL (
        SELECT COALESCE(
          CASE WHEN a.status::text = 'partial' THEN NULLIF(unb.price, 0) END,
          sl.total_amount::numeric,
          NULLIF(unb.price, 0),
          latest.net_amount,
          0
        ) AS total_amount
      ) corrected ON TRUE
      WHERE ${where}
    ),
    filtered AS (
      SELECT * FROM collection
      ${outerWhere}
    )
  `;
},

async getPaymentCollectionReportStats(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; search?: string; staff_ids?: string[];
    payment_statuses?: string[]; payment_methods?: string[];
  }
): Promise<PaymentCollectionReportStats> {
  const { where, values, nextIndex } = this._buildPaymentCollectionWhere(salonId, filters);
  let idx = nextIndex;

  const extraValues: any[] = [];
  let startDateIdx: number | null = null;
  let endDateIdx: number | null = null;
  let statusIdx: number | null = null;
  let methodIdx: number | null = null;
  if (filters.start_date) { startDateIdx = idx++; extraValues.push(filters.start_date); }
  if (filters.end_date)   { endDateIdx   = idx++; extraValues.push(filters.end_date); }
  if (filters.payment_statuses?.length) { statusIdx = idx++; extraValues.push(filters.payment_statuses); }
  if (filters.payment_methods?.length)  { methodIdx = idx++; extraValues.push(filters.payment_methods.map(m => m.toLowerCase())); }

  const query = `
    ${this._PAYMENT_COLLECTION_AGG(where, startDateIdx, endDateIdx, statusIdx, methodIdx)}
    SELECT
      -- Every "pending" figure counts only rows that still owe money, which
      -- is what each card's name promises, even though the table also lists
      -- fully-paid rows.
      COALESCE(SUM(due_amount) FILTER (WHERE due_amount > 0), 0) AS total_pending_amount,
      COUNT(*) FILTER (WHERE due_amount > 0)::int               AS total_pending_transactions,
      COUNT(DISTINCT client_id) FILTER (WHERE due_amount > 0 AND client_id IS NOT NULL)::int AS total_customers_with_due,
      MIN(payment_date) FILTER (WHERE due_amount > 0)           AS oldest_pending_payment_date,
      COALESCE(SUM(total_amount), 0)                            AS total_billed,
      COALESCE(SUM(paid_amount), 0)                             AS total_collected
    FROM filtered
  `;

  // Collected-by-method breakdown: filtered's own paid_amount/payment_method
  // are the LATEST payment row's method against the appointment's whole
  // cumulative paid total, so grouping that directly would misattribute
  // money paid via an earlier, different method. Instead sum each actual
  // payment transaction by its own method, scoped to the same filtered
  // appointment set — but the method/date filters must be re-applied here
  // directly against the transaction (not inherited from `filtered`, whose
  // method/date columns reflect only the LATEST row). Without this, choosing
  // "Cash" in the Payment Method filter would keep every appointment whose
  // latest transaction happened to be cash, then sum ALL of that
  // appointment's transactions (including any earlier, non-cash ones),
  // leaving the "Total Paid" card unchanged by the filter.
  const methodExtra: string[] = [];
  if (startDateIdx) {
    methodExtra.push(`TO_CHAR((p.created_at AT TIME ZONE 'UTC') AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'YYYY-MM-DD')::date >= $${startDateIdx}::date`);
    if (endDateIdx) methodExtra.push(`TO_CHAR((p.created_at AT TIME ZONE 'UTC') AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'YYYY-MM-DD')::date <= $${endDateIdx}::date`);
  }
  if (methodIdx) methodExtra.push(`LOWER(TRIM(p.payment_method)) = ANY($${methodIdx}::text[])`);
  const methodExtraWhere = methodExtra.length ? `AND ${methodExtra.join(" AND ")}` : "";

  const methodQuery = `
    ${this._PAYMENT_COLLECTION_AGG(where, startDateIdx, endDateIdx, statusIdx, methodIdx)}
    SELECT
      COALESCE(NULLIF(TRIM(p.payment_method), ''), '—') AS payment_method,
      COALESCE(SUM(p.paid_amount) FILTER (WHERE p.status IN ('completed', 'partial')), 0) AS amount
    FROM filtered f
    JOIN payments p ON p.appointment_id = f.appointment_id AND p.status <> 'refunded'
    WHERE TRUE ${methodExtraWhere}
    GROUP BY 1
    HAVING COALESCE(SUM(p.paid_amount) FILTER (WHERE p.status IN ('completed', 'partial')), 0) > 0
    ORDER BY amount DESC
  `;

  const [{ rows }, { rows: methodRows }] = await Promise.all([
    safeQuery(() => pool.query(query, [...values, ...extraValues])),
    safeQuery(() => pool.query(methodQuery, [...values, ...extraValues])),
  ]);
  const r = rows[0] ?? {};
  const totalPending = Math.round(Number(r.total_pending_amount ?? 0));
  const pendingTxns = Number(r.total_pending_transactions ?? 0);
  const collectedByMethod = methodRows.map((m: any) => ({
    method: m.payment_method,
    amount: Math.round(Number(m.amount ?? 0)),
  }));
  // E-wallet top-ups are money collected but belong to no bill, so they are listed under their own labels and only
  // when no bill-level filter (search, staff, status, home service) is narrowing the report.
  const billFiltered = !!(filters.search?.trim() || filters.staff_ids?.length || filters.payment_statuses?.length || (filters as { home_service?: string }).home_service);
  if (!billFiltered) {
    const topups = await listTopups(salonId, {
      start_date: filters.start_date, end_date: filters.end_date,
      methods: filters.payment_methods?.map((m) => m.toLowerCase()),
    });
    const byMethod = new Map<string, number>();
    const builtIn: Record<string, string> = { cash: "Cash", card: "Card", upi: "UPI" };
    // Top-ups and gift card sales each get their own line per method.
    for (const t of topups) {
      const label = `${t.source} (${builtIn[t.payment_method] ?? t.payment_method})`;
      byMethod.set(label, (byMethod.get(label) ?? 0) + t.amount);
    }
    for (const [method, amount] of byMethod) {
      collectedByMethod.push({ method, amount: Math.round(amount) });
    }
  }
  return {
    total_pending_amount: totalPending,
    total_pending_transactions: pendingTxns,
    total_customers_with_due: Number(r.total_customers_with_due ?? 0),
    // Guarded against divide-by-zero when nothing is outstanding.
    average_pending_amount: pendingTxns > 0 ? Math.round(totalPending / pendingTxns) : 0,
    oldest_pending_payment_date: r.oldest_pending_payment_date ?? null,
    total_billed: Math.round(Number(r.total_billed ?? 0)),
    // Kept consistent with collected_by_method (both transaction-level and
    // both honoring the method filter), rather than filtered.paid_amount
    // which is the appointment's whole cumulative total regardless of method.
    total_collected: collectedByMethod.reduce((sum, m) => sum + m.amount, 0),
    collected_by_method: collectedByMethod,
  };
},

async getPaymentCollectionReportRows(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; search?: string; staff_ids?: string[];
    payment_statuses?: string[]; payment_methods?: string[];
    page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: PaymentCollectionReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values, nextIndex } = this._buildPaymentCollectionWhere(salonId, filters);
  let idx = nextIndex;

  const extraValues: any[] = [];
  let startDateIdx: number | null = null;
  let endDateIdx: number | null = null;
  let statusIdx: number | null = null;
  let methodIdx: number | null = null;
  if (filters.start_date) { startDateIdx = idx++; extraValues.push(filters.start_date); }
  if (filters.end_date)   { endDateIdx   = idx++; extraValues.push(filters.end_date); }
  if (filters.payment_statuses?.length) { statusIdx = idx++; extraValues.push(filters.payment_statuses); }
  if (filters.payment_methods?.length)  { methodIdx = idx++; extraValues.push(filters.payment_methods.map(m => m.toLowerCase())); }

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    ${this._PAYMENT_COLLECTION_AGG(where, startDateIdx, endDateIdx, statusIdx, methodIdx)}
    SELECT
      appointment_id, client_id, payment_date, customer_name, contact,
      invoice_number, total_amount, paid_amount, due_amount,
      payment_method, payment_status, staff_name,
      cp.coupon_code, cp.coupon_discount_amount,
      COUNT(*) OVER() AS total_count
    FROM filtered
    -- The coupon on the bill, if any: shown beside the payment, never counted as money collected.
    LEFT JOIN LATERAL (
      SELECT NULLIF(TRIM(s.coupon_code), '') AS coupon_code, COALESCE(s.coupon_discount_amount, 0) AS coupon_discount_amount
      FROM sales s
      WHERE s.appointment_id = filtered.appointment_id AND s.salon_id = $1
      ORDER BY s.created_at DESC LIMIT 1
    ) cp ON true
    -- Invoice-wise descending, so the newest invoices lead.
    ORDER BY invoice_number DESC NULLS LAST, payment_date DESC NULLS LAST, due_amount DESC, customer_name ASC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...extraValues, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: PaymentCollectionReportRow[] = rows.map((row: any) => ({
    appointment_id: row.appointment_id,
    client_id: row.client_id,
    payment_date: row.payment_date,
    customer_name: row.customer_name,
    contact: row.contact,
    invoice_number: row.invoice_number,
    total_amount: Math.round(Number(row.total_amount ?? 0)),
    paid_amount: Math.round(Number(row.paid_amount ?? 0)),
    due_amount: Math.round(Number(row.due_amount ?? 0)),
    payment_method: row.payment_method,
    payment_status: row.payment_status === "partial" ? "partial" : "paid",
    staff_name: row.staff_name,
    coupon_code: row.coupon_code ?? null,
    coupon_discount_amount: Number(row.coupon_discount_amount ?? 0),
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// Filter dropdown options for the Payment Collection report. Built from the
// salon's entire payment history, NOT from the rows currently on screen — a
// method that only occurs on page 3 must still be selectable from page 1.
// Payment method is free text with inconsistent casing in real data ('cash'
// and 'Cash' both occur, alongside combos like 'Cash+UPI'), so values are
// de-duplicated on their lowercased form — which is also what the report's
// method filter matches on — while showing the nicest-cased label found.
async getPaymentCollectionFiltersAvailable(salonId: string): Promise<PaymentCollectionFiltersAvailable> {
  const { rows: methodRows } = await safeQuery(() => pool.query(
    `WITH latest AS (
       -- Same row set the report itself builds: the latest payment row per
       -- non-cancelled appointment. Scoped this way so every option offered
       -- actually matches rows — sourcing from all payments would list
       -- methods that only occur on cancelled appointments and always
       -- return an empty table when selected.
       SELECT DISTINCT ON (a.id) TRIM(p.payment_method) AS method
       FROM appointments a
       JOIN payments p ON p.appointment_id = a.id AND p.status <> 'refunded'
       WHERE a.salon_id = $1
         AND a.deleted_at IS NULL
         AND a.status::text NOT IN ('cancelled', 'deleted', 'no-show')
       ORDER BY a.id, p.created_at DESC
     )
     SELECT DISTINCT ON (LOWER(method))
       LOWER(method) AS id,
       method        AS label
     FROM latest
     WHERE NULLIF(method, '') IS NOT NULL
     -- Prefer the capitalised spelling ('Cash' over 'cash') for the label:
     -- within one lowercased group, uppercase letters sort before lowercase
     -- in C collation, but to be collation-independent pick the variant whose
     -- first character is uppercase.
     ORDER BY LOWER(method) ASC, (LEFT(method, 1) = UPPER(LEFT(method, 1))) DESC, method ASC`,
    [salonId]
  ));

  // Staff scoped to those who actually appear on a billed appointment, not
  // the whole roster — same convention as getSalesSummaryFiltersAvailable.
  const { rows: staffRows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT st.id,
       TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))) AS label
     FROM appointments a
     JOIN staff st ON st.id = ANY(${bookingStaffIdsSql("a")})
     WHERE a.salon_id = $1
       AND a.deleted_at IS NULL
       AND a.status::text NOT IN ('cancelled', 'deleted', 'no-show')
       AND EXISTS (SELECT 1 FROM payments p WHERE p.appointment_id = a.id AND p.status <> 'refunded')
     ORDER BY label ASC`,
    [salonId]
  ));

  return {
    payment_methods: methodRows
      .filter((r: any) => r.id && r.label)
      .map((r: any) => ({ id: r.id, label: r.label })),
    staff: staffRows
      .filter((r: any) => r.label)
      .map((r: any) => ({ id: String(r.id), label: r.label })),
  };
},

// Powers the Payment Collection report's Graph page — Pending/Collected
// trend, same day/week/month bucketing as getSalesSummaryReportChart.
// Reuses the same `filtered` CTE the table/stats already build on, so the
// graph can never disagree with them about what's pending vs collected.
async getPaymentCollectionChartTrend(
  salonId: string,
  filters: PaymentCollectionChartFilters,
  granularity: "day" | "week" | "month" = "day"
): Promise<{ date: string; pending: number; collected: number }[]> {
  const { where, values, nextIndex } = this._buildPaymentCollectionWhere(salonId, filters);
  let idx = nextIndex;
  const extraValues: any[] = [];
  let startDateIdx: number | null = null;
  let endDateIdx: number | null = null;
  let statusIdx: number | null = null;
  let methodIdx: number | null = null;
  if (filters.start_date) { startDateIdx = idx++; extraValues.push(filters.start_date); }
  if (filters.end_date)   { endDateIdx   = idx++; extraValues.push(filters.end_date); }
  if (filters.payment_statuses?.length) { statusIdx = idx++; extraValues.push(filters.payment_statuses); }
  if (filters.payment_methods?.length)  { methodIdx = idx++; extraValues.push(filters.payment_methods.map(m => m.toLowerCase())); }

  // payment_date is already IST-normalised 'YYYY-MM-DD' text (see
  // _PAYMENT_COLLECTION_AGG) — cast to date before bucketing by week/month.
  const dayExpr = granularity === "month"
    ? `TO_CHAR(date_trunc('month', payment_date::date), 'YYYY-MM-DD')`
    : granularity === "week"
    ? `TO_CHAR(date_trunc('week', payment_date::date), 'YYYY-MM-DD')`
    : `payment_date`;

  const query = `
    ${this._PAYMENT_COLLECTION_AGG(where, startDateIdx, endDateIdx, statusIdx, methodIdx)}
    SELECT
      ${dayExpr} AS day,
      COALESCE(SUM(due_amount) FILTER (WHERE due_amount > 0), 0) AS pending,
      COALESCE(SUM(paid_amount), 0) AS collected
    FROM filtered
    WHERE payment_date IS NOT NULL
    GROUP BY day
    ORDER BY day ASC
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...extraValues]));
  return rows.map((r: any) => ({
    date: String(r.day),
    pending: Math.round(Number(r.pending ?? 0)),
    collected: Math.round(Number(r.collected ?? 0)),
  }));
},

// Paid vs Partial bill split for the graph page's pie chart — same
// vocabulary as the report's own Payment Status filter, grouped instead of
// filtered.
async getPaymentCollectionByStatus(
  salonId: string,
  filters: PaymentCollectionChartFilters
): Promise<{ status: string; amount: number }[]> {
  const { where, values, nextIndex } = this._buildPaymentCollectionWhere(salonId, filters);
  let idx = nextIndex;
  const extraValues: any[] = [];
  let startDateIdx: number | null = null;
  let endDateIdx: number | null = null;
  let statusIdx: number | null = null;
  let methodIdx: number | null = null;
  if (filters.start_date) { startDateIdx = idx++; extraValues.push(filters.start_date); }
  if (filters.end_date)   { endDateIdx   = idx++; extraValues.push(filters.end_date); }
  if (filters.payment_statuses?.length) { statusIdx = idx++; extraValues.push(filters.payment_statuses); }
  if (filters.payment_methods?.length)  { methodIdx = idx++; extraValues.push(filters.payment_methods.map(m => m.toLowerCase())); }

  const query = `
    ${this._PAYMENT_COLLECTION_AGG(where, startDateIdx, endDateIdx, statusIdx, methodIdx)}
    SELECT payment_status AS status, COALESCE(SUM(total_amount), 0) AS amount
    FROM filtered
    GROUP BY payment_status
    ORDER BY amount DESC
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...extraValues]));
  return rows.map((r: any) => ({
    status: String(r.status),
    amount: Math.round(Number(r.amount ?? 0)),
  }));
},

// Top Staff by Pending Amount — same due_amount > 0 scope the "pending"
// stat cards use.
async getPaymentCollectionTopStaffPending(
  salonId: string,
  filters: PaymentCollectionChartFilters,
  limit: number = 5
): Promise<{ staff_name: string; amount: number }[]> {
  const { where, values, nextIndex } = this._buildPaymentCollectionWhere(salonId, filters);
  let idx = nextIndex;
  const extraValues: any[] = [];
  let startDateIdx: number | null = null;
  let endDateIdx: number | null = null;
  let statusIdx: number | null = null;
  let methodIdx: number | null = null;
  if (filters.start_date) { startDateIdx = idx++; extraValues.push(filters.start_date); }
  if (filters.end_date)   { endDateIdx   = idx++; extraValues.push(filters.end_date); }
  if (filters.payment_statuses?.length) { statusIdx = idx++; extraValues.push(filters.payment_statuses); }
  if (filters.payment_methods?.length)  { methodIdx = idx++; extraValues.push(filters.payment_methods.map(m => m.toLowerCase())); }
  const limitIdx = idx;

  const query = `
    ${this._PAYMENT_COLLECTION_AGG(where, startDateIdx, endDateIdx, statusIdx, methodIdx)}
    SELECT
      CASE WHEN share.is_shared
        THEN COALESCE((SELECT NULLIF(TRIM(CONCAT_WS(' ', p.first_name, p.last_name)), '') FROM staff p WHERE p.id = share.staff_id), '—')
        ELSE filtered.staff_name END AS staff_name,
      COALESCE(SUM(filtered.due_amount * share.fraction), 0) AS amount
    FROM filtered
    CROSS JOIN LATERAL ${bookingSharesSql("filtered.appointment_id")} share
    WHERE filtered.due_amount > 0
    GROUP BY 1
    ORDER BY amount DESC
    LIMIT $${limitIdx}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...extraValues, limit]));
  return rows.map((r: any) => ({
    staff_name: r.staff_name?.trim() || "Unknown",
    amount: Math.round(Number(r.amount ?? 0)),
  }));
},

// Top Clients by Due Amount — the report's own "Clients With Due Amount"
// stat card broken down per client instead of just counted.
async getPaymentCollectionTopClientsDue(
  salonId: string,
  filters: PaymentCollectionChartFilters,
  limit: number = 5
): Promise<{ client_id: string | null; customer_name: string; amount: number }[]> {
  const { where, values, nextIndex } = this._buildPaymentCollectionWhere(salonId, filters);
  let idx = nextIndex;
  const extraValues: any[] = [];
  let startDateIdx: number | null = null;
  let endDateIdx: number | null = null;
  let statusIdx: number | null = null;
  let methodIdx: number | null = null;
  if (filters.start_date) { startDateIdx = idx++; extraValues.push(filters.start_date); }
  if (filters.end_date)   { endDateIdx   = idx++; extraValues.push(filters.end_date); }
  if (filters.payment_statuses?.length) { statusIdx = idx++; extraValues.push(filters.payment_statuses); }
  if (filters.payment_methods?.length)  { methodIdx = idx++; extraValues.push(filters.payment_methods.map(m => m.toLowerCase())); }
  const limitIdx = idx;

  const query = `
    ${this._PAYMENT_COLLECTION_AGG(where, startDateIdx, endDateIdx, statusIdx, methodIdx)}
    SELECT client_id, customer_name, COALESCE(SUM(due_amount), 0) AS amount
    FROM filtered
    WHERE due_amount > 0
    GROUP BY client_id, customer_name
    ORDER BY amount DESC
    LIMIT $${limitIdx}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...extraValues, limit]));
  return rows.map((r: any) => ({
    client_id: r.client_id ? String(r.client_id) : null,
    customer_name: String(r.customer_name ?? "Walk-in"),
    amount: Math.round(Number(r.amount ?? 0)),
  }));
},

// ======================================================
// PENDING PAYMENT REPORT (independent report API)
// POST /api/report/pending-payment — one row per bill still carrying a due
// balance (partial or unpaid). Reads appointments + payments directly, never
// sales, for the same reason as Payment Collection above. Shares that
// report's _buildPaymentCollectionWhere/_PAYMENT_COLLECTION_AGG so the two
// reports can never disagree on what a given bill's due/paid amounts are —
// this one just narrows to due_amount > 0.
// ======================================================

async getPendingPaymentReportStats(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; search?: string; staff_ids?: string[];
    payment_methods?: string[]; home_service?: string;
  }
): Promise<PendingPaymentReportStats> {
  const { where, values, nextIndex } = this._buildPaymentCollectionWhere(salonId, filters);
  let idx = nextIndex;

  const extraValues: any[] = [];
  let startDateIdx: number | null = null;
  let endDateIdx: number | null = null;
  let methodIdx: number | null = null;
  if (filters.start_date) { startDateIdx = idx++; extraValues.push(filters.start_date); }
  if (filters.end_date)   { endDateIdx   = idx++; extraValues.push(filters.end_date); }
  if (filters.payment_methods?.length) { methodIdx = idx++; extraValues.push(filters.payment_methods.map(m => m.toLowerCase())); }

  const query = `
    ${this._PAYMENT_COLLECTION_AGG(where, startDateIdx, endDateIdx, null, methodIdx)}
    SELECT
      COALESCE(SUM(due_amount), 0)     AS total_pending_amount,
      COUNT(*)::int                    AS total_pending_transactions,
      COUNT(DISTINCT client_id) FILTER (WHERE client_id IS NOT NULL)::int AS total_customers_with_due,
      MIN(payment_date)                AS oldest_pending_payment_date
    FROM filtered
    WHERE due_amount > 0
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...extraValues]));
  const r = rows[0] ?? {};
  const totalPending = Math.round(Number(r.total_pending_amount ?? 0));
  const pendingTxns = Number(r.total_pending_transactions ?? 0);
  return {
    total_pending_amount: totalPending,
    total_pending_transactions: pendingTxns,
    total_customers_with_due: Number(r.total_customers_with_due ?? 0),
    average_pending_amount: pendingTxns > 0 ? Math.round(totalPending / pendingTxns) : 0,
    oldest_pending_payment_date: r.oldest_pending_payment_date ?? null,
  };
},

async getPendingPaymentReportRows(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; search?: string; staff_ids?: string[];
    payment_methods?: string[]; home_service?: string; page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: PendingPaymentReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values, nextIndex } = this._buildPaymentCollectionWhere(salonId, filters);
  let idx = nextIndex;

  const extraValues: any[] = [];
  let startDateIdx: number | null = null;
  let endDateIdx: number | null = null;
  let methodIdx: number | null = null;
  if (filters.start_date) { startDateIdx = idx++; extraValues.push(filters.start_date); }
  if (filters.end_date)   { endDateIdx   = idx++; extraValues.push(filters.end_date); }
  if (filters.payment_methods?.length) { methodIdx = idx++; extraValues.push(filters.payment_methods.map(m => m.toLowerCase())); }

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    ${this._PAYMENT_COLLECTION_AGG(where, startDateIdx, endDateIdx, null, methodIdx)}
    SELECT
      appointment_id, client_id, payment_date, customer_name, contact,
      invoice_number, total_amount, paid_amount, due_amount,
      payment_method, staff_name,
      GREATEST(0, (CURRENT_DATE - payment_date::date))::int AS days_pending,
      COUNT(*) OVER() AS total_count
    FROM filtered
    WHERE due_amount > 0
    ORDER BY due_amount DESC, payment_date ASC NULLS LAST, customer_name ASC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...extraValues, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: PendingPaymentReportRow[] = rows.map((row: any) => ({
    appointment_id: row.appointment_id,
    client_id: row.client_id,
    bill_date: row.payment_date,
    customer_name: row.customer_name,
    contact: row.contact,
    invoice_number: row.invoice_number,
    total_amount: Math.round(Number(row.total_amount ?? 0)),
    paid_amount: Math.round(Number(row.paid_amount ?? 0)),
    due_amount: Math.round(Number(row.due_amount ?? 0)),
    payment_method: row.payment_method,
    staff_name: row.staff_name,
    days_pending: Number(row.days_pending ?? 0),
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// Filter dropdown options for the Pending Payment report — scoped to bills
// that currently carry a due balance, so a method/staff that only ever
// shows up on fully-paid bills is never offered (it would return an empty
// table if selected). Same de-duplication convention as
// getPaymentCollectionFiltersAvailable.
async getPendingPaymentFiltersAvailable(salonId: string): Promise<PendingPaymentFiltersAvailable> {
  const { rows: methodRows } = await safeQuery(() => pool.query(
    `WITH latest AS (
       SELECT DISTINCT ON (a.id) TRIM(p.payment_method) AS method, p.due_amount
       FROM appointments a
       JOIN payments p ON p.appointment_id = a.id AND p.status <> 'refunded'
       WHERE a.salon_id = $1
         AND a.deleted_at IS NULL
         AND a.status::text NOT IN ('cancelled', 'deleted', 'no-show')
       ORDER BY a.id, p.created_at DESC
     )
     SELECT DISTINCT ON (LOWER(method))
       LOWER(method) AS id,
       method        AS label
     FROM latest
     WHERE NULLIF(method, '') IS NOT NULL AND due_amount > 0
     ORDER BY LOWER(method) ASC, (LEFT(method, 1) = UPPER(LEFT(method, 1))) DESC, method ASC`,
    [salonId]
  ));

  const { rows: staffRows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT st.id,
       TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))) AS label
     FROM appointments a
     JOIN staff st ON st.id = ANY(${bookingStaffIdsSql("a")})
     WHERE a.salon_id = $1
       AND a.deleted_at IS NULL
       AND a.status::text NOT IN ('cancelled', 'deleted', 'no-show')
       AND EXISTS (
         SELECT 1 FROM payments p
         WHERE p.appointment_id = a.id AND p.status <> 'refunded' AND p.due_amount > 0
       )
     ORDER BY label ASC`,
    [salonId]
  ));

  return {
    payment_methods: methodRows
      .filter((r: any) => r.id && r.label)
      .map((r: any) => ({ id: r.id, label: r.label })),
    staff: staffRows
      .filter((r: any) => r.label)
      .map((r: any) => ({ id: String(r.id), label: r.label })),
  };
},

// ======================================================
// CASH MANAGEMENT REPORT (independent report API)
// POST /api/report/cash-management — one row per cash counter session.
// Reads cash_management directly (never the cash-management module's own
// service/repository) joined to users for opener/closer names, same
// independence convention every other report in this file follows.
// ======================================================

// Shared WHERE clause builder — date range is on opened_at (matches the
// cash-management module's own listCounters filter, so "This Month" means
// the same thing here as it does on the operational Cash Management page).
_buildCashManagementWhere(
  salonId: string,
  filters: { start_date?: string; end_date?: string; search?: string; statuses?: string[] }
): { where: string; values: any[]; nextIndex: number } {
  const values: any[] = [salonId];
  const where: string[] = ["cm.salon_id = $1"];
  let idx = 2;

  if (filters.start_date) {
    where.push(`DATE(cm.opened_at) >= $${idx++}::date`);
    values.push(filters.start_date);
  }
  if (filters.end_date) {
    where.push(`DATE(cm.opened_at) <= $${idx++}::date`);
    values.push(filters.end_date);
  }
  if (filters.statuses?.length) {
    where.push(`cm.status = ANY($${idx++})`);
    values.push(filters.statuses);
  }
  if (filters.search) {
    where.push(`(
      COALESCE(ou.full_name, TRIM(COALESCE(ou.first_name, '') || ' ' || COALESCE(ou.last_name, ''))) ILIKE $${idx}
      OR COALESCE(cu.full_name, TRIM(COALESCE(cu.first_name, '') || ' ' || COALESCE(cu.last_name, ''))) ILIKE $${idx}
      OR COALESCE(cm.remarks, '') ILIKE $${idx}
    )`);
    values.push(`%${filters.search}%`);
    idx += 1;
  }

  return { where: where.join(" AND "), values, nextIndex: idx };
},

_CASH_MANAGEMENT_JOIN(): string {
  return `
    FROM cash_management cm
    LEFT JOIN users ou ON ou.id = cm.created_by
    LEFT JOIN users cu ON cu.id = cm.closed_by
  `;
},

async getCashManagementReportStats(
  salonId: string,
  filters: { start_date?: string; end_date?: string; search?: string; statuses?: string[] }
): Promise<CashManagementReportStats> {
  const { where, values } = this._buildCashManagementWhere(salonId, filters);

  const query = `
    SELECT
      COALESCE(SUM(cm.opening_balance), 0)         AS total_opening_balance,
      COALESCE(SUM(cm.cash_revenue), 0)             AS total_cash_revenue,
      COALESCE(SUM(cm.cash_expense), 0)             AS total_cash_expense,
      COALESCE(SUM(cm.closing_balance), 0)          AS total_closing_balance,
      COALESCE(SUM(cm.reconciliation_amount), 0)    AS total_reconciliation_amount,
      COUNT(*)::int                                 AS total_sessions,
      COUNT(*) FILTER (WHERE cm.status = 'open')::int   AS open_sessions,
      COUNT(*) FILTER (WHERE cm.status = 'closed')::int AS closed_sessions
    ${this._CASH_MANAGEMENT_JOIN()}
    WHERE ${where}
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  const r = rows[0] ?? {};
  return {
    total_opening_balance: Math.round(Number(r.total_opening_balance ?? 0)),
    total_cash_revenue: Math.round(Number(r.total_cash_revenue ?? 0)),
    total_cash_expense: Math.round(Number(r.total_cash_expense ?? 0)),
    total_closing_balance: Math.round(Number(r.total_closing_balance ?? 0)),
    total_reconciliation_amount: Math.round(Number(r.total_reconciliation_amount ?? 0)),
    total_sessions: Number(r.total_sessions ?? 0),
    open_sessions: Number(r.open_sessions ?? 0),
    closed_sessions: Number(r.closed_sessions ?? 0),
  };
},

async getCashManagementReportRows(
  salonId: string,
  filters: CashManagementReportFilters
): Promise<{
  items: CashManagementReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values, nextIndex } = this._buildCashManagementWhere(salonId, filters);
  let idx = nextIndex;

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    SELECT
      cm.id, cm.status, cm.opening_balance, cm.cash_revenue, cm.cash_expense,
      cm.closing_balance, cm.in_store_cash, cm.reconciliation_amount, cm.remarks,
      cm.opened_at, cm.closed_at,
      COALESCE(ou.full_name, TRIM(COALESCE(ou.first_name, '') || ' ' || COALESCE(ou.last_name, ''))) AS opened_by,
      COALESCE(cu.full_name, TRIM(COALESCE(cu.first_name, '') || ' ' || COALESCE(cu.last_name, ''))) AS closed_by,
      COUNT(*) OVER() AS total_count
    ${this._CASH_MANAGEMENT_JOIN()}
    WHERE ${where}
    ORDER BY cm.opened_at DESC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: CashManagementReportRow[] = rows.map((row: any) => ({
    id: row.id,
    status: row.status === "open" ? "open" : "closed",
    opening_balance: Math.round(Number(row.opening_balance ?? 0)),
    cash_revenue: Math.round(Number(row.cash_revenue ?? 0)),
    cash_expense: Math.round(Number(row.cash_expense ?? 0)),
    closing_balance: Math.round(Number(row.closing_balance ?? 0)),
    in_store_cash: row.in_store_cash === null ? null : Math.round(Number(row.in_store_cash)),
    reconciliation_amount: row.reconciliation_amount === null ? null : Math.round(Number(row.reconciliation_amount)),
    remarks: row.remarks,
    opened_at: row.opened_at,
    closed_at: row.closed_at,
    opened_by: row.opened_by || "System",
    closed_by: row.closed_by,
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

async getCashManagementFiltersAvailable(): Promise<CashManagementFiltersAvailable> {
  // Fixed two-value vocabulary (cash_management.status is open/closed) — no
  // DB lookup needed, unlike Payment Collection's free-text payment_method.
  return {
    status: [
      { id: "open", label: "Open" },
      { id: "closed", label: "Closed" },
    ],
  };
},

// Powers the Cash Management report's Graph page — Revenue/Expense/Closing
// Balance trend, same day/week/month bucketing as getSalesSummaryReportChart.
// cm.opened_at is bucketed with a plain ::date cast, matching
// _buildCashManagementWhere's own DATE(cm.opened_at) filter exactly (no IST
// zone conversion anywhere else in this report, so the graph must not
// introduce one either or its buckets could disagree with the table's own
// date filter by a day).
async getCashManagementChartTrend(
  salonId: string,
  filters: CashManagementChartFilters,
  granularity: "day" | "week" | "month" = "day"
): Promise<{ date: string; revenue: number; expense: number; closing: number }[]> {
  const { where, values } = this._buildCashManagementWhere(salonId, filters);
  const dayExpr = granularity === "month"
    ? `TO_CHAR(date_trunc('month', cm.opened_at::date), 'YYYY-MM-DD')`
    : granularity === "week"
    ? `TO_CHAR(date_trunc('week', cm.opened_at::date), 'YYYY-MM-DD')`
    : `TO_CHAR(cm.opened_at::date, 'YYYY-MM-DD')`;

  const query = `
    SELECT
      ${dayExpr} AS day,
      COALESCE(SUM(cm.cash_revenue), 0) AS revenue,
      COALESCE(SUM(cm.cash_expense), 0) AS expense,
      COALESCE(SUM(cm.closing_balance), 0) AS closing
    ${this._CASH_MANAGEMENT_JOIN()}
    WHERE ${where}
    GROUP BY day
    ORDER BY day ASC
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  return rows.map((r: any) => ({
    date: String(r.day),
    revenue: Math.round(Number(r.revenue ?? 0)),
    expense: Math.round(Number(r.expense ?? 0)),
    closing: Math.round(Number(r.closing ?? 0)),
  }));
},

// Session count by Open/Closed status — same vocabulary
// getCashManagementFiltersAvailable's status filter uses, grouped instead
// of filtered.
async getCashManagementByStatus(
  salonId: string,
  filters: CashManagementChartFilters
): Promise<{ status: string; count: number }[]> {
  const { where, values } = this._buildCashManagementWhere(salonId, filters);

  const query = `
    SELECT cm.status, COUNT(*)::int AS count
    ${this._CASH_MANAGEMENT_JOIN()}
    WHERE ${where}
    GROUP BY cm.status
    ORDER BY count DESC
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  return rows.map((r: any) => ({
    status: String(r.status),
    count: Number(r.count ?? 0),
  }));
},

// Sessions with the largest cash discrepancy (|in-store cash - expected
// closing balance|) — flags the counters most worth a manual double-check.
// NULL reconciliation_amount (never closed with an in-store count) is
// excluded, same as the table's own reconciliation column showing "—" there.
async getCashManagementTopVariance(
  salonId: string,
  filters: CashManagementChartFilters,
  limit: number = 5
): Promise<{ id: string; date: string; opened_by: string; amount: number }[]> {
  const { where, values, nextIndex } = this._buildCashManagementWhere(salonId, filters);

  const query = `
    SELECT
      cm.id,
      TO_CHAR(cm.opened_at::date, 'YYYY-MM-DD') AS date,
      COALESCE(ou.full_name, TRIM(COALESCE(ou.first_name, '') || ' ' || COALESCE(ou.last_name, ''))) AS opened_by,
      ABS(cm.reconciliation_amount) AS amount
    ${this._CASH_MANAGEMENT_JOIN()}
    WHERE ${where} AND cm.reconciliation_amount IS NOT NULL
    ORDER BY amount DESC
    LIMIT $${nextIndex}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, limit]));
  return rows.map((r: any) => ({
    id: String(r.id),
    date: String(r.date),
    opened_by: r.opened_by?.trim() || "System",
    amount: Math.round(Number(r.amount ?? 0)),
  }));
},

// Cash Revenue by whoever opened the counter — who's actually handling the
// most cash, not just who has the most sessions.
async getCashManagementByOpenedBy(
  salonId: string,
  filters: CashManagementChartFilters,
  limit: number = 5
): Promise<{ name: string; revenue: number }[]> {
  const { where, values, nextIndex } = this._buildCashManagementWhere(salonId, filters);

  const query = `
    SELECT
      COALESCE(ou.full_name, TRIM(COALESCE(ou.first_name, '') || ' ' || COALESCE(ou.last_name, '')), 'System') AS name,
      COALESCE(SUM(cm.cash_revenue), 0) AS revenue
    ${this._CASH_MANAGEMENT_JOIN()}
    WHERE ${where}
    GROUP BY name
    ORDER BY revenue DESC
    LIMIT $${nextIndex}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, limit]));
  return rows.map((r: any) => ({
    name: r.name?.trim() || "System",
    revenue: Math.round(Number(r.revenue ?? 0)),
  }));
},

// ======================================================
// STAFF SALES REPORT (independent report API)
// POST /api/report/staff-sales — reads sale_items/sales directly, bucketed
// by period (daily/weekly/monthly/yearly) and optionally filtered to one
// staff member. Never calls the Appointment API/service.
// ======================================================

// Aggregate totals over the WHOLE filtered set (not just the current page) —
// same sales_side/appt_side shape as getStaffSalesReport below, minus the
// per-row fields not needed for a sum.
async getStaffSalesReportStats(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; staff_id?: string; staff_ids?: string[]; search?: string;
    payment_mode?: string; payment_modes?: string[];
    item_type?: string; item_types?: string[];
    payment_status?: string; payment_statuses?: string[];
    include_gst?: boolean;
  }
): Promise<StaffSalesReportStats> {
  const { where, values, nextIndex } = this._buildSalesSummaryWhere(salonId, filters);
  const unbilled = this._UNBILLED_APPOINTMENT_ROWS_CTE(filters, nextIndex, true);
  let idx = unbilled.nextIndex;
  const includeGst = filters.include_gst !== false;
  const itemPrice = staffSalesLinePriceSql(includeGst);

  // Staff Sales report only (mirrors getStaffSalesReport): _buildSalesSummaryWhere's
  // EXISTS only gates which SALES qualify — it doesn't stop line items
  // belonging to a different, non-matching staff/item-type on that same
  // qualifying sale from being summed in. Re-apply the same filters directly
  // against `sli` so every line item counted here is itself a match.
  const sliConditions: string[] = [];
  const sliValues: any[] = [];
  // Same staff placeholder, applied to the unpaid bookings once they are divided per person.
  let unbilledStaffWhere = "";
  if (filters.staff_ids && filters.staff_ids.length > 0) {
    sliConditions.push(`member.staff_id = ANY($${idx}::uuid[])`);
    unbilledStaffWhere = `WHERE u.staff_id = ANY($${idx}::uuid[])`;
    sliValues.push(filters.staff_ids);
    idx++;
  } else if (filters.staff_id) {
    sliConditions.push(`member.staff_id = $${idx}`);
    unbilledStaffWhere = `WHERE u.staff_id = $${idx}`;
    sliValues.push(filters.staff_id);
    idx++;
  }
  if (filters.item_types && filters.item_types.length > 0) {
    sliConditions.push(`sli.item_type = ANY($${idx}::text[])`);
    sliValues.push(filters.item_types);
    idx++;
  } else if (filters.item_type) {
    sliConditions.push(`sli.item_type = $${idx}`);
    sliValues.push(filters.item_type);
    idx++;
  }
  const sliWhere = sliConditions.length > 0 ? `AND ${sliConditions.join(" AND ")}` : "";

  const query = `
    WITH sales_side AS (
      SELECT
        s.id,
        ${itemPrice} AS price,
        CASE
          WHEN COALESCE(s.subtotal, 0) > 0
            THEN (CASE WHEN s.appointment_id IS NOT NULL THEN pay.paid_from_payments
                       WHEN s.status = 'completed' THEN s.total_amount::numeric
                       ELSE 0 END) * (sli.total_price / s.subtotal) / ${LINE_SHARERS}
          ELSE 0
        END AS paid_amount,
        CASE
          WHEN COALESCE(s.subtotal, 0) > 0
            THEN COALESCE(pay.latest_due, 0) * (sli.total_price / s.subtotal) / ${LINE_SHARERS}
          ELSE 0
        END AS due_amount,
        -- commission_earned has no per-line-item link, only staff_id — see
        -- the matching comment in getStaffSalesReport for why this can
        -- repeat the same sale-level commission across that staff's rows.
        COALESCE(comm.commission_amount, 0) AS commission_amount,
        CASE WHEN sli.item_type = 'service' THEN ${itemPrice} ELSE 0 END AS service_revenue,
        CASE WHEN sli.item_type = 'product' THEN ${itemPrice} ELSE 0 END AS product_revenue,
        CASE WHEN sli.item_type = 'package' THEN ${itemPrice} ELSE 0 END AS package_revenue,
        CASE WHEN sli.item_type = 'membership' THEN ${itemPrice} ELSE 0 END AS membership_revenue
      FROM sale_items sli
      JOIN sales s ON s.id = sli.sale_id
      ${splitLineJoin("sli", "s.staff_id")}
      LEFT JOIN clients c ON s.client_id = c.id
      ${this._APPOINTMENT_STATUS_JOIN}
      ${this._PAYMENT_LATERAL}
      LEFT JOIN LATERAL (
        SELECT SUM(ce.commission_amount) AS commission_amount
        FROM commission_earned ce
        WHERE ce.sale_id = s.id
          AND ce.staff_id = member.staff_id
      ) comm ON TRUE
      WHERE ${where} ${sliWhere}
    ),
    appt_side AS (
      SELECT
        u.id,
        ${includeGst ? "u.price" : "(u.price - u.tax_amount)"} AS price,
        u.paid_amount, u.due_amount, 0::numeric AS commission_amount,
        0::numeric AS service_revenue, 0::numeric AS product_revenue,
        0::numeric AS package_revenue, 0::numeric AS membership_revenue
      FROM (${splitUnbilledByStaffSql(unbilled.sql)}) u
      ${unbilledStaffWhere}
    ),
    unified AS (
      SELECT * FROM sales_side
      UNION ALL
      SELECT * FROM appt_side
    )
    SELECT
      COUNT(DISTINCT id)::int AS total_bill,
      COALESCE(SUM(price), 0) AS total_sale,
      COALESCE(SUM(paid_amount), 0) AS total_paid,
      COALESCE(SUM(due_amount), 0) AS total_due,
      COALESCE(SUM(commission_amount), 0) AS total_commission,
      COALESCE(SUM(service_revenue), 0) AS service_revenue,
      COALESCE(SUM(product_revenue), 0) AS product_revenue,
      COALESCE(SUM(package_revenue), 0) AS package_revenue,
      COALESCE(SUM(membership_revenue), 0) AS membership_revenue
    FROM unified
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...unbilled.values, ...sliValues]));
  const r = rows[0] ?? {};
  return {
    total_bill: Number(r.total_bill ?? 0),
    total_sale: Number(r.total_sale ?? 0),
    total_paid: Number(r.total_paid ?? 0),
    total_due: Number(r.total_due ?? 0),
    total_commission: Number(r.total_commission ?? 0),
    service_revenue: Number(r.service_revenue ?? 0),
    product_revenue: Number(r.product_revenue ?? 0),
    package_revenue: Number(r.package_revenue ?? 0),
    membership_revenue: Number(r.membership_revenue ?? 0),
  };
},

// One row per transaction (sale), scoped to whichever staff member the sale
// (or its line items) is attributed to. Reuses the same sales_side/appt_side
// UNION ALL shape as getSalesSummaryReportRows (same helpers: _buildSalesSummaryWhere,
// _UNBILLED_APPOINTMENT_ROWS_CTE, _PAYMENT_LATERAL, _APPOINTMENT_STATUS_JOIN,
// _STATUS_EXPR) so filters/behavior stay consistent with Sales Summary, plus
// a commission_amount column joined from commission_earned (keyed by
// sale_id + staff_id — unbilled appointments have no sale yet, so their
// commission is always 0, matching the fact that commission_earned rows are
// only ever written once a sale exists).
async getStaffSalesReport(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; staff_id?: string; staff_ids?: string[];
    search?: string; page?: number; limit?: number; is_export?: boolean;
    payment_mode?: string; payment_modes?: string[];
    item_type?: string; item_types?: string[];
    payment_status?: string; payment_statuses?: string[];
    // 'sales_desc'/'sales_asc' = "Most/Least Staff Sales" (each row's own
    // Total Sales amount) — default is newest-first, matching prior behavior.
    sort?: "sales_desc" | "sales_asc";
    // Whether price/revenue is gross (total_price + tax_amount) or net
    // (total_price only). Defaults to true (gross) when omitted — same
    // convention as Staff Performance's include_gst.
    include_gst?: boolean;
  }
): Promise<{ items: StaffSalesReportRow[]; pagination: { total: number; page: number; limit: number; total_pages: number } }> {
  const { where, values, nextIndex } = this._buildSalesSummaryWhere(salonId, filters);
  const unbilled = this._UNBILLED_APPOINTMENT_ROWS_CTE(filters, nextIndex, true);
  let idx = unbilled.nextIndex;
  const includeGst = filters.include_gst !== false;
  const itemPrice = staffSalesLinePriceSql(includeGst);

  // Staff Sales report only: _buildSalesSummaryWhere's EXISTS only gates
  // which SALES qualify (does this invoice have >=1 matching line item) —
  // it doesn't stop this query's own `sli` row from being a different,
  // non-matching line item on that same qualifying sale. Re-apply the same
  // staff/item-type filters directly against `sli` so every emitted row is
  // itself a match, not just a sibling of one. Scoped to this function only
  // — does not change _buildSalesSummaryWhere or any other report.
  const sliConditions: string[] = [];
  const sliValues: any[] = [];
  // Same staff placeholder, applied to the unpaid bookings once they are divided per person.
  let unbilledStaffWhere = "";
  if (filters.staff_ids && filters.staff_ids.length > 0) {
    sliConditions.push(`member.staff_id = ANY($${idx}::uuid[])`);
    unbilledStaffWhere = `WHERE u.staff_id = ANY($${idx}::uuid[])`;
    sliValues.push(filters.staff_ids);
    idx++;
  } else if (filters.staff_id) {
    sliConditions.push(`member.staff_id = $${idx}`);
    unbilledStaffWhere = `WHERE u.staff_id = $${idx}`;
    sliValues.push(filters.staff_id);
    idx++;
  }
  if (filters.item_types && filters.item_types.length > 0) {
    sliConditions.push(`sli.item_type = ANY($${idx}::text[])`);
    sliValues.push(filters.item_types);
    idx++;
  } else if (filters.item_type) {
    sliConditions.push(`sli.item_type = $${idx}`);
    sliValues.push(filters.item_type);
    idx++;
  }
  const sliWhere = sliConditions.length > 0 ? `AND ${sliConditions.join(" AND ")}` : "";

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];
  // Newest first by default. A bill's line items share one created_at (and so do rows booked in the same minute), so
  // every order ends in id / line_item_id tie-breakers: without them equal rows came back in an arbitrary order that
  // could change between requests, and page 2 could repeat or skip rows from page 1.
  const orderClause = filters.sort === "sales_desc" ? "ORDER BY price DESC, created_at DESC, id DESC, line_item_id DESC NULLS LAST"
    : filters.sort === "sales_asc" ? "ORDER BY price ASC, created_at DESC, id DESC, line_item_id DESC NULLS LAST"
    : "ORDER BY created_at DESC, id DESC, line_item_id DESC NULLS LAST";

  const query = `
    WITH sales_side AS (
      SELECT
        s.id, s.created_at,
        -- One row per line item, so the sale id repeats across a multi-service
        -- bill; this is the row's own unique key (the grid must not key on s.id).
        -- A shared line has one row per person, so the staff id is part of its key.
        CASE WHEN ${LINE_SHARERS} > 1 THEN sli.id::text || ':' || member.staff_id::text ELSE sli.id::text END AS line_item_id,
        ${this._STATUS_EXPR} AS status,
        -- Package/Membership are benefits/credits applied against the bill,
        -- never real payment methods (sales.payment_method is the
        -- constrained single-word enum normalizePaymentMethod() writes —
        -- see payment-method.util.ts — which collapses a fully
        -- package/membership-covered sale to exactly 'package'/'membership'
        -- with no real-money leg at all). Same fix as the Pending Payment
        -- Report's payment_method column.
        CASE WHEN LOWER(s.payment_method) IN ('package', 'membership') THEN NULL ELSE s.payment_method END AS payment_method,
        -- One row per line item, scoped to that item's own staff/amount —
        -- never the whole invoice's total_amount. See getProductRetailReport
        -- for the same one-row-per-line-item + proration pattern.
        ${itemPrice} AS price,
        c.full_name AS client_name, c.phone_number AS client_phone,
        st.id AS staff_id,
        NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), '') AS staff_name,
        sli.name AS item_description,
        sli.item_type AS item_types,
        CASE
          WHEN COALESCE(s.subtotal, 0) > 0
            THEN (CASE WHEN s.appointment_id IS NOT NULL THEN pay.paid_from_payments
                       WHEN s.status = 'completed' THEN s.total_amount::numeric
                       ELSE 0 END) * (sli.total_price / s.subtotal) / ${LINE_SHARERS}
          ELSE 0
        END AS paid_amount,
        CASE
          WHEN COALESCE(s.subtotal, 0) > 0
            THEN COALESCE(pay.latest_due, 0) * (sli.total_price / s.subtotal) / ${LINE_SHARERS}
          ELSE 0
        END AS due_amount,
        -- commission_earned has no per-line-item link, only staff_id — if the
        -- same staff appears on multiple line items of one sale, each of that
        -- staff's rows will show the same sale-level commission total (kept
        -- as-is rather than double-counting/splitting it, since there is no
        -- way to attribute commission to one line item over another).
        COALESCE(comm.commission_amount, 0) AS commission_amount,
        FALSE AS is_unbilled
      FROM sale_items sli
      JOIN sales s ON s.id = sli.sale_id
      ${splitLineJoin("sli", "s.staff_id")}
      LEFT JOIN clients c ON s.client_id = c.id
      LEFT JOIN staff st ON st.id = member.staff_id
      ${this._PAYMENT_LATERAL}
      ${this._APPOINTMENT_STATUS_JOIN}
      LEFT JOIN LATERAL (
        SELECT SUM(ce.commission_amount) AS commission_amount
        FROM commission_earned ce
        WHERE ce.sale_id = s.id
          AND ce.staff_id = member.staff_id
      ) comm ON TRUE
      WHERE ${where} ${sliWhere}
    ),
    appt_side AS (
      SELECT
        u.id, u.created_at, NULL::text AS line_item_id, u.status, u.payment_method,
        -- _UNBILLED_APPOINTMENT_ROWS_CTE always returns u.price gross of GST
        -- (plus u.tax_amount separately) since it's shared by several other
        -- reports that don't take this toggle — subtract it back out here
        -- instead of touching the shared CTE.
        ${includeGst ? "u.price" : "(u.price - u.tax_amount)"} AS price,
        u.client_name, u.client_phone, u.staff_id, u.staff_name,
        u.item_description, u.item_types,
        u.paid_amount, u.due_amount,
        0::numeric AS commission_amount,
        TRUE AS is_unbilled
      FROM (${splitUnbilledByStaffSql(unbilled.sql)}) u
      ${unbilledStaffWhere}
    ),
    unified AS (
      SELECT * FROM sales_side
      UNION ALL
      SELECT * FROM appt_side
    )
    SELECT *, COUNT(*) OVER() AS total_count
    FROM unified
    ${orderClause}
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...unbilled.values, ...sliValues, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: StaffSalesReportRow[] = rows.map((row: any) => ({
    id: row.id,
    line_item_id: row.line_item_id ?? null,
    staff_id: row.staff_id ?? null,
    staff_name: row.staff_name ?? "—",
    is_unbilled: Boolean(row.is_unbilled),
    client_name: row.client_name ?? "Walk-in",
    client_phone: row.client_phone ?? "—",
    item_types: row.item_types ?? "—",
    item_description: row.item_description ?? "—",
    price: Number(row.price ?? 0),
    paid_amount: Number(row.paid_amount ?? 0),
    due_amount: Number(row.due_amount ?? 0),
    commission_amount: Number(row.commission_amount ?? 0),
    payment_method: row.payment_method ?? "—",
    status: row.status,
    created_at: row.created_at,
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// Powers the Staff Sales report's Graph page — Revenue/Commission trend,
// item-type breakdown and a Top N staff ranking. Reuses _buildSalesSummaryWhere
// (the same filter builder getStaffSalesReport/getStaffSalesReportStats use)
// plus the same sliConditions re-application against `sli` those two
// functions already need (see the comment on getStaffSalesReport for why).
// Scoped to billed sales only (sales_side) — same precedent as
// getSalesSummaryReportChart, an unbilled open appointment has no invoice
// date/commission of its own to plot.
_buildStaffSalesSliWhere(
  filters: {
    staff_id?: string; staff_ids?: string[];
    item_type?: string; item_types?: string[];
  },
  startIdx: number
): { sliWhere: string; sliValues: any[]; nextIndex: number } {
  const sliConditions: string[] = [];
  const sliValues: any[] = [];
  let idx = startIdx;
  if (filters.staff_ids && filters.staff_ids.length > 0) {
    sliConditions.push(`member.staff_id = ANY($${idx}::uuid[])`);
    sliValues.push(filters.staff_ids);
    idx++;
  } else if (filters.staff_id) {
    sliConditions.push(`member.staff_id = $${idx}`);
    sliValues.push(filters.staff_id);
    idx++;
  }
  if (filters.item_types && filters.item_types.length > 0) {
    sliConditions.push(`sli.item_type = ANY($${idx}::text[])`);
    sliValues.push(filters.item_types);
    idx++;
  } else if (filters.item_type) {
    sliConditions.push(`sli.item_type = $${idx}`);
    sliValues.push(filters.item_type);
    idx++;
  }
  return {
    sliWhere: sliConditions.length > 0 ? `AND ${sliConditions.join(" AND ")}` : "",
    sliValues,
    nextIndex: idx,
  };
},

async getStaffSalesChartTrend(
  salonId: string,
  filters: StaffSalesChartFilters,
  granularity: "day" | "week" | "month" = "day"
): Promise<{ date: string; revenue: number; commission: number }[]> {
  const { where, values, nextIndex } = this._buildSalesSummaryWhere(salonId, filters);
  const { sliWhere, sliValues } = this._buildStaffSalesSliWhere(filters, nextIndex);
  // Same IST-bucketed instant as _buildSalesSummaryWhere's own start_date/
  // end_date filter (COALESCE(a.scheduled_at, s.created_at) AT TIME ZONE
  // 'Asia/Kolkata') — must match exactly or the chart's buckets could
  // disagree with which day a sale falls under vs. the table/filter.
  const istInstant = `COALESCE(a.scheduled_at, s.created_at) AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')`;
  const dayExpr = granularity === "month"
    ? `TO_CHAR(date_trunc('month', ${istInstant}), 'YYYY-MM-DD')`
    : granularity === "week"
    ? `TO_CHAR(date_trunc('week', ${istInstant}), 'YYYY-MM-DD')`
    : `TO_CHAR(${istInstant}, 'YYYY-MM-DD')`;
  const itemPrice = staffSalesLinePriceSql(filters.include_gst !== false);

  const query = `
    SELECT
      ${dayExpr} AS day,
      COALESCE(SUM(${itemPrice}), 0) AS revenue,
      COALESCE(SUM(comm.commission_amount), 0) AS commission
    FROM sale_items sli
    JOIN sales s ON s.id = sli.sale_id
    ${splitLineJoin("sli", "s.staff_id")}
    LEFT JOIN clients c ON s.client_id = c.id
    ${this._APPOINTMENT_STATUS_JOIN}
    LEFT JOIN LATERAL (
      SELECT SUM(ce.commission_amount) AS commission_amount
      FROM commission_earned ce
      WHERE ce.sale_id = s.id
        AND ce.staff_id = member.staff_id
    ) comm ON TRUE
    WHERE ${where} ${sliWhere}
    GROUP BY day
    ORDER BY day ASC
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...sliValues]));
  return rows.map((r: any) => ({
    date: String(r.day),
    revenue: Math.round(Number(r.revenue ?? 0)),
    commission: Math.round(Number(r.commission ?? 0)),
  }));
},

async getStaffSalesChartByItemType(
  salonId: string,
  filters: StaffSalesChartFilters
): Promise<{ item_type: string; revenue: number }[]> {
  const { where, values, nextIndex } = this._buildSalesSummaryWhere(salonId, filters);
  const { sliWhere, sliValues } = this._buildStaffSalesSliWhere(filters, nextIndex);
  const itemPrice = staffSalesLinePriceSql(filters.include_gst !== false);

  const query = `
    SELECT sli.item_type, COALESCE(SUM(${itemPrice}), 0) AS revenue
    FROM sale_items sli
    JOIN sales s ON s.id = sli.sale_id
    ${splitLineJoin("sli", "s.staff_id")}
    LEFT JOIN clients c ON s.client_id = c.id
    ${this._APPOINTMENT_STATUS_JOIN}
    WHERE ${where} ${sliWhere}
    GROUP BY sli.item_type
    ORDER BY revenue DESC
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...sliValues]));
  return rows.map((r: any) => ({
    item_type: String(r.item_type),
    revenue: Math.round(Number(r.revenue ?? 0)),
  }));
},

async getStaffSalesChartTopStaff(
  salonId: string,
  filters: StaffSalesChartFilters,
  limit: number = 5
): Promise<{ staff_id: string | null; staff_name: string; revenue: number }[]> {
  const { where, values, nextIndex } = this._buildSalesSummaryWhere(salonId, filters);
  const { sliWhere, sliValues, nextIndex: idxAfterSli } = this._buildStaffSalesSliWhere(filters, nextIndex);
  const itemPrice = staffSalesLinePriceSql(filters.include_gst !== false);

  const query = `
    SELECT
      member.staff_id AS staff_id,
      COALESCE(NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), ''), 'Unassigned') AS staff_name,
      COALESCE(SUM(${itemPrice}), 0) AS revenue
    FROM sale_items sli
    JOIN sales s ON s.id = sli.sale_id
    ${splitLineJoin("sli", "s.staff_id")}
    LEFT JOIN clients c ON s.client_id = c.id
    LEFT JOIN staff st ON st.id = member.staff_id
    ${this._APPOINTMENT_STATUS_JOIN}
    WHERE ${where} ${sliWhere}
    GROUP BY member.staff_id, staff_name
    ORDER BY revenue DESC
    LIMIT $${idxAfterSli}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...sliValues, limit]));
  return rows.map((r: any) => ({
    staff_id: r.staff_id ? String(r.staff_id) : null,
    staff_name: r.staff_name,
    revenue: Math.round(Number(r.revenue ?? 0)),
  }));
},

// ======================================================
// STAFF PERFORMANCE REPORT (independent report API)
// POST /api/report/staff-performance — reads sales/sale_items directly, one
// row per staff member (never one row per invoice/item like Staff Sales).
// Deliberately real invoices only — no unbilled-appointment synthesis like
// Sales Summary/Staff Sales use, matching this report's own spec (it's a
// closed-book performance summary, not a live pipeline view). Must never
// call the Appointment API/service.
// ======================================================

_buildStaffPerformanceWhere(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; staff_ids?: string[]; branch_id?: string;
    payment_mode?: string; payment_modes?: string[];
    payment_status?: string; payment_statuses?: string[];
    item_type?: string; item_types?: string[];
    service_id?: string; product_id?: string;
    package_id?: string; package_ids?: string[];
    membership_id?: string; membership_ids?: string[];
    search?: string;
    include_gst?: boolean;
  }
): { where: string; values: any[]; nextIndex: number } {
  const values: any[] = [salonId];
  const where = ["s.salon_id = $1", "s.status <> 'draft'"];
  let idx = 2;

  if (filters.start_date) {
    where.push(`s.created_at >= $${idx++}::date`);
    values.push(filters.start_date);
  }
  if (filters.end_date) {
    where.push(`s.created_at < ($${idx++}::date + interval '1 day')`);
    values.push(filters.end_date);
  }
  // 'partial' (and 'paid'/'booked') are values of the DISPLAYED status —
  // same _STATUS_EXPR vocabulary _buildSalesSummaryWhere uses — never the
  // raw sales.status column, which only has draft/completed/cancelled/
  // refunded and has no 'partial' value at all. Filtering s.status directly
  // against 'partial' silently matched zero rows every time (this function's
  // caller, _STAFF_PERFORMANCE_AGG, already joins appointments via `a`, so
  // it's in scope here too).
  if (filters.payment_statuses && filters.payment_statuses.length > 0) {
    where.push(`(${this._STATUS_EXPR}) = ANY($${idx++}::text[])`);
    values.push(filters.payment_statuses);
  } else if (filters.payment_status) {
    where.push(`(${this._STATUS_EXPR}) = $${idx++}`);
    values.push(filters.payment_status);
  }
  if (filters.payment_modes && filters.payment_modes.length > 0) {
    where.push(`s.payment_method = ANY($${idx++}::text[])`);
    values.push(filters.payment_modes);
  } else if (filters.payment_mode) {
    where.push(`s.payment_method = $${idx++}`);
    values.push(filters.payment_mode);
  }
  if (filters.staff_ids && filters.staff_ids.length > 0) {
    // Matches if ANY line item's resolved staff (its own staff_id, falling
    // back to the sale's) is one of the picked staff — same COALESCE
    // convention as every other per-item staff resolution in this file.
    where.push(`EXISTS (
      SELECT 1 FROM sale_items si2
      WHERE si2.sale_id = s.id
        AND (COALESCE(si2.staff_id, s.staff_id) = ANY($${idx}::uuid[]) OR ${coStaffJson("si2")} ?| ($${idx}::uuid[])::text[])
    )`);
    idx++;
    values.push(filters.staff_ids);
  }
  if (filters.branch_id) {
    where.push(`COALESCE(
      s.staff_id,
      (SELECT si.staff_id FROM sale_items si WHERE si.sale_id = s.id AND si.staff_id IS NOT NULL LIMIT 1)
    ) IN (SELECT id FROM staff WHERE branch_id = $${idx++})`);
    values.push(filters.branch_id);
  }
  if (filters.item_types && filters.item_types.length > 0) {
    where.push(`EXISTS (SELECT 1 FROM sale_items si WHERE si.sale_id = s.id AND si.item_type = ANY($${idx++}::text[]))`);
    values.push(filters.item_types);
  } else if (filters.item_type) {
    where.push(`EXISTS (SELECT 1 FROM sale_items si WHERE si.sale_id = s.id AND si.item_type = $${idx++})`);
    values.push(filters.item_type);
  }
  if (filters.service_id) {
    where.push(`EXISTS (SELECT 1 FROM sale_items si WHERE si.sale_id = s.id AND si.item_type = 'service' AND si.item_id = $${idx++})`);
    values.push(filters.service_id);
  }
  if (filters.product_id) {
    where.push(`EXISTS (SELECT 1 FROM sale_items si WHERE si.sale_id = s.id AND si.item_type = 'product' AND si.item_id = $${idx++})`);
    values.push(filters.product_id);
  }
  if (filters.package_ids && filters.package_ids.length > 0) {
    where.push(`EXISTS (SELECT 1 FROM sale_items si WHERE si.sale_id = s.id AND si.item_type = 'package' AND si.item_id = ANY($${idx++}::uuid[]))`);
    values.push(filters.package_ids);
  } else if (filters.package_id) {
    where.push(`EXISTS (SELECT 1 FROM sale_items si WHERE si.sale_id = s.id AND si.item_type = 'package' AND si.item_id = $${idx++})`);
    values.push(filters.package_id);
  }
  if (filters.membership_ids && filters.membership_ids.length > 0) {
    where.push(`EXISTS (SELECT 1 FROM sale_items si WHERE si.sale_id = s.id AND si.item_type = 'membership' AND si.item_id = ANY($${idx++}::uuid[]))`);
    values.push(filters.membership_ids);
  } else if (filters.membership_id) {
    where.push(`EXISTS (SELECT 1 FROM sale_items si WHERE si.sale_id = s.id AND si.item_type = 'membership' AND si.item_id = $${idx++})`);
    values.push(filters.membership_id);
  }
  if (filters.search?.trim()) {
    // Matches if the sale has ANY service or product line item whose name
    // contains the search text — combined Service+Product name search.
    where.push(`EXISTS (
      SELECT 1 FROM sale_items si3
      WHERE si3.sale_id = s.id AND si3.item_type IN ('service', 'product') AND si3.name ILIKE $${idx++}
    )`);
    values.push(`%${filters.search.trim()}%`);
  }

  return { where: where.join(" AND "), values, nextIndex: idx };
},

// Shared CTE chain — item_agg groups by each ITEM's own resolved staff (so a
// sale split across multiple staff attributes each item's count/revenue to
// whoever actually did it), while sale_agg groups by the SALE's own resolved
// staff (so collected/due money is only ever counted once per invoice, never
// once per staff who happened to touch it — that would inflate total money
// collected across the report). commission comes straight from
// commission_earned, already computed per staff per sale at checkout time.
//
// staffIds/staffIdsParamIndex: the `where` clause's own staff_ids filter
// (built by _buildStaffPerformanceWhere) only decides which SALES are
// included — via EXISTS, a sale stays in if ANY of its line items belongs to
// a selected staff. Without a second restriction here, item_agg/sale_agg/
// comm_agg then aggregate EVERY staff who touched those sales, so a staff
// member who merely shares an invoice with a selected staff (e.g. a
// multi-staff checkout) showed up in the report/charts too, with their own
// full revenue — not filtered out as the staff picker implies. These three
// extra clauses restrict the aggregation itself to the selected staff.
_STAFF_PERFORMANCE_AGG(where: string, includeGst: boolean = true, staffIds?: string[], staffIdsParamIndex?: number): string {
  const itemRevenue = `${includeGst ? "(si.total_price + COALESCE(si.tax_amount, 0))" : "si.total_price"} / ${LINE_SHARERS}`;
  const hasStaffFilter = !!(staffIds && staffIds.length > 0 && staffIdsParamIndex);
  const itemStaffFilter = hasStaffFilter ? `AND member.staff_id = ANY($${staffIdsParamIndex}::uuid[])` : "";
  const saleStaffFilter = hasStaffFilter ? `WHERE staff_id = ANY($${staffIdsParamIndex}::uuid[])` : "";
  const commStaffFilter = hasStaffFilter ? `AND ce.staff_id = ANY($${staffIdsParamIndex}::uuid[])` : "";
  return `
    WITH filtered_sales AS (
      SELECT
        s.id, s.total_amount,
        COALESCE(
          s.staff_id,
          (SELECT si.staff_id FROM sale_items si WHERE si.sale_id = s.id AND si.staff_id IS NOT NULL LIMIT 1)
        ) AS resolved_staff_id,
        CASE
          WHEN s.appointment_id IS NOT NULL THEN pay.paid_from_payments
          WHEN s.status = 'completed' THEN s.total_amount::numeric
          ELSE 0
        END AS paid_amount,
        COALESCE(pay.latest_due, 0) AS due_amount
      FROM sales s
      LEFT JOIN clients c ON s.client_id = c.id
      ${this._PAYMENT_LATERAL}
      ${this._APPOINTMENT_STATUS_JOIN}
      WHERE ${where}
    ),
    item_agg AS (
      SELECT
        member.staff_id AS staff_id,
        COUNT(DISTINCT fs.id) AS invoice_count,
        COUNT(*) FILTER (WHERE si.item_type = 'service') AS service_count,
        COALESCE(SUM(${itemRevenue}) FILTER (WHERE si.item_type = 'service'), 0) AS service_revenue,
        COUNT(*) FILTER (WHERE si.item_type = 'product') AS product_count,
        COALESCE(SUM(${itemRevenue}) FILTER (WHERE si.item_type = 'product'), 0) AS product_revenue,
        COUNT(*) FILTER (WHERE si.item_type = 'package') AS package_count,
        COALESCE(SUM(${itemRevenue}) FILTER (WHERE si.item_type = 'package'), 0) AS package_revenue,
        COUNT(*) FILTER (WHERE si.item_type = 'membership') AS membership_count,
        COALESCE(SUM(${itemRevenue}) FILTER (WHERE si.item_type = 'membership'), 0) AS membership_revenue
      FROM sale_items si
      JOIN filtered_sales fs ON fs.id = si.sale_id
      ${splitLineJoin("si", "fs.resolved_staff_id")}
      WHERE true ${itemStaffFilter}
      GROUP BY member.staff_id
    ),
    -- Money collected and due belongs to the sale's own staff member, except the part of each shared service that
    -- the other people on it take. A sale with nothing shared stays with that one person.
    line_totals AS (
      SELECT t.sale_id, SUM(t.total_price) AS total
      FROM sale_items t
      WHERE t.sale_id IN (SELECT id FROM filtered_sales)
      GROUP BY t.sale_id
    ),
    other_share AS (
      SELECT fs.id AS sale_id, member.staff_id,
        COALESCE(SUM(si.total_price / ${LINE_SHARERS}) / NULLIF(lt.total, 0), 0) AS fraction
      FROM filtered_sales fs
      JOIN sale_items si ON si.sale_id = fs.id
      JOIN line_totals lt ON lt.sale_id = fs.id
      ${splitLineJoin("si", "fs.resolved_staff_id")}
      WHERE ${LINE_SHARERS} > 1 AND member.staff_id IS DISTINCT FROM fs.resolved_staff_id
      GROUP BY fs.id, member.staff_id, lt.total
    ),
    sale_shares AS (
      SELECT fs.resolved_staff_id AS staff_id,
        fs.paid_amount * (1 - COALESCE(o.fraction, 0)) AS paid_amount,
        fs.due_amount * (1 - COALESCE(o.fraction, 0)) AS due_amount
      FROM filtered_sales fs
      LEFT JOIN (SELECT sale_id, SUM(fraction) AS fraction FROM other_share GROUP BY sale_id) o ON o.sale_id = fs.id
      UNION ALL
      SELECT other_share.staff_id, fs.paid_amount * other_share.fraction, fs.due_amount * other_share.fraction
      FROM other_share
      JOIN filtered_sales fs ON fs.id = other_share.sale_id
    ),
    sale_agg AS (
      SELECT
        staff_id,
        COALESCE(SUM(paid_amount), 0) AS collected,
        COALESCE(SUM(due_amount), 0) AS due
      FROM sale_shares
      ${saleStaffFilter}
      GROUP BY staff_id
    ),
    comm_agg AS (
      SELECT ce.staff_id, COALESCE(SUM(ce.commission_amount), 0) AS commission
      FROM commission_earned ce
      WHERE ce.sale_id IN (SELECT id FROM filtered_sales) ${commStaffFilter}
      GROUP BY ce.staff_id
    ),
    combined AS (
      SELECT
        st.id AS staff_id,
        NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), '') AS staff_name,
        st.avatar_url AS staff_avatar,
        st.phone AS contact,
        item_agg.invoice_count,
        item_agg.service_count, item_agg.service_revenue,
        item_agg.product_count, item_agg.product_revenue,
        item_agg.package_count, item_agg.package_revenue,
        item_agg.membership_count, item_agg.membership_revenue,
        (item_agg.service_revenue + item_agg.product_revenue + item_agg.package_revenue + item_agg.membership_revenue) AS total_revenue,
        COALESCE(sale_agg.collected, 0) AS collected,
        COALESCE(sale_agg.due, 0) AS due,
        COALESCE(comm_agg.commission, 0) AS commission
      FROM staff st
      -- INNER, not LEFT — only staff with actual activity in the filtered
      -- range appear at all (same "only rows with real history" convention
      -- every other per-entity report in this file already follows).
      JOIN item_agg ON item_agg.staff_id = st.id
      LEFT JOIN sale_agg ON sale_agg.staff_id = st.id
      LEFT JOIN comm_agg ON comm_agg.staff_id = st.id
      WHERE st.salon_id = $1
    )
  `;
},

async getStaffPerformanceReportStats(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; staff_ids?: string[]; branch_id?: string;
    payment_mode?: string; payment_modes?: string[];
    payment_status?: string; payment_statuses?: string[];
    item_type?: string; item_types?: string[];
    service_id?: string; product_id?: string;
    package_id?: string; package_ids?: string[];
    membership_id?: string; membership_ids?: string[];
    include_gst?: boolean;
  }
): Promise<StaffPerformanceReportStats> {
  const { where, values, nextIndex } = this._buildStaffPerformanceWhere(salonId, filters);
  const hasStaffFilter = !!(filters.staff_ids && filters.staff_ids.length > 0);
  const queryValues = hasStaffFilter ? [...values, filters.staff_ids] : values;

  const query = `
    ${this._STAFF_PERFORMANCE_AGG(where, filters.include_gst !== false, filters.staff_ids, hasStaffFilter ? nextIndex : undefined)}
    SELECT
      COUNT(*)::int AS total_staff,
      COALESCE(SUM(total_revenue), 0) AS total_revenue,
      COALESCE(SUM(service_revenue), 0) AS service_revenue,
      COALESCE(SUM(product_revenue), 0) AS product_revenue,
      COALESCE(SUM(package_revenue), 0) AS package_revenue,
      COALESCE(SUM(membership_revenue), 0) AS membership_revenue,
      COALESCE(SUM(commission), 0) AS total_commission,
      -- Same per-staff due the table's Due column shows (each sale's outstanding
      -- amount counted once, for its resolved staff), summed over the WHOLE
      -- filtered set — not just the current page.
      COALESCE(SUM(due), 0) AS total_due
    FROM combined
  `;

  const { rows } = await safeQuery(() => pool.query(query, queryValues));
  const r = rows[0] ?? {};
  const totalStaff = Number(r.total_staff ?? 0);
  const totalRevenue = Number(r.total_revenue ?? 0);
  return {
    total_staff: totalStaff,
    total_revenue: totalRevenue,
    service_revenue: Number(r.service_revenue ?? 0),
    product_revenue: Number(r.product_revenue ?? 0),
    package_revenue: Number(r.package_revenue ?? 0),
    membership_revenue: Number(r.membership_revenue ?? 0),
    total_commission: Number(r.total_commission ?? 0),
    total_due: Number(r.total_due ?? 0),
  };
},

async getStaffPerformanceReport(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; staff_ids?: string[]; branch_id?: string;
    payment_mode?: string; payment_modes?: string[];
    payment_status?: string; payment_statuses?: string[];
    item_type?: string; item_types?: string[];
    service_id?: string; product_id?: string;
    package_id?: string; package_ids?: string[];
    membership_id?: string; membership_ids?: string[];
    include_gst?: boolean;
    page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: StaffPerformanceReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values, nextIndex } = this._buildStaffPerformanceWhere(salonId, filters);
  const hasStaffFilter = !!(filters.staff_ids && filters.staff_ids.length > 0);
  let idx = hasStaffFilter ? nextIndex + 1 : nextIndex;

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];
  const staffIdsValues = hasStaffFilter ? [filters.staff_ids] : [];

  const query = `
    ${this._STAFF_PERFORMANCE_AGG(where, filters.include_gst !== false, filters.staff_ids, hasStaffFilter ? nextIndex : undefined)}
    SELECT *, COUNT(*) OVER() AS total_count
    FROM combined
    ORDER BY total_revenue DESC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...staffIdsValues, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: StaffPerformanceReportRow[] = rows.map((row: any) => {
    const invoiceCount = Number(row.invoice_count ?? 0);
    const totalRevenue = Number(row.total_revenue ?? 0);
    return {
      staff_id: row.staff_id,
      staff_name: row.staff_name ?? "—",
      staff_avatar: row.staff_avatar ?? null,
      contact: row.contact ?? "—",
      invoice_count: invoiceCount,
      service_count: Number(row.service_count ?? 0),
      service_revenue: Number(row.service_revenue ?? 0),
      product_count: Number(row.product_count ?? 0),
      product_revenue: Number(row.product_revenue ?? 0),
      package_count: Number(row.package_count ?? 0),
      package_revenue: Number(row.package_revenue ?? 0),
      membership_count: Number(row.membership_count ?? 0),
      membership_revenue: Number(row.membership_revenue ?? 0),
      total_revenue: totalRevenue,
      avg_bill: invoiceCount > 0 ? totalRevenue / invoiceCount : 0,
      commission: Number(row.commission ?? 0),
      collected: Number(row.collected ?? 0),
      due: Number(row.due ?? 0),
    };
  });
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

async getStaffPerformanceFiltersAvailable(salonId: string): Promise<StaffPerformanceFiltersAvailable> {
  const { rows: staffRows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT st.id, TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))) AS label
     FROM sale_items si
     JOIN sales s ON s.id = si.sale_id
     JOIN staff st ON st.id = ANY(${lineStaffIdsSql("si", "s.staff_id")})
     WHERE s.salon_id = $1 AND s.status <> 'draft'
     ORDER BY label ASC`,
    [salonId]
  ));
  const { rows: branchRows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT b.id, b.name AS label
     FROM staff st
     JOIN branches b ON b.id = st.branch_id
     WHERE st.salon_id = $1
     ORDER BY label ASC`,
    [salonId]
  ));
  const { rows: paymentModeRows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT payment_method
     FROM sales
     WHERE salon_id = $1 AND status <> 'draft' AND payment_method IS NOT NULL
     ORDER BY payment_method ASC`,
    [salonId]
  ));
  const { rows: serviceRows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT si.item_id AS id, si.name AS label
     FROM sale_items si JOIN sales s ON s.id = si.sale_id
     WHERE s.salon_id = $1 AND s.status <> 'draft' AND si.item_type = 'service' AND si.item_id IS NOT NULL
     ORDER BY si.name ASC`,
    [salonId]
  ));
  const { rows: productRows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT si.item_id AS id, si.name AS label
     FROM sale_items si JOIN sales s ON s.id = si.sale_id
     WHERE s.salon_id = $1 AND s.status <> 'draft' AND si.item_type = 'product' AND si.item_id IS NOT NULL
     ORDER BY si.name ASC`,
    [salonId]
  ));
  const { rows: packageRows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT si.item_id AS id, si.name AS label
     FROM sale_items si JOIN sales s ON s.id = si.sale_id
     WHERE s.salon_id = $1 AND s.status <> 'draft' AND si.item_type = 'package' AND si.item_id IS NOT NULL
     ORDER BY si.name ASC`,
    [salonId]
  ));
  const { rows: membershipRows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT si.item_id AS id, si.name AS label
     FROM sale_items si JOIN sales s ON s.id = si.sale_id
     WHERE s.salon_id = $1 AND s.status <> 'draft' AND si.item_type = 'membership' AND si.item_id IS NOT NULL
     ORDER BY si.name ASC`,
    [salonId]
  ));

  return {
    staff: staffRows.map((r: any) => ({ id: r.id, label: r.label })),
    branches: branchRows.map((r: any) => ({ id: r.id, label: r.label })),
    payment_modes: paymentModeRows.map((r: any) => String(r.payment_method)),
    services: serviceRows.map((r: any) => ({ id: r.id, label: r.label })),
    products: productRows.map((r: any) => ({ id: r.id, label: r.label })),
    packages: packageRows.map((r: any) => ({ id: r.id, label: r.label })),
    memberships: membershipRows.map((r: any) => ({ id: r.id, label: r.label })),
  };
},

// Powers the Staff Performance report's Graph page — Revenue/Commission
// trend, item-type breakdown and a Top N staff-by-revenue ranking. Reuses
// _buildStaffPerformanceWhere (the same filter builder
// getStaffPerformanceReport/Stats and _STAFF_PERFORMANCE_AGG use), and the
// same filtered_sales CTE shape _STAFF_PERFORMANCE_AGG builds, so the
// chart's numbers can never disagree with the table's. s.created_at is
// bucketed with a plain cast (no IST zone conversion) — matching
// _buildStaffPerformanceWhere's own `s.created_at >= $x::date` filter
// exactly, unlike Sales Summary/Staff Sales which do convert to IST.
async getStaffPerformanceChartTrend(
  salonId: string,
  filters: StaffPerformanceChartFilters,
  granularity: "day" | "week" | "month" = "day"
): Promise<{ date: string; revenue: number; commission: number }[]> {
  const { where, values, nextIndex } = this._buildStaffPerformanceWhere(salonId, filters);
  const includeGst = filters.include_gst !== false;
  const itemRevenue = `${includeGst ? "(si.total_price + COALESCE(si.tax_amount, 0))" : "si.total_price"} / ${LINE_SHARERS}`;
  const dayExpr = granularity === "month"
    ? `TO_CHAR(date_trunc('month', fs.created_at::date), 'YYYY-MM-DD')`
    : granularity === "week"
    ? `TO_CHAR(date_trunc('week', fs.created_at::date), 'YYYY-MM-DD')`
    : `TO_CHAR(fs.created_at::date, 'YYYY-MM-DD')`;
  // Same reasoning as _STAFF_PERFORMANCE_AGG: `where`'s own staff_ids filter
  // only keeps sales with ANY matching item, so a co-staffed sale's OTHER
  // staff's items/commission must be excluded here too, not just the sale
  // itself included.
  const hasStaffFilter = !!(filters.staff_ids && filters.staff_ids.length > 0);
  const staffIdsValues = hasStaffFilter ? [filters.staff_ids] : [];
  const itemStaffFilter = hasStaffFilter ? `AND member.staff_id = ANY($${nextIndex}::uuid[])` : "";
  const commStaffFilter = hasStaffFilter ? `AND ce.staff_id = ANY($${nextIndex}::uuid[])` : "";

  const query = `
    WITH filtered_sales AS (
      SELECT s.id, s.created_at,
        COALESCE(
          s.staff_id,
          (SELECT si.staff_id FROM sale_items si WHERE si.sale_id = s.id AND si.staff_id IS NOT NULL LIMIT 1)
        ) AS resolved_staff_id
      FROM sales s
      LEFT JOIN clients c ON s.client_id = c.id
      ${this._PAYMENT_LATERAL}
      ${this._APPOINTMENT_STATUS_JOIN}
      WHERE ${where}
    ),
    revenue_per_sale AS (
      SELECT fs.id, fs.created_at, COALESCE(SUM(${itemRevenue}), 0) AS revenue
      FROM filtered_sales fs
      JOIN sale_items si ON si.sale_id = fs.id
      ${splitLineJoin("si", "fs.resolved_staff_id")}
      WHERE true ${itemStaffFilter}
      GROUP BY fs.id, fs.created_at
    ),
    commission_per_sale AS (
      SELECT fs.id, COALESCE(SUM(ce.commission_amount), 0) AS commission
      FROM filtered_sales fs
      LEFT JOIN commission_earned ce ON ce.sale_id = fs.id ${commStaffFilter}
      GROUP BY fs.id
    )
    SELECT
      ${dayExpr} AS day,
      COALESCE(SUM(rp.revenue), 0) AS revenue,
      COALESCE(SUM(cp.commission), 0) AS commission
    FROM filtered_sales fs
    LEFT JOIN revenue_per_sale rp ON rp.id = fs.id
    LEFT JOIN commission_per_sale cp ON cp.id = fs.id
    GROUP BY day
    ORDER BY day ASC
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...staffIdsValues]));
  return rows.map((r: any) => ({
    date: String(r.day),
    revenue: Math.round(Number(r.revenue ?? 0)),
    commission: Math.round(Number(r.commission ?? 0)),
  }));
},

async getStaffPerformanceChartByItemType(
  salonId: string,
  filters: StaffPerformanceChartFilters
): Promise<{ item_type: string; revenue: number }[]> {
  const { where, values, nextIndex } = this._buildStaffPerformanceWhere(salonId, filters);
  const includeGst = filters.include_gst !== false;
  const itemRevenue = `${includeGst ? "(si.total_price + COALESCE(si.tax_amount, 0))" : "si.total_price"} / ${LINE_SHARERS}`;
  const hasStaffFilter = !!(filters.staff_ids && filters.staff_ids.length > 0);
  const staffIdsValues = hasStaffFilter ? [filters.staff_ids] : [];
  const itemStaffFilter = hasStaffFilter ? `AND member.staff_id = ANY($${nextIndex}::uuid[])` : "";

  const query = `
    WITH filtered_sales AS (
      SELECT s.id,
        COALESCE(
          s.staff_id,
          (SELECT si.staff_id FROM sale_items si WHERE si.sale_id = s.id AND si.staff_id IS NOT NULL LIMIT 1)
        ) AS resolved_staff_id
      FROM sales s
      LEFT JOIN clients c ON s.client_id = c.id
      ${this._PAYMENT_LATERAL}
      ${this._APPOINTMENT_STATUS_JOIN}
      WHERE ${where}
    )
    SELECT si.item_type, COALESCE(SUM(${itemRevenue}), 0) AS revenue
    FROM sale_items si
    JOIN filtered_sales fs ON fs.id = si.sale_id
    ${splitLineJoin("si", "fs.resolved_staff_id")}
    WHERE true ${itemStaffFilter}
    GROUP BY si.item_type
    ORDER BY revenue DESC
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...staffIdsValues]));
  return rows.map((r: any) => ({
    item_type: String(r.item_type),
    revenue: Math.round(Number(r.revenue ?? 0)),
  }));
},

async getStaffPerformanceChartTopStaff(
  salonId: string,
  filters: StaffPerformanceChartFilters,
  limit: number = 5
): Promise<{ staff_id: string; staff_name: string; revenue: number }[]> {
  const { where, values, nextIndex } = this._buildStaffPerformanceWhere(salonId, filters);
  const includeGst = filters.include_gst !== false;
  const hasStaffFilter = !!(filters.staff_ids && filters.staff_ids.length > 0);
  const staffIdsValues = hasStaffFilter ? [filters.staff_ids] : [];

  const query = `
    ${this._STAFF_PERFORMANCE_AGG(where, includeGst, filters.staff_ids, hasStaffFilter ? nextIndex : undefined)}
    SELECT staff_id, staff_name, total_revenue AS revenue
    FROM combined
    ORDER BY total_revenue DESC
    LIMIT $${values.length + staffIdsValues.length + 1}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...staffIdsValues, limit]));
  return rows.map((r: any) => ({
    staff_id: String(r.staff_id),
    staff_name: r.staff_name ?? "—",
    revenue: Math.round(Number(r.revenue ?? 0)),
  }));
},

// ======================================================
// STAFF ITEM SALES REPORT (independent report API)
// POST /api/report/staff-item-sales — reads sale_items directly, one
// item_type at a time (service/product/membership/package), one row per
// line item. Never calls the Appointment API/service.
// ======================================================

_buildStaffItemSalesWhere(
  salonId: string,
  filters: { start_date?: string; end_date?: string; item_type?: string; staff_id?: string; staff_ids?: string[]; search?: string }
): { where: string; values: any[]; nextIndex: number } {
  const values: any[] = [salonId, filters.item_type ?? "service"];
  const where = ["s.salon_id = $1", "s.status <> 'draft'", "si.item_type = $2"];
  let idx = 3;

  if (filters.start_date) {
    where.push(`s.created_at >= $${idx++}::date`);
    values.push(filters.start_date);
  }
  if (filters.end_date) {
    where.push(`s.created_at < ($${idx++}::date + interval '1 day')`);
    values.push(filters.end_date);
  }
  if (filters.staff_ids && filters.staff_ids.length > 0) {
    where.push(`member.staff_id = ANY($${idx++}::uuid[])`);
    values.push(filters.staff_ids);
  } else if (filters.staff_id) {
    where.push(`member.staff_id = $${idx++}`);
    values.push(filters.staff_id);
  }
  if (filters.search?.trim()) {
    where.push(`(
      COALESCE(si.name, '') ILIKE $${idx}
      OR COALESCE(st.first_name, '') ILIKE $${idx}
      OR COALESCE(st.last_name, '') ILIKE $${idx}
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }

  return { where: where.join(" AND "), values, nextIndex: idx };
},

async getStaffItemSalesReportStats(
  salonId: string,
  filters: { start_date?: string; end_date?: string; item_type?: string; staff_id?: string; staff_ids?: string[]; search?: string }
): Promise<StaffItemSalesReportStats> {
  const { where, values } = this._buildStaffItemSalesWhere(salonId, filters);

  const query = `
    WITH filtered AS (
      SELECT
        si.name,
        -- Package/membership-redeemed sales already recognized this revenue
        -- when the package/membership itself was sold — counting it again
        -- here would double-count it, so these show as 0 rather than the
        -- item's face price. Package: sales.payment_method is the explicit
        -- 'package' flag set at checkout. Membership: no such flag exists,
        -- so fall back to whether membership wallet money was drawn on this
        -- sale's appointment (same signal Sales Summary uses for its
        -- "Membership" payment-source badge).
        (CASE
          WHEN LOWER(COALESCE(s.payment_method, '')) = 'package' THEN 0
          WHEN COALESCE(mw.membership_wallet_used, 0) > 0 THEN 0
          ELSE si.total_price + (
            CASE WHEN COALESCE(s.subtotal, 0) > 0
                 THEN COALESCE(s.tax_amount, 0) * (si.total_price / s.subtotal)
                 ELSE 0
            END
          )
        END) / ${LINE_SHARERS} AS total_price,
        -- The overall quantity counts a shared line once, however many people on it are listed.
        CASE WHEN ROW_NUMBER() OVER (PARTITION BY si.id ORDER BY member.position) = 1 THEN si.quantity ELSE 0 END AS quantity,
        NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), '') AS staff_name,
        s.created_at
      FROM sale_items si
      JOIN sales s ON s.id = si.sale_id
      ${splitLineJoin("si", "s.staff_id")}
    LEFT JOIN staff st ON st.id = member.staff_id
      LEFT JOIN LATERAL (
        SELECT COALESCE(SUM(p.membership_wallet_used), 0) AS membership_wallet_used
        FROM payments p
        WHERE p.appointment_id = s.appointment_id AND s.appointment_id IS NOT NULL
          AND p.status IN ('completed', 'partial')
      ) mw ON TRUE
      WHERE ${where}
    )
    SELECT
      COALESCE(SUM(quantity), 0)::int AS total_quantity,
      COALESCE(SUM(total_price), 0) AS total_revenue,
      (SELECT name FROM filtered GROUP BY name ORDER BY SUM(total_price) DESC LIMIT 1) AS top_item,
      (SELECT COALESCE(staff_name, 'Unknown') FROM filtered ORDER BY total_price DESC LIMIT 1) AS top_staff
    FROM filtered
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  const r = rows[0] ?? {};
  return {
    total_quantity: Number(r.total_quantity ?? 0),
    total_revenue: Number(r.total_revenue ?? 0),
    top_item: r.top_item ?? "—",
    top_staff: r.top_staff ?? "—",
  };
},

async getStaffItemSalesReportRows(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; item_type?: string; staff_id?: string; staff_ids?: string[]; search?: string;
    page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: StaffItemSalesReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values, nextIndex } = this._buildStaffItemSalesWhere(salonId, filters);
  let idx = nextIndex;

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 10));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    SELECT
      member.staff_id AS staff_id,
      COALESCE(NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), ''), 'Unknown') AS staff_name,
      si.name AS item_name,
      si.quantity,
      -- See getStaffItemSalesReportStats for why package/membership-redeemed
      -- sales show 0 revenue here instead of the item's face price.
      (CASE
        WHEN LOWER(COALESCE(s.payment_method, '')) = 'package' THEN 0
        WHEN COALESCE(mw.membership_wallet_used, 0) > 0 THEN 0
        ELSE si.total_price + (
          CASE WHEN COALESCE(s.subtotal, 0) > 0
               THEN COALESCE(s.tax_amount, 0) * (si.total_price / s.subtotal)
               ELSE 0
          END
        )
      END) / ${LINE_SHARERS} AS revenue,
      TO_CHAR(s.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'YYYY-MM-DD') AS date,
      COUNT(*) OVER() AS total_count
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
    ${splitLineJoin("si", "s.staff_id")}
    LEFT JOIN staff st ON st.id = member.staff_id
    LEFT JOIN LATERAL (
      SELECT COALESCE(SUM(p.membership_wallet_used), 0) AS membership_wallet_used
      FROM payments p
      WHERE p.appointment_id = s.appointment_id AND s.appointment_id IS NOT NULL
        AND p.status IN ('completed', 'partial')
    ) mw ON TRUE
    WHERE ${where}
    ORDER BY s.created_at DESC, si.id, member.position
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: StaffItemSalesReportRow[] = rows.map((row: any) => ({
    staff_id: row.staff_id,
    staff_name: row.staff_name,
    item_name: row.item_name,
    quantity: Number(row.quantity ?? 0),
    revenue: Math.round(Number(row.revenue ?? 0)),
    date: row.date,
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// Powers the Staff Item Sales report's Graph page. Same package/membership-
// redeemed 0-revenue treatment as getStaffItemSalesReportStats/Rows above —
// must stay in sync with that CASE expression.
_STAFF_ITEM_SALES_REVENUE_EXPR: `
  (CASE
    WHEN LOWER(COALESCE(s.payment_method, '')) = 'package' THEN 0
    WHEN COALESCE(mw.membership_wallet_used, 0) > 0 THEN 0
    ELSE si.total_price + (
      CASE WHEN COALESCE(s.subtotal, 0) > 0
           THEN COALESCE(s.tax_amount, 0) * (si.total_price / s.subtotal)
           ELSE 0
      END
    )
  END) / cardinality(team.ids)
`,

_STAFF_ITEM_SALES_MW_JOIN: `
  LEFT JOIN LATERAL (
    SELECT COALESCE(SUM(p.membership_wallet_used), 0) AS membership_wallet_used
    FROM payments p
    WHERE p.appointment_id = s.appointment_id AND s.appointment_id IS NOT NULL
      AND p.status IN ('completed', 'partial')
  ) mw ON TRUE
`,

async getStaffItemSalesChartTrend(
  salonId: string,
  filters: StaffItemSalesChartFilters,
  granularity: "day" | "week" | "month" = "day"
): Promise<{ date: string; quantity: number; revenue: number }[]> {
  const { where, values } = this._buildStaffItemSalesWhere(salonId, filters);
  const istInstant = `s.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')`;
  const dayExpr = granularity === "month"
    ? `TO_CHAR(date_trunc('month', ${istInstant}), 'YYYY-MM-DD')`
    : granularity === "week"
    ? `TO_CHAR(date_trunc('week', ${istInstant}), 'YYYY-MM-DD')`
    : `TO_CHAR(${istInstant}, 'YYYY-MM-DD')`;

  const query = `
    SELECT day, COALESCE(SUM(quantity), 0)::int AS quantity, COALESCE(SUM(revenue), 0) AS revenue
    FROM (
    SELECT
      ${dayExpr} AS day,
      CASE WHEN ROW_NUMBER() OVER (PARTITION BY si.id ORDER BY member.position) = 1 THEN si.quantity ELSE 0 END AS quantity,
      ${this._STAFF_ITEM_SALES_REVENUE_EXPR} AS revenue
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
    ${splitLineJoin("si", "s.staff_id")}
    LEFT JOIN staff st ON st.id = member.staff_id
    ${this._STAFF_ITEM_SALES_MW_JOIN}
    WHERE ${where}
    ) line
    GROUP BY day
    ORDER BY day ASC
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  return rows.map((r: any) => ({
    date: String(r.day),
    quantity: Number(r.quantity ?? 0),
    revenue: Math.round(Number(r.revenue ?? 0)),
  }));
},

async getStaffItemSalesChartTopItems(
  salonId: string,
  filters: StaffItemSalesChartFilters,
  limit: number = 5
): Promise<{ item_name: string; quantity: number; revenue: number }[]> {
  const { where, values, nextIndex } = this._buildStaffItemSalesWhere(salonId, filters);

  const query = `
    SELECT item_name, COALESCE(SUM(quantity), 0)::int AS quantity, COALESCE(SUM(revenue), 0) AS revenue
    FROM (
    SELECT
      si.name AS item_name,
      CASE WHEN ROW_NUMBER() OVER (PARTITION BY si.id ORDER BY member.position) = 1 THEN si.quantity ELSE 0 END AS quantity,
      ${this._STAFF_ITEM_SALES_REVENUE_EXPR} AS revenue
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
    ${splitLineJoin("si", "s.staff_id")}
    LEFT JOIN staff st ON st.id = member.staff_id
    ${this._STAFF_ITEM_SALES_MW_JOIN}
    WHERE ${where}
    ) line
    GROUP BY item_name
    ORDER BY revenue DESC
    LIMIT $${nextIndex}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, limit]));
  return rows.map((r: any) => ({
    item_name: String(r.item_name ?? "—"),
    quantity: Number(r.quantity ?? 0),
    revenue: Math.round(Number(r.revenue ?? 0)),
  }));
},

async getStaffItemSalesChartTopStaff(
  salonId: string,
  filters: StaffItemSalesChartFilters,
  limit: number = 5
): Promise<{ staff_id: string | null; staff_name: string; revenue: number }[]> {
  const { where, values, nextIndex } = this._buildStaffItemSalesWhere(salonId, filters);

  const query = `
    SELECT
      member.staff_id AS staff_id,
      COALESCE(NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), ''), 'Unknown') AS staff_name,
      COALESCE(SUM(${this._STAFF_ITEM_SALES_REVENUE_EXPR}), 0) AS revenue
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
    ${splitLineJoin("si", "s.staff_id")}
    LEFT JOIN staff st ON st.id = member.staff_id
    ${this._STAFF_ITEM_SALES_MW_JOIN}
    WHERE ${where}
    GROUP BY member.staff_id, staff_name
    ORDER BY revenue DESC
    LIMIT $${nextIndex}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, limit]));
  return rows.map((r: any) => ({
    staff_id: r.staff_id ? String(r.staff_id) : null,
    staff_name: r.staff_name,
    revenue: Math.round(Number(r.revenue ?? 0)),
  }));
},

// ======================================================
// PACKAGE SALE REPORT (independent report API)
// POST /api/report/package-sale — reads client_packages directly, one row
// per package sale. Never calls the Appointment API.
// ======================================================

_buildPackageSaleWhere(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; search?: string;
    staff_ids?: string[]; package_name?: string; package_names?: string[]; package_status?: string; package_statuses?: string[];
    payment_status?: string; payment_statuses?: string[]; payment_method?: string; payment_methods?: string[];
    min_amount?: number; max_amount?: number;
  }
): { where: string; values: any[]; nextIndex: number } {
  const values: any[] = [salonId];
  const where = ["cp.salon_id = $1"];
  let idx = 2;

  if (filters.start_date) {
    where.push(`cp.created_date >= $${idx++}::date`);
    values.push(filters.start_date);
  }
  if (filters.end_date) {
    where.push(`cp.created_date < ($${idx++}::date + interval '1 day')`);
    values.push(filters.end_date);
  }
  if (filters.staff_ids && filters.staff_ids.length > 0) {
    where.push(`cp.staff_id = ANY($${idx++}::uuid[])`);
    values.push(filters.staff_ids);
  }
  if (filters.package_names && filters.package_names.length > 0) {
    where.push(`cp.package_name = ANY($${idx++}::text[])`);
    values.push(filters.package_names);
  } else if (filters.package_name) {
    where.push(`cp.package_name = $${idx++}`);
    values.push(filters.package_name);
  }
  if (filters.package_statuses && filters.package_statuses.length > 0) {
    where.push(`cp.status = ANY($${idx++}::text[])`);
    values.push(filters.package_statuses);
  } else if (filters.package_status) {
    where.push(`cp.status = $${idx++}`);
    values.push(filters.package_status);
  }
  if (filters.payment_statuses && filters.payment_statuses.length > 0) {
    where.push(`cp.payment_status = ANY($${idx++}::text[])`);
    values.push(filters.payment_statuses);
  } else if (filters.payment_status) {
    where.push(`cp.payment_status = $${idx++}`);
    values.push(filters.payment_status);
  }
  if (filters.payment_methods && filters.payment_methods.length > 0) {
    where.push(`cp.payment_method = ANY($${idx++}::text[])`);
    values.push(filters.payment_methods);
  } else if (filters.payment_method) {
    where.push(`cp.payment_method = $${idx++}`);
    values.push(filters.payment_method);
  }
  if (filters.min_amount !== undefined) {
    where.push(`cp.total_amount::numeric >= $${idx++}`);
    values.push(filters.min_amount);
  }
  if (filters.max_amount !== undefined) {
    where.push(`cp.total_amount::numeric <= $${idx++}`);
    values.push(filters.max_amount);
  }
  if (filters.search?.trim()) {
    // s.invoice_number requires the caller's FROM clause to join
    // "LEFT JOIN sales s ON s.id = cp.sale_id" (client_packages itself has
    // no invoice number — see the comment on getPackageSaleReportRows'
    // own join below). Both call sites now carry that join.
    where.push(`(
      COALESCE(cp.client_name, '') ILIKE $${idx}
      OR COALESCE(cp.package_name, '') ILIKE $${idx}
      OR COALESCE(s.invoice_number, '') ILIKE $${idx}
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }

  return { where: where.join(" AND "), values, nextIndex: idx };
},

async getPackageSaleReportStats(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; search?: string;
    staff_ids?: string[]; package_name?: string; package_names?: string[]; package_status?: string; package_statuses?: string[];
    payment_status?: string; payment_statuses?: string[]; payment_method?: string; payment_methods?: string[];
    min_amount?: number; max_amount?: number;
  }
): Promise<PackageSaleReportStats> {
  const { where, values } = this._buildPackageSaleWhere(salonId, filters);

  const query = `
    SELECT
      COUNT(*)::int AS packages_sold,
      COALESCE(SUM(cp.total_amount::numeric), 0) AS total_sale_value,
      COALESCE(SUM(cp.paid_amount::numeric), 0) AS total_received,
      COALESCE(SUM(cp.pending_amount::numeric), 0) AS outstanding_balance,
      COUNT(DISTINCT cp.package_name)::int AS unique_packages
    FROM client_packages cp
    LEFT JOIN sales s ON s.id = cp.sale_id
    WHERE ${where}
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  const r = rows[0] ?? {};
  return {
    packages_sold: Number(r.packages_sold ?? 0),
    total_sale_value: Number(r.total_sale_value ?? 0),
    total_received: Number(r.total_received ?? 0),
    unique_packages: Number(r.unique_packages ?? 0),
    outstanding_balance: Number(r.outstanding_balance ?? 0),
  };
},

async getPackageSaleReportRows(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; search?: string;
    staff_ids?: string[]; package_name?: string; package_names?: string[]; package_status?: string; package_statuses?: string[];
    payment_status?: string; payment_statuses?: string[]; payment_method?: string; payment_methods?: string[];
    min_amount?: number; max_amount?: number;
    page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: PackageSaleReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values, nextIndex } = this._buildPackageSaleWhere(salonId, filters);
  let idx = nextIndex;

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    SELECT
      cp.id,
      TO_CHAR(cp.created_date AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'YYYY-MM-DD') AS date,
      cp.client_id,
      cp.client_name,
      cp.mobile AS client_phone,
      cp.package_name,
      TO_CHAR(cp.expiry_date, 'YYYY-MM-DD') AS expiry_date,
      cp.total_amount,
      cp.paid_amount,
      cp.pending_amount,
      cp.payment_status,
      cp.gst_amount,
      s.invoice_number AS invoice_no,
      st.id AS staff_id,
      NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), '') AS staff_name,
      cp.payment_method,
      cp.status,
      COUNT(*) OVER() AS total_count
    FROM client_packages cp
    LEFT JOIN sales s ON s.id = cp.sale_id
    LEFT JOIN staff st ON st.id = cp.staff_id
    WHERE ${where}
    ORDER BY cp.created_date DESC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: PackageSaleReportRow[] = rows.map((row: any) => ({
    id: row.id,
    date: row.date,
    client_id: row.client_id,
    client_name: row.client_name,
    client_phone: row.client_phone ?? null,
    package_name: row.package_name,
    expiry_date: row.expiry_date ?? null,
    total_amount: Number(row.total_amount ?? 0),
    paid_amount: Number(row.paid_amount ?? 0),
    pending_amount: Number(row.pending_amount ?? 0),
    payment_status: row.payment_status,
    gst_amount: Number(row.gst_amount ?? 0),
    invoice_no: row.invoice_no ?? null,
    staff_id: row.staff_id ?? null,
    staff_name: row.staff_name ?? null,
    payment_method: row.payment_method,
    status: row.status,
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// Powers the Package Sale report's Graph page.
async getPackageSaleChartTrend(
  salonId: string,
  filters: PackageSaleChartFilters,
  granularity: "day" | "week" | "month" = "day"
): Promise<{ date: string; count: number; revenue: number }[]> {
  const { where, values } = this._buildPackageSaleWhere(salonId, filters);
  const istInstant = `cp.created_date AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')`;
  const dayExpr = granularity === "month"
    ? `TO_CHAR(date_trunc('month', ${istInstant}), 'YYYY-MM-DD')`
    : granularity === "week"
    ? `TO_CHAR(date_trunc('week', ${istInstant}), 'YYYY-MM-DD')`
    : `TO_CHAR(${istInstant}, 'YYYY-MM-DD')`;

  const query = `
    SELECT
      ${dayExpr} AS day,
      COUNT(*)::int AS count,
      COALESCE(SUM(cp.total_amount::numeric), 0) AS revenue
    FROM client_packages cp
    LEFT JOIN sales s ON s.id = cp.sale_id
    WHERE ${where}
    GROUP BY day
    ORDER BY day ASC
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  return rows.map((r: any) => ({
    date: String(r.day),
    count: Number(r.count ?? 0),
    revenue: Math.round(Number(r.revenue ?? 0)),
  }));
},

async getPackageSaleChartTopPackages(
  salonId: string,
  filters: PackageSaleChartFilters,
  limit: number = 5
): Promise<{ package_name: string; count: number; revenue: number }[]> {
  const { where, values, nextIndex } = this._buildPackageSaleWhere(salonId, filters);

  const query = `
    SELECT
      cp.package_name,
      COUNT(*)::int AS count,
      COALESCE(SUM(cp.total_amount::numeric), 0) AS revenue
    FROM client_packages cp
    LEFT JOIN sales s ON s.id = cp.sale_id
    WHERE ${where}
    GROUP BY cp.package_name
    ORDER BY revenue DESC
    LIMIT $${nextIndex}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, limit]));
  return rows.map((r: any) => ({
    package_name: String(r.package_name ?? "—"),
    count: Number(r.count ?? 0),
    revenue: Math.round(Number(r.revenue ?? 0)),
  }));
},

async getPackageSaleChartTopStaff(
  salonId: string,
  filters: PackageSaleChartFilters,
  limit: number = 5
): Promise<{ staff_id: string | null; staff_name: string; revenue: number }[]> {
  const { where, values, nextIndex } = this._buildPackageSaleWhere(salonId, filters);

  const query = `
    SELECT
      cp.staff_id,
      COALESCE(NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), ''), 'Unknown') AS staff_name,
      COALESCE(SUM(cp.total_amount::numeric), 0) AS revenue
    FROM client_packages cp
    LEFT JOIN sales s ON s.id = cp.sale_id
    LEFT JOIN staff st ON st.id = cp.staff_id
    WHERE ${where}
    GROUP BY cp.staff_id, staff_name
    ORDER BY revenue DESC
    LIMIT $${nextIndex}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, limit]));
  return rows.map((r: any) => ({
    staff_id: r.staff_id ? String(r.staff_id) : null,
    staff_name: r.staff_name,
    revenue: Math.round(Number(r.revenue ?? 0)),
  }));
},

// Distinct staff/package names that have EVER appeared in this salon's
// package sales — scoped only to salon_id, not the current date/filters, so
// the dropdowns stay complete.
async getPackageSaleFiltersAvailable(salonId: string): Promise<{
  staff: PackageSaleFilterOption[];
  packages: string[];
}> {
  const { rows: staffRows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT st.id, TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))) AS label
     FROM client_packages cp
     JOIN staff st ON st.id = cp.staff_id
     WHERE cp.salon_id = $1
     ORDER BY label ASC`,
    [salonId]
  ));

  const { rows: packageRows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT package_name
     FROM client_packages
     WHERE salon_id = $1
     ORDER BY package_name ASC`,
    [salonId]
  ));

  return {
    staff: staffRows.map((r: any) => ({ id: r.id, label: r.label })),
    packages: packageRows.map((r: any) => String(r.package_name)),
  };
},

// ======================================================
// PACKAGE HISTORY REPORT (independent report API)
// POST /api/report/package-history — reads client_package_session_history
// directly, joined to client_package_services/client_packages, one row per
// session. Never calls the Appointment API.
// ======================================================

// client_packages.status only ever persists 'Active'/'Completed' (already
// correctly auto-flipped by completeSession() the instant every service's
// sessions are exhausted — see that function's comment). "Expired" isn't a
// stored value at all, so it's derived here from expiry_date vs now(). Any
// package that isn't Complete or Expired is Ongoing — deliberately not
// gating on "at least one session completed" the way the ticket's prose
// example implies, since a freshly-sold, not-yet-started package still
// needs to land in exactly one of these three buckets (Ongoing is that
// default "still has sessions, hasn't expired" bucket).
// Days before expiry_date that a still-active package starts reporting as
// 'expiring_soon'. 30 gives a client a month's notice to book the sessions
// they've already paid for.
_PACKAGE_EXPIRING_SOON_DAYS: 30,

// Derived package status, in priority order — a package that is both fully
// used AND past its expiry date reads as 'complete', because the client got
// everything they paid for; expiry only matters while sessions remain.
//
// expiry_date is a DATE column, so it is compared against CURRENT_DATE, not
// NOW(): NOW() carries a time-of-day, which made a package expiring *today*
// read as already expired for most of that day.
_PACKAGE_STATUS_EXPR: `
  CASE
    WHEN cp.status = 'Completed' THEN 'complete'
    WHEN cp.expiry_date < CURRENT_DATE THEN 'expired'
    WHEN cp.expiry_date <= CURRENT_DATE + 30 THEN 'expiring_soon'
    ELSE 'ongoing'
  END
`,

async _resolveStaffNames(salonId: string, staffIds: string[]): Promise<string[]> {
  if (!staffIds.length) return [];
  const { rows } = await safeQuery(() => pool.query(
    `SELECT TRIM(CONCAT(COALESCE(first_name, ''), ' ', COALESCE(last_name, ''))) AS full_name
     FROM staff WHERE id = ANY($1::uuid[]) AND salon_id = $2`,
    [staffIds, salonId]
  ));
  return rows.map((r: any) => String(r.full_name)).filter(Boolean);
},

async _buildPackageHistoryWhere(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; search?: string;
    package_name?: string; package_names?: string[]; service_name?: string; service_names?: string[];
    staff_ids?: string[]; status?: string; statuses?: string[];
  }
): Promise<{ where: string; values: any[]; nextIndex: number }> {
  const values: any[] = [salonId];
  const where = ["cp.salon_id = $1"];
  let idx = 2;

  if (filters.start_date) {
    where.push(`h.session_date >= $${idx++}::date`);
    values.push(filters.start_date);
  }
  if (filters.end_date) {
    where.push(`h.session_date < ($${idx++}::date + interval '1 day')`);
    values.push(filters.end_date);
  }
  if (filters.search?.trim()) {
    where.push(`(
      COALESCE(cp.client_name, '') ILIKE $${idx}
      OR COALESCE(cp.package_name, '') ILIKE $${idx}
      OR COALESCE(cps.service_name, '') ILIKE $${idx}
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }
  if (filters.package_names && filters.package_names.length > 0) {
    where.push(`cp.package_name = ANY($${idx++}::text[])`);
    values.push(filters.package_names);
  } else if (filters.package_name) {
    where.push(`cp.package_name = $${idx++}`);
    values.push(filters.package_name);
  }
  if (filters.service_names && filters.service_names.length > 0) {
    where.push(`cps.service_name = ANY($${idx++}::text[])`);
    values.push(filters.service_names);
  } else if (filters.service_name) {
    where.push(`cps.service_name = $${idx++}`);
    values.push(filters.service_name);
  }
  if (filters.staff_ids && filters.staff_ids.length > 0) {
    // client_package_session_history has no staff_id FK, only a denormalized
    // staff_name — resolve the picked staff ids to names first (see
    // _resolveStaffNames), then match on those.
    const names = await this._resolveStaffNames(salonId, filters.staff_ids);
    where.push(names.length > 0 ? `h.staff_name = ANY($${idx++}::text[])` : "FALSE");
    if (names.length > 0) values.push(names);
  }
  if (filters.statuses && filters.statuses.length > 0) {
    where.push(`(${this._PACKAGE_STATUS_EXPR}) = ANY($${idx++}::text[])`);
    values.push(filters.statuses);
  } else if (filters.status) {
    where.push(`(${this._PACKAGE_STATUS_EXPR}) = $${idx++}`);
    values.push(filters.status);
  }

  return { where: where.join(" AND "), values, nextIndex: idx };
},

async getPackageHistoryFiltersAvailable(salonId: string): Promise<PackageHistoryFiltersAvailable> {
  const { rows: pkgRows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT package_name FROM client_packages WHERE salon_id = $1 ORDER BY package_name ASC`,
    [salonId]
  ));
  const { rows: svcRows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT cps.service_name
     FROM client_package_services cps
     JOIN client_packages cp ON cp.id = cps.client_package_id
     WHERE cp.salon_id = $1
     ORDER BY cps.service_name ASC`,
    [salonId]
  ));
  return {
    packages: pkgRows.map((r: any) => String(r.package_name)),
    services: svcRows.map((r: any) => String(r.service_name)),
  };
},

async getPackageHistoryReportStats(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; search?: string;
    package_name?: string; package_names?: string[]; service_name?: string; service_names?: string[];
    staff_ids?: string[]; status?: string; statuses?: string[];
  }
): Promise<PackageHistoryReportStats> {
  const { where, values } = await this._buildPackageHistoryWhere(salonId, filters);

  const query = `
    WITH matched_history AS (
      SELECT cp.id AS pkg_id
      FROM client_package_session_history h
      JOIN client_package_services cps ON cps.id = h.client_package_service_id
      JOIN client_packages cp ON cp.id = h.client_package_id
      WHERE ${where}
    ),
    distinct_pkgs AS (
      SELECT DISTINCT cp.id, cp.status AS raw_status, cp.expiry_date
      FROM client_packages cp
      WHERE cp.id IN (SELECT pkg_id FROM matched_history)
    ),
    -- Capacity-based, not an event count: every client_package_session_history
    -- row is always status='Completed' (nothing else is ever written there),
    -- so counting history rows made "Total Sessions" identically equal
    -- "Completed Sessions" — always, for every filter. These are summed from
    -- the service-level session allocation instead, so Total = Completed +
    -- Remaining actually reconciles like the cards imply it should.
    pkg_computed AS (
      SELECT
        dp.id,
        -- Same four-way derivation as _PACKAGE_STATUS_EXPR (aliased to dp
        -- here rather than cp, so it can't share the constant verbatim) —
        -- kept in step deliberately: if these disagree, the cards and the
        -- table below them report different totals for the same filter.
        CASE
          WHEN dp.raw_status = 'Completed' THEN 'complete'
          WHEN dp.expiry_date < CURRENT_DATE THEN 'expired'
          WHEN dp.expiry_date <= CURRENT_DATE + 30 THEN 'expiring_soon'
          ELSE 'ongoing'
        END AS status,
        COALESCE((
          SELECT SUM(cps.total_sessions)
          FROM client_package_services cps WHERE cps.client_package_id = dp.id
        ), 0) AS total_sessions,
        COALESCE((
          SELECT SUM(cps.completed_sessions)
          FROM client_package_services cps WHERE cps.client_package_id = dp.id
        ), 0) AS completed_sessions,
        COALESCE((
          SELECT SUM(cps.total_sessions - cps.completed_sessions)
          FROM client_package_services cps WHERE cps.client_package_id = dp.id
        ), 0) AS remaining_sessions
      FROM distinct_pkgs dp
    )
    SELECT
      COALESCE((SELECT SUM(total_sessions) FROM pkg_computed), 0)::int AS total_sessions,
      COALESCE((SELECT SUM(completed_sessions) FROM pkg_computed), 0)::int AS completed_sessions,
      COALESCE((SELECT SUM(remaining_sessions) FROM pkg_computed), 0)::int AS remaining_sessions,
      COALESCE((SELECT COUNT(*) FROM pkg_computed WHERE status = 'ongoing'), 0)::int AS ongoing_packages,
      COALESCE((SELECT COUNT(*) FROM pkg_computed WHERE status = 'expiring_soon'), 0)::int AS expiring_soon_packages,
      COALESCE((SELECT COUNT(*) FROM pkg_computed WHERE status = 'complete'), 0)::int AS completed_packages,
      COALESCE((SELECT COUNT(*) FROM pkg_computed WHERE status = 'expired'), 0)::int AS expired_packages
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  const r = rows[0] ?? {};
  return {
    total_sessions: Number(r.total_sessions ?? 0),
    completed_sessions: Number(r.completed_sessions ?? 0),
    remaining_sessions: Number(r.remaining_sessions ?? 0),
    ongoing_packages: Number(r.ongoing_packages ?? 0),
    expiring_soon_packages: Number(r.expiring_soon_packages ?? 0),
    completed_packages: Number(r.completed_packages ?? 0),
    expired_packages: Number(r.expired_packages ?? 0),
  };
},

async getPackageHistoryReportRows(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; search?: string;
    package_name?: string; package_names?: string[]; service_name?: string; service_names?: string[];
    staff_ids?: string[]; status?: string; statuses?: string[];
    page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: PackageHistoryReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values, nextIndex } = await this._buildPackageHistoryWhere(salonId, filters);
  let idx = nextIndex;

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    SELECT
      TO_CHAR(h.session_date AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'YYYY-MM-DD') AS date,
      cp.client_id,
      cp.client_name,
      cp.mobile AS client_phone,
      cp.package_name,
      cps.service_name,
      h.session_no,
      (cps.total_sessions - cps.completed_sessions) AS remaining_sessions,
      h.staff_name AS staff,
      -- expiry_date is a DATE column and the pg driver has no parser for OID
      -- 1082, so a bare date arrives as a JS Date at IST-shifted UTC and the
      -- frontend new Date() renders it as the FOLLOWING day. Emitted as
      -- YYYY-MM-DD TEXT, same convention as the date column above.
      TO_CHAR(cp.expiry_date, 'YYYY-MM-DD') AS expiry_date,
      (${this._PACKAGE_STATUS_EXPR}) AS status,
      COUNT(*) OVER() AS total_count
    FROM client_package_session_history h
    JOIN client_package_services cps ON cps.id = h.client_package_service_id
    JOIN client_packages cp ON cp.id = h.client_package_id
    WHERE ${where}
    ORDER BY h.session_date DESC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: PackageHistoryReportRow[] = rows.map((row: any) => ({
    date: row.date,
    client_id: row.client_id,
    client_name: row.client_name,
    client_phone: row.client_phone ?? null,
    package_name: row.package_name,
    service_name: row.service_name,
    session_no: Number(row.session_no ?? 0),
    remaining_sessions: Number(row.remaining_sessions ?? 0),
    staff: row.staff,
    expiry_date: row.expiry_date ?? null,
    status: row.status,
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// ======================================================
// MEMBER SALE REPORT (independent report API)
// POST /api/report/member-sale — reads client_memberships directly, one row
// per membership sale. Never calls the Appointment API.
// ======================================================

// client_memberships.status is only ever persisted as 'active' or
// 'exhausted' (see client-memberships.repository.ts — nothing ever writes
// 'expired'), so real-world expiry has to be derived here from expires_at
// vs now(). 'exhausted' is remapped to 'complete' — a membership that used
// up all its sessions/value is done, not an error state ("Exhausted" is
// being retired from the UI entirely). 7-day lookahead window for
// "Expiry Soon", same convention as a typical renewal-reminder threshold.
_MEMBER_STATUS_EXPR: `
  CASE
    WHEN cm.status = 'exhausted' THEN 'complete'
    WHEN cm.expires_at IS NOT NULL AND cm.expires_at < NOW() THEN 'expired'
    WHEN cm.expires_at IS NOT NULL AND cm.expires_at < NOW() + INTERVAL '7 days' THEN 'expiry_soon'
    ELSE 'active'
  END
`,

// ======================================================
// MEMBERSHIP HISTORY REPORT (independent report API)
// POST /api/report/membership-history — one row per membership benefit
// redemption, read from membership_usage_log. The membership counterpart to
// Package History; Membership Sale covers the purchase side.
//
// membership_usage_log mixes row kinds, discriminated only by `notes`:
//   NULL                    -> wallet spend  (₹ off a value balance)
//   'membership_discount'   -> discount given (% off the bill)
//   anything else           -> a consumed session
// Wallet/discount rows carry amount_deducted with sessions_consumed = 0;
// session rows are the reverse. They are never summed together — see the
// separate stats below and the note in reports.types.ts.
//
// The table has NO salon_id — the INNER JOIN onto client_memberships is what
// scopes the tenant.
// ======================================================

// Maps the `notes` discriminator to the report's benefit_type vocabulary.
// The three membership pricing types are 'value' | 'percentage' | 'loyalty'
// (MembershipPricingType) — there is no session-based membership; sessions
// are a PACKAGE concept, not a membership one.
//
// Loyalty is visit-threshold based and writes NO ledger row at all (see
// payments.service.ts — it has no balance to spend, so it is recomputed
// deterministically each time). A 'loyalty' bucket here would therefore
// always be empty and mislead; loyalty usage is genuinely unreportable from
// this table. Anything that isn't a wallet spend or a percentage discount is
// bucketed as 'other' rather than invented as a type.
_MEMBERSHIP_BENEFIT_EXPR: `
  CASE
    WHEN ul.notes IS NULL THEN 'wallet'
    WHEN ul.notes = 'membership_discount' THEN 'discount'
    ELSE 'other'
  END
`,

async _buildMembershipHistoryWhere(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; search?: string;
    membership_names?: string[]; benefit_types?: string[]; pricing_types?: string[];
    staff_ids?: string[]; statuses?: string[];
  }
): Promise<{ where: string; values: any[]; nextIndex: number }> {
  const values: any[] = [salonId];
  // The unioned source projects salon_id on both sides (the log side gets it
  // from client_memberships, which is also what scopes the tenant there —
  // membership_usage_log itself carries no salon column).
  const where = ["ul.salon_id = $1"];
  let idx = 2;

  if (filters.start_date) {
    where.push(`ul.used_at >= $${idx++}::date`);
    values.push(filters.start_date);
  }
  if (filters.end_date) {
    where.push(`ul.used_at < ($${idx++}::date + interval '1 day')`);
    values.push(filters.end_date);
  }
  if (filters.search?.trim()) {
    where.push(`(
      COALESCE(ul.client_name, '') ILIKE $${idx}
      OR COALESCE(ul.membership_name, '') ILIKE $${idx}
      OR COALESCE(ul.service_name, '') ILIKE $${idx}
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }
  if (filters.membership_names && filters.membership_names.length > 0) {
    where.push(`ul.membership_name = ANY($${idx++}::text[])`);
    values.push(filters.membership_names);
  }
  if (filters.benefit_types && filters.benefit_types.length > 0) {
    where.push(`ul.benefit_type = ANY($${idx++}::text[])`);
    values.push(filters.benefit_types);
  }
  // The membership's own pricing model — 'value' (wallet balance),
  // 'percentage' (discount balance) or 'loyalty' (visit-threshold unlock).
  if (filters.pricing_types && filters.pricing_types.length > 0) {
    where.push(`COALESCE(ul.pricing_type, 'value') = ANY($${idx++}::text[])`);
    values.push(filters.pricing_types);
  }
  if (filters.statuses && filters.statuses.length > 0) {
    where.push(`(${this._MEMBERSHIP_HISTORY_STATUS_EXPR}) = ANY($${idx++}::text[])`);
    values.push(filters.statuses);
  }
  if (filters.staff_ids && filters.staff_ids.length > 0) {
    // Staff isn't stored on the log row — it's recovered through the
    // appointment that triggered the redemption (~127 of 129 rows resolve).
    where.push(`a.staff_id = ANY($${idx++}::uuid[])`);
    values.push(filters.staff_ids);
  }

  return { where: where.join(" AND "), values, nextIndex: idx };
},

// Shared FROM/JOIN chain for stats + rows, so both filter identically.
//
// UNION of two sources, because loyalty benefit is NOT in the usage log:
//
//  A) membership_usage_log — real rows for wallet spends and percentage
//     discounts, written by deductWalletAcrossMemberships /
//     deductDiscountBalanceForBooking.
//
//  B) Synthetic loyalty rows. A loyalty membership ("get 10% off once you've
//     completed N visits") has no balance to spend and no client_memberships
//     row to attach a ledger entry to, so payments.service.ts computes it in
//     memory each time and writes NO log row (see the comment on
//     applyMembershipDiscountForBooking). The money is real and lands in
//     payments.membership_discount_used, so it is recovered here as the part
//     of that figure the usage log does NOT account for. On live data that
//     is ₹3,637.50 across 21 appointments — money that was silently missing
//     from this report before.
//
//     membership_discount_used is CUMULATIVE per appointment (every payment
//     row for one appointment carries the same running total), hence
//     DISTINCT ON latest row, never SUM.
_MEMBERSHIP_HISTORY_SOURCE: `
  (
    SELECT
      ul.used_at,
      cm.id            AS membership_row_id,
      cm.salon_id,
      cm.client_id,
      cm.client_name,
      cm.mobile        AS client_phone,
      cm.membership_name,
      cm.pricing_type,
      cm.purchased_at,
      cm.expires_at,
      cm.status        AS membership_status,
      ul.service_name,
      ul.amount_deducted,
      ul.remaining_balance,
      ul.sessions_consumed,
      ul.appointment_id,
      CASE
        WHEN ul.notes IS NULL THEN 'wallet'
        WHEN ul.notes = 'membership_discount' THEN 'discount'
        ELSE 'other'
      END AS benefit_type
    FROM membership_usage_log ul
    INNER JOIN client_memberships cm ON cm.id = ul.client_membership_id

    UNION ALL

    SELECT
      pay.created_at   AS used_at,
      NULL::uuid       AS membership_row_id,
      pay.salon_id,
      pay.client_id,
      COALESCE(NULLIF(TRIM(c.full_name), ''), 'Walk-in') AS client_name,
      c.phone_number                                     AS client_phone,
      COALESCE(lm.name, 'Loyalty')                       AS membership_name,
      'loyalty'        AS pricing_type,
      NULL::timestamptz AS purchased_at,
      NULL::timestamptz AS expires_at,
      'active'         AS membership_status,
      NULL::varchar    AS service_name,
      pay.loyalty_amount AS amount_deducted,
      NULL::numeric    AS remaining_balance,
      0                AS sessions_consumed,
      pay.appointment_id,
      'loyalty'        AS benefit_type
    FROM (
      SELECT
        p.appointment_id, p.salon_id, p.client_id, p.created_at,
        p.membership_discount_used - COALESCE((
          SELECT SUM(ul2.amount_deducted)
          FROM membership_usage_log ul2
          WHERE ul2.appointment_id = p.appointment_id
            AND ul2.notes = 'membership_discount'
        ), 0) AS loyalty_amount
      FROM (
        SELECT DISTINCT ON (p2.appointment_id) p2.*
        FROM payments p2
        WHERE p2.membership_discount_used > 0
          AND p2.status <> 'refunded'
          AND p2.appointment_id IS NOT NULL
        ORDER BY p2.appointment_id, p2.created_at DESC
      ) p
    ) pay
    LEFT JOIN clients c ON c.id = pay.client_id
    -- Whichever loyalty plan the salon has configured; only its name is used
    -- for display, so picking one deterministically is enough.
    LEFT JOIN LATERAL (
      SELECT m.name FROM memberships m
      WHERE m.salon_id = pay.salon_id AND m.pricing_type = 'loyalty'
      ORDER BY m.name LIMIT 1
    ) lm ON TRUE
    -- Rounding guard: only surface a real residual, not float dust.
    WHERE pay.loyalty_amount > 0.01
  ) ul
`,

// Same derivation as _MEMBER_STATUS_EXPR (shared with Membership Sale), but
// aliased to the unioned source's own columns rather than `cm`. Synthetic
// loyalty rows carry membership_status='active' and a NULL expires_at, so
// they fall through to 'active' — correct, since a loyalty benefit is a
// standing entitlement that never expires or exhausts.
_MEMBERSHIP_HISTORY_STATUS_EXPR: `
  CASE
    WHEN ul.membership_status = 'exhausted' THEN 'complete'
    WHEN ul.expires_at IS NOT NULL AND ul.expires_at < NOW() THEN 'expired'
    WHEN ul.expires_at IS NOT NULL AND ul.expires_at < NOW() + INTERVAL '7 days' THEN 'expiry_soon'
    ELSE 'active'
  END
`,

// Retained for the stats query's benefit split.
_MEMBERSHIP_HISTORY_FROM: `
  FROM membership_usage_log ul
  INNER JOIN client_memberships cm ON cm.id = ul.client_membership_id
  LEFT JOIN appointments a ON a.id = ul.appointment_id
  LEFT JOIN staff st ON st.id = a.staff_id
`,

async getMembershipHistoryFiltersAvailable(salonId: string): Promise<MembershipHistoryFiltersAvailable> {
  // Unfiltered by date on purpose — the dropdowns must stay complete
  // regardless of the range currently selected.
  const { rows: memRows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT name FROM (
       SELECT cm.membership_name AS name
       FROM membership_usage_log ul
       JOIN client_memberships cm ON cm.id = ul.client_membership_id
       WHERE cm.salon_id = $1
       UNION
       -- Loyalty plans never appear in the usage log (see the UNION in
       -- _MEMBERSHIP_HISTORY_SOURCE), so their names are added here or the
       -- Membership filter could never select the synthetic loyalty rows.
       SELECT m.name
       FROM memberships m
       WHERE m.salon_id = $1 AND m.pricing_type = 'loyalty'
     ) t
     WHERE NULLIF(TRIM(name), '') IS NOT NULL
     ORDER BY name ASC`,
    [salonId]
  ));
  const { rows: svcRows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT ul.service_name
     FROM membership_usage_log ul
     JOIN client_memberships cm ON cm.id = ul.client_membership_id
     WHERE cm.salon_id = $1 AND NULLIF(TRIM(ul.service_name), '') IS NOT NULL
     ORDER BY ul.service_name ASC`,
    [salonId]
  ));
  return {
    // The UNION above projects the column as `name`, not `membership_name` —
    // reading the wrong key here turned every option into the literal string
    // "undefined" via String(undefined). Guarded so a null can never reach
    // the dropdown as text either.
    memberships: memRows
      .map((r: any) => (r.name == null ? "" : String(r.name)))
      .filter((n: string) => n.trim() !== ""),
    services: svcRows
      .map((r: any) => (r.service_name == null ? "" : String(r.service_name)))
      .filter((n: string) => n.trim() !== ""),
  };
},

async getMembershipHistoryReportStats(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; search?: string;
    membership_names?: string[]; benefit_types?: string[]; pricing_types?: string[];
    staff_ids?: string[]; statuses?: string[];
  }
): Promise<MembershipHistoryReportStats> {
  const { where, values } = await this._buildMembershipHistoryWhere(salonId, filters);

  const query = `
    WITH matched AS (
      SELECT
        ul.amount_deducted,
        ul.benefit_type,
        ul.membership_row_id AS membership_id,
        (${this._MEMBERSHIP_HISTORY_STATUS_EXPR}) AS membership_status
      FROM ${this._MEMBERSHIP_HISTORY_SOURCE}
      LEFT JOIN appointments a ON a.id = ul.appointment_id
      WHERE ${where}
    ),
    -- Collapse to one row per membership so the membership-level counters
    -- below count a membership once, not once per redemption. Synthetic
    -- loyalty rows have a NULL membership_row_id (no client_memberships row
    -- exists for them) and are excluded here — they'd otherwise collapse
    -- into a single phantom "membership".
    distinct_memberships AS (
      SELECT DISTINCT membership_id, membership_status
      FROM matched WHERE membership_id IS NOT NULL
    )
    SELECT
      (SELECT COUNT(*) FROM matched)::int AS total_redemptions,
      -- Wallet and discount are summed SEPARATELY: one is money spent from a
      -- balance, the other money never charged. A combined total would be
      -- meaningless.
      COALESCE((SELECT SUM(amount_deducted) FROM matched WHERE benefit_type = 'wallet'), 0) AS total_wallet_used,
      COALESCE((SELECT SUM(amount_deducted) FROM matched WHERE benefit_type = 'discount'), 0) AS total_discount_given,
      -- Loyalty is reconstructed from payments, not the usage log — see the
      -- UNION in _MEMBERSHIP_HISTORY_SOURCE.
      COALESCE((SELECT SUM(amount_deducted) FROM matched WHERE benefit_type = 'loyalty'), 0) AS total_loyalty_given,
      (SELECT COUNT(*) FROM distinct_memberships WHERE membership_status = 'active')::int AS active_memberships,
      (SELECT COUNT(*) FROM distinct_memberships WHERE membership_status = 'expiry_soon')::int AS expiry_soon_memberships,
      (SELECT COUNT(*) FROM distinct_memberships WHERE membership_status = 'complete')::int AS exhausted_memberships
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  const r = rows[0] ?? {};
  return {
    total_redemptions: Number(r.total_redemptions ?? 0),
    total_wallet_used: Math.round(Number(r.total_wallet_used ?? 0)),
    total_discount_given: Math.round(Number(r.total_discount_given ?? 0)),
    total_loyalty_given: Math.round(Number(r.total_loyalty_given ?? 0)),
    active_memberships: Number(r.active_memberships ?? 0),
    expiry_soon_memberships: Number(r.expiry_soon_memberships ?? 0),
    exhausted_memberships: Number(r.exhausted_memberships ?? 0),
  };
},

async getMembershipHistoryReportRows(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; search?: string;
    membership_names?: string[]; benefit_types?: string[]; pricing_types?: string[];
    staff_ids?: string[]; statuses?: string[];
    page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: MembershipHistoryReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values, nextIndex } = await this._buildMembershipHistoryWhere(salonId, filters);
  let idx = nextIndex;

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  // used_at and expires_at are both TIMESTAMPTZ, so a single AT TIME ZONE
  // converts them to IST. Emitted via TO_CHAR as TEXT because the pg driver
  // has no parser for OID 1082 — a bare date arrives as a JS Date at
  // IST-shifted UTC and renders as the FOLLOWING day in the browser.
  const query = `
    SELECT
      TO_CHAR(ul.used_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'YYYY-MM-DD') AS date,
      TO_CHAR(ul.purchased_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'YYYY-MM-DD') AS start_date,
      ul.client_id,
      COALESCE(NULLIF(TRIM(ul.client_name), ''), 'Walk-in') AS client_name,
      ul.client_phone,
      COALESCE(NULLIF(TRIM(ul.membership_name), ''), '—') AS membership_name,
      COALESCE(NULLIF(TRIM(ul.pricing_type), ''), 'value') AS membership_type,
      COALESCE(NULLIF(TRIM(ul.service_name), ''), '—') AS service_name,
      ul.benefit_type,
      COALESCE(ul.amount_deducted, 0) AS amount_deducted,
      ul.remaining_balance,
      COALESCE(ul.sessions_consumed, 0) AS sessions_consumed,
      COALESCE(
        NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), ''),
        '—'
      ) AS staff,
      TO_CHAR(ul.expires_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'YYYY-MM-DD') AS expiry_date,
      (${this._MEMBERSHIP_HISTORY_STATUS_EXPR}) AS status,
      COUNT(*) OVER() AS total_count
    FROM ${this._MEMBERSHIP_HISTORY_SOURCE}
    LEFT JOIN appointments a ON a.id = ul.appointment_id
    LEFT JOIN staff st ON st.id = a.staff_id
    WHERE ${where}
    ORDER BY ul.used_at DESC NULLS LAST
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: MembershipHistoryReportRow[] = rows.map((row: any) => ({
    date: row.date ?? null,
    start_date: row.start_date ?? null,
    client_id: row.client_id ? String(row.client_id) : null,
    client_name: row.client_name,
    client_phone: row.client_phone ?? null,
    membership_name: row.membership_name,
    membership_type: row.membership_type,
    service_name: row.service_name,
    benefit_type: row.benefit_type,
    amount_deducted: Number(row.amount_deducted ?? 0),
    remaining_balance: row.remaining_balance === null || row.remaining_balance === undefined
      ? null
      : Number(row.remaining_balance),
    sessions_consumed: Number(row.sessions_consumed ?? 0),
    staff: row.staff,
    expiry_date: row.expiry_date ?? null,
    status: row.status,
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

_buildMemberSaleWhere(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; search?: string; status?: string; statuses?: string[];
    membership_id?: string; membership_ids?: string[]; staff_ids?: string[]; pricing_type?: string; pricing_types?: string[];
    price_min?: number; price_max?: number;
  }
): { where: string; values: any[]; nextIndex: number } {
  const values: any[] = [salonId];
  const where = ["cm.salon_id = $1"];
  let idx = 2;

  if (filters.start_date) {
    where.push(`cm.purchased_at >= $${idx++}::date`);
    values.push(filters.start_date);
  }
  if (filters.end_date) {
    where.push(`cm.purchased_at < ($${idx++}::date + interval '1 day')`);
    values.push(filters.end_date);
  }
  if (filters.search?.trim()) {
    where.push(`(
      COALESCE(cm.client_name, '') ILIKE $${idx}
      OR COALESCE(cm.mobile, '') ILIKE $${idx}
      OR COALESCE(cm.membership_name, '') ILIKE $${idx}
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }
  if (filters.statuses && filters.statuses.length > 0) {
    where.push(`(${this._MEMBER_STATUS_EXPR}) = ANY($${idx++}::text[])`);
    values.push(filters.statuses);
  } else if (filters.status) {
    where.push(`(${this._MEMBER_STATUS_EXPR}) = $${idx++}`);
    values.push(filters.status);
  }
  if (filters.membership_ids && filters.membership_ids.length > 0) {
    where.push(`cm.membership_id = ANY($${idx++}::uuid[])`);
    values.push(filters.membership_ids);
  } else if (filters.membership_id) {
    where.push(`cm.membership_id = $${idx++}`);
    values.push(filters.membership_id);
  }
  if (filters.staff_ids && filters.staff_ids.length > 0) {
    where.push(`cm.staff_id = ANY($${idx++}::uuid[])`);
    values.push(filters.staff_ids);
  }
  if (filters.pricing_types && filters.pricing_types.length > 0) {
    where.push(`cm.pricing_type = ANY($${idx++}::text[])`);
    values.push(filters.pricing_types);
  } else if (filters.pricing_type) {
    where.push(`cm.pricing_type = $${idx++}`);
    values.push(filters.pricing_type);
  }
  if (filters.price_min != null) {
    where.push(`cm.price_paid >= $${idx++}`);
    values.push(filters.price_min);
  }
  if (filters.price_max != null) {
    where.push(`cm.price_paid <= $${idx++}`);
    values.push(filters.price_max);
  }

  return { where: where.join(" AND "), values, nextIndex: idx };
},

// Membership catalog is loosely-typed free text (often a JSON blob a salon
// owner pasted in while setting up the plan, sometimes double-encoded — see
// e.g. "GoldMembership2026" in dev data) rather than a dedicated "extra
// benefits" field. Best-effort unwrap: pull out a nested `.description`
// string if present, otherwise fall back to the raw text as-is.
_extractExtraBenefits(raw: string | null): string {
  if (!raw || !raw.trim()) return "—";
  let text: string = raw;
  try {
    let parsed: any = JSON.parse(raw);
    let guard = 0;
    while (parsed && typeof parsed === "object" && typeof parsed.description === "string" && guard < 3) {
      const inner = parsed.description;
      try {
        parsed = JSON.parse(inner);
      } catch {
        text = inner;
        parsed = null;
      }
      guard++;
    }
    if (typeof parsed === "string") text = parsed;
  } catch {
    // Not JSON — use the raw text as-is.
  }
  return text.trim() || "—";
},

async getMemberSaleReportStats(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; search?: string; status?: string; statuses?: string[];
    membership_id?: string; membership_ids?: string[]; staff_ids?: string[]; pricing_type?: string; pricing_types?: string[];
    price_min?: number; price_max?: number;
  }
): Promise<MemberSaleReportStats> {
  const { where, values } = this._buildMemberSaleWhere(salonId, filters);

  const query = `
    SELECT
      COUNT(*)::int AS memberships_sold,
      COALESCE(SUM(cm.price_paid::numeric), 0) AS total_revenue,
      COUNT(*) FILTER (WHERE (${this._MEMBER_STATUS_EXPR}) = 'active')::int AS active_memberships,
      COUNT(*) FILTER (WHERE (${this._MEMBER_STATUS_EXPR}) = 'expiry_soon')::int AS expiry_soon_memberships,
      COUNT(*) FILTER (WHERE (${this._MEMBER_STATUS_EXPR}) = 'expired')::int AS expired_memberships,
      COUNT(*) FILTER (WHERE (${this._MEMBER_STATUS_EXPR}) = 'complete')::int AS completed_memberships
    FROM client_memberships cm
    WHERE ${where}
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  const r = rows[0] ?? {};
  return {
    memberships_sold: Number(r.memberships_sold ?? 0),
    total_revenue: Number(r.total_revenue ?? 0),
    active_memberships: Number(r.active_memberships ?? 0),
    expiry_soon_memberships: Number(r.expiry_soon_memberships ?? 0),
    expired_memberships: Number(r.expired_memberships ?? 0),
    completed_memberships: Number(r.completed_memberships ?? 0),
  };
},

async getMemberSaleFiltersAvailable(salonId: string): Promise<MemberSaleFiltersAvailable> {
  const { rows } = await safeQuery(() => pool.query(
    `SELECT id, name AS label FROM memberships WHERE salon_id = $1 ORDER BY name ASC`,
    [salonId]
  ));
  const { rows: staffRows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT st.id, TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))) AS label
     FROM client_memberships cm
     JOIN staff st ON st.id = cm.staff_id
     WHERE cm.salon_id = $1
     ORDER BY label ASC`,
    [salonId]
  ));
  const { rows: typeRows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT pricing_type FROM client_memberships WHERE salon_id = $1 AND pricing_type IS NOT NULL ORDER BY pricing_type ASC`,
    [salonId]
  ));
  return {
    memberships: rows.map((r: any) => ({ id: r.id, label: r.label })),
    staff: staffRows.map((r: any) => ({ id: r.id, label: r.label })),
    pricing_types: typeRows.map((r: any) => String(r.pricing_type)),
  };
},

async getMemberSaleReportRows(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; search?: string; status?: string; statuses?: string[];
    membership_id?: string; membership_ids?: string[]; staff_ids?: string[]; pricing_type?: string; pricing_types?: string[];
    price_min?: number; price_max?: number;
    page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: MemberSaleReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values, nextIndex } = this._buildMemberSaleWhere(salonId, filters);
  let idx = nextIndex;

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    SELECT
      cm.id,
      cm.client_id,
      TO_CHAR(cm.purchased_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'YYYY-MM-DD') AS purchased_at,
      TO_CHAR(cm.expires_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'YYYY-MM-DD') AS expiry_date,
      s.invoice_number,
      cm.client_name,
      cm.mobile AS client_phone,
      NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), '') AS staff_name,
      cm.membership_name,
      cm.pricing_type,
      -- The configured plan benefit (flat credit or discount %), not what
      -- the client paid — that's price_paid below, a separate column.
      CASE
        WHEN cm.pricing_type = 'percentage' THEN cm.discount_percent
        WHEN cm.pricing_type = 'value' THEN m.price
        ELSE NULL
      END AS value_amount,
      m.description AS membership_description,
      cm.price_paid,
      cm.payment_method,
      (${this._MEMBER_STATUS_EXPR}) AS status,
      COUNT(*) OVER() AS total_count
    FROM client_memberships cm
    LEFT JOIN memberships m ON m.id = cm.membership_id
    LEFT JOIN staff st ON st.id = cm.staff_id
    LEFT JOIN sales s ON s.id = cm.sale_id
    WHERE ${where}
    ORDER BY cm.purchased_at DESC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: MemberSaleReportRow[] = rows.map((row: any) => ({
    id: row.id,
    client_id: row.client_id,
    purchased_at: row.purchased_at,
    expiry_date: row.expiry_date ?? null,
    invoice_number: row.invoice_number,
    client_name: row.client_name,
    client_phone: row.client_phone ?? null,
    staff_name: row.staff_name ?? "—",
    membership_name: row.membership_name,
    pricing_type: row.pricing_type,
    value_amount: row.value_amount != null ? Number(row.value_amount) : null,
    extra_benefits: this._extractExtraBenefits(row.membership_description),
    price_paid: Number(row.price_paid ?? 0),
    payment_method: row.payment_method,
    status: row.status,
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// Powers the Membership Sale report's Graph page.
async getMemberSaleChartTrend(
  salonId: string,
  filters: MemberSaleChartFilters,
  granularity: "day" | "week" | "month" = "day"
): Promise<{ date: string; count: number; revenue: number }[]> {
  const { where, values } = this._buildMemberSaleWhere(salonId, filters);
  const istInstant = `cm.purchased_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')`;
  const dayExpr = granularity === "month"
    ? `TO_CHAR(date_trunc('month', ${istInstant}), 'YYYY-MM-DD')`
    : granularity === "week"
    ? `TO_CHAR(date_trunc('week', ${istInstant}), 'YYYY-MM-DD')`
    : `TO_CHAR(${istInstant}, 'YYYY-MM-DD')`;

  const query = `
    SELECT
      ${dayExpr} AS day,
      COUNT(*)::int AS count,
      COALESCE(SUM(cm.price_paid::numeric), 0) AS revenue
    FROM client_memberships cm
    WHERE ${where}
    GROUP BY day
    ORDER BY day ASC
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  return rows.map((r: any) => ({
    date: String(r.day),
    count: Number(r.count ?? 0),
    revenue: Math.round(Number(r.revenue ?? 0)),
  }));
},

async getMemberSaleChartTopMemberships(
  salonId: string,
  filters: MemberSaleChartFilters,
  limit: number = 5
): Promise<{ membership_name: string; count: number; revenue: number }[]> {
  const { where, values, nextIndex } = this._buildMemberSaleWhere(salonId, filters);

  const query = `
    SELECT
      cm.membership_name,
      COUNT(*)::int AS count,
      COALESCE(SUM(cm.price_paid::numeric), 0) AS revenue
    FROM client_memberships cm
    WHERE ${where}
    GROUP BY cm.membership_name
    ORDER BY revenue DESC
    LIMIT $${nextIndex}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, limit]));
  return rows.map((r: any) => ({
    membership_name: String(r.membership_name ?? "—"),
    count: Number(r.count ?? 0),
    revenue: Math.round(Number(r.revenue ?? 0)),
  }));
},

async getMemberSaleChartTopStaff(
  salonId: string,
  filters: MemberSaleChartFilters,
  limit: number = 5
): Promise<{ staff_id: string | null; staff_name: string; revenue: number }[]> {
  const { where, values, nextIndex } = this._buildMemberSaleWhere(salonId, filters);

  const query = `
    SELECT
      cm.staff_id,
      COALESCE(NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), ''), 'Unknown') AS staff_name,
      COALESCE(SUM(cm.price_paid::numeric), 0) AS revenue
    FROM client_memberships cm
    LEFT JOIN staff st ON st.id = cm.staff_id
    WHERE ${where}
    GROUP BY cm.staff_id, staff_name
    ORDER BY revenue DESC
    LIMIT $${nextIndex}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, limit]));
  return rows.map((r: any) => ({
    staff_id: r.staff_id ? String(r.staff_id) : null,
    staff_name: r.staff_name,
    revenue: Math.round(Number(r.revenue ?? 0)),
  }));
},

// ======================================================
// APPOINTMENT DETAIL REPORT (independent report API)
// POST /api/report/appointment-detail — reads the appointments table
// directly (JOIN clients/staff/payments), one row per service in the
// services JSONB array. This queries the DB table directly, which is NOT
// the same as calling the Appointment HTTP API/service (still off-limits).
// ======================================================

async getAppointmentDetailReport(
  salonId: string,
  filters: {
    from?: string; to?: string; statuses?: string[];
    search?: string; payment_methods?: string[]; staff_ids?: string[];
    home_service?: string;
    page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: AppointmentDetailReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const values: any[] = [salonId];
  const where = ["a.salon_id = $1"];
  let idx = 2;
  const homeServiceCondition = homeServiceSql(filters.home_service);
  if (homeServiceCondition) where.push(homeServiceCondition);

  // Anchored to +05:30 (IST) day boundaries, not the DB session's UTC —
  // see the identical fix/comment in appointments.repository.ts::listBySalonId.
  // Casting a bare "YYYY-MM-DD" to ::date compares against UTC midnight
  // (05:30 IST), silently dropping/shifting appointments booked in the
  // IST 00:00–05:30 window across the date boundary.
  if (filters.from) {
    where.push(`a.scheduled_at >= ($${idx++}::date::timestamp AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))`);
    values.push(filters.from);
  }
  if (filters.to) {
    where.push(`a.scheduled_at < (($${idx++}::date + interval '1 day')::timestamp AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))`);
    values.push(filters.to);
  }
  if (filters.statuses && filters.statuses.length > 0) {
    // appointments.status is a native Postgres ENUM (appointment_status),
    // not text — `a.status = ANY($n::text[])` throws "operator does not
    // exist: appointment_status = text" (no implicit enum/text comparison),
    // which safeQuery lets propagate, failing the whole report request
    // whenever any status filter is applied. Casting the column itself to
    // text lets it compare against the plain text[] array from the request.
    where.push(`${EFFECTIVE_APPT_STATUS_SQL} = ANY($${idx++}::text[])`);
    values.push(filters.statuses);
  }
  // No `else` branch excluding 'deleted' here on purpose — with no status
  // filter applied, every status (including deleted) shows by default, same
  // as any other status. Previously this had a hardcoded `a.deleted_at IS
  // NULL`, which — since deletion sets both status='deleted' AND
  // deleted_at=NOW() together (appointments.repository.ts `UPDATE
  // appointments SET status = 'deleted', deleted_at = NOW()`) — silently
  // dropped every deleted row unconditionally, even when the caller
  // explicitly asked for statuses=['deleted']; the "Deleted" status filter
  // could never return anything. Product decision: deleted appointments stay
  // visible in the report by default (not hidden) so deleting one doesn't
  // make it disappear from view entirely — confirmed with the report owner.

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 10));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;

  // Outer-query filters (search/payment method/staff) run against columns
  // only available after exploding+joining, so they're built as a second
  // WHERE list applied to the final SELECT rather than folded into `where`
  // above (which only scopes the `matched` CTE against raw appointments
  // columns).
  const outerWhere: string[] = [];
  if (filters.search?.trim()) {
    outerWhere.push(`(
      COALESCE(e.client_name, '') ILIKE $${idx}
      OR COALESCE(e.phone_number, '') ILIKE $${idx}
      OR COALESCE(e.invoice_number, '') ILIKE $${idx}
      OR COALESCE(e.item_name, '') ILIKE $${idx}
      OR EXISTS (SELECT 1 FROM unnest(e.staff_names) AS listed(name) WHERE listed.name ILIKE $${idx})
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }
  if (filters.payment_methods && filters.payment_methods.length > 0) {
    // payment_method is a free-text label ("Cash", "Card", "Cash+Card", ...),
    // not a fixed enum, so an exact match on "Cash" would miss split
    // payments like "Cash+Card" — match by substring per selected method
    // instead (confirmed with product owner).
    outerWhere.push(`(${filters.payment_methods.map(() => `e.payment_method ILIKE $${idx++}`).join(" OR ")})`);
    filters.payment_methods.forEach(m => values.push(`%${m}%`));
  }
  if (filters.staff_ids && filters.staff_ids.length > 0) {
    outerWhere.push(`(COALESCE(
      CASE WHEN e.item_staff_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           THEN e.item_staff_id::uuid END,
      e.staff_id
    ) = ANY($${idx}::uuid[]) OR e.co_staff_ids ?| ($${idx}::uuid[])::text[])`);
    idx++;
    values.push(filters.staff_ids);
  }
  const outerWhereClause = outerWhere.length ? `WHERE ${outerWhere.join(" AND ")}` : "";

  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    WITH matched AS (
      SELECT a.*, ${EFFECTIVE_APPT_STATUS_SQL} AS effective_status
      FROM appointments a
      WHERE ${where.join(" AND ")}
    ),
    exploded AS (
      SELECT
        m.id, m.scheduled_at, m.duration_minutes, m.created_at, m.client_id, m.staff_id, m.effective_status AS status,
        'service' AS item_type,
        svc.value->>'name' AS item_name,
        NULLIF(svc.value->>'staff_id', '') AS item_staff_id,
        NULLIF(svc.value->>'staff_name', '') AS item_staff_name,
        COALESCE(NULLIF(svc.value->>'price', '')::numeric, 0) AS item_price,
        COALESCE(svc.value->'co_staff_ids', '[]'::jsonb) AS co_staff_ids
      FROM matched m
      LEFT JOIN LATERAL jsonb_array_elements(COALESCE(m.services, '[]'::jsonb)) AS svc(value) ON TRUE
      WHERE svc.value IS NOT NULL

      UNION ALL

      SELECT
        m.id, m.scheduled_at, m.duration_minutes, m.created_at, m.client_id, m.staff_id, m.effective_status AS status,
        'product' AS item_type,
        prod.value->>'name' AS item_name,
        NULLIF(prod.value->>'staff_id', '') AS item_staff_id,
        NULLIF(prod.value->>'staff_name', '') AS item_staff_name,
        COALESCE(NULLIF(prod.value->>'price', '')::numeric, 0) AS item_price,
        '[]'::jsonb AS co_staff_ids
      FROM matched m
      LEFT JOIN LATERAL jsonb_array_elements(COALESCE(m.product_items, '[]'::jsonb)) AS prod(value) ON TRUE
      WHERE prod.value IS NOT NULL

      UNION ALL

      SELECT
        m.id, m.scheduled_at, m.duration_minutes, m.created_at, m.client_id, m.staff_id, m.effective_status AS status,
        'package' AS item_type,
        pkg.value->>'name' AS item_name,
        NULLIF(pkg.value->>'staff_id', '') AS item_staff_id,
        NULLIF(pkg.value->>'staff_name', '') AS item_staff_name,
        COALESCE(NULLIF(pkg.value->>'price', '')::numeric, 0) AS item_price,
        '[]'::jsonb AS co_staff_ids
      FROM matched m
      LEFT JOIN LATERAL jsonb_array_elements(COALESCE(m.package_items, '[]'::jsonb)) AS pkg(value) ON TRUE
      WHERE pkg.value IS NOT NULL

      UNION ALL

      SELECT
        m.id, m.scheduled_at, m.duration_minutes, m.created_at, m.client_id, m.staff_id, m.effective_status AS status,
        'membership' AS item_type,
        mem.value->>'name' AS item_name,
        NULLIF(mem.value->>'staff_id', '') AS item_staff_id,
        NULLIF(mem.value->>'staff_name', '') AS item_staff_name,
        COALESCE(NULLIF(mem.value->>'price', '')::numeric, 0) AS item_price,
        '[]'::jsonb AS co_staff_ids
      FROM matched m
      LEFT JOIN LATERAL jsonb_array_elements(COALESCE(m.membership_items, '[]'::jsonb)) AS mem(value) ON TRUE
      WHERE mem.value IS NOT NULL
    ),
    base AS (
      SELECT
        e.*,
        -- DB session runs in UTC (see config/database.ts) — TO_CHAR on a bare
        -- timestamptz here silently formatted the UTC instant, not the IST
        -- wall-clock time the booking was made for, so this report's Time
        -- column disagreed with the Booking Details page (which the frontend
        -- renders from the raw scheduled_at, converted to IST in the
        -- browser). Converting explicitly to IST here keeps this report's
        -- formatted strings consistent with every other screen.
        TO_CHAR(e.scheduled_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'YYYY-MM-DD') AS appointment_date,
        TO_CHAR(e.scheduled_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'HH12:MI AM') AS time,
        TO_CHAR(e.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'YYYY-MM-DD') AS booked_date,
        c.full_name AS client_name,
        c.phone_number,
        COALESCE(
          e.item_staff_name,
          NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), '')
        ) AS staff_name,
        ARRAY[COALESCE(e.item_staff_name, NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), ''))]
          || ARRAY(
            SELECT NULLIF(TRIM(CONCAT(COALESCE(person.first_name, ''), ' ', COALESCE(person.last_name, ''))), '')
            FROM jsonb_array_elements_text(e.co_staff_ids) AS extra(id)
            JOIN staff person ON person.id::text = extra.id AND person.salon_id = $1
          ) AS staff_names,
        pay.payment_method,
        pay.paid_amount,
        s.invoice_number
      FROM exploded e
      LEFT JOIN clients c ON e.client_id = c.id
      LEFT JOIN staff st ON st.id = COALESCE(
        CASE WHEN e.item_staff_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
             THEN e.item_staff_id::uuid END,
        e.staff_id
      )
      LEFT JOIN LATERAL (
        SELECT p.payment_method, p.paid_amount
        FROM payments p
        WHERE p.appointment_id = e.id
        ORDER BY p.created_at DESC
        LIMIT 1
      ) pay ON TRUE
      LEFT JOIN LATERAL (
        SELECT s.invoice_number
        FROM sales s
        WHERE s.appointment_id = e.id
        ORDER BY s.created_at DESC
        LIMIT 1
      ) s ON TRUE
    ),
    filtered AS (
      SELECT e.*
      FROM base e
      ${outerWhereClause}
    ),
    -- One row per appointment/bill (not per line item) — a bill with
    -- multiple services and/or multiple staff used to surface as one row
    -- per exploded item, each showing the full appointment amount (see the
    -- e.paid_amount fix above), which read as duplicate bills instead of a
    -- single invoice with several items. Items and staff are combined into
    -- one display string per appointment, same STRING_AGG grouping Daily
    -- Sheet already uses, and the per-item price is summed back to the
    -- invoice total.
    names_by_appointment AS (
      SELECT f.id, STRING_AGG(DISTINCT listed.name, ', ' ORDER BY listed.name) AS staff_name
      FROM filtered f
      CROSS JOIN LATERAL unnest(f.staff_names) AS listed(name)
      WHERE listed.name IS NOT NULL
      GROUP BY f.id
    ),
    grouped AS (
      SELECT
        e.id,
        MIN(e.appointment_date) AS appointment_date,
        MIN(e.time) AS time,
        MIN(e.booked_date) AS booked_date,
        MIN(e.client_name) AS client_name,
        STRING_AGG(DISTINCT COALESCE(e.item_name, '—'), ', ' ORDER BY COALESCE(e.item_name, '—')) AS item_name,
        STRING_AGG(DISTINCT e.item_type, ', ' ORDER BY e.item_type) AS item_type,
        MIN(n.staff_name) AS staff_name,
        -- duration_minutes is the appointment's own field, identical on
        -- every exploded item row — MAX is a no-op collapse, not a real
        -- aggregation (summing would multiply it by the item count).
        MAX(e.duration_minutes) AS duration,
        SUM(COALESCE(e.item_price, e.paid_amount, 0)) AS amount,
        MIN(e.payment_method) AS payment_method,
        MIN(e.status) AS payment_status,
        MIN(e.scheduled_at) AS scheduled_at
      FROM filtered e
      LEFT JOIN names_by_appointment n ON n.id = e.id
      GROUP BY e.id
    )
    SELECT
      id, appointment_date, time, booked_date, client_name,
      item_name, item_type, staff_name, duration, amount,
      payment_method, payment_status,
      COUNT(*) OVER() AS total_count
    FROM grouped
    ORDER BY scheduled_at DESC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: AppointmentDetailReportRow[] = rows.map((row: any) => ({
    id: row.id,
    appointment_date: row.appointment_date,
    time: row.time,
    booked_date: row.booked_date,
    client_name: row.client_name,
    item_name: row.item_name,
    item_type: row.item_type,
    staff_name: row.staff_name,
    duration: Number(row.duration ?? 0),
    amount: Number(row.amount ?? 0),
    payment_method: row.payment_method,
    payment_status: row.payment_status,
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// ======================================================
// ONLINE APPOINTMENT REPORT (independent report API)
// POST /api/report/online-appointment — identical query to Appointment
// Detail above, with one added condition: only appointments classified as
// booked online (APPOINTMENT_SOURCE_SQL = 'Online'). There's no dedicated
// booking-source column on the appointments table — this reuses the same
// heuristic (title doesn't look like a walk-in AND client_id is present)
// that the rest of the app already uses to distinguish Online vs Walk-in.
// ======================================================
async getOnlineAppointmentReport(
  salonId: string,
  filters: {
    from?: string; to?: string; statuses?: string[];
    search?: string; payment_methods?: string[]; staff_ids?: string[];
    home_service?: string;
    page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: OnlineAppointmentReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const values: any[] = [salonId];
  // APPOINTMENT_SOURCE_SQL only needs a.title/a.client_id, both present on
  // the raw appointments row, so the online-only filter can be folded
  // directly into this initial WHERE (scoping the `matched` CTE) rather than
  // needing the later joined/outer stage.
  const where = ["a.salon_id = $1", `(${APPOINTMENT_SOURCE_SQL}) = 'Online'`];
  let idx = 2;
  const homeServiceCondition = homeServiceSql(filters.home_service);
  if (homeServiceCondition) where.push(homeServiceCondition);

  if (filters.from) {
    where.push(`a.scheduled_at >= ($${idx++}::date::timestamp AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))`);
    values.push(filters.from);
  }
  if (filters.to) {
    where.push(`a.scheduled_at < (($${idx++}::date + interval '1 day')::timestamp AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))`);
    values.push(filters.to);
  }
  if (filters.statuses && filters.statuses.length > 0) {
    where.push(`${EFFECTIVE_APPT_STATUS_SQL} = ANY($${idx++}::text[])`);
    values.push(filters.statuses);
  }

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 10));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;

  const outerWhere: string[] = [];
  if (filters.search?.trim()) {
    outerWhere.push(`(
      COALESCE(e.client_name, '') ILIKE $${idx}
      OR COALESCE(e.phone_number, '') ILIKE $${idx}
      OR COALESCE(e.invoice_number, '') ILIKE $${idx}
      OR COALESCE(e.item_name, '') ILIKE $${idx}
      OR EXISTS (SELECT 1 FROM unnest(e.staff_names) AS listed(name) WHERE listed.name ILIKE $${idx})
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }
  if (filters.payment_methods && filters.payment_methods.length > 0) {
    outerWhere.push(`(${filters.payment_methods.map(() => `e.payment_method ILIKE $${idx++}`).join(" OR ")})`);
    filters.payment_methods.forEach(m => values.push(`%${m}%`));
  }
  if (filters.staff_ids && filters.staff_ids.length > 0) {
    outerWhere.push(`(COALESCE(
      CASE WHEN e.item_staff_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           THEN e.item_staff_id::uuid END,
      e.staff_id
    ) = ANY($${idx}::uuid[]) OR e.co_staff_ids ?| ($${idx}::uuid[])::text[])`);
    idx++;
    values.push(filters.staff_ids);
  }
  const outerWhereClause = outerWhere.length ? `WHERE ${outerWhere.join(" AND ")}` : "";

  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    WITH matched AS (
      SELECT a.*, ${EFFECTIVE_APPT_STATUS_SQL} AS effective_status
      FROM appointments a
      WHERE ${where.join(" AND ")}
    ),
    exploded AS (
      SELECT
        m.id, m.scheduled_at, m.duration_minutes, m.created_at, m.client_id, m.staff_id, m.effective_status AS status,
        'service' AS item_type,
        svc.value->>'name' AS item_name,
        NULLIF(svc.value->>'staff_id', '') AS item_staff_id,
        NULLIF(svc.value->>'staff_name', '') AS item_staff_name,
        COALESCE(NULLIF(svc.value->>'price', '')::numeric, 0) AS item_price,
        COALESCE(svc.value->'co_staff_ids', '[]'::jsonb) AS co_staff_ids
      FROM matched m
      LEFT JOIN LATERAL jsonb_array_elements(COALESCE(m.services, '[]'::jsonb)) AS svc(value) ON TRUE
      WHERE svc.value IS NOT NULL

      UNION ALL

      SELECT
        m.id, m.scheduled_at, m.duration_minutes, m.created_at, m.client_id, m.staff_id, m.effective_status AS status,
        'product' AS item_type,
        prod.value->>'name' AS item_name,
        NULLIF(prod.value->>'staff_id', '') AS item_staff_id,
        NULLIF(prod.value->>'staff_name', '') AS item_staff_name,
        COALESCE(NULLIF(prod.value->>'price', '')::numeric, 0) AS item_price,
        '[]'::jsonb AS co_staff_ids
      FROM matched m
      LEFT JOIN LATERAL jsonb_array_elements(COALESCE(m.product_items, '[]'::jsonb)) AS prod(value) ON TRUE
      WHERE prod.value IS NOT NULL

      UNION ALL

      SELECT
        m.id, m.scheduled_at, m.duration_minutes, m.created_at, m.client_id, m.staff_id, m.effective_status AS status,
        'package' AS item_type,
        pkg.value->>'name' AS item_name,
        NULLIF(pkg.value->>'staff_id', '') AS item_staff_id,
        NULLIF(pkg.value->>'staff_name', '') AS item_staff_name,
        COALESCE(NULLIF(pkg.value->>'price', '')::numeric, 0) AS item_price,
        '[]'::jsonb AS co_staff_ids
      FROM matched m
      LEFT JOIN LATERAL jsonb_array_elements(COALESCE(m.package_items, '[]'::jsonb)) AS pkg(value) ON TRUE
      WHERE pkg.value IS NOT NULL

      UNION ALL

      SELECT
        m.id, m.scheduled_at, m.duration_minutes, m.created_at, m.client_id, m.staff_id, m.effective_status AS status,
        'membership' AS item_type,
        mem.value->>'name' AS item_name,
        NULLIF(mem.value->>'staff_id', '') AS item_staff_id,
        NULLIF(mem.value->>'staff_name', '') AS item_staff_name,
        COALESCE(NULLIF(mem.value->>'price', '')::numeric, 0) AS item_price,
        '[]'::jsonb AS co_staff_ids
      FROM matched m
      LEFT JOIN LATERAL jsonb_array_elements(COALESCE(m.membership_items, '[]'::jsonb)) AS mem(value) ON TRUE
      WHERE mem.value IS NOT NULL
    ),
    base AS (
      SELECT
        e.*,
        TO_CHAR(e.scheduled_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'YYYY-MM-DD') AS appointment_date,
        TO_CHAR(e.scheduled_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'HH12:MI AM') AS time,
        TO_CHAR(e.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'YYYY-MM-DD') AS booked_date,
        c.full_name AS client_name,
        c.phone_number,
        COALESCE(
          e.item_staff_name,
          NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), '')
        ) AS staff_name,
        ARRAY[COALESCE(e.item_staff_name, NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), ''))]
          || ARRAY(
            SELECT NULLIF(TRIM(CONCAT(COALESCE(person.first_name, ''), ' ', COALESCE(person.last_name, ''))), '')
            FROM jsonb_array_elements_text(e.co_staff_ids) AS extra(id)
            JOIN staff person ON person.id::text = extra.id AND person.salon_id = $1
          ) AS staff_names,
        pay.payment_method,
        pay.paid_amount,
        s.invoice_number
      FROM exploded e
      LEFT JOIN clients c ON e.client_id = c.id
      LEFT JOIN staff st ON st.id = COALESCE(
        CASE WHEN e.item_staff_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
             THEN e.item_staff_id::uuid END,
        e.staff_id
      )
      LEFT JOIN LATERAL (
        SELECT p.payment_method, p.paid_amount
        FROM payments p
        WHERE p.appointment_id = e.id
        ORDER BY p.created_at DESC
        LIMIT 1
      ) pay ON TRUE
      LEFT JOIN LATERAL (
        SELECT s.invoice_number
        FROM sales s
        WHERE s.appointment_id = e.id
        ORDER BY s.created_at DESC
        LIMIT 1
      ) s ON TRUE
    ),
    filtered AS (
      SELECT e.*
      FROM base e
      ${outerWhereClause}
    ),
    names_by_appointment AS (
      SELECT f.id, STRING_AGG(DISTINCT listed.name, ', ' ORDER BY listed.name) AS staff_name
      FROM filtered f
      CROSS JOIN LATERAL unnest(f.staff_names) AS listed(name)
      WHERE listed.name IS NOT NULL
      GROUP BY f.id
    ),
    grouped AS (
      SELECT
        e.id,
        MIN(e.appointment_date) AS appointment_date,
        MIN(e.time) AS time,
        MIN(e.booked_date) AS booked_date,
        MIN(e.client_name) AS client_name,
        -- Needed so the frontend can offer "Send Campaign" (WhatsApp) on
        -- selected rows without a second round-trip to look up each client's
        -- phone number — every exploded item row for one appointment shares
        -- the same client, so MIN is a no-op collapse here, same as the
        -- other per-appointment (not per-item) fields above.
        MIN(e.phone_number) AS client_phone,
        STRING_AGG(DISTINCT COALESCE(e.item_name, '—'), ', ' ORDER BY COALESCE(e.item_name, '—')) AS item_name,
        STRING_AGG(DISTINCT e.item_type, ', ' ORDER BY e.item_type) AS item_type,
        MIN(n.staff_name) AS staff_name,
        MAX(e.duration_minutes) AS duration,
        SUM(COALESCE(e.item_price, e.paid_amount, 0)) AS amount,
        MIN(e.payment_method) AS payment_method,
        MIN(e.status) AS payment_status,
        MIN(e.scheduled_at) AS scheduled_at
      FROM filtered e
      LEFT JOIN names_by_appointment n ON n.id = e.id
      GROUP BY e.id
    )
    SELECT
      g.id, ap.booking_number, g.appointment_date, g.time, g.booked_date, g.client_name, g.client_phone,
      g.item_name, g.item_type, g.staff_name, g.duration, g.amount,
      g.payment_method, g.payment_status,
      COUNT(*) OVER() AS total_count
    FROM grouped g
    -- booking_number is the salon's running Booking ID (1, 2, 3 ...); NULL for bookings made before it existed.
    LEFT JOIN appointments ap ON ap.id = g.id
    ORDER BY g.scheduled_at DESC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: OnlineAppointmentReportRow[] = rows.map((row: any) => ({
    id: row.id,
    booking_number: row.booking_number != null ? Number(row.booking_number) : null,
    appointment_date: row.appointment_date,
    time: row.time,
    booked_date: row.booked_date,
    client_name: row.client_name,
    client_phone: row.client_phone ?? null,
    item_name: row.item_name,
    item_type: row.item_type,
    staff_name: row.staff_name,
    duration: Number(row.duration ?? 0),
    amount: Number(row.amount ?? 0),
    payment_method: row.payment_method,
    payment_status: row.payment_status,
  }));
  const effectiveLimit2 = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit2,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit2)),
    },
  };
},

// ======================================================
// UPCOMING APPOINTMENTS REPORT (independent report API)
// POST /api/report/upcoming-appointments — reads the appointments table
// directly (JOIN clients/staff/client_packages), scoped to future,
// still-booked appointments only (scheduled_at >= now, status = 'booked'),
// ordered soonest-first. Appointment Type is derived from package/membership
// coverage on the appointment — there is no dedicated column (see the
// comment on UpcomingAppointmentsReportRow in reports.types.ts). Queries the
// DB table directly, which is NOT the same as calling the Appointment HTTP
// API/service (still off-limits).
// ======================================================

async getUpcomingAppointmentsReport(
  salonId: string,
  filters: {
    from?: string; to?: string;
    search?: string;
    client_ids?: string[]; staff_ids?: string[]; service_ids?: string[]; package_ids?: string[];
    statuses?: string[]; appointment_types?: string[];
    home_service?: string;
    page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: UpcomingAppointmentsReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const values: any[] = [salonId];
  // "Upcoming" always means future-dated; by default it also excludes
  // cancelled/no-show/deleted (those aren't appointments staff still need to
  // prepare for) — but the caller's own Appointment Status filter can widen
  // that back out (e.g. explicitly reviewing cancelled upcoming bookings),
  // same "empty selection ≠ narrower than explicit ANY" convention as
  // getAppointmentDetailReport's statuses filter above.
  const where = ["a.salon_id = $1", "a.scheduled_at >= NOW()"];
  let idx = 2;
  const homeServiceCondition = homeServiceSql(filters.home_service);
  if (homeServiceCondition) where.push(homeServiceCondition);
  if (filters.statuses && filters.statuses.length > 0) {
    where.push(`a.status::text = ANY($${idx++}::text[])`);
    values.push(filters.statuses);
  } else {
    where.push(`a.status::text NOT IN ('cancelled', 'no-show', 'deleted')`);
  }

  // Same IST day-boundary anchoring as Appointment Detail — see the identical
  // fix/comment in appointments.repository.ts::listBySalonId.
  if (filters.from) {
    where.push(`a.scheduled_at >= ($${idx++}::date::timestamp AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))`);
    values.push(filters.from);
  }
  if (filters.to) {
    where.push(`a.scheduled_at < (($${idx++}::date + interval '1 day')::timestamp AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))`);
    values.push(filters.to);
  }
  if (filters.client_ids && filters.client_ids.length > 0) {
    where.push(`a.client_id = ANY($${idx++}::uuid[])`);
    values.push(filters.client_ids);
  }
  if (filters.staff_ids && filters.staff_ids.length > 0) {
    where.push(`(a.staff_id = ANY($${idx}::uuid[]) OR ${sharedBookingStaffSql("a")} && $${idx}::uuid[])`);
    idx++;
    values.push(filters.staff_ids);
  }

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 10));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;

  // Outer-query filters (search/service/package/type) run against columns
  // only available after deriving service_name/package_name/appointment_type
  // below, so — same convention as Appointment Detail's outerWhere — they're
  // built as a second WHERE list applied after that CTE rather than folded
  // into `where` above.
  const outerWhere: string[] = [];
  if (filters.search?.trim()) {
    outerWhere.push(`(
      COALESCE(b.client_name, '') ILIKE $${idx}
      OR COALESCE(b.mobile_number, '') ILIKE $${idx}
      OR COALESCE(b.service_name, '') ILIKE $${idx}
      OR COALESCE(b.package_name, '') ILIKE $${idx}
      OR COALESCE(b.staff_name, '') ILIKE $${idx}
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }
  if (filters.service_ids && filters.service_ids.length > 0) {
    outerWhere.push(`b.service_ids && $${idx++}::uuid[]`);
    values.push(filters.service_ids);
  }
  if (filters.package_ids && filters.package_ids.length > 0) {
    outerWhere.push(`b.package_ids && $${idx++}::uuid[]`);
    values.push(filters.package_ids);
  }
  if (filters.appointment_types && filters.appointment_types.length > 0) {
    outerWhere.push(`b.appointment_type = ANY($${idx++}::text[])`);
    values.push(filters.appointment_types);
  }
  const outerWhereClause = outerWhere.length ? `WHERE ${outerWhere.join(" AND ")}` : "";

  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    WITH matched AS (
      SELECT a.*
      FROM appointments a
      WHERE ${where.join(" AND ")}
    ),
    base AS (
      SELECT
        m.id,
        m.scheduled_at,
        -- DB session runs in UTC — convert explicitly to IST so this
        -- report's Time/Date columns agree with the Booking Details page.
        TO_CHAR(m.scheduled_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'YYYY-MM-DD') AS appointment_date,
        TO_CHAR(m.scheduled_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'HH12:MI AM') AS time,
        c.full_name AS client_name,
        c.phone_number AS mobile_number,
        COALESCE(
          NULLIF((
            SELECT STRING_AGG(DISTINCT svc.value->>'name', ', ' ORDER BY svc.value->>'name')
            FROM jsonb_array_elements(COALESCE(m.services, '[]'::jsonb)) AS svc(value)
          ), ''),
          '—'
        ) AS service_name,
        COALESCE((
          SELECT ARRAY_AGG(DISTINCT (svc.value->>'service_id')::uuid)
          FROM jsonb_array_elements(COALESCE(m.services, '[]'::jsonb)) AS svc(value)
          WHERE svc.value->>'service_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        ), ARRAY[]::uuid[]) AS service_ids,
        -- Package name comes from two different places depending on how the
        -- package got onto this appointment: package_items[] holds a NEW
        -- package being sold on this same visit (name/package_id inline on
        -- the item), while an existing package being *redeemed* is recorded
        -- per-service — services[].client_package_id points at the client's
        -- client_packages row and carries no name/id of its own, so it has
        -- to be resolved via that join. Both are real "package appointments"
        -- and neither alone covers every case, so both are unioned here.
        COALESCE(
          NULLIF((
            SELECT STRING_AGG(DISTINCT name, ', ' ORDER BY name) FROM (
              SELECT pkg.value->>'name' AS name
              FROM jsonb_array_elements(COALESCE(m.package_items, '[]'::jsonb)) AS pkg(value)
              UNION
              SELECT cp.package_name AS name
              FROM jsonb_array_elements(COALESCE(m.services, '[]'::jsonb)) AS svc(value)
              JOIN client_packages cp
                ON cp.id = NULLIF(svc.value->>'client_package_id', '')::uuid
              WHERE svc.value->>'client_package_id' IS NOT NULL
            ) names
          ), ''),
          '—'
        ) AS package_name,
        COALESCE((
          SELECT ARRAY_AGG(DISTINCT id) FROM (
            SELECT (pkg.value->>'package_id')::uuid AS id
            FROM jsonb_array_elements(COALESCE(m.package_items, '[]'::jsonb)) AS pkg(value)
            WHERE pkg.value->>'package_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            UNION
            SELECT NULLIF(svc.value->>'client_package_id', '')::uuid AS id
            FROM jsonb_array_elements(COALESCE(m.services, '[]'::jsonb)) AS svc(value)
            WHERE svc.value->>'client_package_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          ) ids
        ), ARRAY[]::uuid[]) AS package_ids,
        ${bookingStaffNamesSql("m")} AS staff_name,
        m.status AS appointment_status,
        -- Membership takes priority over package when an appointment somehow
        -- carries both, same as it would be billed (membership wallet
        -- deducted first) — otherwise "Regular" whenever it's plain services/
        -- products with no package/membership coverage at all. Package
        -- coverage includes both a package being sold this visit
        -- (package_items non-empty) and a service redeeming an existing
        -- package (services[].is_package_service / client_package_id).
        CASE
          WHEN jsonb_array_length(COALESCE(m.membership_items, '[]'::jsonb)) > 0 THEN 'Membership Service'
          WHEN jsonb_array_length(COALESCE(m.package_items, '[]'::jsonb)) > 0 THEN 'Package Service'
          WHEN EXISTS (
            SELECT 1 FROM jsonb_array_elements(COALESCE(m.services, '[]'::jsonb)) AS svc(value)
            WHERE (svc.value->>'is_package_service')::boolean IS TRUE
               OR svc.value->>'client_package_id' IS NOT NULL
          ) THEN 'Package Service'
          WHEN EXISTS (
            SELECT 1 FROM client_package_session_history h WHERE h.appointment_id = m.id
          ) THEN 'Package Service'
          ELSE 'Regular'
        END AS appointment_type,
        -- "Description" — same payment-source-preview column Sales Summary
        -- shows (there derived from payment_method/payment_reference on a
        -- real sale; here, since an upcoming appointment has no sale yet,
        -- derived from the same package/membership coverage signals as
        -- appointment_type above). "—" for Regular: how it'll actually be
        -- paid isn't known until checkout.
        CASE
          WHEN jsonb_array_length(COALESCE(m.membership_items, '[]'::jsonb)) > 0 THEN 'Membership'
          WHEN jsonb_array_length(COALESCE(m.package_items, '[]'::jsonb)) > 0 THEN 'Package'
          WHEN EXISTS (
            SELECT 1 FROM jsonb_array_elements(COALESCE(m.services, '[]'::jsonb)) AS svc(value)
            WHERE (svc.value->>'is_package_service')::boolean IS TRUE
               OR svc.value->>'client_package_id' IS NOT NULL
          ) THEN 'Package'
          WHEN EXISTS (
            SELECT 1 FROM client_package_session_history h WHERE h.appointment_id = m.id
          ) THEN 'Package'
          ELSE '—'
        END AS description
      FROM matched m
      LEFT JOIN clients c ON c.id = m.client_id
    ),
    filtered AS (
      SELECT b.*
      FROM base b
      ${outerWhereClause}
    )
    SELECT
      id, appointment_date, time, client_name, mobile_number,
      service_name, package_name, staff_name, appointment_status,
      appointment_type, description, scheduled_at,
      COUNT(*) OVER() AS total_count
    FROM filtered
    ORDER BY scheduled_at ASC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;

  const items: UpcomingAppointmentsReportRow[] = rows.map((row: any) => ({
    id: row.id,
    appointment_date: row.appointment_date,
    time: row.time,
    client_name: row.client_name,
    mobile_number: row.mobile_number,
    service_name: row.service_name,
    package_name: row.package_name,
    staff_name: row.staff_name,
    appointment_status: row.appointment_status,
    appointment_type: row.appointment_type,
    description: row.description,
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// Distinct clients/staff/services/packages appearing on this salon's
// currently-upcoming appointments (same "filters_available" convention as
// Daily Sheet's getDailySheetFiltersAvailable) — scoped to the live upcoming
// set, not the whole catalog, so a service nobody has booked yet doesn't
// clutter the dropdown.
async getUpcomingAppointmentsFiltersAvailable(salonId: string): Promise<UpcomingAppointmentsFiltersAvailable> {
  const { rows: clientRows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT c.id, c.full_name AS label
     FROM appointments a
     JOIN clients c ON c.id = a.client_id
     WHERE a.salon_id = $1 AND a.status = 'booked' AND a.scheduled_at >= NOW()
     ORDER BY label ASC`,
    [salonId]
  ));

  const { rows: staffRows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT st.id, TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))) AS label
     FROM appointments a
     JOIN staff st ON st.id = ANY(${bookingStaffIdsSql("a")})
     WHERE a.salon_id = $1 AND a.status = 'booked' AND a.scheduled_at >= NOW()
     ORDER BY label ASC`,
    [salonId]
  ));

  const { rows: serviceRows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT
       (svc.value->>'service_id')::uuid AS id,
       svc.value->>'name' AS label
     FROM appointments a
     CROSS JOIN LATERAL jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)
     WHERE a.salon_id = $1 AND a.status = 'booked' AND a.scheduled_at >= NOW()
       AND svc.value->>'service_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     ORDER BY label ASC`,
    [salonId]
  ));

  const { rows: packageRows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT
       (pkg.value->>'package_id')::uuid AS id,
       pkg.value->>'name' AS label
     FROM appointments a
     CROSS JOIN LATERAL jsonb_array_elements(COALESCE(a.package_items, '[]'::jsonb)) AS pkg(value)
     WHERE a.salon_id = $1 AND a.status = 'booked' AND a.scheduled_at >= NOW()
       AND pkg.value->>'package_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     ORDER BY label ASC`,
    [salonId]
  ));

  return {
    clients: clientRows.map((r: any) => ({ id: r.id, label: r.label })),
    staff: staffRows.map((r: any) => ({ id: r.id, label: r.label })),
    services: serviceRows.map((r: any) => ({ id: r.id, label: r.label })),
    packages: packageRows.map((r: any) => ({ id: r.id, label: r.label })),
  };
},

// ======================================================
// WA MARKETING CAMPAIGN REPORT (independent report API)
// POST /api/report/wa-campaign — reads wa_campaigns directly (template
// joined by name), one row per campaign, with per-contact status counts
// aggregated live from wa_campaign_contacts (wa_campaigns' own
// sent_count/delivered_count/etc columns are never written to after
// insert — stale, not the source of truth).
// ======================================================

_buildWaCampaignWhere(
  salonId: string,
  filters: {
    search?: string; statuses?: string[]; template_ids?: string[];
    date_from?: string; date_to?: string;
  }
): { where: string; values: any[]; nextIndex: number } {
  const values: any[] = [salonId];
  const where = ["c.salon_id = $1"];
  let idx = 2;

  if (filters.search?.trim()) {
    where.push(`(
      c.name ILIKE $${idx}
      OR COALESCE(t.name, '') ILIKE $${idx}
      OR c.id::text ILIKE $${idx}
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }
  if (filters.statuses && filters.statuses.length > 0) {
    where.push(`c.status = ANY($${idx++}::text[])`);
    values.push(filters.statuses);
  }
  if (filters.template_ids && filters.template_ids.length > 0) {
    where.push(`c.template_id = ANY($${idx++}::uuid[])`);
    values.push(filters.template_ids);
  }
  if (filters.date_from) {
    where.push(`c.created_at >= $${idx++}::date`);
    values.push(filters.date_from);
  }
  if (filters.date_to) {
    where.push(`c.created_at < ($${idx++}::date + interval '1 day')`);
    values.push(filters.date_to);
  }

  return { where: where.join(" AND "), values, nextIndex: idx };
},

// Delivery/read rate bucket, applied as a HAVING-equivalent filter on the
// already-aggregated per-campaign counts (sent/delivered/read only exist
// after the wa_campaign_contacts GROUP BY, so this can't be a plain WHERE).
_waCampaignBucketClause(column: "delivered" | "read", bucket?: "high" | "medium" | "low" | "none"): string | null {
  if (!bucket) return null;
  const rate = `(CASE WHEN sent = 0 THEN 0 ELSE ${column}::numeric / sent END)`;
  if (bucket === "none") return `${rate} = 0`;
  if (bucket === "low") return `sent > 0 AND ${rate} > 0 AND ${rate} < 0.5`;
  if (bucket === "medium") return `${rate} >= 0.5 AND ${rate} < 0.9`;
  return `${rate} >= 0.9`; // high
},

_WA_CAMPAIGN_AGG(where: string): string {
  return `
    WITH agg AS (
      SELECT
        c.id, c.name, c.template_id, c.status, c.created_at,
        COALESCE(t.name, 'Deleted template') AS template_name,
        COALESCE(c.total_contacts, 0) AS total_contacts,
        ${WA_SENT_COUNT} AS sent,
        ${WA_DELIVERED_COUNT} AS delivered,
        ${WA_READ_COUNT} AS read,
        ${WA_FAILED_COUNT} AS failed,
        ${WA_BLOCKED_COUNT} AS blocked
      FROM wa_campaigns c
      LEFT JOIN wa_templates t ON t.id = c.template_id
      LEFT JOIN wa_campaign_contacts cc ON cc.campaign_id = c.id
      WHERE ${where}
      GROUP BY c.id, c.name, c.template_id, c.status, c.created_at, t.name, c.total_contacts
    )
  `;
},

async getWaCampaignReportStats(
  salonId: string,
  filters: {
    search?: string; statuses?: string[]; template_ids?: string[];
    date_from?: string; date_to?: string;
    delivery_bucket?: "high" | "medium" | "low" | "none";
    read_bucket?: "high" | "medium" | "low" | "none";
  }
): Promise<WaCampaignReportStats> {
  const { where, values } = this._buildWaCampaignWhere(salonId, filters);

  const bucketClauses = [
    this._waCampaignBucketClause("delivered", filters.delivery_bucket),
    this._waCampaignBucketClause("read", filters.read_bucket),
  ].filter((c): c is string => !!c);
  const havingClause = bucketClauses.length ? `WHERE ${bucketClauses.join(" AND ")}` : "";

  const query = `
    ${this._WA_CAMPAIGN_AGG(where)}
    SELECT
      COUNT(*)::int AS total_campaigns,
      COALESCE(SUM(total_contacts), 0) AS total_contacts,
      COALESCE(SUM(sent), 0) AS total_sent,
      COALESCE(SUM(delivered), 0) AS total_delivered,
      COALESCE(SUM(read), 0) AS total_read,
      COALESCE(SUM(failed), 0) AS total_failed,
      COALESCE(SUM(blocked), 0) AS total_blocked
    FROM agg
    ${havingClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  const r = rows[0] ?? {};
  const total_sent = Number(r.total_sent ?? 0);
  const total_delivered = Number(r.total_delivered ?? 0);
  const total_read = Number(r.total_read ?? 0);
  return {
    total_campaigns: Number(r.total_campaigns ?? 0),
    total_contacts: Number(r.total_contacts ?? 0),
    total_sent,
    total_delivered,
    total_read,
    total_failed: Number(r.total_failed ?? 0),
    total_blocked: Number(r.total_blocked ?? 0),
    avg_delivery_rate: total_sent > 0 ? (total_delivered / total_sent) * 100 : 0,
    avg_read_rate: total_sent > 0 ? (total_read / total_sent) * 100 : 0,
  };
},

async getWaCampaignReportRows(
  salonId: string,
  filters: {
    search?: string; statuses?: string[]; template_ids?: string[];
    date_from?: string; date_to?: string;
    delivery_bucket?: "high" | "medium" | "low" | "none";
    read_bucket?: "high" | "medium" | "low" | "none";
    page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: WaCampaignReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values } = this._buildWaCampaignWhere(salonId, filters);

  const bucketClauses = [
    this._waCampaignBucketClause("delivered", filters.delivery_bucket),
    this._waCampaignBucketClause("read", filters.read_bucket),
  ].filter((c): c is string => !!c);
  const havingClause = bucketClauses.length ? `WHERE ${bucketClauses.join(" AND ")}` : "";

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${values.length + 1} OFFSET $${values.length + 2}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    ${this._WA_CAMPAIGN_AGG(where)}
    SELECT *, COUNT(*) OVER() AS total_count
    FROM agg
    ${havingClause}
    ORDER BY created_at DESC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: WaCampaignReportRow[] = rows.map((row: any) => ({
    id: row.id,
    name: row.name,
    template_id: row.template_id,
    template_name: row.template_name,
    status: row.status,
    created_at: row.created_at,
    total_contacts: Number(row.total_contacts ?? 0),
    sent: Number(row.sent ?? 0),
    delivered: Number(row.delivered ?? 0),
    read: Number(row.read ?? 0),
    failed: Number(row.failed ?? 0),
    blocked: Number(row.blocked ?? 0),
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

async getWaCampaignFiltersAvailable(salonId: string): Promise<WaCampaignFiltersAvailable> {
  const { rows } = await safeQuery(() => pool.query(
    `SELECT id, name AS label FROM wa_templates WHERE salon_id = $1 ORDER BY name ASC`,
    [salonId]
  ));
  return { templates: rows.map((r: any) => ({ id: r.id, label: r.label })) };
},

// ======================================================
// OPEN RATE REPORT (independent report API)
// POST /api/report/open-rate — campaign engagement, built on the SAME
// wa_campaign_contacts state definitions the WA Marketing Campaign report
// uses (WA_*_COUNT above), so the two reports can never disagree.
//
// Where it deliberately differs from that report: Open Rate is
// read / DELIVERED, not read / sent. A message that never reached the
// handset had no chance of being opened, so counting it in the denominator
// understates engagement — hence the spec's "do not count failed messages"
// and "only from successfully delivered messages". The WA Campaign report's
// avg_read_rate (read / sent) answers a different question and is left alone.
//
// Channel is currently always 'whatsapp': the generic campaigns /
// campaign_recipients tables that would carry SMS/Email exist but are empty
// and nothing writes to them, so there is no second channel to union in yet.
// ======================================================

_buildOpenRateWhere(
  salonId: string,
  filters: OpenRateReportFilters
): { where: string; values: any[]; nextIndex: number } {
  const values: any[] = [salonId];
  const where = ["c.salon_id = $1"];
  let idx = 2;

  if (filters.search?.trim()) {
    where.push(`(c.name ILIKE $${idx} OR COALESCE(t.name, '') ILIKE $${idx})`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }
  if (filters.campaign_ids && filters.campaign_ids.length > 0) {
    where.push(`c.id = ANY($${idx++}::uuid[])`);
    values.push(filters.campaign_ids);
  }
  if (filters.campaign_statuses && filters.campaign_statuses.length > 0) {
    where.push(`c.status = ANY($${idx++}::text[])`);
    values.push(filters.campaign_statuses);
  }
  // Message-level status as a campaign filter means "this campaign has at
  // least one message in that state". It deliberately does NOT restrict which
  // messages get counted — narrowing the rows themselves would drop delivered
  // messages out of the denominator and inflate every open rate on screen.
  if (filters.message_statuses && filters.message_statuses.length > 0) {
    where.push(`EXISTS (
      SELECT 1 FROM wa_campaign_contacts x
      WHERE x.campaign_id = c.id AND x.status = ANY($${idx}::text[])
    )`);
    values.push(filters.message_statuses);
    idx++;
  }
  // Only whatsapp exists today; an explicit request for anything else can
  // never match, so it returns nothing rather than silently ignoring the filter.
  if (filters.channels && filters.channels.length > 0 && !filters.channels.includes("whatsapp")) {
    where.push("FALSE");
  }
  if (filters.date_from) {
    where.push(`c.created_at >= $${idx++}::date`);
    values.push(filters.date_from);
  }
  if (filters.date_to) {
    where.push(`c.created_at < ($${idx++}::date + INTERVAL '1 day')`);
    values.push(filters.date_to);
  }

  return { where: where.join(" AND "), values, nextIndex: idx };
},

_OPEN_RATE_AGG(where: string): string {
  return `
    WITH agg AS (
      SELECT
        c.id, c.name, c.status, c.created_at,
        'whatsapp'::text AS channel,
        COALESCE(t.name, 'Deleted template') AS template_name,
        COALESCE(c.total_contacts, 0) AS total_contacts,
        ${WA_SENT_COUNT} AS sent,
        ${WA_DELIVERED_COUNT} AS delivered,
        ${WA_READ_COUNT} AS opened,
        ${WA_FAILED_COUNT} AS failed,
        ${WA_BLOCKED_COUNT} AS blocked
      FROM wa_campaigns c
      LEFT JOIN wa_templates t ON t.id = c.template_id
      LEFT JOIN wa_campaign_contacts cc ON cc.campaign_id = c.id
      WHERE ${where}
      GROUP BY c.id, c.name, c.status, c.created_at, t.name, c.total_contacts
    )
  `;
},

async getOpenRateReportStats(
  salonId: string,
  filters: OpenRateReportFilters
): Promise<OpenRateReportStats> {
  const { where, values } = this._buildOpenRateWhere(salonId, filters);
  const query = `
    ${this._OPEN_RATE_AGG(where)}
    SELECT
      COUNT(*)::int AS total_campaigns,
      COALESCE(SUM(total_contacts), 0)::int AS total_recipients,
      COALESCE(SUM(sent), 0)::int      AS total_sent,
      COALESCE(SUM(delivered), 0)::int AS total_delivered,
      COALESCE(SUM(opened), 0)::int    AS total_opened,
      COALESCE(SUM(failed), 0)::int    AS total_failed,
      COALESCE(SUM(blocked), 0)::int   AS total_blocked
    FROM agg
  `;
  const { rows } = await safeQuery(() => pool.query(query, values));
  const r = rows[0] ?? {};
  const total_delivered = Number(r.total_delivered ?? 0);
  const total_opened = Number(r.total_opened ?? 0);
  return {
    total_campaigns:  Number(r.total_campaigns ?? 0),
    total_recipients: Number(r.total_recipients ?? 0),
    total_sent:       Number(r.total_sent ?? 0),
    total_delivered,
    total_opened,
    total_failed:     Number(r.total_failed ?? 0),
    total_blocked:    Number(r.total_blocked ?? 0),
    // Guarded: a campaign with no delivery receipts yet has 0 delivered, and
    // 0/0 must read as 0%, not NaN.
    open_rate: total_delivered > 0 ? (total_opened / total_delivered) * 100 : 0,
  };
},

async getOpenRateReportRows(
  salonId: string,
  filters: OpenRateReportFilters
): Promise<{
  items: OpenRateReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values } = this._buildOpenRateWhere(salonId, filters);

  // Whitelisted — these interpolate into the SQL, so they can never come
  // straight from the request body.
  const SORTABLE: Record<string, string> = {
    name: "name", created_at: "created_at", sent: "sent", delivered: "delivered",
    opened: "opened", failed: "failed",
    open_rate: "(CASE WHEN delivered > 0 THEN opened::numeric / delivered ELSE 0 END)",
  };
  const sortCol = SORTABLE[filters.sort_by ?? ""] ?? "created_at";
  const sortDir = filters.sort_dir === "asc" ? "ASC" : "DESC";

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${values.length + 1} OFFSET $${values.length + 2}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    ${this._OPEN_RATE_AGG(where)}
    SELECT *, COUNT(*) OVER() AS total_count
    FROM agg
    ORDER BY ${sortCol} ${sortDir}, created_at DESC
    ${limitClause}
  `;
  const { rows } = await safeQuery(() => pool.query(query, [...values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: OpenRateReportRow[] = rows.map((row: any) => {
    const delivered = Number(row.delivered ?? 0);
    const opened = Number(row.opened ?? 0);
    return {
      id: row.id,
      name: row.name,
      template_name: row.template_name,
      status: row.status,
      channel: row.channel,
      created_at: row.created_at,
      total_contacts: Number(row.total_contacts ?? 0),
      sent: Number(row.sent ?? 0),
      delivered,
      opened,
      failed: Number(row.failed ?? 0),
      blocked: Number(row.blocked ?? 0),
      open_rate: delivered > 0 ? (opened / delivered) * 100 : 0,
    };
  });
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// Daily open-rate trend, cohorted by SEND date: a message read three days
// after it was sent counts on the day it was sent, not the day it was read.
// That keeps each day's opened/delivered describing the same batch of
// messages — bucketing by read_at instead would put the numerator and
// denominator on different days and produce rates over 100%.
async getOpenRateTrend(
  salonId: string,
  filters: OpenRateReportFilters
): Promise<OpenRateTrendPoint[]> {
  const { where, values } = this._buildOpenRateWhere(salonId, filters);
  const query = `
    SELECT
      cc.sent_at::date AS day,
      ${WA_SENT_COUNT} AS sent,
      ${WA_DELIVERED_COUNT} AS delivered,
      ${WA_READ_COUNT} AS opened
    FROM wa_campaigns c
    LEFT JOIN wa_templates t ON t.id = c.template_id
    JOIN wa_campaign_contacts cc ON cc.campaign_id = c.id
    WHERE ${where} AND cc.sent_at IS NOT NULL
    GROUP BY cc.sent_at::date
    ORDER BY cc.sent_at::date ASC
  `;
  const { rows } = await safeQuery(() => pool.query(query, values));
  return rows.map((r: any) => {
    const delivered = Number(r.delivered ?? 0);
    const opened = Number(r.opened ?? 0);
    return {
      day: r.day instanceof Date ? r.day.toISOString().slice(0, 10) : String(r.day).slice(0, 10),
      sent: Number(r.sent ?? 0),
      delivered,
      opened,
      open_rate: delivered > 0 ? (opened / delivered) * 100 : 0,
    };
  });
},

// Drill-down: one campaign's header figures + its message content, plus the
// paginated customer list behind those numbers.
async getOpenRateCampaignDetail(
  salonId: string,
  campaignId: string,
  opts: { status?: string; page?: number; limit?: number; search?: string }
): Promise<OpenRateCampaignDetail | null> {
  const headerQuery = `
    SELECT
      c.id, c.name, c.status, c.created_at,
      'whatsapp'::text AS channel,
      COALESCE(t.name, 'Deleted template') AS template_name,
      COALESCE(t.body_text, '') AS message_body,
      COALESCE(c.total_contacts, 0) AS total_contacts,
      ${WA_SENT_COUNT} AS sent,
      ${WA_DELIVERED_COUNT} AS delivered,
      ${WA_READ_COUNT} AS opened,
      ${WA_FAILED_COUNT} AS failed,
      ${WA_BLOCKED_COUNT} AS blocked
    FROM wa_campaigns c
    LEFT JOIN wa_templates t ON t.id = c.template_id
    LEFT JOIN wa_campaign_contacts cc ON cc.campaign_id = c.id
    WHERE c.salon_id = $1 AND c.id = $2
    GROUP BY c.id, c.name, c.status, c.created_at, t.name, t.body_text, c.total_contacts
  `;
  const { rows: headerRows } = await safeQuery(() => pool.query(headerQuery, [salonId, campaignId]));
  if (headerRows.length === 0) return null;
  const h = headerRows[0];

  const values: any[] = [campaignId];
  const where = ["cc.campaign_id = $1"];
  let idx = 2;
  // Here the status filter DOES narrow rows — this is the customer list, not
  // a rate calculation, so restricting it is exactly what staff want.
  if (opts.status) {
    where.push(`cc.status = $${idx++}`);
    values.push(opts.status);
  }
  if (opts.search?.trim()) {
    where.push(`(COALESCE(cc.name,'') ILIKE $${idx} OR cc.phone ILIKE $${idx})`);
    values.push(`%${opts.search.trim()}%`);
    idx++;
  }
  const page = Math.max(1, Number(opts.page ?? 1));
  const limit = Math.min(Math.max(1, Number(opts.limit ?? 25)), 200);
  const offset = (page - 1) * limit;

  const custQuery = `
    SELECT cc.id, cc.name, cc.phone, cc.status,
           cc.sent_at, cc.delivered_at, cc.read_at,
           cc.error_message,
           COUNT(*) OVER() AS total_count
    FROM wa_campaign_contacts cc
    WHERE ${where.join(" AND ")}
    ORDER BY cc.read_at DESC NULLS LAST, cc.delivered_at DESC NULLS LAST, cc.sent_at DESC NULLS LAST
    LIMIT $${idx++} OFFSET $${idx++}
  `;
  const { rows: custRows } = await safeQuery(() => pool.query(custQuery, [...values, limit, offset]));
  const custTotal = custRows.length ? Number(custRows[0].total_count) : 0;

  const delivered = Number(h.delivered ?? 0);
  const opened = Number(h.opened ?? 0);
  return {
    id: h.id,
    name: h.name,
    status: h.status,
    channel: h.channel,
    created_at: h.created_at,
    template_name: h.template_name,
    message_body: h.message_body,
    total_contacts: Number(h.total_contacts ?? 0),
    sent: Number(h.sent ?? 0),
    delivered,
    opened,
    failed: Number(h.failed ?? 0),
    blocked: Number(h.blocked ?? 0),
    open_rate: delivered > 0 ? (opened / delivered) * 100 : 0,
    customers: custRows.map((r: any) => ({
      id: r.id,
      name: r.name || "—",
      phone: r.phone || "—",
      status: r.status,
      sent_at: r.sent_at,
      delivered_at: r.delivered_at,
      read_at: r.read_at,
      error_message: r.error_message,
    })),
    customers_pagination: {
      total: custTotal,
      page,
      limit,
      total_pages: Math.max(1, Math.ceil(custTotal / limit)),
    },
  };
},

// ======================================================
// REPLY RATE REPORT (independent report API)
// POST /api/report/reply-rate — how many recipients wrote back.
//
// Reuses the Open Rate report's filter builder verbatim (same campaigns,
// same filters) and the same WA_*_COUNT state definitions, so all three
// campaign reports agree on sent/delivered/failed for any given campaign.
//
// Denominator note: reply_rate is replied / SENT, not replied / delivered —
// deliberately different from Open Rate. Two reasons. First, it's the figure
// staff actually asked for ("we sent 100, 30 replied"). Second, delivery
// receipts are frequently missing on this system (most contacts sit at SENT
// forever), so a delivered-based denominator can be smaller than the number
// of replies — a reply proves delivery even when no receipt arrived — which
// would produce rates above 100%. Sent is always well defined.
// ======================================================

_REPLY_RATE_AGG(where: string): string {
  return `
    WITH ${WA_INBOUND_CTE},
    agg AS (
      SELECT
        c.id, c.name, c.status, c.created_at,
        'whatsapp'::text AS channel,
        COALESCE(t.name, 'Deleted template') AS template_name,
        COALESCE(c.total_contacts, 0) AS total_contacts,
        ${WA_SENT_COUNT} AS sent,
        ${WA_DELIVERED_COUNT} AS delivered,
        ${WA_READ_COUNT} AS opened,
        ${WA_FAILED_COUNT} AS failed,
        ${WA_REACHED_COUNT} AS reached,
        ${WA_REPLIED_COUNT} AS replied
      FROM wa_campaigns c
      LEFT JOIN wa_templates t ON t.id = c.template_id
      LEFT JOIN wa_campaign_contacts cc ON cc.campaign_id = c.id
      WHERE ${where}
      GROUP BY c.id, c.name, c.status, c.created_at, t.name, c.total_contacts
    )
  `;
},

async getReplyRateReportStats(
  salonId: string,
  filters: OpenRateReportFilters
): Promise<ReplyRateReportStats> {
  const { where, values } = this._buildOpenRateWhere(salonId, filters);
  const query = `
    ${this._REPLY_RATE_AGG(where)}
    SELECT
      COUNT(*)::int AS total_campaigns,
      COALESCE(SUM(sent), 0)::int      AS total_sent,
      COALESCE(SUM(reached), 0)::int   AS total_reached,
      COALESCE(SUM(delivered), 0)::int AS total_delivered,
      COALESCE(SUM(opened), 0)::int    AS total_opened,
      COALESCE(SUM(replied), 0)::int   AS total_replied,
      COALESCE(SUM(failed), 0)::int    AS total_failed
    FROM agg
  `;
  const { rows } = await safeQuery(() => pool.query(query, values));
  const r = rows[0] ?? {};
  const total_reached = Number(r.total_reached ?? 0);
  const total_replied = Number(r.total_replied ?? 0);
  return {
    total_campaigns: Number(r.total_campaigns ?? 0),
    total_sent: Number(r.total_sent ?? 0),
    total_reached,
    total_delivered: Number(r.total_delivered ?? 0),
    total_opened: Number(r.total_opened ?? 0),
    total_replied,
    total_failed: Number(r.total_failed ?? 0),
    // Over messages that actually went out — see WA_REACHED_COUNT.
    reply_rate: total_reached > 0 ? (total_replied / total_reached) * 100 : 0,
  };
},

async getReplyRateReportRows(
  salonId: string,
  filters: OpenRateReportFilters
): Promise<{
  items: ReplyRateReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values } = this._buildOpenRateWhere(salonId, filters);

  const SORTABLE: Record<string, string> = {
    name: "name", created_at: "created_at", sent: "sent", delivered: "delivered",
    opened: "opened", replied: "replied",
    reply_rate: "(CASE WHEN reached > 0 THEN replied::numeric / reached ELSE 0 END)",
  };
  const sortCol = SORTABLE[filters.sort_by ?? ""] ?? "created_at";
  const sortDir = filters.sort_dir === "asc" ? "ASC" : "DESC";

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${values.length + 1} OFFSET $${values.length + 2}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    ${this._REPLY_RATE_AGG(where)}
    SELECT *, COUNT(*) OVER() AS total_count
    FROM agg
    ORDER BY ${sortCol} ${sortDir}, created_at DESC
    ${limitClause}
  `;
  const { rows } = await safeQuery(() => pool.query(query, [...values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: ReplyRateReportRow[] = rows.map((row: any) => {
    const reached = Number(row.reached ?? 0);
    const replied = Number(row.replied ?? 0);
    return {
      id: row.id,
      name: row.name,
      template_name: row.template_name,
      status: row.status,
      channel: row.channel,
      created_at: row.created_at,
      total_contacts: Number(row.total_contacts ?? 0),
      sent: Number(row.sent ?? 0),
      reached,
      delivered: Number(row.delivered ?? 0),
      opened: Number(row.opened ?? 0),
      failed: Number(row.failed ?? 0),
      replied,
      reply_rate: reached > 0 ? (replied / reached) * 100 : 0,
    };
  });
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// Drill-down: recipients of one campaign, each with the timestamp of their
// first in-window reply (null when they never wrote back).
async getReplyRateCampaignDetail(
  salonId: string,
  campaignId: string,
  opts: { replied?: "yes" | "no"; page?: number; limit?: number; search?: string }
): Promise<ReplyRateCampaignDetail | null> {
  const headerQuery = `
    WITH ${WA_INBOUND_CTE}
    SELECT
      c.id, c.name, c.status, c.created_at,
      'whatsapp'::text AS channel,
      COALESCE(t.name, 'Deleted template') AS template_name,
      COALESCE(t.body_text, '') AS message_body,
      COALESCE(c.total_contacts, 0) AS total_contacts,
      ${WA_SENT_COUNT} AS sent,
      ${WA_DELIVERED_COUNT} AS delivered,
      ${WA_READ_COUNT} AS opened,
      ${WA_FAILED_COUNT} AS failed,
      ${WA_REPLIED_COUNT} AS replied
    FROM wa_campaigns c
    LEFT JOIN wa_templates t ON t.id = c.template_id
    LEFT JOIN wa_campaign_contacts cc ON cc.campaign_id = c.id
    WHERE c.salon_id = $1 AND c.id = $2
    GROUP BY c.id, c.name, c.status, c.created_at, t.name, t.body_text, c.total_contacts
  `;
  const { rows: headerRows } = await safeQuery(() => pool.query(headerQuery, [salonId, campaignId]));
  if (headerRows.length === 0) return null;
  const h = headerRows[0];

  const values: any[] = [salonId, campaignId];
  let idx = 3;
  const extra: string[] = [];
  if (opts.replied === "yes") extra.push("r.first_reply_at IS NOT NULL");
  if (opts.replied === "no")  extra.push("r.first_reply_at IS NULL");
  if (opts.search?.trim()) {
    extra.push(`(COALESCE(cc.name,'') ILIKE $${idx} OR cc.phone ILIKE $${idx})`);
    values.push(`%${opts.search.trim()}%`);
    idx++;
  }
  const page = Math.max(1, Number(opts.page ?? 1));
  const limit = Math.min(Math.max(1, Number(opts.limit ?? 25)), 200);
  const offset = (page - 1) * limit;

  const custQuery = `
    WITH ${WA_INBOUND_CTE}
    SELECT cc.id, cc.name, cc.phone, cc.status,
           cc.sent_at, cc.delivered_at, cc.read_at,
           r.first_reply_at,
           COUNT(*) OVER() AS total_count
    FROM wa_campaign_contacts cc
    LEFT JOIN LATERAL (
      SELECT MIN(i.sent_at) AS first_reply_at
      FROM inbound i
      WHERE cc.sent_at IS NOT NULL
        -- Same "actually went out" gate as WA_REPLIED_PREDICATE, so a
        -- recipient can never show a reply time the header didn't count.
        AND cc.status IN ('SENT','DELIVERED','READ')
        AND i.phone_norm = ${PHONE_NORM("cc.phone")}
        AND i.sent_at >= cc.sent_at
        AND i.sent_at < cc.sent_at + ${WA_REPLY_WINDOW}
    ) r ON TRUE
    WHERE cc.campaign_id = $2${extra.length ? ` AND ${extra.join(" AND ")}` : ""}
    ORDER BY r.first_reply_at DESC NULLS LAST, cc.sent_at DESC NULLS LAST
    LIMIT $${idx++} OFFSET $${idx++}
  `;
  const { rows: custRows } = await safeQuery(() => pool.query(custQuery, [...values, limit, offset]));
  const custTotal = custRows.length ? Number(custRows[0].total_count) : 0;

  const reached = Number(h.reached ?? 0);
  const replied = Number(h.replied ?? 0);
  return {
    id: h.id,
    name: h.name,
    status: h.status,
    channel: h.channel,
    created_at: h.created_at,
    template_name: h.template_name,
    message_body: h.message_body,
    total_contacts: Number(h.total_contacts ?? 0),
    sent: Number(h.sent ?? 0),
    reached,
    delivered: Number(h.delivered ?? 0),
    opened: Number(h.opened ?? 0),
    failed: Number(h.failed ?? 0),
    replied,
    reply_rate: reached > 0 ? (replied / reached) * 100 : 0,
    customers: custRows.map((r: any) => ({
      id: r.id,
      name: r.name || "—",
      phone: r.phone || "—",
      status: r.status,
      sent_at: r.sent_at,
      delivered_at: r.delivered_at,
      read_at: r.read_at,
      first_reply_at: r.first_reply_at,
    })),
    customers_pagination: {
      total: custTotal,
      page,
      limit,
      total_pages: Math.max(1, Math.ceil(custTotal / limit)),
    },
  };
},

async getOpenRateFiltersAvailable(salonId: string): Promise<OpenRateFiltersAvailable> {
  const { rows } = await safeQuery(() => pool.query(
    `SELECT id, name AS label FROM wa_campaigns WHERE salon_id = $1 ORDER BY created_at DESC`,
    [salonId]
  ));
  return { campaigns: rows.map((r: any) => ({ id: r.id, label: r.label })) };
},

// ======================================================
// BIRTHDAY CAMPAIGN PERFORMANCE REPORT (independent report API)
// One row per birthday_wishes send in wa_automation_logs — no campaign
// grouping exists for automation events, unlike wa_campaigns, so this is a
// flat message-log report rather than a per-campaign rollup.
// ======================================================

_buildBirthdayCampaignWhere(
  salonId: string,
  filters: BirthdayCampaignReportFilters
): { where: string; values: any[] } {
  const conditions: string[] = ["l.salon_id = $1", "l.event_type = 'birthday_wishes'"];
  const values: any[] = [salonId];
  let idx = 2;

  if (filters.search?.trim()) {
    conditions.push(`(COALESCE(c.first_name || ' ' || c.last_name, '') ILIKE $${idx} OR l.phone_number ILIKE $${idx})`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }
  if (filters.statuses && filters.statuses.length > 0) {
    conditions.push(`l.status = ANY($${idx++})`);
    values.push(filters.statuses);
  }
  if (filters.date_from) {
    conditions.push(`l.created_at >= $${idx++}`);
    values.push(filters.date_from);
  }
  if (filters.date_to) {
    conditions.push(`l.created_at < ($${idx++}::date + INTERVAL '1 day')`);
    values.push(filters.date_to);
  }

  return { where: conditions.join(" AND "), values };
},

async getBirthdayCampaignReportStats(
  salonId: string,
  filters: BirthdayCampaignReportFilters
): Promise<BirthdayCampaignReportStats> {
  const { where, values } = this._buildBirthdayCampaignWhere(salonId, filters);
  const query = `
    SELECT
      COUNT(*) FILTER (WHERE l.status IN ('SENT','DELIVERED','READ'))::int AS total_sent,
      COUNT(*) FILTER (WHERE l.status IN ('DELIVERED','READ'))::int       AS total_delivered,
      COUNT(*) FILTER (WHERE l.status = 'READ')::int                     AS total_read,
      COUNT(*) FILTER (WHERE l.status = 'FAILED')::int                   AS total_failed
    FROM wa_automation_logs l
    LEFT JOIN clients c ON c.id = l.client_id
    WHERE ${where}
  `;
  const { rows } = await safeQuery(() => pool.query(query, values));
  const r = rows[0] ?? {};
  const total_sent = Number(r.total_sent ?? 0);
  const total_delivered = Number(r.total_delivered ?? 0);
  const total_read = Number(r.total_read ?? 0);
  return {
    total_sent,
    total_delivered,
    total_read,
    total_failed: Number(r.total_failed ?? 0),
    // Guarded: no sends yet must read as 0%, not NaN.
    delivery_rate: total_sent > 0 ? (total_delivered / total_sent) * 100 : 0,
    read_rate: total_delivered > 0 ? (total_read / total_delivered) * 100 : 0,
  };
},

async getBirthdayCampaignReportRows(
  salonId: string,
  filters: BirthdayCampaignReportFilters
): Promise<{
  items: BirthdayCampaignReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values } = this._buildBirthdayCampaignWhere(salonId, filters);

  const SORTABLE: Record<string, string> = {
    client_name: "client_name", created_at: "l.created_at",
    status: "l.status", sent_at: "l.sent_at",
  };
  const sortCol = SORTABLE[filters.sort_by ?? ""] ?? "l.created_at";
  const sortDir = filters.sort_dir === "asc" ? "ASC" : "DESC";

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${values.length + 1} OFFSET $${values.length + 2}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    SELECT
      l.id, l.client_id, l.phone_number, l.template_name, l.status,
      l.failure_reason, l.sent_at, l.delivered_at, l.read_at, l.created_at,
      COALESCE(NULLIF(TRIM(CONCAT(c.first_name, ' ', COALESCE(c.last_name, ''))), ''), 'Unknown') AS client_name,
      COUNT(*) OVER() AS total_count
    FROM wa_automation_logs l
    LEFT JOIN clients c ON c.id = l.client_id
    WHERE ${where}
    ORDER BY ${sortCol} ${sortDir}, l.created_at DESC
    ${limitClause}
  `;
  const { rows } = await safeQuery(() => pool.query(query, [...values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: BirthdayCampaignReportRow[] = rows.map((row: any) => ({
    id: row.id,
    client_id: row.client_id,
    client_name: row.client_name,
    phone_number: row.phone_number,
    template_name: row.template_name,
    status: row.status,
    failure_reason: row.failure_reason,
    sent_at: row.sent_at,
    delivered_at: row.delivered_at,
    read_at: row.read_at,
    created_at: row.created_at,
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// ======================================================
// LEGACY REPORTS (dev) continued — additional service/staff/
// sales-summary-table methods restored from origin/dev.
// ======================================================

 

async getServiceRevenueCards(
  salonId: string,
  filters: { from?: string; to?: string }
) {
  const values: any[] = [salonId];

  const where = [
    "s.salon_id = $1",
    "s.status IN ('draft', 'completed', 'cancelled', 'refunded')",
    "si.item_type = 'service'",
  ];

  let index = 2;

  if (filters.from) {
    where.push(`DATE(s.created_at) >= $${index}`);
    values.push(filters.from);
    index++;
  }

  if (filters.to) {
    where.push(`DATE(s.created_at) <= $${index}`);
    values.push(filters.to);
    index++;
  }

  const { rows } = await pool.query(
    `
    SELECT
      COALESCE(SUM(si.total_price), 0) AS service_revenue,
      COALESCE(SUM(si.quantity), 0) AS services_sold,
      COUNT(DISTINCT s.id) AS invoices,
      COUNT(DISTINCT s.client_id) AS guests_served,
      COALESCE(SUM(si.discount_amount), 0) AS item_discount,
      COALESCE(SUM(s.tax_amount), 0) AS tax
    FROM sales s
    JOIN sale_items si
      ON si.sale_id = s.id
    WHERE ${where.join(" AND ")}
    `,
    values
  );

  const data = rows[0];

  return {
    service_revenue: Number(data.service_revenue),
    services_sold: Number(data.services_sold),
    invoices: Number(data.invoices),
    guests_served: Number(data.guests_served),
    discount: Number(data.item_discount),
    tax: Number(data.tax),
  };
},

async getServiceRevenueTrend(
  salonId: string,
  filters: {
    from?: string;
    to?: string;
  }
) {
  const values: any[] = [salonId];

  const where = [
    "s.salon_id = $1",
    "s.status IN ('draft', 'completed', 'cancelled', 'refunded')",
    "si.item_type = 'service'",
  ];

  let index = 2;

  if (filters.from) {
    where.push(`DATE(s.created_at) >= $${index}`);
    values.push(filters.from);
    index++;
  }

  if (filters.to) {
    where.push(`DATE(s.created_at) <= $${index}`);
    values.push(filters.to);
    index++;
  }

  let groupExpr = `TO_CHAR(s.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'Mon YYYY')`;

  if (filters.from && filters.to) {
    const from = new Date(filters.from);
    const to = new Date(filters.to);

    const diffDays =
      Math.floor(
        (to.getTime() - from.getTime()) / (1000 * 60 * 60 * 24)
      ) + 1;

    if (diffDays === 1) {
      groupExpr = `TO_CHAR(s.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'HH24:00')`;
    } else if (diffDays <= 7) {
      groupExpr = `TO_CHAR(s.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'Dy')`;
    } else if (diffDays <= 31) {
      groupExpr = `TO_CHAR(s.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'DD Mon')`;
    } else {
      groupExpr = `TO_CHAR(s.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'Mon')`;
    }
  }

  const { rows } = await pool.query(
    `
    SELECT
      ${groupExpr} AS period,
      SUM(si.total_price) AS revenue,
      SUM(si.quantity) AS quantity_sold
    FROM sales s
    INNER JOIN sale_items si
      ON si.sale_id = s.id
    WHERE ${where.join(" AND ")}
    GROUP BY 1
    ORDER BY MIN(s.created_at)
    `,
    values
  );

  return rows.map((row) => ({
    period: row.period,
    revenue: Number(row.revenue || 0),
    quantitySold: Number(row.quantity_sold || 0),
  }));
},

async getServiceCategoryRevenue(
  salonId: string,
  filters: { from?: string; to?: string }
) {
  const values: any[] = [salonId];

  const where = [
    "s.salon_id = $1",
    "s.status = 'completed'",
    "si.item_type = 'service'",
  ];

  let index = 2;

  if (filters.from) {
    where.push(`DATE(s.created_at) >= $${index}`);
    values.push(filters.from);
    index++;
  }

  if (filters.to) {
    where.push(`DATE(s.created_at) <= $${index}`);
    values.push(filters.to);
    index++;
  }

  const { rows } = await pool.query(
    `
    SELECT
      COALESCE(sc.name, 'Others') AS name,
      SUM(si.total_price) AS revenue,
      SUM(si.quantity) AS quantity,
      ROUND(
        SUM(si.total_price) * 100.0 /
        NULLIF(SUM(SUM(si.total_price)) OVER (), 0),
        2
      ) AS percentage
    FROM sales s
    JOIN sale_items si
      ON si.sale_id = s.id
    LEFT JOIN services sv
      ON sv.id = si.item_id
    LEFT JOIN service_categories sc
      ON sc.id = sv.category_id
    WHERE ${where.join(" AND ")}
    GROUP BY sc.name
    ORDER BY revenue DESC;
    `,
    values
  );

  return rows.map((row) => ({
    name: row.name,
    revenue: Number(row.revenue),
    quantity: Number(row.quantity),
    percentage: Number(row.percentage),
  }));
},

async getTopRevenueServices(
  salonId: string,
  filters: { from?: string; to?: string }
) {
  const values: any[] = [salonId];

  const where = [
    "s.salon_id = $1",
    "s.status = 'completed'",
    "si.item_type = 'service'",
  ];

  let index = 2;

  if (filters.from) {
    where.push(`DATE(s.created_at) >= $${index}`);
    values.push(filters.from);
    index++;
  }

  if (filters.to) {
    where.push(`DATE(s.created_at) <= $${index}`);
    values.push(filters.to);
    index++;
  }

  const { rows } = await pool.query(
    `
    SELECT
      COALESCE(si.name, sv.name) AS name,
      SUM(si.total_price) AS revenue,
      SUM(si.quantity) AS quantity
    FROM sales s
    JOIN sale_items si
      ON si.sale_id = s.id
    LEFT JOIN services sv
      ON sv.id = si.item_id
    WHERE ${where.join(" AND ")}
    GROUP BY COALESCE(si.name, sv.name)
    ORDER BY revenue DESC
    LIMIT 10;
    `,
    values
  );

  return rows.map((row) => ({
    name: row.name,
    revenue: Number(row.revenue),
    quantity: Number(row.quantity),
  }));
},


async getServiceRevenueAnalytics(
  salonId: string,
  filters: { from?: string; to?: string }
) {
  const values: any[] = [salonId];

  const where = [
    "s.salon_id = $1",
    "s.status = 'completed'",
    "si.item_type = 'service'",
  ];

  let index = 2;

  if (filters.from) {
    where.push(`DATE(s.created_at) >= $${index}`);
    values.push(filters.from);
    index++;
  }

  if (filters.to) {
    where.push(`DATE(s.created_at) <= $${index}`);
    values.push(filters.to);
    index++;
  }

  const [
    topStaff,
    topService,
    revenueDay,
    avgSpend,
  ] = await Promise.all([
    pool.query(
      `
      SELECT
        COALESCE(
          NULLIF(line_match.staff_name, ''),
          NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), ''),
          'Unknown'
        ) AS name,
        SUM(si.total_price) AS revenue
      FROM sales s
      JOIN sale_items si
        ON si.sale_id = s.id
      LEFT JOIN appointments a
        ON a.id = s.appointment_id
      LEFT JOIN LATERAL (
        SELECT
          NULLIF(TRIM(COALESCE(src.staff_name, '')), '') AS staff_name,
          NULLIF(src.staff_id, '')::uuid AS staff_id
        FROM (
          SELECT
            svc.value->>'staff_name' AS staff_name,
            svc.value->>'staff_id' AS staff_id,
            svc.value->>'service_id' AS item_id,
            svc.value->>'name' AS item_name,
            COALESCE(NULLIF(svc.value->>'quantity', '')::int, NULLIF(svc.value->>'qty', '')::int, 1) AS item_qty,
            COALESCE(NULLIF(svc.value->>'price', '')::numeric, 0) AS item_price
          FROM jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)

          UNION ALL

          SELECT
            pkg.value->>'staff_name' AS staff_name,
            pkg.value->>'staff_id' AS staff_id,
            pkg.value->>'package_id' AS item_id,
            pkg.value->>'name' AS item_name,
            COALESCE(NULLIF(pkg.value->>'quantity', '')::int, NULLIF(pkg.value->>'qty', '')::int, 1) AS item_qty,
            COALESCE(NULLIF(pkg.value->>'price', '')::numeric, 0) AS item_price
          FROM jsonb_array_elements(COALESCE(a.package_items, '[]'::jsonb)) AS pkg(value)
        ) src
        WHERE
          src.item_id = si.item_id::text
          OR (
            LOWER(COALESCE(src.item_name, '')) = LOWER(COALESCE(si.name, ''))
            AND src.item_qty = COALESCE(si.quantity, 1)
            AND src.item_price = COALESCE(si.unit_price::numeric, 0)
          )
        LIMIT 1
      ) line_match
        ON TRUE
      LEFT JOIN staff st
        ON st.id = COALESCE(si.staff_id, line_match.staff_id, a.staff_id, s.staff_id)
      WHERE ${where.join(" AND ")}
      GROUP BY
        COALESCE(
          NULLIF(line_match.staff_name, ''),
          NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), ''),
          'Unknown'
        )
      ORDER BY revenue DESC
      LIMIT 1
      `,
      values
    ),

    pool.query(
      `
      SELECT
        si.name,
        SUM(si.total_price) AS revenue
      FROM sales s
      JOIN sale_items si
        ON si.sale_id = s.id
      WHERE ${where.join(" AND ")}
      GROUP BY si.name
      ORDER BY revenue DESC
      LIMIT 1
      `,
      values
    ),

    pool.query(
      `
      SELECT
        TO_CHAR(s.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'FMDay') AS day_name,
        SUM(si.total_price) AS revenue
      FROM sales s
      JOIN sale_items si
        ON si.sale_id = s.id
      WHERE ${where.join(" AND ")}
      GROUP BY day_name
      ORDER BY revenue DESC
      LIMIT 1
      `,
      values
    ),

    pool.query(
      `
      SELECT
        COALESCE(
          SUM(si.total_price) /
          NULLIF(COUNT(DISTINCT s.client_id), 0),
          0
        ) AS avg_spend
      FROM sales s
      JOIN sale_items si
        ON si.sale_id = s.id
      WHERE ${where.join(" AND ")}
      `,
      values
    ),
  ]);

  // Revenue Growth
  let growth = 0;

  if (filters.from && filters.to) {
    const current = await pool.query(
      `
      SELECT COALESCE(SUM(si.total_price), 0) AS revenue
      FROM sales s
      JOIN sale_items si
        ON si.sale_id = s.id
      WHERE ${where.join(" AND ")}
      `,
      values
    );

    const diff =
      (new Date(filters.to).getTime() -
        new Date(filters.from).getTime()) /
        86400000 +
      1;

    const previous = await pool.query(
      `
      SELECT COALESCE(SUM(si.total_price), 0) AS revenue
      FROM sales s
      JOIN sale_items si
        ON si.sale_id = s.id
      WHERE
        s.salon_id = $1
        AND s.status = 'completed'
        AND si.item_type = 'service'
        AND DATE(s.created_at)
          BETWEEN ($2::date - (${diff})::int)
          AND ($2::date - 1)
      `,
      [salonId, filters.from]
    );

    const currentRevenue = Number(current.rows[0].revenue);
    const previousRevenue = Number(previous.rows[0].revenue);

    if (previousRevenue > 0) {
      growth =
        ((currentRevenue - previousRevenue) / previousRevenue) * 100;
    }
  }

  return {
    top_staff: topStaff.rows[0]?.name ?? "-",
    top_service: topService.rows[0]?.name ?? "-",
    highest_revenue_day: revenueDay.rows[0]?.day_name?.trim() ?? "-",
    avg_guest_spend: Number(avgSpend.rows[0]?.avg_spend ?? 0),
    growth: Number(growth.toFixed(2)),
  };
},

async getServiceRevenueTable(
  salonId: string,
  filters: { from?: string; to?: string }
) {
  const values: any[] = [salonId];
  const saleWhere = [
    "s.salon_id = $1",
    "s.status IN ('draft', 'completed', 'cancelled', 'refunded')",
    "si.item_type = 'service'",
  ];
  const appointmentWhere = [
    "a.salon_id = $1",
    "NOT EXISTS (SELECT 1 FROM sales sx WHERE sx.appointment_id = a.id)",
  ];

  let index = 2;

  if (filters.from) {
    saleWhere.push(`DATE(s.created_at) >= $${index}`);
    appointmentWhere.push(`DATE(a.created_at) >= $${index}`);
    values.push(filters.from);
    index++;
  }

  if (filters.to) {
    saleWhere.push(`DATE(s.created_at) <= $${index}`);
    appointmentWhere.push(`DATE(a.created_at) <= $${index}`);
    values.push(filters.to);
    index++;
  }

  // tax_amount below reads si.tax_amount (this row's own GST, see
  // pricing.engine.ts's per-row allocation) — it used to read s.tax_amount
  // (the WHOLE sale's tax), which duplicated the full bill's tax onto every
  // sibling item row, overstating total tax whenever a sale had more than
  // one item and its rows were summed together.
  const { rows } = await pool.query(
    `
    WITH sale_rows AS (
      SELECT
        s.id,
        s.invoice_number,
        c.full_name AS client_name,
        si.name AS service_name,
        COALESCE(
          NULLIF(line_match.staff_name, ''),
          NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), ''),
          ''
        ) AS staff_name,
        COALESCE(si.quantity, 1) AS quantity,
        COALESCE(si.unit_price::numeric, 0) AS unit_price,
        COALESCE(si.discount_amount::numeric, 0) AS discount,
        COALESCE(si.tax_amount::numeric, 0) AS tax_amount,
        COALESCE(si.total_price::numeric, 0) AS total_amount,
        s.payment_method,
        CASE
          WHEN a.id IS NOT NULL THEN COALESCE(apay.payment_status, 'unpaid')
          WHEN s.status = 'completed' THEN 'paid'
          WHEN s.status = 'refunded' THEN 'refunded'
          ELSE 'unpaid'
        END AS payment_status,
        COALESCE(a.status::text, s.status) AS status,
        CASE
          WHEN line_match.matched = 1 THEN 'Appointment'
          ELSE 'Sale'
        END AS source,
        s.created_at AS service_date
      FROM sales s
      JOIN sale_items si
        ON si.sale_id = s.id
      LEFT JOIN clients c
        ON c.id = s.client_id
      LEFT JOIN appointments a
        ON a.id = s.appointment_id
      LEFT JOIN LATERAL (
        SELECT
          CASE
            WHEN COUNT(*) FILTER (WHERE p.status IN ('completed', 'partial', 'refunded')) > 0
              AND COALESCE(
                MAX(p.due_amount) FILTER (
                  WHERE p.created_at = (
                    SELECT MAX(p2.created_at)
                    FROM payments p2
                    WHERE p2.appointment_id = a.id
                  )
                ),
                1
              ) = 0
            THEN 'paid'
            WHEN COUNT(*) FILTER (WHERE p.status IN ('completed', 'partial', 'refunded')) > 0
            THEN 'partial'
            ELSE 'unpaid'
          END AS payment_status
        FROM payments p
        WHERE p.appointment_id = a.id
      ) apay
        ON TRUE
      LEFT JOIN LATERAL (
        SELECT
          1 AS matched,
          NULLIF(TRIM(COALESCE(src.staff_name, '')), '') AS staff_name,
          NULLIF(src.staff_id, '')::uuid AS staff_id
        FROM (
          SELECT
            svc.value->>'staff_name' AS staff_name,
            svc.value->>'staff_id' AS staff_id,
            svc.value->>'service_id' AS item_id,
            svc.value->>'name' AS item_name,
            COALESCE(NULLIF(svc.value->>'quantity', '')::int, NULLIF(svc.value->>'qty', '')::int, 1) AS item_qty,
            COALESCE(NULLIF(svc.value->>'price', '')::numeric, 0) AS item_price
          FROM jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)

          UNION ALL

          SELECT
            pkg.value->>'staff_name' AS staff_name,
            pkg.value->>'staff_id' AS staff_id,
            pkg.value->>'package_id' AS item_id,
            pkg.value->>'name' AS item_name,
            COALESCE(NULLIF(pkg.value->>'quantity', '')::int, NULLIF(pkg.value->>'qty', '')::int, 1) AS item_qty,
            COALESCE(NULLIF(pkg.value->>'price', '')::numeric, 0) AS item_price
          FROM jsonb_array_elements(COALESCE(a.package_items, '[]'::jsonb)) AS pkg(value)
        ) src
        WHERE
          src.item_id = si.item_id::text
          OR (
            LOWER(COALESCE(src.item_name, '')) = LOWER(COALESCE(si.name, ''))
            AND src.item_qty = COALESCE(si.quantity, 1)
            AND src.item_price = COALESCE(si.unit_price::numeric, 0)
          )
        LIMIT 1
      ) line_match
        ON TRUE
      LEFT JOIN staff st
        ON st.id = COALESCE(si.staff_id, line_match.staff_id, a.staff_id, s.staff_id)
      WHERE ${saleWhere.join(" AND ")}
    ),
    appointment_rows AS (
      SELECT
        a.id,
        NULL::text AS invoice_number,
        c.full_name AS client_name,
        src.item_name AS service_name,
        COALESCE(
          NULLIF(TRIM(COALESCE(src.staff_name, '')), ''),
          NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), ''),
          ''
        ) AS staff_name,
        src.item_qty AS quantity,
        src.item_price AS unit_price,
        0::numeric AS discount,
        0::numeric AS tax_amount,
        COALESCE(src.item_total, src.item_price * src.item_qty, 0) AS total_amount,
        apay.payment_method,
        COALESCE(apay.payment_status, 'unpaid') AS payment_status,
        a.status::text AS status,
        'Appointment' AS source,
        a.created_at AS service_date
      FROM appointments a
      LEFT JOIN clients c
        ON c.id = a.client_id
      LEFT JOIN LATERAL (
        SELECT
          src.item_name,
          src.staff_name,
          src.staff_id,
          src.item_qty,
          src.item_price,
          src.item_total
        FROM (
          SELECT
            svc.value->>'name' AS item_name,
            svc.value->>'staff_name' AS staff_name,
            NULLIF(svc.value->>'staff_id', '')::uuid AS staff_id,
            COALESCE(NULLIF(svc.value->>'quantity', '')::int, NULLIF(svc.value->>'qty', '')::int, 1) AS item_qty,
            COALESCE(NULLIF(svc.value->>'price', '')::numeric, 0) AS item_price,
            COALESCE(NULLIF(svc.value->>'total', '')::numeric, COALESCE(NULLIF(svc.value->>'price', '')::numeric, 0) * COALESCE(NULLIF(svc.value->>'quantity', '')::int, NULLIF(svc.value->>'qty', '')::int, 1)) AS item_total
          FROM jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)

          UNION ALL

          SELECT
            pkg.value->>'name' AS item_name,
            pkg.value->>'staff_name' AS staff_name,
            NULLIF(pkg.value->>'staff_id', '')::uuid AS staff_id,
            COALESCE(NULLIF(pkg.value->>'quantity', '')::int, NULLIF(pkg.value->>'qty', '')::int, 1) AS item_qty,
            COALESCE(NULLIF(pkg.value->>'price', '')::numeric, 0) AS item_price,
            COALESCE(NULLIF(pkg.value->>'price', '')::numeric, 0) * COALESCE(NULLIF(pkg.value->>'quantity', '')::int, NULLIF(pkg.value->>'qty', '')::int, 1) AS item_total
          FROM jsonb_array_elements(COALESCE(a.package_items, '[]'::jsonb)) AS pkg(value)
        ) src
      ) src
        ON TRUE
      LEFT JOIN staff st
        ON st.id = COALESCE(src.staff_id, a.staff_id)
      LEFT JOIN LATERAL (
        SELECT
          CASE
            WHEN COUNT(*) FILTER (WHERE p.status IN ('completed', 'partial', 'refunded')) > 0
              AND COALESCE(
                MAX(p.due_amount) FILTER (
                  WHERE p.created_at = (
                    SELECT MAX(p2.created_at)
                    FROM payments p2
                    WHERE p2.appointment_id = a.id
                  )
                ),
                1
              ) = 0
            THEN 'paid'
            WHEN COUNT(*) FILTER (WHERE p.status IN ('completed', 'partial', 'refunded')) > 0
            THEN 'partial'
            ELSE 'unpaid'
          END AS payment_status,
          MAX(p.payment_method) FILTER (
            WHERE p.created_at = (
              SELECT MAX(p2.created_at)
              FROM payments p2
              WHERE p2.appointment_id = a.id
            )
          ) AS payment_method
        FROM payments p
        WHERE p.appointment_id = a.id
      ) apay
        ON TRUE
      WHERE
        ${appointmentWhere.join(" AND ")}
        AND src.item_name IS NOT NULL
    )
    SELECT *
    FROM (
      SELECT * FROM sale_rows
      UNION ALL
      SELECT * FROM appointment_rows
    ) service_rows
    ORDER BY service_date DESC
    `,
    values
  );

  return rows.map((row) => ({
    id: row.id,
    invoice_number: row.invoice_number,
    client_name: row.client_name,
    service_name: row.service_name,
    staff_name: row.staff_name,
    quantity: Number(row.quantity),
    unit_price: Number(row.unit_price),
    discount: Number(row.discount),
    tax_amount: Number(row.tax_amount),
    total_amount: Number(row.total_amount),
    payment_method: row.payment_method,
    payment_status: row.payment_status,
    status: row.status,
    source: row.source,
    service_date: row.service_date,
  }));
},

async getStaffRevenue(
  salonId: string,
  filters: { from?: string; to?: string }
) {
  const values: any[] = [salonId];

  const where = [
    "s.salon_id = $1",
    "s.status = 'completed'",
    "si.item_type = 'service'",
  ];

  let index = 2;

  if (filters.from) {
    where.push(`DATE(s.created_at) >= $${index}`);
    values.push(filters.from);
    index++;
  }

  if (filters.to) {
    where.push(`DATE(s.created_at) <= $${index}`);
    values.push(filters.to);
    index++;
  }

  const { rows } = await pool.query(
    `
    SELECT
      COALESCE(
        MAX(NULLIF(line_match.staff_name, '')),
        NULLIF(
          MAX(
            TRIM(
              CONCAT(
                COALESCE(st.first_name, ''),
                ' ',
                COALESCE(st.last_name, '')
              )
            )
          ),
          ''
        ),
        'Unknown'
      ) AS staff_name,

      ROUND(SUM(si.total_price), 2) AS revenue,
      SUM(si.quantity) AS services,
      COUNT(DISTINCT s.client_id) AS customers

    FROM sales s

    JOIN sale_items si
      ON si.sale_id = s.id

    LEFT JOIN appointments a
      ON a.id = s.appointment_id

    LEFT JOIN LATERAL (
      SELECT
        NULLIF(TRIM(COALESCE(src.staff_name, '')), '') AS staff_name,
        NULLIF(src.staff_id, '')::uuid AS staff_id
      FROM (
        SELECT
          svc.value->>'staff_name' AS staff_name,
          svc.value->>'staff_id' AS staff_id,
          svc.value->>'service_id' AS item_id,
          svc.value->>'name' AS item_name,
          COALESCE(NULLIF(svc.value->>'quantity', '')::int, NULLIF(svc.value->>'qty', '')::int, 1) AS item_qty,
          COALESCE(NULLIF(svc.value->>'price', '')::numeric, 0) AS item_price
        FROM jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)

        UNION ALL

        SELECT
          pkg.value->>'staff_name' AS staff_name,
          pkg.value->>'staff_id' AS staff_id,
          pkg.value->>'package_id' AS item_id,
          pkg.value->>'name' AS item_name,
          COALESCE(NULLIF(pkg.value->>'quantity', '')::int, NULLIF(pkg.value->>'qty', '')::int, 1) AS item_qty,
          COALESCE(NULLIF(pkg.value->>'price', '')::numeric, 0) AS item_price
        FROM jsonb_array_elements(COALESCE(a.package_items, '[]'::jsonb)) AS pkg(value)
      ) src
      WHERE
        src.item_id = si.item_id::text
        OR (
          LOWER(COALESCE(src.item_name, '')) = LOWER(COALESCE(si.name, ''))
          AND src.item_qty = COALESCE(si.quantity, 1)
          AND src.item_price = COALESCE(si.unit_price::numeric, 0)
        )
      LIMIT 1
    ) line_match
      ON TRUE

    LEFT JOIN staff st
      ON st.id = COALESCE(si.staff_id, line_match.staff_id, a.staff_id, s.staff_id)

    WHERE ${where.join(" AND ")}

    GROUP BY COALESCE(NULLIF(line_match.staff_name, ''), 'Unknown')

    ORDER BY revenue DESC;
    `,
    values
  );

  return rows.map((row) => ({
    name: row.staff_name,
    revenue: Number(row.revenue),
    services: Number(row.services),
    customers: Number(row.customers),
  }));
},

async getSalesSummaryTable(
  salonId: string,
  filters: {
    from?: string;
    to?: string;
    search?: string;
    page?: number;
    limit?: number;
    sort_by?: string;
    sort_order?: "asc" | "desc";
  }
): Promise<SalesSummaryTableData> {
  const page = 1;

  const values: any[] = [salonId];
  const saleWhere = [
    "s.salon_id = $1",
    "s.status IN ('draft', 'completed', 'cancelled', 'refunded')",
  ];
  const appointmentWhere = [
    "a.salon_id = $1",
    "NOT EXISTS (SELECT 1 FROM sales sx WHERE sx.appointment_id = a.id)",
    "LOWER(COALESCE(a.status::text, '')) NOT IN ('cancelled', 'no-show')",
  ];

  let index = 2;

  if (filters.from) {
    saleWhere.push(`DATE(s.created_at) >= $${index}`);
    appointmentWhere.push(`DATE(a.created_at) >= $${index}`);
    values.push(filters.from);
    index++;
  }

  if (filters.to) {
    saleWhere.push(`DATE(s.created_at) <= $${index}`);
    appointmentWhere.push(`DATE(a.created_at) <= $${index}`);
    values.push(filters.to);
    index++;
  }

  let searchClause = "";
  if (filters.search?.trim()) {
    searchClause = `
      WHERE
        COALESCE(fr.invoice_no, '') ILIKE $${index}
        OR COALESCE(fr.customer_name, '') ILIKE $${index}
        OR COALESCE(fr.mobile, '') ILIKE $${index}
        OR COALESCE(fr.staff_name, '') ILIKE $${index}
        OR COALESCE(fr.payment_method, '') ILIKE $${index}
        OR COALESCE(fr.payment_status, '') ILIKE $${index}
        OR COALESCE(fr.sale_status, '') ILIKE $${index}
        OR COALESCE(fr.services, '') ILIKE $${index}
        OR COALESCE(fr.products, '') ILIKE $${index}
        OR COALESCE(fr.packages, '') ILIKE $${index}
        OR COALESCE(fr.memberships, '') ILIKE $${index}
        OR COALESCE(fr.gift_cards, '') ILIKE $${index}
        OR COALESCE(fr.other_items, '') ILIKE $${index}
    `;
    values.push(`%${filters.search.trim()}%`);
    index++;
  }

  const sortMap: Record<string, string> = {
    invoiceNo: "invoice_no",
    date: "created_at",
    customerName: "customer_name",
    mobile: "mobile",
    staffName: "staff_name",
    paymentMethod: "payment_method",
    paymentStatus: "payment_status",
    saleStatus: "sale_status",
    grossAmount: "gross_amount",
    discount: "discount",
    tax: "tax",
    tip: "tip",
    netAmount: "net_amount",
    collectedAmount: "collected_amount",
    pendingAmount: "pending_amount",
    totalQuantity: "total_quantity",
  };

  const sortColumn = sortMap[filters.sort_by ?? ""] ?? "created_at";
  const sortOrder =
    String(filters.sort_order || "desc").toLowerCase() === "asc"
      ? "ASC"
      : "DESC";

  const baseQuery = `
    ${SALES_SUMMARY_ITEM_CTES},
    appointment_payment AS (
      SELECT
        p.appointment_id,
        COALESCE(
          SUM(COALESCE(p.paid_amount, 0)::numeric)
            FILTER (WHERE p.status IN ('completed', 'partial', 'refunded')),
          0
        ) AS collected_amount,
        COALESCE(
          MAX(COALESCE(p.due_amount, 0)::numeric) FILTER (
            WHERE p.created_at = (
              SELECT MAX(p2.created_at)
              FROM payments p2
              WHERE p2.appointment_id = p.appointment_id
            )
          ),
          0
        ) AS pending_amount,
        COALESCE(
          MAX(COALESCE(p.due_amount, 0)::numeric) FILTER (
            WHERE p.created_at = (
              SELECT MAX(p2.created_at)
              FROM payments p2
              WHERE p2.appointment_id = p.appointment_id
            )
          ),
          0
        ) AS latest_due,
        COALESCE(
          MAX(p.payment_method) FILTER (
            WHERE p.created_at = (
              SELECT MAX(p2.created_at)
              FROM payments p2
              WHERE p2.appointment_id = p.appointment_id
            )
          ),
          ''
        ) AS payment_method,
        COALESCE(
          MAX(p.status) FILTER (
            WHERE p.created_at = (
              SELECT MAX(p2.created_at)
              FROM payments p2
              WHERE p2.appointment_id = p.appointment_id
            )
          ),
          ''
        ) AS latest_status
      FROM payments p
      WHERE p.appointment_id IS NOT NULL
      GROUP BY p.appointment_id
    ),
    invoice_staff AS (
      SELECT
        staff_src.sale_id,
        COALESCE(
          STRING_AGG(staff_src.staff_name, ', ' ORDER BY staff_src.staff_name),
          ''
        ) AS staff_name
      FROM (
        SELECT DISTINCT
          ni.sale_id,
          COALESCE(
            NULLIF(TRIM(COALESCE(line_match.staff_name, '')), ''),
            NULLIF(
              TRIM(
                CONCAT(
                  COALESCE(st.first_name, ''),
                  ' ',
                  COALESCE(st.last_name, '')
                )
              ),
              ''
            ),
            'Unknown'
          ) AS staff_name
        FROM normalized_items ni
        JOIN sales s
          ON s.id = ni.sale_id
        LEFT JOIN appointments a
          ON a.id = s.appointment_id
        LEFT JOIN LATERAL (
          SELECT
            NULLIF(TRIM(COALESCE(src.staff_name, '')), '') AS staff_name,
            NULLIF(src.staff_id, '')::uuid AS staff_id
          FROM (
            SELECT
              svc.value->>'staff_name' AS staff_name,
              svc.value->>'staff_id' AS staff_id,
              svc.value->>'service_id' AS item_id,
              svc.value->>'name' AS item_name,
              COALESCE(NULLIF(svc.value->>'quantity', '')::int, NULLIF(svc.value->>'qty', '')::int, 1) AS item_qty,
              COALESCE(NULLIF(svc.value->>'price', '')::numeric, 0) AS item_price
            FROM jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)

            UNION ALL

            SELECT
              pkg.value->>'staff_name' AS staff_name,
              pkg.value->>'staff_id' AS staff_id,
              pkg.value->>'package_id' AS item_id,
              pkg.value->>'name' AS item_name,
              COALESCE(NULLIF(pkg.value->>'quantity', '')::int, NULLIF(pkg.value->>'qty', '')::int, 1) AS item_qty,
              COALESCE(NULLIF(pkg.value->>'price', '')::numeric, 0) AS item_price
            FROM jsonb_array_elements(COALESCE(a.package_items, '[]'::jsonb)) AS pkg(value)

            UNION ALL

            SELECT
              prod.value->>'staff_name' AS staff_name,
              prod.value->>'staff_id' AS staff_id,
              prod.value->>'product_id' AS item_id,
              prod.value->>'name' AS item_name,
              COALESCE(NULLIF(prod.value->>'quantity', '')::int, NULLIF(prod.value->>'qty', '')::int, 1) AS item_qty,
              COALESCE(NULLIF(prod.value->>'price', '')::numeric, 0) AS item_price
            FROM jsonb_array_elements(COALESCE(a.product_items, '[]'::jsonb)) AS prod(value)

            UNION ALL

            SELECT
              mem.value->>'staff_name' AS staff_name,
              mem.value->>'staff_id' AS staff_id,
              mem.value->>'membership_id' AS item_id,
              mem.value->>'name' AS item_name,
              COALESCE(NULLIF(mem.value->>'quantity', '')::int, NULLIF(mem.value->>'qty', '')::int, 1) AS item_qty,
              COALESCE(NULLIF(mem.value->>'price', '')::numeric, 0) AS item_price
            FROM jsonb_array_elements(COALESCE(a.membership_items, '[]'::jsonb)) AS mem(value)
          ) src
          WHERE
            src.item_id = ni.item_id
            OR (
              LOWER(COALESCE(src.item_name, '')) = LOWER(COALESCE(ni.name, ''))
              AND src.item_qty = COALESCE(ni.quantity, 1)
              AND src.item_price = COALESCE(ni.unit_price, 0)
            )
          LIMIT 1
        ) line_match
          ON TRUE
        LEFT JOIN staff st
          ON st.id = COALESCE(
            ni.item_staff_id,
            line_match.staff_id,
            a.staff_id,
            s.staff_id
          )
      ) staff_src
      GROUP BY staff_src.sale_id
    ),
    invoice_items AS (
      SELECT
        item_rows.sale_id,
        COALESCE(
          STRING_AGG(item_rows.item_label, ', ' ORDER BY item_rows.display_order, item_rows.item_label)
            FILTER (WHERE item_rows.item_type = 'service'),
          ''
        ) AS services,
        COALESCE(
          STRING_AGG(item_rows.item_label, ', ' ORDER BY item_rows.display_order, item_rows.item_label)
            FILTER (WHERE item_rows.item_type = 'product'),
          ''
        ) AS products,
        COALESCE(
          STRING_AGG(item_rows.item_label, ', ' ORDER BY item_rows.display_order, item_rows.item_label)
            FILTER (WHERE item_rows.item_type = 'package'),
          ''
        ) AS packages,
        COALESCE(
          STRING_AGG(item_rows.item_label, ', ' ORDER BY item_rows.display_order, item_rows.item_label)
            FILTER (WHERE item_rows.item_type = 'membership'),
          ''
        ) AS memberships,
        COALESCE(
          STRING_AGG(item_rows.item_label, ', ' ORDER BY item_rows.display_order, item_rows.item_label)
            FILTER (WHERE item_rows.item_type = 'gift_card'),
          ''
        ) AS gift_cards,
        COALESCE(
          STRING_AGG(item_rows.item_label, ', ' ORDER BY item_rows.display_order, item_rows.item_label)
            FILTER (WHERE item_rows.item_type NOT IN ('service', 'product', 'package', 'membership', 'gift_card')),
          ''
        ) AS other_items,
        COALESCE(SUM(item_rows.quantity), 0) AS total_quantity,
        COALESCE(
          JSONB_AGG(
            JSONB_BUILD_OBJECT(
              'itemType', item_rows.item_type,
              'itemId', item_rows.item_id,
              'name', item_rows.name,
              'quantity', item_rows.quantity,
              'unitPrice', item_rows.unit_price,
              'discount', item_rows.discount_amount,
              'total', item_rows.total_price,
              'staffName', item_rows.staff_name
            )
            ORDER BY item_rows.display_order, item_rows.name
          ),
          '[]'::jsonb
        ) AS item_details
      FROM (
        SELECT
          ni.sale_id,
          ni.item_type,
          ni.item_id,
          ni.name,
          ni.quantity,
          ni.unit_price,
          ni.discount_amount,
          ni.total_price,
          CONCAT(ni.name, ' x', ni.quantity) AS item_label,
          CASE
            WHEN ni.item_type = 'service' THEN 1
            WHEN ni.item_type = 'product' THEN 2
            WHEN ni.item_type = 'package' THEN 3
            WHEN ni.item_type = 'membership' THEN 4
            WHEN ni.item_type = 'gift_card' THEN 5
            ELSE 6
          END AS display_order,
          COALESCE(
            NULLIF(TRIM(COALESCE(line_match.staff_name, '')), ''),
            NULLIF(
              TRIM(
                CONCAT(
                  COALESCE(st.first_name, ''),
                  ' ',
                  COALESCE(st.last_name, '')
                )
              ),
              ''
            ),
            'Unknown'
          ) AS staff_name
        FROM normalized_items ni
        JOIN sales s
          ON s.id = ni.sale_id
        LEFT JOIN appointments a
          ON a.id = s.appointment_id
        LEFT JOIN LATERAL (
          SELECT
            NULLIF(TRIM(COALESCE(src.staff_name, '')), '') AS staff_name,
            NULLIF(src.staff_id, '')::uuid AS staff_id
          FROM (
            SELECT
              svc.value->>'staff_name' AS staff_name,
              svc.value->>'staff_id' AS staff_id,
              svc.value->>'service_id' AS item_id,
              svc.value->>'name' AS item_name,
              COALESCE(NULLIF(svc.value->>'quantity', '')::int, NULLIF(svc.value->>'qty', '')::int, 1) AS item_qty,
              COALESCE(NULLIF(svc.value->>'price', '')::numeric, 0) AS item_price
            FROM jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)

            UNION ALL

            SELECT
              pkg.value->>'staff_name' AS staff_name,
              pkg.value->>'staff_id' AS staff_id,
              pkg.value->>'package_id' AS item_id,
              pkg.value->>'name' AS item_name,
              COALESCE(NULLIF(pkg.value->>'quantity', '')::int, NULLIF(pkg.value->>'qty', '')::int, 1) AS item_qty,
              COALESCE(NULLIF(pkg.value->>'price', '')::numeric, 0) AS item_price
            FROM jsonb_array_elements(COALESCE(a.package_items, '[]'::jsonb)) AS pkg(value)

            UNION ALL

            SELECT
              prod.value->>'staff_name' AS staff_name,
              prod.value->>'staff_id' AS staff_id,
              prod.value->>'product_id' AS item_id,
              prod.value->>'name' AS item_name,
              COALESCE(NULLIF(prod.value->>'quantity', '')::int, NULLIF(prod.value->>'qty', '')::int, 1) AS item_qty,
              COALESCE(NULLIF(prod.value->>'price', '')::numeric, 0) AS item_price
            FROM jsonb_array_elements(COALESCE(a.product_items, '[]'::jsonb)) AS prod(value)

            UNION ALL

            SELECT
              mem.value->>'staff_name' AS staff_name,
              mem.value->>'staff_id' AS staff_id,
              mem.value->>'membership_id' AS item_id,
              mem.value->>'name' AS item_name,
              COALESCE(NULLIF(mem.value->>'quantity', '')::int, NULLIF(mem.value->>'qty', '')::int, 1) AS item_qty,
              COALESCE(NULLIF(mem.value->>'price', '')::numeric, 0) AS item_price
            FROM jsonb_array_elements(COALESCE(a.membership_items, '[]'::jsonb)) AS mem(value)
          ) src
          WHERE
            src.item_id = ni.item_id
            OR (
              LOWER(COALESCE(src.item_name, '')) = LOWER(COALESCE(ni.name, ''))
              AND src.item_qty = COALESCE(ni.quantity, 1)
              AND src.item_price = COALESCE(ni.unit_price, 0)
            )
          LIMIT 1
        ) line_match
          ON TRUE
        LEFT JOIN staff st
          ON st.id = COALESCE(
            ni.item_staff_id,
            line_match.staff_id,
            a.staff_id,
            s.staff_id
          )
      ) item_rows
      GROUP BY item_rows.sale_id
    ),
    appointment_items AS (
      SELECT
        item_rows.appointment_id,
        COALESCE(
          STRING_AGG(item_rows.item_label, ', ' ORDER BY item_rows.display_order, item_rows.item_label)
            FILTER (WHERE item_rows.item_type = 'service'),
          ''
        ) AS services,
        COALESCE(
          STRING_AGG(item_rows.item_label, ', ' ORDER BY item_rows.display_order, item_rows.item_label)
            FILTER (WHERE item_rows.item_type = 'product'),
          ''
        ) AS products,
        COALESCE(
          STRING_AGG(item_rows.item_label, ', ' ORDER BY item_rows.display_order, item_rows.item_label)
            FILTER (WHERE item_rows.item_type = 'package'),
          ''
        ) AS packages,
        COALESCE(
          STRING_AGG(item_rows.item_label, ', ' ORDER BY item_rows.display_order, item_rows.item_label)
            FILTER (WHERE item_rows.item_type = 'membership'),
          ''
        ) AS memberships,
        ''::text AS gift_cards,
        ''::text AS other_items,
        COALESCE(SUM(item_rows.quantity), 0) AS total_quantity,
        COALESCE(SUM(item_rows.line_total), 0) AS gross_amount,
        COALESCE(
          JSONB_AGG(
            JSONB_BUILD_OBJECT(
              'itemType', item_rows.item_type,
              'itemId', item_rows.item_id,
              'name', item_rows.name,
              'quantity', item_rows.quantity,
              'unitPrice', item_rows.unit_price,
              'discount', 0,
              'total', item_rows.line_total,
              'staffName', item_rows.staff_name
            )
            ORDER BY item_rows.display_order, item_rows.name
          ),
          '[]'::jsonb
        ) AS item_details
      FROM (
        SELECT
          a.id AS appointment_id,
          'service'::text AS item_type,
          COALESCE(NULLIF(svc.value->>'service_id', ''), LOWER(COALESCE(svc.value->>'name', 'service'))) AS item_id,
          COALESCE(NULLIF(svc.value->>'name', ''), 'Service') AS name,
          COALESCE(NULLIF(svc.value->>'quantity', '')::int, NULLIF(svc.value->>'qty', '')::int, 1) AS quantity,
          COALESCE(NULLIF(svc.value->>'price', '')::numeric, 0) AS unit_price,
          COALESCE(
            NULLIF(svc.value->>'total', '')::numeric,
            COALESCE(NULLIF(svc.value->>'price', '')::numeric, 0)
            * COALESCE(NULLIF(svc.value->>'quantity', '')::int, NULLIF(svc.value->>'qty', '')::int, 1)
          ) AS line_total,
          CONCAT(
            COALESCE(NULLIF(svc.value->>'name', ''), 'Service'),
            ' x',
            COALESCE(NULLIF(svc.value->>'quantity', '')::int, NULLIF(svc.value->>'qty', '')::int, 1)
          ) AS item_label,
          COALESCE(NULLIF(TRIM(COALESCE(svc.value->>'staff_name', '')), ''), 'Unknown') AS staff_name,
          1 AS display_order
        FROM appointments a
        CROSS JOIN LATERAL jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)

        UNION ALL

        SELECT
          a.id AS appointment_id,
          'product'::text AS item_type,
          COALESCE(NULLIF(prod.value->>'product_id', ''), LOWER(COALESCE(prod.value->>'name', 'product'))) AS item_id,
          COALESCE(NULLIF(prod.value->>'name', ''), 'Product') AS name,
          COALESCE(NULLIF(prod.value->>'quantity', '')::int, NULLIF(prod.value->>'qty', '')::int, 1) AS quantity,
          COALESCE(NULLIF(prod.value->>'price', '')::numeric, 0) AS unit_price,
          COALESCE(NULLIF(prod.value->>'price', '')::numeric, 0)
            * COALESCE(NULLIF(prod.value->>'quantity', '')::int, NULLIF(prod.value->>'qty', '')::int, 1) AS line_total,
          CONCAT(
            COALESCE(NULLIF(prod.value->>'name', ''), 'Product'),
            ' x',
            COALESCE(NULLIF(prod.value->>'quantity', '')::int, NULLIF(prod.value->>'qty', '')::int, 1)
          ) AS item_label,
          COALESCE(NULLIF(TRIM(COALESCE(prod.value->>'staff_name', '')), ''), 'Unknown') AS staff_name,
          2 AS display_order
        FROM appointments a
        CROSS JOIN LATERAL jsonb_array_elements(COALESCE(a.product_items, '[]'::jsonb)) AS prod(value)

        UNION ALL

        SELECT
          a.id AS appointment_id,
          'package'::text AS item_type,
          COALESCE(NULLIF(pkg.value->>'package_id', ''), LOWER(COALESCE(pkg.value->>'name', 'package'))) AS item_id,
          COALESCE(NULLIF(pkg.value->>'name', ''), 'Package') AS name,
          COALESCE(NULLIF(pkg.value->>'quantity', '')::int, NULLIF(pkg.value->>'qty', '')::int, 1) AS quantity,
          COALESCE(NULLIF(pkg.value->>'price', '')::numeric, 0) AS unit_price,
          COALESCE(NULLIF(pkg.value->>'price', '')::numeric, 0)
            * COALESCE(NULLIF(pkg.value->>'quantity', '')::int, NULLIF(pkg.value->>'qty', '')::int, 1) AS line_total,
          CONCAT(
            COALESCE(NULLIF(pkg.value->>'name', ''), 'Package'),
            ' x',
            COALESCE(NULLIF(pkg.value->>'quantity', '')::int, NULLIF(pkg.value->>'qty', '')::int, 1)
          ) AS item_label,
          COALESCE(NULLIF(TRIM(COALESCE(pkg.value->>'staff_name', '')), ''), 'Unknown') AS staff_name,
          3 AS display_order
        FROM appointments a
        CROSS JOIN LATERAL jsonb_array_elements(COALESCE(a.package_items, '[]'::jsonb)) AS pkg(value)

        UNION ALL

        SELECT
          a.id AS appointment_id,
          'membership'::text AS item_type,
          COALESCE(NULLIF(mem.value->>'membership_id', ''), LOWER(COALESCE(mem.value->>'name', 'membership'))) AS item_id,
          COALESCE(NULLIF(mem.value->>'name', ''), 'Membership') AS name,
          COALESCE(NULLIF(mem.value->>'quantity', '')::int, NULLIF(mem.value->>'qty', '')::int, 1) AS quantity,
          COALESCE(NULLIF(mem.value->>'price', '')::numeric, 0) AS unit_price,
          COALESCE(NULLIF(mem.value->>'price', '')::numeric, 0)
            * COALESCE(NULLIF(mem.value->>'quantity', '')::int, NULLIF(mem.value->>'qty', '')::int, 1) AS line_total,
          CONCAT(
            COALESCE(NULLIF(mem.value->>'name', ''), 'Membership'),
            ' x',
            COALESCE(NULLIF(mem.value->>'quantity', '')::int, NULLIF(mem.value->>'qty', '')::int, 1)
          ) AS item_label,
          COALESCE(NULLIF(TRIM(COALESCE(mem.value->>'staff_name', '')), ''), 'Unknown') AS staff_name,
          4 AS display_order
        FROM appointments a
        CROSS JOIN LATERAL jsonb_array_elements(COALESCE(a.membership_items, '[]'::jsonb)) AS mem(value)
      ) item_rows
      GROUP BY item_rows.appointment_id
    ),
    sale_rows AS (
      SELECT
        s.id AS sale_id,
        NULLIF(s.invoice_number, '') AS invoice_no,
        s.created_at,
        COALESCE(c.full_name, 'Walk-in Client') AS customer_name,
        COALESCE(c.phone_number, '') AS mobile,
        COALESCE(stf.staff_name, 'Unknown') AS staff_name,
        UPPER(
          COALESCE(
            NULLIF(ap.payment_method, ''),
            NULLIF(s.payment_method, ''),
            'N/A'
          )
        ) AS payment_method,
        CASE
          WHEN s.status = 'refunded' THEN 'Refunded'
          WHEN s.status = 'cancelled' THEN 'Cancelled'
          WHEN s.appointment_id IS NOT NULL AND COALESCE(ap.pending_amount, 0) > 0 AND COALESCE(ap.collected_amount, 0) > 0 THEN 'Partial'
          WHEN s.appointment_id IS NOT NULL AND COALESCE(ap.pending_amount, 0) > 0 THEN 'Pending'
          WHEN s.status = 'completed' THEN 'Paid'
          WHEN s.status = 'draft' THEN 'Pending'
          ELSE INITCAP(COALESCE(s.status::text, 'pending'))
        END AS payment_status,
        INITCAP(COALESCE(s.status::text, 'draft')) AS sale_status,
        COALESCE(s.subtotal::numeric, 0) AS gross_amount,
        COALESCE(s.discount_amount::numeric, 0) AS discount,
        COALESCE(s.tax_amount::numeric, 0) AS tax,
        COALESCE(s.tip_amount::numeric, 0) AS tip,
        COALESCE(s.total_amount::numeric, 0) AS net_amount,
        CASE
          WHEN s.appointment_id IS NOT NULL AND COALESCE(ap.collected_amount, 0) > 0
          THEN COALESCE(ap.collected_amount, 0)
          WHEN s.status = 'completed'
          THEN COALESCE(s.total_amount::numeric, 0)
          ELSE 0
        END AS collected_amount,
        CASE
          WHEN s.appointment_id IS NOT NULL
          THEN COALESCE(ap.pending_amount, 0)
          WHEN s.status = 'draft'
          THEN COALESCE(s.total_amount::numeric, 0)
          ELSE 0
        END AS pending_amount,
        COALESCE(items.total_quantity, 0) AS total_quantity,
        COALESCE(items.services, '') AS services,
        COALESCE(items.products, '') AS products,
        COALESCE(items.packages, '') AS packages,
        COALESCE(items.memberships, '') AS memberships,
        COALESCE(items.gift_cards, '') AS gift_cards,
        COALESCE(items.other_items, '') AS other_items,
        COALESCE(items.item_details, '[]'::jsonb) AS item_details,
        COALESCE(s.notes, '') AS notes
      FROM sales s
      LEFT JOIN clients c
        ON c.id = s.client_id
      LEFT JOIN appointment_payment ap
        ON ap.appointment_id = s.appointment_id
      LEFT JOIN invoice_staff stf
        ON stf.sale_id = s.id
      LEFT JOIN invoice_items items
        ON items.sale_id = s.id
      WHERE ${saleWhere.join(" AND ")}
    ),
    appointment_only_rows AS (
      SELECT
        a.id AS sale_id,
        NULL::text AS invoice_no,
        a.created_at,
        COALESCE(c.full_name, 'Walk-in Client') AS customer_name,
        COALESCE(c.phone_number, '') AS mobile,
        COALESCE(
          NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), ''),
          'Unknown'
        ) AS staff_name,
        UPPER(COALESCE(NULLIF(ap.payment_method, ''), 'N/A')) AS payment_method,
        CASE
          WHEN LOWER(COALESCE(ap.latest_status, '')) = 'refunded' THEN 'Refunded'
          WHEN COALESCE(ap.latest_due, 0) <= 0 AND COALESCE(ap.collected_amount, 0) > 0 THEN 'Paid'
          WHEN COALESCE(ap.collected_amount, 0) > 0 THEN 'Partial'
          ELSE 'Pending'
        END AS payment_status,
        INITCAP(COALESCE(a.status::text, 'booked')) AS sale_status,
        COALESCE(ai.gross_amount, 0) AS gross_amount,
        CASE
          WHEN LOWER(COALESCE(a.discount_type, 'flat')) = 'percentage'
          THEN ROUND(COALESCE(ai.gross_amount, 0) * COALESCE(a.discount_value::numeric, 0) / 100, 2)
          ELSE COALESCE(a.discount_value::numeric, 0)
        END AS discount,
        ROUND(
          (
            COALESCE(ai.gross_amount, 0)
            - CASE
                WHEN LOWER(COALESCE(a.discount_type, 'flat')) = 'percentage'
                THEN COALESCE(ai.gross_amount, 0) * COALESCE(a.discount_value::numeric, 0) / 100
                ELSE COALESCE(a.discount_value::numeric, 0)
              END
            + COALESCE(a.ex_charges::numeric, 0) + COALESCE(a.travel_charge::numeric, 0)
          ) * COALESCE(a.gst_percent::numeric, 0) / 100,
          2
        ) AS tax,
        COALESCE(a.tip_amount::numeric, 0) AS tip,
        ROUND(
          COALESCE(ai.gross_amount, 0)
          - CASE
              WHEN LOWER(COALESCE(a.discount_type, 'flat')) = 'percentage'
              THEN COALESCE(ai.gross_amount, 0) * COALESCE(a.discount_value::numeric, 0) / 100
              ELSE COALESCE(a.discount_value::numeric, 0)
            END
          + COALESCE(a.ex_charges::numeric, 0) + COALESCE(a.travel_charge::numeric, 0)
          + (
            (
              COALESCE(ai.gross_amount, 0)
              - CASE
                  WHEN LOWER(COALESCE(a.discount_type, 'flat')) = 'percentage'
                  THEN COALESCE(ai.gross_amount, 0) * COALESCE(a.discount_value::numeric, 0) / 100
                  ELSE COALESCE(a.discount_value::numeric, 0)
                END
              + COALESCE(a.ex_charges::numeric, 0) + COALESCE(a.travel_charge::numeric, 0)
            ) * COALESCE(a.gst_percent::numeric, 0) / 100
          )
          + COALESCE(a.tip_amount::numeric, 0),
          2
        ) AS net_amount,
        CASE
          WHEN LOWER(COALESCE(ap.latest_status, '')) = 'refunded' THEN 0
          WHEN COALESCE(ap.latest_due, 0) <= 0 AND COALESCE(ap.collected_amount, 0) > 0 THEN ROUND(
            COALESCE(ai.gross_amount, 0)
            - CASE
                WHEN LOWER(COALESCE(a.discount_type, 'flat')) = 'percentage'
                THEN COALESCE(ai.gross_amount, 0) * COALESCE(a.discount_value::numeric, 0) / 100
                ELSE COALESCE(a.discount_value::numeric, 0)
              END
            + COALESCE(a.ex_charges::numeric, 0) + COALESCE(a.travel_charge::numeric, 0)
            + (
              (
                COALESCE(ai.gross_amount, 0)
                - CASE
                    WHEN LOWER(COALESCE(a.discount_type, 'flat')) = 'percentage'
                    THEN COALESCE(ai.gross_amount, 0) * COALESCE(a.discount_value::numeric, 0) / 100
                    ELSE COALESCE(a.discount_value::numeric, 0)
                  END
                + COALESCE(a.ex_charges::numeric, 0) + COALESCE(a.travel_charge::numeric, 0)
              ) * COALESCE(a.gst_percent::numeric, 0) / 100
            )
            + COALESCE(a.tip_amount::numeric, 0),
            2
          )
          ELSE COALESCE(ap.collected_amount, 0)
        END AS collected_amount,
        CASE
          WHEN LOWER(COALESCE(ap.latest_status, '')) = 'refunded' THEN 0
          ELSE GREATEST(COALESCE(ap.latest_due, 0), 0)
        END AS pending_amount,
        COALESCE(ai.total_quantity, 0) AS total_quantity,
        COALESCE(ai.services, '') AS services,
        COALESCE(ai.products, '') AS products,
        COALESCE(ai.packages, '') AS packages,
        COALESCE(ai.memberships, '') AS memberships,
        COALESCE(ai.gift_cards, '') AS gift_cards,
        COALESCE(ai.other_items, '') AS other_items,
        COALESCE(ai.item_details, '[]'::jsonb) AS item_details,
        COALESCE(a.notes, '') AS notes
      FROM appointments a
      LEFT JOIN clients c
        ON c.id = a.client_id
      LEFT JOIN staff st
        ON st.id = a.staff_id
      LEFT JOIN appointment_payment ap
        ON ap.appointment_id = a.id
      LEFT JOIN appointment_items ai
        ON ai.appointment_id = a.id
      WHERE ${appointmentWhere.join(" AND ")}
    ),
    all_rows AS (
      SELECT * FROM sale_rows
      UNION ALL
      SELECT * FROM appointment_only_rows
    ),
    filtered_rows AS (
      SELECT *
      FROM all_rows fr
      ${searchClause}
    )
  `;

  const countResult = await safeQuery(() =>
    pool.query<{ total: string }>(
      `
      ${baseQuery}
      SELECT COUNT(*)::text AS total
      FROM filtered_rows
      `,
      values
    )
  );

  const rowsResult = await safeQuery(() =>
    pool.query(
      `
      ${baseQuery}
      SELECT
        sale_id,
        invoice_no,
        created_at,
        customer_name,
        mobile,
        staff_name,
        payment_method,
        payment_status,
        sale_status,
        gross_amount,
        discount,
        tax,
        tip,
        net_amount,
        collected_amount,
        pending_amount,
        total_quantity,
        services,
        products,
        packages,
        memberships,
        gift_cards,
        other_items,
        item_details,
        notes
      FROM filtered_rows
      ORDER BY ${sortColumn} ${sortOrder}, created_at DESC
      `,
      values
    )
  );

  const total = Number(countResult.rows[0]?.total ?? 0);
  const limit = rowsResult.rows.length;

  return {
    rows: rowsResult.rows.map((row) => ({
      saleId: row.sale_id,
      invoiceNo: row.invoice_no,
      date: row.created_at,
      customerName: row.customer_name,
      mobile: row.mobile,
      staffName: row.staff_name,
      paymentMethod: row.payment_method,
      paymentStatus: row.payment_status,
      saleStatus: row.sale_status,
      grossAmount: Number(row.gross_amount ?? 0),
      discount: Number(row.discount ?? 0),
      tax: Number(row.tax ?? 0),
      tip: Number(row.tip ?? 0),
      netAmount: Number(row.net_amount ?? 0),
      collectedAmount: Number(row.collected_amount ?? 0),
      pendingAmount: Number(row.pending_amount ?? 0),
      totalQuantity: Number(row.total_quantity ?? 0),
      services: row.services ?? "",
      products: row.products ?? "",
      packages: row.packages ?? "",
      memberships: row.memberships ?? "",
      giftCards: row.gift_cards ?? "",
      otherItems: row.other_items ?? "",
      itemDetails: Array.isArray(row.item_details)
        ? (row.item_details as SalesSummaryTableItemDetail[])
        : [],
      notes: row.notes ?? "",
    })),
    pagination: {
      page,
      limit,
      total,
      totalPages: total > 0 ? 1 : 0,
    },
  };
},

async getCategoryTotals(
  salonId: string,
  filters: { from?: string; to?: string }
): Promise<CategoryTotalsRow[]> {
  const values: any[] = [salonId];

  const where = [
    "s.salon_id = $1",
    "s.status = 'completed'",
  ];

  let index = 2;

  if (filters.from) {
    where.push(`DATE(s.created_at) >= $${index}`);
    values.push(filters.from);
    index++;
  }

  if (filters.to) {
    where.push(`DATE(s.created_at) <= $${index}`);
    values.push(filters.to);
    index++;
  }

  const { rows } = await safeQuery(() =>
    pool.query<CategoryTotalsRow>(
      `
      ${SALES_SUMMARY_ITEM_CTES}
      SELECT
        ni.item_type,

        COALESCE(
          SUM(COALESCE(ni.quantity, 1) * COALESCE(ni.unit_price, 0)),
          0
        )::text AS gross,

        COALESCE(
          SUM(COALESCE(ni.total_price, 0)),
          0
        )::text AS net,

        COALESCE(
          SUM(COALESCE(ni.quantity, 1)),
          0
        )::text AS qty

      FROM normalized_items ni
      JOIN sales s
        ON s.id = ni.sale_id

      WHERE ${where.join(" AND ")}

      GROUP BY ni.item_type
      ORDER BY ni.item_type;
      `,
      values
    )
  );

  return rows;
},
    
async getInvoiceAdjustments(
  salonId: string,
  filters: { from?: string; to?: string }
): Promise<InvoiceAdjustmentsRow> {
  const values: any[] = [salonId];

  const where = [
    "s.salon_id = $1",
    "s.status IN ('completed', 'refunded')",
  ];

  let index = 2;

  if (filters.from) {
    where.push(`DATE(s.created_at) >= $${index}`);
    values.push(filters.from);
    index++;
  }

  if (filters.to) {
    where.push(`DATE(s.created_at) <= $${index}`);
    values.push(filters.to);
    index++;
  }

  const { rows } = await safeQuery(() =>
    pool.query<InvoiceAdjustmentsRow>(
      `
      SELECT
        COUNT(DISTINCT s.id) FILTER (
          WHERE s.status = 'completed'
        )::text AS invoice_count,

        COALESCE(
          SUM(
            CASE
              WHEN s.status = 'completed'
              THEN COALESCE(s.discount_amount, 0)
              ELSE 0
            END
          ),
          0
        )::text AS extra_discount_total,

        COALESCE(
          SUM(
            CASE
              WHEN s.status = 'completed'
              THEN COALESCE(s.tax_amount, 0)
              ELSE 0
            END
          ),
          0
        )::text AS tax_total,

        COALESCE(
          SUM(
            CASE
              WHEN s.status = 'refunded'
              THEN COALESCE(s.total_amount, 0)
              ELSE 0
            END
          ),
          0
        )::text AS refund_total

      FROM sales s
      WHERE ${where.join(" AND ")}
      `,
      values
    )
  );

  return (
    rows[0] ?? {
      invoice_count: "0",
      extra_discount_total: "0",
      tax_total: "0",
      refund_total: "0",
    }
  );
},

async getFootfallSummary(
  salonId: string,
  filters: { from?: string; to?: string }
): Promise<FootfallRow> {
  const values: any[] = [salonId];

  const where = [
    "s.salon_id = $1",
    "s.status = 'completed'",
    "s.client_id IS NOT NULL",
  ];

  let index = 2;

  if (filters.from) {
    where.push(`DATE(s.created_at) >= $${index}`);
    values.push(filters.from);
    index++;
  }

  if (filters.to) {
    where.push(`DATE(s.created_at) <= $${index}`);
    values.push(filters.to);
    index++;
  }

  const { rows } = await safeQuery(() =>
    pool.query<FootfallRow>(
      `
      ${SALES_SUMMARY_ITEM_CTES},
      first_visit AS (
        SELECT
          client_id,
          MIN(created_at) AS first_date
        FROM sales
        WHERE
          salon_id = $1
          AND status = 'completed'
          AND client_id IS NOT NULL
        GROUP BY client_id
      ),

      range_visits AS (
        SELECT DISTINCT
          s.client_id
        FROM sales s
        WHERE ${where.join(" AND ")}
      ),

      service_clients AS (
        SELECT DISTINCT
          s.client_id
        FROM sales s
        JOIN normalized_items ni
          ON ni.sale_id = s.id
        WHERE
          ${where.join(" AND ")}
          AND ni.item_type = 'service'
      )

      SELECT
        COALESCE(
          (SELECT COUNT(*) FROM range_visits),
          0
        )::text AS total_guest,

        COALESCE(
          (
            SELECT COUNT(*)
            FROM range_visits rv
            JOIN first_visit fv
              ON fv.client_id = rv.client_id
            WHERE
              ${
                filters.from && filters.to
                  ? `DATE(fv.first_date) BETWEEN $2 AND $3`
                  : "TRUE"
              }
          ),
          0
        )::text AS new_guest,

        COALESCE(
          (SELECT COUNT(*) FROM service_clients),
          0
        )::text AS guest_purchased_services;
      `,
      values
    )
  );

  return (
    rows[0] ?? {
      total_guest: "0",
      new_guest: "0",
      guest_purchased_services: "0",
    }
  );
},

async getTopServices(
  salonId: string,
  filters: { from?: string; to?: string }
): Promise<TopItemRow[]> {
  const values: any[] = [salonId];

  const where = [
    "s.salon_id = $1",
    "s.status = 'completed'",
    "ni.item_type = 'service'",
  ];

  let index = 2;

  if (filters.from) {
    where.push(`DATE(s.created_at) >= $${index}`);
    values.push(filters.from);
    index++;
  }

  if (filters.to) {
    where.push(`DATE(s.created_at) <= $${index}`);
    values.push(filters.to);
    index++;
  }

  const { rows } = await safeQuery(() =>
    pool.query<TopItemRow>(
      `
      ${SALES_SUMMARY_ITEM_CTES}
      SELECT
        COALESCE(MAX(ni.item_id), LOWER(MAX(COALESCE(ni.name, 'service')))) AS id,
        MAX(ni.name) AS name,

        COALESCE(
          SUM(COALESCE(ni.quantity, 1)),
          0
        )::text AS qty,

        COALESCE(
          SUM(COALESCE(ni.total_price, 0)),
          0
        )::text AS revenue

      FROM normalized_items ni
      JOIN sales s
        ON s.id = ni.sale_id

      WHERE ${where.join(" AND ")}

      GROUP BY COALESCE(ni.item_id, LOWER(COALESCE(ni.name, 'service')))

      ORDER BY
        SUM(COALESCE(ni.total_price, 0)) DESC,
        SUM(COALESCE(ni.quantity, 1)) DESC

      LIMIT 5;
      `,
      values
    )
  );

  return rows;
},

async getTopProducts(
  salonId: string,
  filters: { from?: string; to?: string }
): Promise<TopItemRow[]> {
  const values: any[] = [salonId];

  const where = [
    "s.salon_id = $1",
    "s.status = 'completed'",
    "si.item_type = 'product'",
  ];

  let index = 2;

  if (filters.from) {
    where.push(`DATE(s.created_at) >= $${index}`);
    values.push(filters.from);
    index++;
  }

  if (filters.to) {
    where.push(`DATE(s.created_at) <= $${index}`);
    values.push(filters.to);
    index++;
  }

  const { rows } = await safeQuery(() =>
    pool.query<TopItemRow>(
      `
      SELECT
        COALESCE(
          MAX(si.item_id::text),
          LOWER(MAX(COALESCE(si.name, 'product')))
        ) AS id,
        MAX(si.name) AS name,

        COALESCE(
          SUM(COALESCE(si.quantity, 1)),
          0
        )::text AS qty,

        COALESCE(
          SUM(COALESCE(si.total_price, 0)),
          0
        )::text AS revenue

      FROM sale_items si

      JOIN sales s
        ON s.id = si.sale_id

      WHERE ${where.join(" AND ")}

      GROUP BY COALESCE(si.item_id::text, LOWER(COALESCE(si.name, 'product')))

      ORDER BY
        SUM(COALESCE(si.total_price, 0)) DESC,
        SUM(COALESCE(si.quantity, 1)) DESC

      LIMIT 5;
      `,
      values
    )
  );

  return rows;
},


async getTopMemberships(
  salonId: string,
  filters: { from?: string; to?: string }
): Promise<TopItemRow[]> {
  const values: any[] = [salonId];

  const where = [
    "s.salon_id = $1",
    "s.status = 'completed'",
    "si.item_type = 'membership'",
  ];

  let index = 2;

  if (filters.from) {
    where.push(`DATE(s.created_at) >= $${index}`);
    values.push(filters.from);
    index++;
  }

  if (filters.to) {
    where.push(`DATE(s.created_at) <= $${index}`);
    values.push(filters.to);
    index++;
  }

  const { rows } = await safeQuery(() =>
    pool.query<TopItemRow>(
      `
      SELECT
        COALESCE(
          MAX(si.item_id::text),
          LOWER(MAX(COALESCE(si.name, 'membership')))
        ) AS id,
        MAX(si.name) AS name,

        COALESCE(
          SUM(COALESCE(si.quantity, 1)),
          0
        )::text AS qty,

        COALESCE(
          SUM(COALESCE(si.total_price, 0)),
          0
        )::text AS revenue

      FROM sale_items si

      JOIN sales s
        ON s.id = si.sale_id

      WHERE ${where.join(" AND ")}

      GROUP BY COALESCE(si.item_id::text, LOWER(COALESCE(si.name, 'membership')))

      ORDER BY
        SUM(COALESCE(si.total_price, 0)) DESC,
        SUM(COALESCE(si.quantity, 1)) DESC

      LIMIT 5;
      `,
      values
    )
  );

  return rows;
} ,

async getTopPackages(
  salonId: string,
  filters: { from?: string; to?: string }
): Promise<TopItemRow[]> {
  const values: any[] = [salonId];

  const where = [
    "s.salon_id = $1",
    "s.status = 'completed'",
    "ni.item_type = 'package'",
  ];

  let index = 2;

  if (filters.from) {
    where.push(`DATE(s.created_at) >= $${index}`);
    values.push(filters.from);
    index++;
  }

  if (filters.to) {
    where.push(`DATE(s.created_at) <= $${index}`);
    values.push(filters.to);
    index++;
  }

  const { rows } = await safeQuery(() =>
    pool.query<TopItemRow>(
      `
      ${SALES_SUMMARY_ITEM_CTES}
      SELECT
        COALESCE(MAX(ni.item_id), LOWER(MAX(COALESCE(ni.name, 'package')))) AS id,
        MAX(ni.name) AS name,
        COALESCE(SUM(COALESCE(ni.quantity, 1)), 0)::text AS qty,
        COALESCE(SUM(COALESCE(ni.total_price, 0)), 0)::text AS revenue
      FROM normalized_items ni
      JOIN sales s
        ON s.id = ni.sale_id
      WHERE ${where.join(" AND ")}
      GROUP BY COALESCE(ni.item_id, LOWER(COALESCE(ni.name, 'package')))
      ORDER BY
        SUM(COALESCE(ni.total_price, 0)) DESC,
        SUM(COALESCE(ni.quantity, 1)) DESC
      LIMIT 5;
      `,
      values
    )
  );

  return rows;
},

async getTopStylists(
  salonId: string,
  filters: { from?: string; to?: string }
): Promise<TopStylistRow[]> {
  const values: any[] = [salonId];

  const where = [
    "s.salon_id = $1",
    "s.status = 'completed'",
  ];

  let index = 2;

  if (filters.from) {
    where.push(`DATE(s.created_at) >= $${index}`);
    values.push(filters.from);
    index++;
  }

  if (filters.to) {
    where.push(`DATE(s.created_at) <= $${index}`);
    values.push(filters.to);
    index++;
  }

  const { rows } = await safeQuery(() =>
    pool.query<TopStylistRow>(
      `
      ${SALES_SUMMARY_ITEM_CTES}
      SELECT
        COALESCE(st.id::text, COALESCE(ni.item_staff_id::text, ni.sale_staff_id::text, 'unassigned')) AS id,
        MAX(st.first_name) AS first_name,
        MAX(st.last_name) AS last_name,

        COUNT(DISTINCT s.id)::text AS booking_count,

        COALESCE(
          SUM(ni.total_price),
          0
        )::text AS revenue

      FROM sales s

      INNER JOIN normalized_items ni
        ON ni.sale_id = s.id

      LEFT JOIN staff st
        ON st.id = COALESCE(ni.item_staff_id, ni.sale_staff_id)

      WHERE ${where.join(" AND ")}

      GROUP BY
        COALESCE(st.id::text, COALESCE(ni.item_staff_id::text, ni.sale_staff_id::text, 'unassigned'))

      ORDER BY
        SUM(ni.total_price) DESC,
        COUNT(DISTINCT s.id) DESC

      LIMIT 5;
      `,
      values
    )
  );

  return rows;
},

async getProductRevenueCards(
  salonId: string,
  filters: ProductRevenueFilters
) {
  const { values, ctes, whereClause } =
    buildProductRevenueSourceQuery(
      salonId,
      filters
    );

  const sql = `
    ${ctes}
    SELECT
      COALESCE(SUM(pr.total_price), 0) AS total_revenue,
      COALESCE(SUM(pr.quantity), 0) AS products_sold,
      COALESCE(AVG(pr.total_price), 0) AS average_revenue,
      (
        SELECT pr2.product_name
        FROM product_rows pr2
        WHERE ${whereClause.replace(/pr\./g, "pr2.")}
        GROUP BY pr2.product_name
        ORDER BY SUM(pr2.total_price) DESC
        LIMIT 1
      ) AS top_product,
      (
        SELECT COALESCE(pr2.brand_name, '-')
        FROM product_rows pr2
        WHERE ${whereClause.replace(/pr\./g, "pr2.")}
        GROUP BY pr2.brand_name
        ORDER BY SUM(pr2.total_price) DESC
        LIMIT 1
      ) AS top_brand,
      (
        SELECT COALESCE(pr2.category_name, '-')
        FROM product_rows pr2
        WHERE ${whereClause.replace(/pr\./g, "pr2.")}
        GROUP BY pr2.category_name
        ORDER BY SUM(pr2.total_price) DESC
        LIMIT 1
      ) AS top_category,
      COALESCE(
        AVG(
          CASE
            WHEN pr.total_price > 0 THEN
              ((pr.total_price - (COALESCE(pr.supply_price, 0) * pr.quantity)) / pr.total_price) * 100
          END
        ),
        0
      ) AS profit_margin
    FROM product_rows pr
    WHERE ${whereClause};
  `;

  const { rows } = await safeQuery(() =>
    pool.query(sql, values)
  );

  const row = rows[0];

  return {
    totalRevenue: Number(row.total_revenue ?? 0),
    productsSold: Number(row.products_sold ?? 0),
    averageRevenue: Number(row.average_revenue ?? 0),
    topProduct: row.top_product ?? "-",
    topBrand: row.top_brand ?? "-",
    topCategory: row.top_category ?? "-",
    profitMargin: Number(row.profit_margin ?? 0),
  };
},
// ======================================================
// MONTHLY REVENUE TREND
// ======================================================

async getRevenueTrend(
  salonId: string,
  filters: ProductRevenueFilters
) {
  const { values, ctes, whereClause } =
    buildProductRevenueSourceQuery(
      salonId,
      filters
    );

  // Dynamic grouping. pr.sale_date is a timestamptz (sales.created_at or
  // appointments.created_at, both confirmed timestamptz — see
  // buildProductRevenueSourceQuery), so DATE_TRUNC/TO_CHAR need the same
  // explicit IST conversion as everywhere else, or "day"/"hour" buckets
  // silently shift by the UTC offset. groupFormat and groupBy must stay
  // textually identical in the AT TIME ZONE expression they wrap — Postgres
  // only allows the SELECT-list TO_CHAR(...) here because it's a function of
  // the exact GROUP BY expression.
  let groupFormat = `TO_CHAR(DATE_TRUNC('month', pr.sale_date AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')), 'Mon YYYY')`;
  let groupBy = `DATE_TRUNC('month', pr.sale_date AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))`;

  if (filters.from && filters.to) {
    const from = new Date(filters.from);
    const to = new Date(filters.to);

    const diffDays =
      Math.floor(
        (to.getTime() - from.getTime()) /
          (1000 * 60 * 60 * 24)
      ) + 1;

    if (diffDays === 1) {
      groupFormat = `TO_CHAR(DATE_TRUNC('hour', pr.sale_date AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')), 'HH24:00')`;
      groupBy = `DATE_TRUNC('hour', pr.sale_date AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))`;
    } else if (diffDays <= 7) {
      groupFormat = `TO_CHAR(DATE_TRUNC('day', pr.sale_date AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')), 'Dy')`;
      groupBy = `DATE_TRUNC('day', pr.sale_date AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))`;
    } else if (diffDays <= 31) {
      groupFormat = `TO_CHAR(DATE_TRUNC('day', pr.sale_date AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')), 'DD Mon')`;
      groupBy = `DATE_TRUNC('day', pr.sale_date AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))`;
    } else {
      groupFormat = `TO_CHAR(DATE_TRUNC('month', pr.sale_date AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')), 'Mon')`;
      groupBy = `DATE_TRUNC('month', pr.sale_date AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))`;
    }
  }

  const sql = `
    ${ctes}
    SELECT
      ${groupFormat} AS period,

      COALESCE(SUM(pr.total_price), 0) AS revenue,

      COALESCE(SUM(pr.quantity), 0) AS quantity_sold

    FROM product_rows pr

    WHERE ${whereClause}

    GROUP BY ${groupBy}

    ORDER BY ${groupBy};
  `;

  const { rows } = await safeQuery(() =>
    pool.query<{
      period: string;
      revenue: string;
      quantity_sold: string;
    }>(sql, values)
  );

  return rows.map((row) => ({
    period: row.period,
    revenue: Number(row.revenue),
    quantitySold: Number(row.quantity_sold),
  }));
},
// ======================================================
// BRAND REVENUE (PIE CHART)
// ======================================================

async getCategoryRevenue(
  salonId: string,
  filters: ProductRevenueFilters
) {
  const { values, ctes, whereClause } =
    buildProductRevenueSourceQuery(
      salonId,
      filters
    );

  const sql = `
    ${ctes}
    SELECT
      COALESCE(pr.category_name, 'Unassigned') AS category,
      COALESCE(SUM(pr.total_price), 0) AS revenue,
      COALESCE(SUM(pr.quantity), 0) AS quantity
    FROM product_rows pr
    WHERE ${whereClause}

    GROUP BY
      pr.category_name

    ORDER BY
      revenue DESC;
  `;

  const { rows } = await safeQuery(() =>
    pool.query<{
      category: string;
      revenue: string;
      quantity: string;
    }>(sql, values)
  );

  const totalRevenue = rows.reduce(
    (sum, row) => sum + Number(row.revenue),
    0
  );

  return rows.map((row) => ({
    name: row.category,
    revenue: Number(row.revenue),
    quantity: Number(row.quantity),
    percentage:
      totalRevenue === 0
        ? 0
        : Number(
            (
              (Number(row.revenue) * 100) /
              totalRevenue
            ).toFixed(2)
          ),
  }));
},

async getBrandRevenue(
  salonId: string,
  filters: ProductRevenueFilters
) {
  const { values, ctes, whereClause } =
    buildProductRevenueSourceQuery(
      salonId,
      filters
    );

  const sql = `
    ${ctes}
    SELECT
      COALESCE(pr.brand_name, 'Unassigned') AS brand,
      COALESCE(SUM(pr.total_price), 0) AS revenue,
      COALESCE(SUM(pr.quantity), 0) AS quantity
    FROM product_rows pr
    WHERE ${whereClause}

    GROUP BY
      pr.brand_name

    ORDER BY
      revenue DESC;
  `;

  const { rows } = await safeQuery(() =>
    pool.query<{
      brand: string;
      revenue: string;
      quantity: string;
    }>(sql, values)
  );

  const totalRevenue = rows.reduce(
    (sum, row) => sum + Number(row.revenue),
    0
  );

  return rows.map((row) => ({
    name: row.brand,
    revenue: Number(row.revenue),
    quantity: Number(row.quantity),
    percentage:
      totalRevenue === 0
        ? 0
        : Number(
            (
              (Number(row.revenue) * 100) /
              totalRevenue
            ).toFixed(2)
          ),
  }));
},
// ======================================================
// TOP REVENUE PRODUCTS (BAR CHART)
// ======================================================
async getTopRevenueProducts(
  salonId: string,
  filters: ProductRevenueFilters
) {
  const { values, ctes, whereClause } =
    buildProductRevenueSourceQuery(
      salonId,
      filters
    );

  const sql = `
    ${ctes}
    SELECT

      pr.id,
      pr.product_name AS product,
      COALESCE(pr.brand_name, 'Unassigned') AS brand,
      COALESCE(pr.category_name, 'Unassigned') AS category,
      SUM(pr.quantity)::INT AS quantity,
      COALESCE(SUM(pr.total_price), 0) AS revenue,
      ROUND(AVG(pr.unit_price), 2) AS average_price,
      ROUND(SUM(COALESCE(pr.supply_price, 0) * pr.quantity), 2) AS total_cost,
      ROUND(SUM(pr.total_price) - SUM(COALESCE(pr.supply_price, 0) * pr.quantity), 2) AS profit
    FROM product_rows pr
    WHERE ${whereClause}

    GROUP BY
      pr.id,
      pr.product_name,
      pr.brand_name,
      pr.category_name

    ORDER BY
      revenue DESC,
      quantity DESC

    LIMIT 5;
  `;

  const { rows } = await safeQuery(() =>
    pool.query<{
      id: string;
      product: string;
      brand: string;
      category: string;
      quantity: string;
      revenue: string;
      average_price: string;
      total_cost: string;
      profit: string;
    }>(sql, values)
  );

  return rows.map((row) => ({
    id: row.id,
    product: row.product,
    brand: row.brand,
    category: row.category,
    quantity: Number(row.quantity),
    revenue: Number(row.revenue),
    averagePrice: Number(row.average_price),
    totalCost: Number(row.total_cost),
    profit: Number(row.profit),
  }));
},


async getProductRevenueAnalytics(
  salonId: string,
  filters: ProductRevenueFilters
) {
  const { values, ctes, whereClause } =
    buildProductRevenueSourceQuery(
      salonId,
      filters
    );

  const sql = `
    ${ctes},
    product_sales AS (
      SELECT *
      FROM product_rows pr
      WHERE ${whereClause}
    ),

    highest_product AS (

      SELECT
        product_name,
        SUM(total_price) AS revenue

      FROM product_sales

      GROUP BY product_name

      ORDER BY revenue DESC

      LIMIT 1

    ),

    top_brand AS (

      SELECT
        brand_name,
        SUM(total_price) AS revenue

      FROM product_sales

      GROUP BY brand_name

      ORDER BY revenue DESC

      LIMIT 1

    ),

    top_category AS (

      SELECT
        category_name,
        SUM(total_price) AS revenue

      FROM product_sales

      GROUP BY category_name

      ORDER BY revenue DESC

      LIMIT 1

    ),

    top_sales_person AS (

      SELECT
        sales_person,
        SUM(total_price) AS revenue

      FROM product_sales

      GROUP BY sales_person

      ORDER BY revenue DESC

      LIMIT 1

    )

    SELECT

      (SELECT product_name FROM highest_product)
        AS highest_revenue_product,

      COALESCE(
        (SELECT revenue FROM highest_product),
        0
      ) AS highest_revenue,

      (SELECT brand_name FROM top_brand)
        AS top_brand,

      COALESCE(
        (SELECT revenue FROM top_brand),
        0
      ) AS brand_revenue,

      (SELECT category_name FROM top_category)
        AS top_category,

      COALESCE(
        (SELECT revenue FROM top_category),
        0
      ) AS category_revenue,

      (SELECT sales_person FROM top_sales_person)
        AS top_sales_person,

      COALESCE(
        (SELECT revenue FROM top_sales_person),
        0
      ) AS sales_person_revenue,

      COALESCE(
        (
          SELECT ROUND(
            AVG(total_price),
            2
          )
          FROM product_sales
        ),
        0
      ) AS average_order_value,

      COALESCE(
        (
          SELECT ROUND(
            CASE
              WHEN SUM(total_price) = 0 THEN 0
              ELSE
                (
                  (
                    SUM(total_price)
                    -
                    SUM(supply_price * quantity)
                  )
                  /
                  SUM(total_price)
                ) * 100
            END,
            2
          )
          FROM product_sales
        ),
        0
      ) AS profit_margin;
  `;

  const { rows } = await safeQuery(() =>
    pool.query(sql, values)
  );

  const row = rows[0];

  return {
    highestRevenueProduct: row.highest_revenue_product ?? "-",
    highestRevenue: Number(row.highest_revenue ?? 0),

    topBrand: row.top_brand ?? "-",
    brandRevenue: Number(row.brand_revenue ?? 0),

    topCategory: row.top_category ?? "-",
    categoryRevenue: Number(row.category_revenue ?? 0),

    topSalesPerson: row.top_sales_person?.trim() || "-",
    salesPersonRevenue: Number(row.sales_person_revenue ?? 0),

    averageOrderValue: Number(row.average_order_value ?? 0),

    profitMargin: Number(row.profit_margin ?? 0),
  };
},

async getProductRevenueTable(
  salonId: string,
  filters: ProductRevenueFilters
) {
  const { values, ctes, whereClause } =
    buildProductRevenueSourceQuery(
      salonId,
      filters
    );

  const sql = `
    ${ctes}
    SELECT
      pr.id,
      pr.product_name,
      pr.barcode,
      COALESCE(pr.brand_name, '-') AS brand,
      COALESCE(pr.category_name, '-') AS category,
      SUM(pr.quantity)::INT AS quantity_sold,
      ROUND(AVG(pr.unit_price), 2) AS unit_price,
      ROUND(SUM(pr.unit_price * pr.quantity), 2) AS revenue,
      ROUND(SUM(COALESCE(pr.discount, 0)), 2) AS discount,
      ROUND(SUM(pr.total_price), 2) AS net_revenue,
      CASE
        WHEN COALESCE(MAX(NULLIF(pr.sales_person, '')), '') = ''
        THEN '-'
        ELSE COALESCE(MAX(NULLIF(pr.sales_person, '')), '-')
      END AS sales_person,
      CASE
        WHEN COUNT(*) FILTER (WHERE pr.source = 'Sale') > 0
        THEN 'Sale'
        ELSE 'Appointment'
      END AS source,
      MAX(pr.sale_date) AS last_sale_date
    FROM product_rows pr
    WHERE ${whereClause}
    GROUP BY
      pr.id,
      pr.product_name,
      pr.barcode,
      pr.brand_name,
      pr.category_name
    ORDER BY
      net_revenue DESC,
      quantity_sold DESC;
  `;

  const { rows } = await safeQuery(() =>
    pool.query(sql, values)
  );

  return rows.map((row) => ({
    id: row.id,
    productName: row.product_name,
    barcode: row.barcode,
    brand: row.brand,
    category: row.category,
    quantitySold: Number(row.quantity_sold),
    unitPrice: Number(row.unit_price),
    revenue: Number(row.revenue),
    discount: Number(row.discount),
    netRevenue: Number(row.net_revenue),
    salesPerson: row.sales_person?.trim() || "-",
    source: row.source,
    lastSaleDate: row.last_sale_date,
  }));
},

async getStylistRevenueCards(
  salonId: string,
  filters: { from?: string; to?: string }
) {
  const values: any[] = [salonId];
  const where = [
    "s.salon_id = $1",
    "s.status = 'completed'",
    "si.item_type = 'service'",
    "COALESCE(si.staff_id, s.staff_id) IS NOT NULL",
  ];

  let index = 2;

  if (filters.from) {
    where.push(`DATE(s.created_at) >= $${index}`);
    values.push(filters.from);
    index++;
  }

  if (filters.to) {
    where.push(`DATE(s.created_at) <= $${index}`);
    values.push(filters.to);
    index++;
  }

  const sql = `
    SELECT
      COALESCE(SUM(si.total_price), 0) AS total_revenue,
      COUNT(DISTINCT COALESCE(si.staff_id, s.staff_id)) AS stylists,
      COUNT(DISTINCT COALESCE(s.appointment_id, s.id)) AS appointments,
      COALESCE(
        (
          SELECT CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))
          FROM sales s2
          JOIN sale_items si2
            ON si2.sale_id = s2.id
          LEFT JOIN staff st
            ON st.id = COALESCE(si2.staff_id, s2.staff_id)
          WHERE
            s2.salon_id = $1
            AND s2.status = 'completed'
            AND si2.item_type = 'service'
            AND COALESCE(si2.staff_id, s2.staff_id) IS NOT NULL
            ${filters.from ? `AND DATE(s2.created_at) >= $${filters.to ? 2 : 2}` : ""}
            ${filters.to ? `AND DATE(s2.created_at) <= $${filters.from ? 3 : 2}` : ""}
          GROUP BY st.id, st.first_name, st.last_name
          ORDER BY SUM(si2.total_price) DESC
          LIMIT 1
        ),
        '-'
      ) AS top_stylist
    FROM sales s
    JOIN sale_items si
      ON si.sale_id = s.id
    WHERE ${where.join(" AND ")}
  `;

  const { rows } = await safeQuery(() =>
    pool.query(sql, values)
  );

  const row = rows[0] ?? {};
  const totalRevenue = Number(row.total_revenue ?? 0);
  const stylistCount = Number(row.stylists ?? 0);

  let growth = 0;

  if (filters.from && filters.to) {
    const diff =
      Math.floor(
        (new Date(filters.to).getTime() - new Date(filters.from).getTime()) /
          86400000
      ) + 1;

    const previous = await safeQuery(() =>
      pool.query(
        `
        SELECT COALESCE(SUM(si.total_price), 0) AS revenue
        FROM sales s
        JOIN sale_items si
          ON si.sale_id = s.id
        WHERE
          s.salon_id = $1
          AND s.status = 'completed'
          AND si.item_type = 'service'
          AND COALESCE(si.staff_id, s.staff_id) IS NOT NULL
          AND DATE(s.created_at)
            BETWEEN ($2::date - (${diff})::int)
            AND ($2::date - 1)
        `,
        [salonId, filters.from]
      )
    );

    const previousRevenue = Number(previous.rows[0]?.revenue ?? 0);

    if (previousRevenue > 0) {
      growth = ((totalRevenue - previousRevenue) / previousRevenue) * 100;
    }
  }

  return {
    totalRevenue,
    stylists: stylistCount,
    appointments: Number(row.appointments ?? 0),
    topStylist: String(row.top_stylist ?? "-").trim() || "-",
    avgRevenuePerStylist:
      stylistCount > 0 ? Number((totalRevenue / stylistCount).toFixed(2)) : 0,
    growth: Number(growth.toFixed(2)),
  };
},

async getStylistRevenueTrend(
  salonId: string,
  filters: { from?: string; to?: string }
) {
  const values: any[] = [salonId];
  const where = [
    "s.salon_id = $1",
    "s.status = 'completed'",
    "si.item_type = 'service'",
    "COALESCE(si.staff_id, s.staff_id) IS NOT NULL",
  ];

  let index = 2;

  if (filters.from) {
    where.push(`DATE(s.created_at) >= $${index}`);
    values.push(filters.from);
    index++;
  }

  if (filters.to) {
    where.push(`DATE(s.created_at) <= $${index}`);
    values.push(filters.to);
    index++;
  }

  let groupExpr = `TO_CHAR(s.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'Mon YYYY')`;
  let groupByExpr = `DATE_TRUNC('month', s.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))`;

  if (filters.from && filters.to) {
    const from = new Date(filters.from);
    const to = new Date(filters.to);

    const diffDays =
      Math.floor((to.getTime() - from.getTime()) / (1000 * 60 * 60 * 24)) + 1;

    if (diffDays === 1) {
      groupExpr = `TO_CHAR(DATE_TRUNC('hour', s.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')), 'HH24:00')`;
      groupByExpr = `DATE_TRUNC('hour', s.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))`;
    } else if (diffDays <= 7) {
      groupExpr = `TO_CHAR(DATE_TRUNC('day', s.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')), 'Dy')`;
      groupByExpr = `DATE_TRUNC('day', s.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))`;
    } else if (diffDays <= 31) {
      groupExpr = `TO_CHAR(DATE_TRUNC('day', s.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')), 'DD Mon')`;
      groupByExpr = `DATE_TRUNC('day', s.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))`;
    } else {
      groupExpr = `TO_CHAR(DATE_TRUNC('month', s.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')), 'Mon')`;
      groupByExpr = `DATE_TRUNC('month', s.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))`;
    }
  }

  const { rows } = await safeQuery(() =>
    pool.query(
      `
      SELECT
        ${groupExpr} AS period,
        COALESCE(SUM(si.total_price), 0) AS revenue
      FROM sales s
      JOIN sale_items si
        ON si.sale_id = s.id
      WHERE ${where.join(" AND ")}
      GROUP BY ${groupByExpr}
      ORDER BY ${groupByExpr}
      `,
      values
    )
  );

  return rows.map((row) => ({
    period: row.period,
    revenue: Number(row.revenue ?? 0),
  }));
},

async getStylistDepartmentRevenue(
  salonId: string,
  filters: { from?: string; to?: string }
) {
  const values: any[] = [salonId];
  const where = [
    "s.salon_id = $1",
    "s.status = 'completed'",
    "si.item_type = 'service'",
    "COALESCE(si.staff_id, s.staff_id) IS NOT NULL",
  ];

  let index = 2;

  if (filters.from) {
    where.push(`DATE(s.created_at) >= $${index}`);
    values.push(filters.from);
    index++;
  }

  if (filters.to) {
    where.push(`DATE(s.created_at) <= $${index}`);
    values.push(filters.to);
    index++;
  }

  const { rows } = await safeQuery(() =>
    pool.query(
      `
      SELECT
        COALESCE(sc.name, 'Others') AS name,
        COALESCE(SUM(si.total_price), 0) AS revenue
      FROM sales s
      JOIN sale_items si
        ON si.sale_id = s.id
      LEFT JOIN services sv
        ON sv.id = si.item_id
      LEFT JOIN service_categories sc
        ON sc.id = sv.category_id
      WHERE ${where.join(" AND ")}
      GROUP BY sc.id, sc.name
      ORDER BY revenue DESC
      `,
      values
    )
  );

  const totalRevenue = rows.reduce(
    (sum, row) => sum + Number(row.revenue ?? 0),
    0
  );

  return rows.map((row) => ({
    name: row.name,
    revenue: Number(row.revenue ?? 0),
    percentage:
      totalRevenue > 0
        ? Number((((Number(row.revenue ?? 0) * 100) / totalRevenue)).toFixed(2))
        : 0,
  }));
},

async getTopStylistRevenue(
  salonId: string,
  filters: { from?: string; to?: string }
) {
  const values: any[] = [salonId];
  const where = [
    "s.salon_id = $1",
    "s.status = 'completed'",
    "si.item_type = 'service'",
    "COALESCE(si.staff_id, s.staff_id) IS NOT NULL",
  ];

  let index = 2;

  if (filters.from) {
    where.push(`DATE(s.created_at) >= $${index}`);
    values.push(filters.from);
    index++;
  }

  if (filters.to) {
    where.push(`DATE(s.created_at) <= $${index}`);
    values.push(filters.to);
    index++;
  }

  const { rows } = await safeQuery(() =>
    pool.query(
      `
      SELECT
        COALESCE(CONCAT(st.first_name, ' ', st.last_name), 'Unknown') AS name,
        COALESCE(SUM(si.total_price), 0) AS revenue,
        COUNT(DISTINCT COALESCE(s.appointment_id, s.id)) AS appointments
      FROM sales s
      JOIN sale_items si
        ON si.sale_id = s.id
      LEFT JOIN staff st
        ON st.id = COALESCE(si.staff_id, s.staff_id)
      WHERE ${where.join(" AND ")}
      GROUP BY st.id, st.first_name, st.last_name
      ORDER BY revenue DESC, appointments DESC
      LIMIT 10
      `,
      values
    )
  );

  return rows.map((row) => ({
    name: String(row.name ?? "Unknown").trim() || "Unknown",
    revenue: Number(row.revenue ?? 0),
    appointments: Number(row.appointments ?? 0),
  }));
},

async getStylistRevenueAnalytics(
  salonId: string,
  filters: { from?: string; to?: string }
) {
  const values: any[] = [salonId];
  const where = [
    "s.salon_id = $1",
    "s.status = 'completed'",
    "si.item_type = 'service'",
    "COALESCE(si.staff_id, s.staff_id) IS NOT NULL",
  ];

  let index = 2;

  if (filters.from) {
    where.push(`DATE(s.created_at) >= $${index}`);
    values.push(filters.from);
    index++;
  }

  if (filters.to) {
    where.push(`DATE(s.created_at) <= $${index}`);
    values.push(filters.to);
    index++;
  }

  const { rows } = await safeQuery(() =>
    pool.query(
      `
      WITH service_sale_totals AS (
        SELECT
          si.sale_id,
          SUM(si.total_price) AS service_total
        FROM sale_items si
        WHERE si.item_type = 'service'
        GROUP BY si.sale_id
      ),
      staff_sale_totals AS (
        SELECT
          s.id AS sale_id,
          COALESCE(si.staff_id, s.staff_id) AS staff_id,
          COALESCE(CONCAT(st.first_name, ' ', st.last_name), 'Unknown') AS stylist_name,
          s.client_id,
          SUM(COALESCE(si.total_price, 0)) AS revenue,
          ROUND(
            CASE
              WHEN COALESCE(sst.service_total, 0) = 0 THEN 0
              ELSE COALESCE(NULLIF(s.tip_amount::numeric, 0), COALESCE(a.tip_amount::numeric, 0), 0) * (SUM(COALESCE(si.total_price, 0)) / sst.service_total)
            END,
            2
          ) AS sale_tip,
          COALESCE(ce.commission_amount, 0) AS sale_staff_commission
        FROM sales s
        JOIN sale_items si
          ON si.sale_id = s.id
        LEFT JOIN appointments a
          ON a.id = s.appointment_id
        LEFT JOIN staff st
          ON st.id = COALESCE(si.staff_id, s.staff_id)
        LEFT JOIN service_sale_totals sst
          ON sst.sale_id = s.id
        LEFT JOIN (
          SELECT
            sale_id,
            staff_id,
            SUM(commission_amount) AS commission_amount
          FROM commission_earned
          WHERE salon_id = $1
            AND category = 'services'
          GROUP BY sale_id, staff_id
        ) ce
          ON ce.sale_id = s.id
          AND ce.staff_id = COALESCE(si.staff_id, s.staff_id)
        WHERE ${where.join(" AND ")}
        GROUP BY
          s.id,
          COALESCE(si.staff_id, s.staff_id),
          st.first_name,
          st.last_name,
          s.client_id,
          sst.service_total,
          s.tip_amount,
          a.tip_amount,
          ce.commission_amount
      ),
      stylist_stats AS (
        SELECT
          staff_id,
          stylist_name,
          SUM(revenue) AS revenue,
          COUNT(DISTINCT client_id) AS clients_served,
          SUM(sale_tip) AS tips,
          SUM(sale_staff_commission) AS commission,
          AVG(revenue) AS avg_bill
        FROM staff_sale_totals
        GROUP BY staff_id, stylist_name
      )
      SELECT
        COALESCE(
          (SELECT stylist_name FROM stylist_stats ORDER BY revenue DESC LIMIT 1),
          '-'
        ) AS best_performing_stylist,
        COALESCE(
          (SELECT revenue FROM stylist_stats ORDER BY revenue DESC LIMIT 1),
          0
        ) AS best_performing_revenue,
        COALESCE(
          (SELECT stylist_name FROM stylist_stats ORDER BY clients_served DESC, revenue DESC LIMIT 1),
          '-'
        ) AS most_clients_stylist,
        COALESCE(
          (SELECT clients_served FROM stylist_stats ORDER BY clients_served DESC, revenue DESC LIMIT 1),
          0
        ) AS most_clients_served,
        COALESCE(
          (SELECT stylist_name FROM stylist_stats ORDER BY tips DESC, revenue DESC LIMIT 1),
          '-'
        ) AS highest_tips_stylist,
        COALESCE(
          (SELECT tips FROM stylist_stats ORDER BY tips DESC, revenue DESC LIMIT 1),
          0
        ) AS highest_tips,
        COALESCE(
          (SELECT stylist_name FROM stylist_stats ORDER BY commission DESC, revenue DESC LIMIT 1),
          '-'
        ) AS highest_commission_stylist,
        COALESCE(
          (SELECT commission FROM stylist_stats ORDER BY commission DESC, revenue DESC LIMIT 1),
          0
        ) AS highest_commission,
        COALESCE(
          (SELECT stylist_name FROM stylist_stats ORDER BY avg_bill DESC, revenue DESC LIMIT 1),
          '-'
        ) AS highest_avg_bill_stylist,
        COALESCE(
          (SELECT avg_bill FROM stylist_stats ORDER BY avg_bill DESC, revenue DESC LIMIT 1),
          0
        ) AS highest_avg_bill
      `,
      values
    )
  );

  const row = rows[0] ?? {};

  return {
    bestPerformingStylist: row.best_performing_stylist ?? "-",
    bestPerformingRevenue: Number(row.best_performing_revenue ?? 0),
    mostClientsServed: Number(row.most_clients_served ?? 0),
    mostClientsStylist: row.most_clients_stylist ?? "-",
    highestRevenue: Number(row.best_performing_revenue ?? 0),
    highestRevenueStylist: row.best_performing_stylist ?? "-",
    highestTips: Number(row.highest_tips ?? 0),
    highestTipsStylist: row.highest_tips_stylist ?? "-",
    highestCommission: Number(row.highest_commission ?? 0),
    highestCommissionStylist: row.highest_commission_stylist ?? "-",
    highestAverageBill: Number(row.highest_avg_bill ?? 0),
    highestAverageBillStylist: row.highest_avg_bill_stylist ?? "-",
  };
},

async getStylistRevenueTable(
  salonId: string,
  filters: {
    from?: string;
    to?: string;
  }
) {
  const values: any[] = [salonId];

  const where = [
    "s.salon_id = $1",
    "s.status = 'completed'",
    "si.item_type = 'service'",
    "COALESCE(si.staff_id, s.staff_id) IS NOT NULL",
  ];

  let index = 2;

  if (filters.from) {
    where.push(`DATE(s.created_at) >= $${index}`);
    values.push(filters.from);
    index++;
  }

  if (filters.to) {
    where.push(`DATE(s.created_at) <= $${index}`);
    values.push(filters.to);
    index++;
  }

  const { rows } = await safeQuery(() =>
    pool.query(
      `
      WITH service_sale_totals AS (
        SELECT
          si.sale_id,
          SUM(si.total_price::numeric) AS service_total
        FROM sale_items si
        WHERE si.item_type = 'service'
        GROUP BY si.sale_id
      ),

      staff_service_totals AS (
        SELECT
          si.sale_id,
          COALESCE(si.staff_id, s.staff_id) AS staff_id,
          SUM(si.total_price::numeric) AS staff_service_total
        FROM sales s
        JOIN sale_items si
          ON si.sale_id = s.id
        WHERE
          s.salon_id = $1
          AND s.status = 'completed'
          AND si.item_type = 'service'
          AND COALESCE(si.staff_id, s.staff_id) IS NOT NULL
        GROUP BY
          si.sale_id,
          COALESCE(si.staff_id, s.staff_id)
      ),

      staff_commissions AS (
        SELECT
          sale_id,
          staff_id,
          SUM(commission_amount::numeric) AS commission_amount
        FROM commission_earned
        WHERE
          salon_id = $1
          AND category = 'services'
        GROUP BY
          sale_id,
          staff_id
      )
      SELECT
        s.id,

        COALESCE(
          s.invoice_number,
          s.id::text
        ) AS invoice_no,

        s.created_at AS sale_date,

        COALESCE(
          CONCAT(st.first_name, ' ', st.last_name),
          'Unknown'
        ) AS stylist,

        COALESCE(
          c.full_name,
          'Walk-in Client'
        ) AS client,

        COALESCE(
          c.phone_number,
          ''
        ) AS mobile,

        COALESCE(
          sc.name,
          'Others'
        ) AS department,

        COALESCE(
          si.name,
          sv.name,
          'Service'
        ) AS service,

        COALESCE(
          sv.duration_minutes,
          0
        ) AS duration_minutes,

        COALESCE(
          si.quantity,
          0
        ) AS qty,

        ROUND(
          COALESCE(si.unit_price::numeric, 0)
          *
          COALESCE(si.quantity, 0),
          2
        ) AS gross,

        ROUND(
          COALESCE(si.discount_amount::numeric, 0),
          2
        ) AS discount,

        ROUND(
          CASE
            WHEN COALESCE(sst.service_total, 0) = 0
            THEN 0
            ELSE
              COALESCE(s.tax_amount::numeric, 0)
              *
              (
                COALESCE(si.total_price::numeric, 0)
                /
                sst.service_total
              )
          END,
          2
        ) AS tax,

        ROUND(
          CASE
            WHEN COALESCE(sst.service_total, 0) = 0
            THEN 0
            ELSE
              COALESCE(
                NULLIF(s.tip_amount::numeric, 0),
                COALESCE(a.tip_amount::numeric, 0),
                0
              )
              *
              (
                COALESCE(si.total_price::numeric, 0)
                /
                sst.service_total
              )
          END,
          2
        ) AS tip,

        ROUND(
          CASE
            WHEN COALESCE(sts.staff_service_total, 0) = 0
            THEN 0
            ELSE
              COALESCE(comm.commission_amount, 0)
              *
              (
                COALESCE(si.total_price::numeric, 0)
                /
                sts.staff_service_total
              )
          END,
          2
        ) AS commission,

        ROUND(
          COALESCE(si.total_price::numeric, 0)

          +

          CASE
            WHEN COALESCE(sst.service_total, 0) = 0
            THEN 0
            ELSE
              COALESCE(s.tax_amount::numeric, 0)
              *
              (
                COALESCE(si.total_price::numeric, 0)
                /
                sst.service_total
              )
          END

          +

          CASE
            WHEN COALESCE(sst.service_total, 0) = 0
            THEN 0
            ELSE
              COALESCE(
                NULLIF(s.tip_amount::numeric, 0),
                COALESCE(a.tip_amount::numeric, 0),
                0
              )
              *
              (
                COALESCE(si.total_price::numeric, 0)
                /
                sst.service_total
              )
          END,
          2
        ) AS net_revenue,

        UPPER(
          COALESCE(
            s.payment_method,
            'N/A'
          )
        ) AS payment,

        CASE
          WHEN s.status = 'refunded'
          THEN 'Refunded'
          ELSE 'Completed'
        END AS status

      FROM sales s

      JOIN sale_items si
        ON si.sale_id = s.id

      LEFT JOIN clients c
        ON c.id = s.client_id

      LEFT JOIN appointments a
        ON a.id = s.appointment_id

      LEFT JOIN staff st
        ON st.id = COALESCE(
          si.staff_id,
          s.staff_id
        )

      LEFT JOIN services sv
        ON sv.id = si.item_id

      LEFT JOIN service_categories sc
        ON sc.id = sv.category_id

      LEFT JOIN service_sale_totals sst
        ON sst.sale_id = s.id

      LEFT JOIN staff_service_totals sts
        ON sts.sale_id = s.id
        AND sts.staff_id = COALESCE(
          si.staff_id,
          s.staff_id
        )

      LEFT JOIN staff_commissions comm
        ON comm.sale_id = s.id
        AND comm.staff_id = COALESCE(
          si.staff_id,
          s.staff_id
        )
                WHERE ${where.join(" AND ")}

      ORDER BY
        s.created_at DESC,
        invoice_no DESC
      `,
      values
    )
  );

  return rows.map((row) => ({
    id: row.id,

    invoiceNo: row.invoice_no,

    date: row.sale_date,

    stylist:
      String(row.stylist ?? "Unknown").trim() ||
      "Unknown",

    client: row.client,

    mobile: row.mobile,

    department: row.department,

    service: row.service,

    duration: `${Number(
      row.duration_minutes ?? 0
    )} Min`,

    qty: Number(row.qty ?? 0),

    gross: Number(row.gross ?? 0),

    discount: Number(row.discount ?? 0),

    tax: Number(row.tax ?? 0),

    tip: Number(row.tip ?? 0),

    commission: Number(row.commission ?? 0),

    netRevenue: Number(
      row.net_revenue ?? 0
    ),

    payment: row.payment,

    status: row.status,
  }));
},

async getTipReportTable(
  salonId: string,
  filters: {
    from?: string;
    to?: string;
    search?: string;
    stylist?: string;
    payment?: string;
    status?: string;
  }
) {
  const values: any[] = [salonId];
  const where = [
    "a.salon_id = $1",
    "COALESCE(NULLIF(s.tip_amount::numeric, 0), COALESCE(a.tip_amount::numeric, 0), 0) > 0",
  ];

  let index = 2;

  if (filters.from) {
    where.push(`DATE(a.scheduled_at) >= $${index}`);
    values.push(filters.from);
    index++;
  }

  if (filters.to) {
    where.push(`DATE(a.scheduled_at) <= $${index}`);
    values.push(filters.to);
    index++;
  }

  if (filters.search) {
    where.push(`
      (
        COALESCE(s.invoice_number, '') ILIKE $${index}
        OR COALESCE(c.full_name,'') ILIKE $${index}
        OR COALESCE(svc.service_name, sv.name, '') ILIKE $${index}
        OR COALESCE(svc.staff_name, CONCAT(st.first_name,' ',st.last_name), '') ILIKE $${index}
      )
    `);

    values.push(`%${filters.search}%`);
    index++;
  }

  if (filters.stylist) {
    where.push(`COALESCE(svc.staff_name, CONCAT(st.first_name,' ',st.last_name), 'Unknown') = $${index}`);

    values.push(filters.stylist);
    index++;
  }

  if (filters.payment) {
    where.push(`
      UPPER(
        COALESCE(
          pay.latest_method,
          s.payment_method,
          'N/A'
        )
      ) = UPPER($${index})
    `);

    values.push(filters.payment);
    index++;
  }

  if (filters.status) {
    if (filters.status.toLowerCase() === "collected") {
      where.push(`
        COALESCE(
          pay.latest_status,
          s.status,
          'completed'
        ) <> 'refunded'
      `);
    }

    if (filters.status.toLowerCase() === "refunded") {
      where.push(`
        COALESCE(
          pay.latest_status,
          s.status
        ) = 'refunded'
      `);
    }
  }

  const { rows } = await safeQuery(() =>
    pool.query(
      `
      WITH pay AS (
        SELECT
          p.appointment_id,
          COUNT(*) FILTER (WHERE p.status IN ('completed', 'partial', 'refunded')) AS pay_count,
          MAX(p.payment_method) FILTER (
            WHERE p.created_at = (
              SELECT MAX(p2.created_at)
              FROM payments p2
              WHERE p2.appointment_id = p.appointment_id
            )
          ) AS latest_method,
          MAX(p.status) FILTER (
            WHERE p.created_at = (
              SELECT MAX(p2.created_at)
              FROM payments p2
              WHERE p2.appointment_id = p.appointment_id
            )
          ) AS latest_status
        FROM payments p
        GROUP BY p.appointment_id
      ),
      service_rows AS (
        SELECT
          a.id AS appointment_id,
          svc.value AS service_json,
          NULLIF(TRIM(COALESCE(svc.value->>'staff_name', '')), '') AS service_staff_name,
          NULLIF(svc.value->>'staff_id', '') AS service_staff_id,
          NULLIF(svc.value->>'service_id', '') AS service_id,
          COALESCE(
            NULLIF(svc.value->>'total', '')::numeric,
            (
              COALESCE(NULLIF(svc.value->>'price', '')::numeric, 0)
              *
              COALESCE(NULLIF(svc.value->>'qty', '')::numeric, NULLIF(svc.value->>'quantity', '')::numeric, 1)
            )
          ) AS line_total
        FROM appointments a
        LEFT JOIN LATERAL jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)
          ON TRUE
      ),
      appointment_totals AS (
        SELECT
          sr.appointment_id,
          COALESCE(SUM(sr.line_total), 0) AS total_service_amount
        FROM service_rows sr
        GROUP BY sr.appointment_id
      )
      SELECT
        a.id,
        s.invoice_number AS invoice_no,
        a.scheduled_at AS sale_date,
        COALESCE(c.full_name, 'Walk-in Client') AS client,
        COALESCE(c.phone_number, '') AS mobile,
        COALESCE(
          sr.service_staff_name,
          CONCAT(st.first_name, ' ', st.last_name),
          'Unknown'
        ) AS stylist,
        COALESCE(sc.name, 'Others') AS department,
        COALESCE(sr.service_json->>'name', sv.name, 'Service') AS service,
        ROUND(
          COALESCE(sr.line_total, 0),
          2
        ) AS bill_amount,
        ROUND(
          CASE
            WHEN COALESCE(at.total_service_amount, 0) = 0
            THEN COALESCE(NULLIF(s.tip_amount::numeric, 0), COALESCE(a.tip_amount::numeric, 0), 0)
            ELSE
              COALESCE(NULLIF(s.tip_amount::numeric, 0), COALESCE(a.tip_amount::numeric, 0), 0)
              *
              (COALESCE(sr.line_total, 0) / at.total_service_amount)
          END,
          2
        ) AS tip_amount,
        UPPER(
          COALESCE(
            pay.latest_method,
            s.payment_method,
            'N/A'
          )
        ) AS payment,
        CASE
          WHEN COALESCE(pay.latest_status, s.status, 'completed') = 'refunded'
          THEN 'Refunded'
          ELSE 'Collected'
        END AS status
      FROM appointments a
      LEFT JOIN pay
        ON pay.appointment_id = a.id
      LEFT JOIN sales s
        ON s.id = a.sale_id
        OR s.appointment_id = a.id
      LEFT JOIN service_rows sr
        ON sr.appointment_id = a.id
      LEFT JOIN appointment_totals at
        ON at.appointment_id = a.id
      LEFT JOIN clients c
        ON c.id = a.client_id
      LEFT JOIN staff st
        ON st.id::text = COALESCE(sr.service_staff_id, a.staff_id::text)
      LEFT JOIN services sv
        ON sv.id::text = COALESCE(sr.service_id, a.service_id::text)
      LEFT JOIN service_categories sc
        ON sc.id = sv.category_id
      WHERE ${where.join(" AND ")}
      ORDER BY
        tip_amount DESC,
        a.scheduled_at DESC,
        invoice_no DESC
      `,
      values
    )
  );

    return rows.map((row) => ({

    id: row.id,

    invoiceNo: row.invoice_no,

    date: row.sale_date,

    client:
      row.client ??
      "Walk-in Client",

    mobile:
      row.mobile ?? "",

    stylist:
      String(
        row.stylist ?? "Unknown"
      ).trim() || "Unknown",

    department:
      row.department ??
      "Others",

    service:
      row.service ??
      "Service",

    duration:
      `${Number(
        row.duration_minutes ?? 0
      )} Min`,

    qty:
      Number(
        row.qty ?? 1
      ),

    gross:
      Number(
        row.gross ?? 0
      ),

    discount:
      Number(
        row.discount ?? 0
      ),

    tax:
      Number(
        row.tax ?? 0
      ),

    tip:
      Number(
        row.tip_amount ?? 0
      ),

    billAmount:
      Number(
        row.bill_amount ?? 0
      ),

    payment:
      row.payment ??
      "N/A",

    status:
      row.status,

  }));

},

async getAppointmentCards(
  salonId: string,
  filters: { from?: string; to?: string }
) {
  const values: any[] = [salonId];
  const where = ["m.salon_id = $1"];
  let index = 2;

  if (filters.from) {
    where.push(`DATE(m.scheduled_at) >= $${index}`);
    values.push(filters.from);
    index++;
  }

  if (filters.to) {
    where.push(`DATE(m.scheduled_at) <= $${index}`);
    values.push(filters.to);
    index++;
  }

  const { rows } = await safeQuery(() =>
    pool.query(
      `
      ${APPOINTMENT_BASE_CTES}
      SELECT
        COUNT(*) AS total_appointments,
        COUNT(*) FILTER (WHERE m.payment_state = 'paid') AS completed,
        COUNT(*) FILTER (WHERE m.payment_state = 'unpaid') AS pending,
        COUNT(*) FILTER (WHERE m.status = 'cancelled') AS cancelled,
        COUNT(*) FILTER (WHERE m.status = 'no-show') AS no_show,
        COUNT(*) FILTER (WHERE m.booking_source = 'Walk-in') AS walk_in_bookings,
        COUNT(*) FILTER (WHERE m.booking_source = 'Online') AS online_bookings,
        COALESCE(ROUND(AVG(m.appointment_amount) FILTER (WHERE m.payment_state = 'paid'), 2), 0) AS average_booking_value
      FROM metrics m
      WHERE ${where.join(" AND ")}
      `,
      values
    )
  );

  const row = rows[0] ?? {};

  return [
    { title: "Total Appointments", value: String(row.total_appointments ?? 0), trend: "", color: "primary", icon: "calendar" },
    { title: "Completed", value: String(row.completed ?? 0), trend: "", color: "success", icon: "check-circle" },
    { title: "Pending", value: String(row.pending ?? 0), trend: "", color: "warning", icon: "clock" },
    { title: "Cancelled", value: String(row.cancelled ?? 0), trend: "", color: "danger", icon: "x-circle" },
    { title: "No Show", value: String(row.no_show ?? 0), trend: "", color: "info", icon: "user-x" },
    { title: "Walk-in Bookings", value: String(row.walk_in_bookings ?? 0), trend: "", color: "purple", icon: "users" },
    { title: "Online Bookings", value: String(row.online_bookings ?? 0), trend: "", color: "teal", icon: "globe" },
    {
      title: "Average Booking Value",
      value: await formatSalonMoney(salonId, row.average_booking_value ?? 0, { decimals: 0 }),
      trend: "",
      color: "secondary",
      icon: "rupee-sign",
    },
  ];
},

async getAppointmentCharts(
  salonId: string,
  filters: { from?: string; to?: string }
) {
  const values: any[] = [salonId];
  const where = ["m.salon_id = $1"];
  let index = 2;

  if (filters.from) {
    where.push(`DATE(m.scheduled_at) >= $${index}`);
    values.push(filters.from);
    index++;
  }

  if (filters.to) {
    where.push(`DATE(m.scheduled_at) <= $${index}`);
    values.push(filters.to);
    index++;
  }

  const dailyTrend = await safeQuery(() =>
    pool.query(
      `
      ${APPOINTMENT_BASE_CTES}
      SELECT
        TO_CHAR(DATE_TRUNC('day', m.scheduled_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')), 'Dy') AS date,
        COUNT(*) AS appointments
      FROM metrics m
      WHERE ${where.join(" AND ")}
      GROUP BY DATE_TRUNC('day', m.scheduled_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))
      ORDER BY DATE_TRUNC('day', m.scheduled_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))
      `,
      values
    )
  );

  const statusBreakdown = await safeQuery(() =>
    pool.query(
      `
      ${APPOINTMENT_BASE_CTES}
      SELECT * FROM (
        SELECT 'Completed' AS name, COUNT(*) FILTER (WHERE m.payment_state = 'paid') AS value FROM metrics m WHERE ${where.join(" AND ")}
        UNION ALL
        SELECT 'Pending' AS name, COUNT(*) FILTER (WHERE m.payment_state = 'unpaid') AS value FROM metrics m WHERE ${where.join(" AND ")}
        UNION ALL
        SELECT 'Cancelled' AS name, COUNT(*) FILTER (WHERE m.status = 'cancelled') AS value FROM metrics m WHERE ${where.join(" AND ")}
        UNION ALL
        SELECT 'No Show' AS name, COUNT(*) FILTER (WHERE m.status = 'no-show') AS value FROM metrics m WHERE ${where.join(" AND ")}
      ) q
      `,
      values
    )
  );

  const departmentAppointments = await safeQuery(() =>
    pool.query(
      `
      ${APPOINTMENT_BASE_CTES},
      service_rows AS (
        SELECT
          a.id AS appointment_id,
          NULLIF(svc.value->>'service_id', '') AS service_id
        FROM appointments a
        LEFT JOIN LATERAL jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)
          ON TRUE
      )
      SELECT
        COALESCE(sc.name, 'Others') AS name,
        COUNT(DISTINCT m.id) AS value
      FROM metrics m
      LEFT JOIN service_rows sr
        ON sr.appointment_id = m.id
      LEFT JOIN services sv
        ON sv.id::text = COALESCE(sr.service_id, m.service_id::text)
      LEFT JOIN service_categories sc
        ON sc.id = sv.category_id
      WHERE ${where.join(" AND ")}
      GROUP BY sc.id, sc.name
      ORDER BY value DESC, name ASC
      `,
      values
    )
  );

  const topStylists = await safeQuery(() =>
    pool.query(
      `
      ${APPOINTMENT_BASE_CTES},
      staff_rows AS (
        SELECT
          a.id AS appointment_id,
          NULLIF(TRIM(COALESCE(svc.value->>'staff_name', '')), '') AS staff_name,
          NULLIF(svc.value->>'staff_id', '') AS staff_id
        FROM appointments a
        LEFT JOIN LATERAL jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)
          ON TRUE
      )
      SELECT
        COALESCE(sr.staff_name, CONCAT(st.first_name, ' ', st.last_name), 'Unknown') AS name,
        COUNT(DISTINCT m.id) AS value
      FROM metrics m
      LEFT JOIN staff_rows sr
        ON sr.appointment_id = m.id
      LEFT JOIN staff st
        ON st.id::text = COALESCE(sr.staff_id, m.staff_id::text)
      WHERE ${where.join(" AND ")}
        AND m.payment_state = 'paid'
      GROUP BY name
      ORDER BY value DESC, name ASC
      LIMIT 5
      `,
      values
    )
  );

  return {
    dailyTrend: dailyTrend.rows.map((row) => ({
      date: row.date,
      appointments: Number(row.appointments ?? 0),
    })),
    statusBreakdown: statusBreakdown.rows.map((row) => ({
      name: row.name,
      value: Number(row.value ?? 0),
    })),
    departmentAppointments: departmentAppointments.rows.map((row) => ({
      name: row.name,
      value: Number(row.value ?? 0),
    })),
    topStylists: topStylists.rows.map((row) => ({
      name: String(row.name ?? "Unknown").trim() || "Unknown",
      value: Number(row.value ?? 0),
    })),
  };
},

async getAppointmentAnalytics(
  salonId: string,
  filters: { from?: string; to?: string }
) {
  const values: any[] = [salonId];
  const where = ["m.salon_id = $1"];
  let index = 2;

  if (filters.from) {
    where.push(`DATE(m.scheduled_at) >= $${index}`);
    values.push(filters.from);
    index++;
  }

  if (filters.to) {
    where.push(`DATE(m.scheduled_at) <= $${index}`);
    values.push(filters.to);
    index++;
  }

  const { rows } = await safeQuery(() =>
    pool.query(
      `
      ${APPOINTMENT_BASE_CTES},
      service_rows AS (
        SELECT
          a.id AS appointment_id,
          COALESCE(svc.value->>'name', 'Service') AS service_name,
          NULLIF(TRIM(COALESCE(svc.value->>'staff_name', '')), '') AS staff_name,
          NULLIF(svc.value->>'staff_id', '') AS staff_id
        FROM appointments a
        LEFT JOIN LATERAL jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)
          ON TRUE
      ),
      filtered AS (
        SELECT * FROM metrics m WHERE ${where.join(" AND ")}
      ),
      peak_day AS (
        SELECT TO_CHAR(DATE_TRUNC('day', scheduled_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')), 'FMDay') AS value
        FROM filtered
        GROUP BY DATE_TRUNC('day', scheduled_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))
        ORDER BY COUNT(*) DESC, DATE_TRUNC('day', scheduled_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')) ASC
        LIMIT 1
      ),
      peak_hour AS (
        SELECT
          CONCAT(
            TO_CHAR(DATE_TRUNC('hour', scheduled_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')), 'FMHH12 AM'),
            ' - ',
            TO_CHAR(DATE_TRUNC('hour', scheduled_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')) + INTERVAL '2 hour', 'FMHH12 AM')
          ) AS value
        FROM filtered
        GROUP BY DATE_TRUNC('hour', scheduled_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))
        ORDER BY COUNT(*) DESC, DATE_TRUNC('hour', scheduled_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')) ASC
        LIMIT 1
      ),
      best_stylist AS (
        SELECT
          COALESCE(sr.staff_name, CONCAT(st.first_name, ' ', st.last_name), 'Unknown') AS value
        FROM filtered f
        LEFT JOIN service_rows sr
          ON sr.appointment_id = f.id
        LEFT JOIN staff st
          ON st.id::text = COALESCE(sr.staff_id, f.staff_id::text)
        WHERE f.payment_state = 'paid'
        GROUP BY value
        ORDER BY COUNT(DISTINCT f.id) DESC, value ASC
        LIMIT 1
      ),
      top_service AS (
        SELECT
          COALESCE(sr.service_name, 'Service') AS value
        FROM filtered f
        LEFT JOIN service_rows sr
          ON sr.appointment_id = f.id
        WHERE f.payment_state = 'paid'
        GROUP BY value
        ORDER BY COUNT(*) DESC, value ASC
        LIMIT 1
      ),
      cancellation_rate AS (
        SELECT
          COALESCE(
            ROUND(
              (COUNT(*) FILTER (WHERE status = 'cancelled')::numeric * 100)
              / NULLIF(COUNT(*), 0),
              2
            ),
            0
          ) AS value
        FROM filtered
      ),
      repeat_clients AS (
        SELECT
          COALESCE(
            ROUND(
              (COUNT(*) FILTER (WHERE client_completed_count > 1)::numeric * 100)
              / NULLIF(COUNT(*), 0),
              2
            ),
            0
          ) AS value
        FROM (
          SELECT
            client_id,
            COUNT(*) FILTER (WHERE payment_state = 'paid') AS client_completed_count
          FROM filtered
          WHERE client_id IS NOT NULL
          GROUP BY client_id
        ) rc
      )
      SELECT
        COALESCE((SELECT value FROM peak_day), '-') AS peak_booking_day,
        COALESCE((SELECT value FROM peak_hour), '-') AS peak_booking_hour,
        COALESCE((SELECT value FROM best_stylist), '-') AS best_performing_stylist,
        COALESCE((SELECT value FROM top_service), '-') AS top_service,
        COALESCE((SELECT value FROM cancellation_rate), 0) AS cancellation_rate,
        COALESCE((SELECT value FROM repeat_clients), 0) AS repeat_clients
      `,
      values
    )
  );

  const row = rows[0] ?? {};

  return [
    { title: "Peak Booking Day", value: row.peak_booking_day ?? "-", description: "Highest appointment count.", color: "primary", icon: "calendar-days" },
    { title: "Peak Booking Hour", value: row.peak_booking_hour ?? "-", description: "Most appointments booked.", color: "info", icon: "clock-3" },
    { title: "Best Performing Stylist", value: row.best_performing_stylist ?? "-", description: "Highest completed appointments.", color: "success", icon: "award" },
    { title: "Top Service", value: row.top_service ?? "-", description: "Most booked service.", color: "warning", icon: "scissors" },
    { title: "Cancellation Rate", value: `${Number(row.cancellation_rate ?? 0).toFixed(2)}%`, description: "Cancelled / Total Appointments x 100.", color: "danger", icon: "ban" },
    { title: "Repeat Clients", value: `${Number(row.repeat_clients ?? 0).toFixed(2)}%`, description: "Clients having more than one completed appointment.", color: "purple", icon: "repeat" },
  ];
},

async getAppointmentTable(
  salonId: string,
  filters: { from?: string; to?: string }
) {
  const values: any[] = [salonId];
  const where = ["m.salon_id = $1"];
  let index = 2;

  if (filters.from) {
    where.push(`DATE(m.scheduled_at) >= $${index}`);
    values.push(filters.from);
    index++;
  }

  if (filters.to) {
    where.push(`DATE(m.scheduled_at) <= $${index}`);
    values.push(filters.to);
    index++;
  }

  const { rows } = await safeQuery(() =>
    pool.query(
      `
      ${APPOINTMENT_BASE_CTES},
      service_rows AS (
        SELECT
          a.id AS appointment_id,
          COALESCE(svc.value->>'name', 'Service') AS service_name,
          NULLIF(TRIM(COALESCE(svc.value->>'staff_name', '')), '') AS staff_name,
          NULLIF(svc.value->>'staff_id', '') AS staff_id,
          NULLIF(svc.value->>'service_id', '') AS service_id
        FROM appointments a
        LEFT JOIN LATERAL jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)
          ON TRUE
      )
      SELECT
        m.id,
        inv.invoice_number_text AS appointment_no,
        m.scheduled_at,
        COALESCE(c.full_name, 'Walk-in Client') AS customer,
        COALESCE(c.phone_number, '') AS mobile,
        COALESCE(sr.staff_name, CONCAT(st.first_name, ' ', st.last_name), 'Unknown') AS stylist,
        COALESCE(sc.name, 'Others') AS department,
        COALESCE(sr.service_name, sv.name, 'Service') AS service,
        m.duration_minutes,
        ROUND(COALESCE(m.appointment_amount, 0), 2) AS amount,
        UPPER(COALESCE(m.payment_method, 'N/A')) AS payment,
        CASE
          WHEN m.status = 'cancelled' THEN 'Cancelled'
          WHEN m.status = 'no-show' THEN 'No Show'
          WHEN LOWER(m.payment_state) = 'paid' THEN 'Completed'
          WHEN LOWER(m.payment_state) = 'unpaid' THEN 'Pending'
          ELSE 'Pending'
        END AS status
      FROM metrics m
      LEFT JOIN LATERAL (
        SELECT (
          SELECT COUNT(*)
          FROM appointments a2
          WHERE a2.salon_id = m.salon_id
            AND (
              a2.created_at < m.created_at
              OR (a2.created_at = m.created_at AND a2.id <= m.id)
            )
        )::text AS invoice_number_text
      ) inv
        ON TRUE
      LEFT JOIN service_rows sr
        ON sr.appointment_id = m.id
      LEFT JOIN clients c
        ON c.id = m.client_id
      LEFT JOIN staff st
        ON st.id::text = COALESCE(sr.staff_id, m.staff_id::text)
      LEFT JOIN services sv
        ON sv.id::text = COALESCE(sr.service_id, m.service_id::text)
      LEFT JOIN service_categories sc
        ON sc.id = sv.category_id
      WHERE ${where.join(" AND ")}
      ORDER BY m.scheduled_at DESC, appointment_no DESC
      `,
      values
    )
  );

  return rows.map((row) => ({
    appointmentNo: row.appointment_no,
    date: row.scheduled_at,
    time: row.scheduled_at,
    customer: row.customer,
    mobile: row.mobile,
    stylist: String(row.stylist ?? "Unknown").trim() || "Unknown",
    department: row.department,
    service: row.service,
    duration: `${Number(row.duration_minutes ?? 0)} Min`,
    amount: Number(row.amount ?? 0),
    price: Number(row.amount ?? 0),
    payment: row.payment,
    status: row.status,
  }));
},

async getAppointmentDetailTable(
  salonId: string,
  filters: { from?: string; to?: string; dateType?: "appointment" | "booking"; statuses?: string[] }
) {
  const values: any[] = [salonId];
  const where = ["m.salon_id = $1"];
  let index = 2;

  const dateColumn = filters.dateType === "booking" ? "m.created_at" : "m.scheduled_at";

  if (filters.from) {
    where.push(`DATE(${dateColumn}) >= $${index}`);
    values.push(filters.from);
    index++;
  }

  if (filters.to) {
    where.push(`DATE(${dateColumn}) <= $${index}`);
    values.push(filters.to);
    index++;
  }

  if (filters.statuses && filters.statuses.length > 0) {
    where.push(`m.status::text = ANY($${index}::text[])`);
    values.push(filters.statuses);
    index++;
  }

  const { rows } = await safeQuery(() =>
    pool.query(
      `
      ${APPOINTMENT_BASE_CTES},
      service_rows AS (
        SELECT
          a.id AS appointment_id,
          COALESCE(svc.value->>'name', 'Service') AS service_name,
          NULLIF(TRIM(COALESCE(svc.value->>'staff_name', '')), '') AS staff_name,
          NULLIF(svc.value->>'staff_id', '') AS staff_id
        FROM appointments a
        LEFT JOIN LATERAL jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)
          ON TRUE
      )
      SELECT
        m.id,
        TO_CHAR(m.scheduled_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'YYYY-MM-DD') AS appointment_date,
        TO_CHAR(m.scheduled_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'HH12:MI AM') AS appointment_time,
        TO_CHAR(m.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'YYYY-MM-DD') AS booked_date,
        COALESCE(c.full_name, 'Walk-in Client') AS client_name,
        COALESCE(sr.service_name, sv.name, 'Service') AS service_name,
        COALESCE(sr.staff_name, CONCAT(st.first_name, ' ', st.last_name), 'Unknown') AS staff_name,
        m.status,
        m.duration_minutes,
        ROUND(COALESCE(m.appointment_amount, 0), 2) AS amount,
        UPPER(COALESCE(m.payment_method, 'N/A')) AS payment_method,
        CASE
          WHEN m.status::text = 'cancelled' THEN 'cancelled'
          WHEN m.status::text = 'no-show'   THEN 'no-show'
          WHEN m.status::text = 'deleted'   THEN 'deleted'
          WHEN m.status::text = 'paid'      THEN 'paid'
          WHEN m.status::text = 'partial'   THEN 'partial'
          ELSE 'unpaid'
        END AS payment_status
      FROM metrics m
      LEFT JOIN service_rows sr
        ON sr.appointment_id = m.id
      LEFT JOIN clients c
        ON c.id = m.client_id
      LEFT JOIN staff st
        ON st.id::text = COALESCE(sr.staff_id, m.staff_id::text)
      LEFT JOIN services sv
        ON sv.id::text = m.service_id::text
      WHERE ${where.join(" AND ")}
      ORDER BY ${dateColumn} DESC
      `,
      values
    )
  );

  return rows.map((row) => ({
    id: row.id,
    appointmentDate: row.appointment_date,
    time: row.appointment_time,
    bookedDate: row.booked_date,
    clientName: row.client_name,
    serviceName: row.service_name,
    staffName: String(row.staff_name ?? "Unknown").trim() || "Unknown",
    status: row.status,
    duration: Number(row.duration_minutes ?? 0),
    amount: Number(row.amount ?? 0),
    paymentMethod: row.payment_method,
    paymentStatus: row.payment_status,
  }));
},

async getDailySheetTable(
  salonId: string,
  filters: { date: string; service?: string; staff?: string }
) {
  const values: any[] = [salonId, filters.date];
  const having: string[] = [];
  let index = 3;

  if (filters.service) {
    having.push(`sf.service ILIKE $${index}`);
    values.push(`%${filters.service}%`);
    index++;
  }

  if (filters.staff) {
    having.push(`sf.staff ILIKE $${index}`);
    values.push(`%${filters.staff}%`);
    index++;
  }

  const { rows } = await safeQuery(() =>
    pool.query(
      `
      WITH filtered_sales AS (
        SELECT * FROM sales
        WHERE salon_id = $1
          AND LOWER(COALESCE(status::text, '')) = 'completed'
          AND created_at >= $2::date AND created_at < ($2::date + interval '1 day')
      ),
      payment_rollup AS (
        SELECT
          p.appointment_id,
          MAX(p.payment_method) FILTER (
            WHERE p.created_at = (
              SELECT MAX(p2.created_at)
              FROM payments p2
              WHERE p2.appointment_id = p.appointment_id
            )
          ) AS latest_method
        FROM payments p
        WHERE p.appointment_id IS NOT NULL
        GROUP BY p.appointment_id
      ),
      sale_item_rollup AS (
        SELECT
          si.sale_id,
          COALESCE(STRING_AGG(DISTINCT si.name, ', ' ORDER BY si.name), '') AS items
        FROM sale_items si
        JOIN filtered_sales fs
          ON fs.id = si.sale_id
        GROUP BY si.sale_id
      ),
      appointment_item_rollup AS (
        SELECT
          a.id AS appointment_id,
          COALESCE((
            SELECT STRING_AGG(DISTINCT COALESCE(NULLIF(svc.value->>'name', ''), 'Service'), ', ')
            FROM jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)
          ), '') AS services
        FROM appointments a
        JOIN filtered_sales fs
          ON fs.appointment_id = a.id
      ),
      sale_staff_rollup AS (
        SELECT
          staff_lines.sale_id,
          COALESCE(
            STRING_AGG(DISTINCT staff_lines.staff_name, ', ' ORDER BY staff_lines.staff_name),
            'Unknown'
          ) AS staff_names
        FROM (
          SELECT
            s.id AS sale_id,
            COALESCE(
              NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), ''),
              'Unknown'
            ) AS staff_name
          FROM filtered_sales s
          LEFT JOIN sale_items si
            ON si.sale_id = s.id
          LEFT JOIN staff st
            ON st.id = COALESCE(si.staff_id, s.staff_id)
        ) staff_lines
        GROUP BY staff_lines.sale_id
      ),
      sales_final AS (
        SELECT
          s.id,
          s.appointment_id,
          s.created_at AS sort_ts,
          TO_CHAR(s.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'), 'HH12:MI AM') AS time,
          s.invoice_number AS ticket_no,
          COALESCE(c.full_name, 'Walk-in Client') AS client_name,
          COALESCE(NULLIF(sir.items, ''), NULLIF(air.services, ''), 'Service') AS service,
          COALESCE(ssr.staff_names, 'Unknown') AS staff,
          COALESCE(s.total_amount::numeric, 0) AS amount,
          UPPER(COALESCE(pr.latest_method, s.payment_method, 'N/A')) AS payment_method
        FROM filtered_sales s
        LEFT JOIN clients c
          ON c.id = s.client_id
        LEFT JOIN payment_rollup pr
          ON pr.appointment_id = s.appointment_id
        LEFT JOIN sale_item_rollup sir
          ON sir.sale_id = s.id
        LEFT JOIN appointment_item_rollup air
          ON air.appointment_id = s.appointment_id
        LEFT JOIN sale_staff_rollup ssr
          ON ssr.sale_id = s.id
      )
      SELECT * FROM sales_final sf
      ${having.length > 0 ? "WHERE " + having.join(" AND ") : ""}
      ORDER BY sf.sort_ts ASC
      `,
      values
    )
  );

  return rows.map((row) => ({
    id: row.id,
    appointmentId: row.appointment_id,
    time: row.time,
    ticketNo: row.ticket_no,
    clientName: row.client_name,
    service: row.service,
    staff: row.staff,
    amount: Number(row.amount ?? 0),
    paymentMethod: row.payment_method,
  }));
},

async getRewardPointsSummary(
  salonId: string,
  filters: { search?: string }
) {
  const values: any[] = [salonId];
  const where = ["c.salon_id = $1"];
  let index = 2;

  if (filters.search) {
    where.push(`(c.full_name ILIKE $${index} OR c.phone_number ILIKE $${index})`);
    values.push(`%${filters.search}%`);
    index++;
  }

  const { rows } = await safeQuery(() =>
    pool.query(
      `
      WITH ledger_rollup AS (
        SELECT
          client_id,
          COALESCE(SUM(points) FILTER (WHERE type = 'earn'), 0) AS total_earned,
          COALESCE(SUM(-points) FILTER (WHERE type = 'redeem'), 0) AS total_redeemed,
          MAX(created_at) AS last_activity_at
        FROM reward_points_ledger
        WHERE salon_id = $1
        GROUP BY client_id
      )
      SELECT
        c.id AS client_id,
        c.full_name,
        c.phone_number,
        COALESCE(c.reward_points_balance, 0) AS points_available,
        COALESCE(lr.total_earned, 0) AS points_earned,
        COALESCE(lr.total_redeemed, 0) AS points_redeemed,
        lr.last_activity_at
      FROM clients c
      LEFT JOIN ledger_rollup lr
        ON lr.client_id = c.id
      WHERE ${where.join(" AND ")}
        AND (
          COALESCE(c.reward_points_balance, 0) > 0
          OR COALESCE(lr.total_earned, 0) > 0
          OR COALESCE(lr.total_redeemed, 0) > 0
        )
      ORDER BY points_available DESC, points_redeemed DESC
      `,
      values
    )
  );

  return rows.map((row) => ({
    clientId: row.client_id,
    clientName: row.full_name || "Walk-in Client",
    mobile: row.phone_number || "—",
    pointsAvailable: Number(row.points_available ?? 0),
    pointsEarned: Number(row.points_earned ?? 0),
    pointsRedeemed: Number(row.points_redeemed ?? 0),
    lastActivityAt: row.last_activity_at,
  }));
},

async getAppointmentReport(
  salonId: string,
  filters: { from?: string; to?: string }
) {
  const [cards, charts, analytics, table] = await Promise.all([
    reportsRepository.getAppointmentCards(salonId, filters),
    reportsRepository.getAppointmentCharts(salonId, filters),
    reportsRepository.getAppointmentAnalytics(salonId, filters),
    reportsRepository.getAppointmentTable(salonId, filters),
  ]);

  return {
    cards,
    charts,
    analytics,
    table,
  };
},

async getServiceReminderReport(
  salonId: string,
  filters: { from?: string; to?: string }
) {
  const from = filters.from ?? new Date().toISOString().slice(0, 10);
  const to = filters.to ?? from;
  const values = [salonId, from, to];

  const cardsPromise = safeQuery(() =>
    pool.query(
      `
      ${SERVICE_REMINDER_BASE_CTES}
      SELECT
        COUNT(*) AS total_reminders,
        COUNT(*) FILTER (WHERE status = 'Sent') AS sent_reminders,
        COUNT(*) FILTER (WHERE status = 'Pending') AS pending_followups,
        COUNT(*) FILTER (WHERE status = 'Completed') AS completed_visits,
        COUNT(*) FILTER (WHERE status = 'Expired') AS expired_reminders,
        COALESCE(
          ROUND(
            (COUNT(*) FILTER (WHERE status = 'Completed')::numeric * 100)
            / NULLIF(COUNT(*), 0),
            1
          ),
          0
        ) AS conversion_rate
      FROM filtered
      `,
      values
    )
  );

  const reminderTrendPromise = safeQuery(() =>
    pool.query(
      `
      ${SERVICE_REMINDER_BASE_CTES}
      SELECT
        TO_CHAR(DATE_TRUNC('day', reminder_date), 'Dy') AS day,
        COUNT(*) FILTER (WHERE status = 'Sent') AS sent
      FROM filtered
      GROUP BY DATE_TRUNC('day', reminder_date)
      ORDER BY DATE_TRUNC('day', reminder_date)
      `,
      values
    )
  );

  const statusDistributionPromise = safeQuery(() =>
    pool.query(
      `
      ${SERVICE_REMINDER_BASE_CTES}
      SELECT
        status AS name,
        COUNT(*) AS value
      FROM filtered
      GROUP BY status
      ORDER BY value DESC, name ASC
      `,
      values
    )
  );

  const serviceBreakdownPromise = safeQuery(() =>
    pool.query(
      `
      ${SERVICE_REMINDER_BASE_CTES}
      SELECT
        COALESCE(service_name, 'Unknown') AS name,
        COUNT(*) AS value
      FROM filtered
      GROUP BY COALESCE(service_name, 'Unknown')
      ORDER BY value DESC, name ASC
      `,
      values
    )
  );

  const staffPerformancePromise = safeQuery(() =>
    pool.query(
      `
      ${SERVICE_REMINDER_BASE_CTES}
      SELECT
        COALESCE(staff_name, 'Unknown') AS name,
        COUNT(*) FILTER (WHERE status = 'Completed') AS value
      FROM filtered
      GROUP BY COALESCE(staff_name, 'Unknown')
      ORDER BY value DESC, name ASC
      LIMIT 10
      `,
      values
    )
  );

  const analyticsPromise = safeQuery(() =>
    pool.query(
      `
      ${SERVICE_REMINDER_BASE_CTES},
      best_day AS (
        SELECT
          TO_CHAR(DATE_TRUNC('day', reminder_date), 'FMDay') AS value
        FROM filtered
        WHERE status = 'Completed'
        GROUP BY DATE_TRUNC('day', reminder_date)
        ORDER BY COUNT(*) DESC, DATE_TRUNC('day', reminder_date) ASC
        LIMIT 1
      ),
      peak_hour AS (
        SELECT
          CONCAT(
            TO_CHAR(DATE_TRUNC('hour', message_at), 'FMHH12 AM'),
            ' - ',
            TO_CHAR(DATE_TRUNC('hour', message_at) + INTERVAL '2 hour', 'FMHH12 AM')
          ) AS value
        FROM filtered
        WHERE status = 'Completed' AND message_at IS NOT NULL
        GROUP BY DATE_TRUNC('hour', message_at)
        ORDER BY COUNT(*) DESC, DATE_TRUNC('hour', message_at) ASC
        LIMIT 1
      ),
      top_staff AS (
        SELECT
          COALESCE(staff_name, 'Unknown') AS value
        FROM filtered
        WHERE status = 'Completed'
        GROUP BY COALESCE(staff_name, 'Unknown')
        ORDER BY COUNT(*) DESC, value ASC
        LIMIT 1
      ),
      top_service AS (
        SELECT
          COALESCE(service_name, 'Unknown') AS value
        FROM filtered
        WHERE status = 'Completed'
        GROUP BY COALESCE(service_name, 'Unknown')
        ORDER BY COUNT(*) DESC, value ASC
        LIMIT 1
      ),
      conversion AS (
        SELECT
          COALESCE(
            ROUND(
              (COUNT(*) FILTER (WHERE status = 'Completed')::numeric * 100)
              / NULLIF(COUNT(*), 0),
              1
            ),
            0
          ) AS value
        FROM filtered
      ),
      repeat_rate AS (
        SELECT
          COALESCE(
            ROUND(
              (COUNT(*) FILTER (WHERE completed_reminders > 1)::numeric * 100)
              / NULLIF(COUNT(*), 0),
              0
            ),
            0
          ) AS value
        FROM reminder_counts
      )
      SELECT
        COALESCE((SELECT value FROM best_day), '-') AS best_reminder_day,
        COALESCE((SELECT value FROM peak_hour), '-') AS peak_response_time,
        COALESCE((SELECT value FROM top_staff), '-') AS top_staff_performer,
        COALESCE((SELECT value FROM top_service), '-') AS most_effective_service,
        COALESCE((SELECT value FROM conversion), 0) AS conversion_rate,
        COALESCE((SELECT value FROM repeat_rate), 0) AS repeat_booking_rate
      `,
      values
    )
  );

  const tablePromise = safeQuery(() =>
    pool.query(
      `
      ${SERVICE_REMINDER_BASE_CTES}
      SELECT
        id,
        client_id,
        customer_name,
        mobile,
        reference_type,
        event_type,
        template_name,
        COALESCE(service_name, 'Unknown') AS service_name,
        COALESCE(staff_name, 'Unknown') AS staff_name,
        reminder_date,
        follow_up_date,
        status,
        COALESCE(visits, 0) AS visits
      FROM filtered f
      ORDER BY reminder_date DESC, id DESC
      `,
      values
    )
  );

  const [
    cardsResult,
    reminderTrendResult,
    statusDistributionResult,
    serviceBreakdownResult,
    staffPerformanceResult,
    analyticsResult,
    tableResult,
  ] = await Promise.all([
    cardsPromise,
    reminderTrendPromise,
    statusDistributionPromise,
    serviceBreakdownPromise,
    staffPerformancePromise,
    analyticsPromise,
    tablePromise,
  ]);

  const cardsRow = cardsResult.rows[0] ?? {};
  const analyticsRow = analyticsResult.rows[0] ?? {};

  return {
    cards: [
      { title: "Total Reminders", value: String(cardsRow.total_reminders ?? 0), trend: "0.0%", color: "primary" },
      { title: "Sent Reminders", value: String(cardsRow.sent_reminders ?? 0), trend: "0.0%", color: "success" },
      { title: "Pending Follow-ups", value: String(cardsRow.pending_followups ?? 0), trend: "0.0%", color: "warning" },
      { title: "Completed Visits", value: String(cardsRow.completed_visits ?? 0), trend: "0.0%", color: "success" },
      { title: "Expired Reminders", value: String(cardsRow.expired_reminders ?? 0), trend: "0.0%", color: "danger" },
      { title: "Conversion Rate", value: `${Number(cardsRow.conversion_rate ?? 0).toFixed(1)}%`, trend: "0.0%", color: "purple" },
    ],
    charts: {
      reminderTrend: reminderTrendResult.rows.map((row) => ({
        day: row.day,
        sent: Number(row.sent ?? 0),
      })),
      statusDistribution: statusDistributionResult.rows.map((row) => ({
        name: row.name,
        value: Number(row.value ?? 0),
      })),
      serviceBreakdown: serviceBreakdownResult.rows.map((row) => ({
        name: row.name,
        value: Number(row.value ?? 0),
      })),
      staffPerformance: staffPerformanceResult.rows.map((row) => ({
        name: row.name,
        value: Number(row.value ?? 0),
      })),
    },
    analytics: [
      { title: "Best Reminder Day", value: analyticsRow.best_reminder_day ?? "-", description: "Highest customer response rate", color: "primary" },
      { title: "Peak Response Time", value: analyticsRow.peak_response_time ?? "-", description: "Maximum engagement window", color: "warning" },
      { title: "Top Staff Performer", value: analyticsRow.top_staff_performer ?? "-", description: "Most successful follow-ups", color: "success" },
      { title: "Most Effective Service", value: analyticsRow.most_effective_service ?? "-", description: "Highest conversion after reminders", color: "purple" },
      { title: "Conversion Rate", value: `${Number(analyticsRow.conversion_rate ?? 0).toFixed(1)}%`, description: "Reminders converted to visits", color: "info" },
      { title: "Repeat Booking Rate", value: `${Number(analyticsRow.repeat_booking_rate ?? 0).toFixed(0)}%`, description: "Customers returning after reminders", color: "success" },
    ],
    table: tableResult.rows.map((row, index) => ({
      reminderNo: `REM-${1001 + index}`,
      customer: row.customer_name ?? "Walk-in Client",
      mobile: row.mobile ?? "",
      service: row.service_name ?? "Unknown",
      staff: row.staff_name ?? "Unknown",
      source: "WhatsApp",
      message: row.template_name ?? row.event_type ?? row.reference_type ?? "Reminder",
      reminderDate: row.reminder_date,
      followUpDate: row.follow_up_date,
      status: row.status,
      visits: Number(row.visits ?? 0),
    })),
  };
},

async getGuestCollectionReport(
  salonId: string,
  filters: { from?: string; to?: string }
) {
  const from = filters.from ?? new Date().toISOString().slice(0, 10);
  const to = filters.to ?? from;

  const fromDate = new Date(`${from}T00:00:00.000Z`);
  const toDate = new Date(`${to}T00:00:00.000Z`);
  const diffDays = Math.max(
    1,
    Math.floor((toDate.getTime() - fromDate.getTime()) / (1000 * 60 * 60 * 24)) + 1
  );
  const prevToDate = new Date(fromDate);
  prevToDate.setUTCDate(prevToDate.getUTCDate() - 1);
  const prevFromDate = new Date(prevToDate);
  prevFromDate.setUTCDate(prevFromDate.getUTCDate() - diffDays + 1);

  const prevFrom = prevFromDate.toISOString().slice(0, 10);
  const prevTo = prevToDate.toISOString().slice(0, 10);

  const values = [salonId, from, to, prevFrom, prevTo];

  const GUEST_COLLECTION_BASE_CTES = `
    ${APPOINTMENT_BASE_CTES},
    payment_rollup AS (
      SELECT
        p.appointment_id,
        COALESCE(SUM(p.paid_amount) FILTER (
          WHERE p.status IN ('partial', 'completed')
        ), 0)::numeric AS paid_amount,
        COALESCE(MAX(p.due_amount) FILTER (
          WHERE p.created_at = (
            SELECT MAX(p2.created_at)
            FROM payments p2
            WHERE p2.appointment_id = p.appointment_id
          )
        ), 0)::numeric AS pending_amount,
        MAX(p.payment_method) FILTER (
          WHERE p.created_at = (
            SELECT MAX(p2.created_at)
            FROM payments p2
            WHERE p2.appointment_id = p.appointment_id
          )
        ) AS latest_payment_method,
        MAX(COALESCE(p.paid_at, p.created_at)) FILTER (
          WHERE p.status IN ('partial', 'completed')
        ) AS last_paid_at
      FROM payments p
      WHERE p.appointment_id IS NOT NULL
      GROUP BY p.appointment_id
    ),
    sale_item_rollup AS (
      SELECT
        si.sale_id,
        COALESCE(SUM(si.quantity) FILTER (WHERE si.item_type = 'service'), 0) AS service_count,
        COALESCE(SUM(si.quantity) FILTER (WHERE si.item_type = 'product'), 0) AS product_count,
        COALESCE(SUM(si.quantity) FILTER (WHERE si.item_type = 'membership'), 0) AS membership_count,
        COALESCE(SUM(si.quantity) FILTER (WHERE si.item_type = 'package'), 0) AS package_count,
        COALESCE(
          STRING_AGG(
            CASE WHEN si.item_type = 'service' THEN CONCAT(si.name, ' x', si.quantity) END,
            ', ' ORDER BY si.created_at, si.name
          ),
          ''
        ) AS services,
        COALESCE(
          STRING_AGG(
            CASE WHEN si.item_type = 'product' THEN CONCAT(si.name, ' x', si.quantity) END,
            ', ' ORDER BY si.created_at, si.name
          ),
          ''
        ) AS products,
        COALESCE(
          STRING_AGG(
            CASE WHEN si.item_type = 'membership' THEN CONCAT(si.name, ' x', si.quantity) END,
            ', ' ORDER BY si.created_at, si.name
          ),
          ''
        ) AS memberships,
        COALESCE(
          STRING_AGG(
            CASE WHEN si.item_type = 'package' THEN CONCAT(si.name, ' x', si.quantity) END,
            ', ' ORDER BY si.created_at, si.name
          ),
          ''
        ) AS packages
      FROM sale_items si
      GROUP BY si.sale_id
    ),
    appointment_items AS (
      SELECT
        m.id AS appointment_id,
        'service'::text AS item_type,
        COALESCE(NULLIF(svc.value->>'name', ''), 'Service') AS item_name,
        COALESCE(NULLIF(svc.value->>'qty', '')::int, NULLIF(svc.value->>'quantity', '')::int, 1) AS quantity
      FROM metrics m
      LEFT JOIN LATERAL jsonb_array_elements(COALESCE(m.services, '[]'::jsonb)) AS svc(value)
        ON TRUE
      WHERE svc.value IS NOT NULL

      UNION ALL

      SELECT
        m.id AS appointment_id,
        'product'::text AS item_type,
        COALESCE(NULLIF(prod.value->>'name', ''), 'Product') AS item_name,
        COALESCE(NULLIF(prod.value->>'qty', '')::int, NULLIF(prod.value->>'quantity', '')::int, 1) AS quantity
      FROM metrics m
      LEFT JOIN LATERAL jsonb_array_elements(COALESCE(m.product_items, '[]'::jsonb)) AS prod(value)
        ON TRUE
      WHERE prod.value IS NOT NULL

      UNION ALL

      SELECT
        m.id AS appointment_id,
        'package'::text AS item_type,
        COALESCE(NULLIF(pkg.value->>'name', ''), 'Package') AS item_name,
        COALESCE(NULLIF(pkg.value->>'qty', '')::int, NULLIF(pkg.value->>'quantity', '')::int, 1) AS quantity
      FROM metrics m
      LEFT JOIN LATERAL jsonb_array_elements(COALESCE(m.package_items, '[]'::jsonb)) AS pkg(value)
        ON TRUE
      WHERE pkg.value IS NOT NULL

      UNION ALL

      SELECT
        m.id AS appointment_id,
        'membership'::text AS item_type,
        COALESCE(NULLIF(mem.value->>'name', ''), 'Membership') AS item_name,
        COALESCE(NULLIF(mem.value->>'qty', '')::int, NULLIF(mem.value->>'quantity', '')::int, 1) AS quantity
      FROM metrics m
      LEFT JOIN LATERAL jsonb_array_elements(COALESCE(m.membership_items, '[]'::jsonb)) AS mem(value)
        ON TRUE
      WHERE mem.value IS NOT NULL
    ),
    appointment_item_rollup AS (
      SELECT
        ai.appointment_id,
        COALESCE(SUM(ai.quantity) FILTER (WHERE ai.item_type = 'service'), 0) AS service_count,
        COALESCE(SUM(ai.quantity) FILTER (WHERE ai.item_type = 'product'), 0) AS product_count,
        COALESCE(SUM(ai.quantity) FILTER (WHERE ai.item_type = 'membership'), 0) AS membership_count,
        COALESCE(SUM(ai.quantity) FILTER (WHERE ai.item_type = 'package'), 0) AS package_count,
        COALESCE(
          STRING_AGG(
            CASE WHEN ai.item_type = 'service' THEN CONCAT(ai.item_name, ' x', ai.quantity) END,
            ', ' ORDER BY ai.item_name
          ),
          ''
        ) AS services,
        COALESCE(
          STRING_AGG(
            CASE WHEN ai.item_type = 'product' THEN CONCAT(ai.item_name, ' x', ai.quantity) END,
            ', ' ORDER BY ai.item_name
          ),
          ''
        ) AS products,
        COALESCE(
          STRING_AGG(
            CASE WHEN ai.item_type = 'membership' THEN CONCAT(ai.item_name, ' x', ai.quantity) END,
            ', ' ORDER BY ai.item_name
          ),
          ''
        ) AS memberships,
        COALESCE(
          STRING_AGG(
            CASE WHEN ai.item_type = 'package' THEN CONCAT(ai.item_name, ' x', ai.quantity) END,
            ', ' ORDER BY ai.item_name
          ),
          ''
        ) AS packages
      FROM appointment_items ai
      GROUP BY ai.appointment_id
    ),
    appointment_base AS (
      SELECT
        m.id,
        m.id AS source_ref_id,
        'appointment'::text AS source_type,
        s.invoice_number AS invoice_number,
        m.client_id,
        COALESCE(s.created_at, m.created_at, m.scheduled_at) AS created_at,
        DATE(COALESCE(s.created_at, m.scheduled_at, m.created_at) AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')) AS bill_date,
        COALESCE(c.full_name, 'Walk-in Client') AS guest_name,
        COALESCE(c.phone_number, '') AS phone,
        COALESCE(m.appointment_amount, 0)::numeric AS bill_amount,
        CASE
          WHEN LOWER(COALESCE(m.payment_state, '')) = 'paid' AND COALESCE(pr.paid_amount, 0) = 0
          THEN COALESCE(m.appointment_amount, 0)::numeric
          ELSE COALESCE(pr.paid_amount, 0)::numeric
        END AS paid_amount,
        CASE
          WHEN LOWER(COALESCE(m.payment_state, '')) = 'paid' THEN 0::numeric
          WHEN pr.appointment_id IS NOT NULL
          THEN GREATEST(
            COALESCE(pr.pending_amount, COALESCE(m.appointment_amount, 0) - COALESCE(pr.paid_amount, 0)),
            0
          )::numeric
          ELSE GREATEST(COALESCE(m.appointment_amount, 0), 0)::numeric
        END AS pending_amount,
        COALESCE(pr.last_paid_at, s.created_at, m.created_at, m.scheduled_at) AS cleared_at,
        COALESCE(pr.latest_payment_method, s.payment_method, m.payment_method, 'cash') AS payment_mode_raw,
        COALESCE(NULLIF(LOWER(COALESCE(s.status::text, '')), ''), LOWER(COALESCE(m.payment_state, 'unpaid'))) AS raw_status,
        COALESCE(NULLIF(sir.service_count, 0), air.service_count, 0) AS service_count,
        COALESCE(NULLIF(sir.product_count, 0), air.product_count, 0) AS product_count,
        COALESCE(NULLIF(sir.membership_count, 0), air.membership_count, 0) AS membership_count,
        COALESCE(NULLIF(sir.package_count, 0), air.package_count, 0) AS package_count,
        COALESCE(NULLIF(sir.services, ''), air.services, '') AS services,
        COALESCE(NULLIF(sir.products, ''), air.products, '') AS products,
        COALESCE(NULLIF(sir.memberships, ''), air.memberships, '') AS memberships,
        COALESCE(NULLIF(sir.packages, ''), air.packages, '') AS packages
      FROM metrics m
      LEFT JOIN sales s
        ON s.appointment_id = m.id
      LEFT JOIN payment_rollup pr
        ON pr.appointment_id = m.id
      LEFT JOIN appointment_item_rollup air
        ON air.appointment_id = m.id
      LEFT JOIN sale_item_rollup sir
        ON sir.sale_id = s.id
      LEFT JOIN clients c
        ON c.id = m.client_id
      WHERE
        m.salon_id = $1
        AND LOWER(COALESCE(m.status::text, '')) NOT IN ('cancelled', 'no-show')
    ),
    standalone_sales_base AS (
      SELECT
        s.id,
        s.id AS source_ref_id,
        'sale'::text AS source_type,
        s.invoice_number AS invoice_number,
        s.client_id,
        s.created_at,
        DATE(s.created_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')) AS bill_date,
        COALESCE(c.full_name, 'Walk-in Client') AS guest_name,
        COALESCE(c.phone_number, '') AS phone,
        COALESCE(s.total_amount::numeric, 0) AS bill_amount,
        CASE
          WHEN LOWER(COALESCE(s.status::text, '')) = 'completed' THEN COALESCE(s.total_amount::numeric, 0)
          ELSE 0::numeric
        END AS paid_amount,
        CASE
          WHEN LOWER(COALESCE(s.status::text, '')) = 'draft' THEN COALESCE(s.total_amount::numeric, 0)
          ELSE 0::numeric
        END AS pending_amount,
        s.created_at AS cleared_at,
        COALESCE(s.payment_method, 'cash') AS payment_mode_raw,
        LOWER(COALESCE(s.status::text, 'draft')) AS raw_status,
        COALESCE(sir.service_count, 0) AS service_count,
        COALESCE(sir.product_count, 0) AS product_count,
        COALESCE(sir.membership_count, 0) AS membership_count,
        COALESCE(sir.package_count, 0) AS package_count,
        COALESCE(sir.services, '') AS services,
        COALESCE(sir.products, '') AS products,
        COALESCE(sir.memberships, '') AS memberships,
        COALESCE(sir.packages, '') AS packages
      FROM sales s
      LEFT JOIN sale_item_rollup sir
        ON sir.sale_id = s.id
      LEFT JOIN clients c
        ON c.id = s.client_id
      WHERE
        s.salon_id = $1
        AND s.appointment_id IS NULL
        AND LOWER(COALESCE(s.status::text, '')) IN ('draft', 'completed', 'refunded')
    ),
    base AS (
      SELECT * FROM appointment_base
      UNION ALL
      SELECT * FROM standalone_sales_base
    ),
    normalized AS (
      SELECT
        base.*,
        CASE
          WHEN LOWER(COALESCE(payment_mode_raw, '')) = 'upi' THEN 'UPI'
          WHEN LOWER(COALESCE(payment_mode_raw, '')) = 'cash' THEN 'Cash'
          WHEN LOWER(COALESCE(payment_mode_raw, '')) = 'card' THEN 'Card'
          WHEN LOWER(COALESCE(payment_mode_raw, '')) = 'wallet' THEN 'Wallet'
          WHEN LOWER(COALESCE(payment_mode_raw, '')) = 'bank_transfer' THEN 'Bank Transfer'
          WHEN LOWER(COALESCE(payment_mode_raw, '')) = 'gift_card' THEN 'Wallet'
          WHEN LOWER(COALESCE(payment_mode_raw, '')) = 'split' THEN 'Online'
          WHEN LOWER(COALESCE(payment_mode_raw, '')) = 'tabby' THEN 'Tabby'
          ELSE UPPER(COALESCE(payment_mode_raw, 'N/A'))
        END AS payment_mode,
        CASE
          WHEN raw_status = 'refunded' THEN 'Refunded'
          WHEN pending_amount <= 0 AND paid_amount > 0 THEN 'Paid'
          WHEN pending_amount > 0 AND paid_amount > 0 AND bill_date < CURRENT_DATE THEN 'Overdue'
          WHEN pending_amount > 0 AND paid_amount > 0 THEN 'Partial'
          WHEN pending_amount > 0 AND bill_date < CURRENT_DATE THEN 'Overdue'
          WHEN pending_amount > 0 THEN 'Pending'
          ELSE 'Paid'
        END AS payment_status
      FROM base
    ),
    current_period AS (
      SELECT *
      FROM normalized
      WHERE bill_date >= $2 AND bill_date <= $3
    ),
    previous_period AS (
      SELECT *
      FROM normalized
      WHERE bill_date >= $4 AND bill_date <= $5
    )
  `;

  const summaryPromise = safeQuery(() =>
    pool.query(
      `
      ${GUEST_COLLECTION_BASE_CTES}
      SELECT
        COALESCE(SUM(paid_amount), 0) AS total_collection,
        COALESCE(SUM(pending_amount), 0) AS pending_amount,
        COALESCE(SUM(CASE WHEN payment_status = 'Overdue' THEN pending_amount ELSE 0 END), 0) AS overdue_amount,
        COALESCE(SUM(CASE WHEN payment_mode = 'Cash' THEN paid_amount ELSE 0 END), 0) AS cash_collection,
        COALESCE(SUM(CASE WHEN payment_mode IN ('UPI', 'Card', 'Wallet', 'Bank Transfer', 'Online') THEN paid_amount ELSE 0 END), 0) AS online_collection,
        COALESCE((SELECT SUM(paid_amount) FROM previous_period), 0) AS previous_collection,
        COALESCE(AVG(bill_amount), 0) AS avg_bill_value
      FROM current_period
      `,
      values
    )
  );

  const trendPromise = safeQuery(() =>
    pool.query(
      `
      ${GUEST_COLLECTION_BASE_CTES}
      SELECT
        TO_CHAR(bill_date, 'Dy') AS day,
        COALESCE(SUM(paid_amount), 0) AS amount
      FROM current_period
      GROUP BY bill_date
      ORDER BY bill_date
      `,
      values
    )
  );

  const modePromise = safeQuery(() =>
    pool.query(
      `
      ${GUEST_COLLECTION_BASE_CTES}
      SELECT
        payment_mode AS name,
        COALESCE(ROUND(
          (SUM(paid_amount) * 100.0) / NULLIF((SELECT SUM(paid_amount) FROM current_period), 0),
          0
        ), 0) AS value
      FROM current_period
      GROUP BY payment_mode
      ORDER BY SUM(paid_amount) DESC, payment_mode ASC
      `,
      values
    )
  );

  const statusPromise = safeQuery(() =>
    pool.query(
      `
      ${GUEST_COLLECTION_BASE_CTES}
      SELECT
        payment_status AS name,
        COALESCE(SUM(
          CASE
            WHEN payment_status = 'Paid' THEN paid_amount
            ELSE pending_amount
          END
        ), 0) AS value
      FROM current_period
      GROUP BY payment_status
      ORDER BY
        CASE payment_status
          WHEN 'Paid' THEN 1
          WHEN 'Pending' THEN 2
          WHEN 'Partial' THEN 3
          WHEN 'Overdue' THEN 4
          WHEN 'Refunded' THEN 5
          ELSE 6
        END
      `,
      values
    )
  );

  const analyticsPromise = safeQuery(() =>
    pool.query(
      `
      ${GUEST_COLLECTION_BASE_CTES},
      top_guest AS (
        SELECT guest_name AS value
        FROM current_period
        GROUP BY guest_name
        ORDER BY SUM(paid_amount) DESC, guest_name ASC
        LIMIT 1
      ),
      avg_time AS (
        SELECT
          COALESCE(
            ROUND(AVG(
              GREATEST(
                EXTRACT(EPOCH FROM (cleared_at - created_at)) / 86400,
                0
              )
            ), 1),
            0
          ) AS value
        FROM current_period
        WHERE paid_amount > 0 AND pending_amount <= 0
      ),
      risk AS (
        SELECT
          CASE
            WHEN COALESCE(
              SUM(pending_amount) / NULLIF(SUM(bill_amount), 0),
              0
            ) < 0.10 THEN 'Low'
            WHEN COALESCE(
              SUM(pending_amount) / NULLIF(SUM(bill_amount), 0),
              0
            ) <= 0.30 THEN 'Medium'
            ELSE 'High'
          END AS value
        FROM current_period
      ),
      recovery AS (
        SELECT
          COALESCE(
            ROUND(
              (SUM(paid_amount) * 100.0) / NULLIF(SUM(bill_amount), 0),
              1
            ),
            0
          ) AS value
        FROM current_period
      ),
      top_service AS (
        SELECT item_name AS value
        FROM (
          SELECT ai.item_name, ai.quantity
          FROM current_period cp
          JOIN appointment_items ai
            ON cp.source_type = 'appointment'
           AND ai.appointment_id = cp.source_ref_id
          WHERE ai.item_type = 'service'

          UNION ALL

          SELECT si.name AS item_name, si.quantity
          FROM current_period cp
          JOIN sale_items si
            ON cp.source_type = 'sale'
           AND si.sale_id = cp.source_ref_id
          WHERE si.item_type = 'service'
        ) service_lines
        GROUP BY item_name
        ORDER BY SUM(quantity) DESC, item_name ASC
        LIMIT 1
      )
      SELECT
        COALESCE((SELECT value FROM top_guest), '-') AS top_guest,
        COALESCE((SELECT value FROM avg_time), 0) AS avg_collection_time,
        COALESCE((SELECT value FROM risk), 'Low') AS risk_score,
        COALESCE((SELECT value FROM recovery), 0) AS recovery_rate,
        COALESCE((SELECT value FROM top_service), '-') AS top_service,
        COALESCE((SELECT AVG(bill_amount) FROM current_period), 0) AS avg_bill_value
      `,
      values
    )
  );

  const tablePromise = safeQuery(() =>
    pool.query(
      `
      ${GUEST_COLLECTION_BASE_CTES}
      SELECT
        invoice_number AS invoice_no,
        guest_name,
        phone,
        bill_amount,
        paid_amount,
        pending_amount,
        payment_mode,
        payment_status,
        bill_date,
        service_count,
        product_count,
        package_count,
        membership_count,
        services,
        products,
        packages,
        memberships
      FROM current_period
      ORDER BY bill_date DESC, created_at DESC
      `,
      values
    )
  );

  const [
    summaryResult,
    trendResult,
    modeResult,
    statusResult,
    analyticsResult,
    tableResult,
  ] = await Promise.all([
    summaryPromise,
    trendPromise,
    modePromise,
    statusPromise,
    analyticsPromise,
    tablePromise,
  ]);

  const summary = summaryResult.rows[0] ?? {};
  const analytics = analyticsResult.rows[0] ?? {};

  const currentCollection = Number(summary.total_collection ?? 0);
  const previousCollection = Number(summary.previous_collection ?? 0);
  const pendingAmount = Number(summary.pending_amount ?? 0);
  const overdueAmount = Number(summary.overdue_amount ?? 0);
  const cashCollection = Number(summary.cash_collection ?? 0);
  const onlineCollection = Number(summary.online_collection ?? 0);
  const totalSplit = cashCollection + onlineCollection;
  const cashRatio = totalSplit > 0 ? Math.round((cashCollection * 100) / totalSplit) : 0;
  const onlineRatio = totalSplit > 0 ? Math.round((onlineCollection * 100) / totalSplit) : 0;
  const growthRate = previousCollection > 0
    ? ((currentCollection - previousCollection) / previousCollection) * 100
    : 0;

  const formatCurrency = await getSalonMoneyFormatter(salonId, { decimals: 0 });
  const formatTrend = (value: number) => `${value >= 0 ? "+" : ""}${value.toFixed(1)}%`;
  const formatDisplayCurrency = formatCurrency;

  return {
    cards: [
      {
        title: "Total Collection",
        value: formatCurrency(currentCollection),
        trend: formatTrend(growthRate),
        color: "success",
      },
      {
        title: "Pending Amount",
        value: formatCurrency(pendingAmount),
        trend: "0.0%",
        color: "warning",
      },
      {
        title: "Overdue Payments",
        value: formatCurrency(overdueAmount),
        trend: "0.0%",
        color: "danger",
      },
      {
        title: "Cash vs Online",
        value: `${cashRatio} : ${onlineRatio}`,
        trend: "0.0%",
        color: "info",
      },
      {
        title: "Growth Rate",
        value: `${growthRate.toFixed(1)}%`,
        trend: formatTrend(growthRate),
        color: "purple",
      },
    ],
    charts: {
      collectionTrend: trendResult.rows.map((row) => ({
        day: row.day,
        amount: Number(row.amount ?? 0),
      })),
      paymentModeDistribution: modeResult.rows.map((row) => ({
        name: row.name,
        value: Number(row.value ?? 0),
      })),
      branchCollection: [],
      paymentStatus: statusResult.rows.map((row) => ({
        name: row.name,
        value: Number(row.value ?? 0),
      })),
    },
    analytics: [
      {
        title: "Top Paying Guest",
        value: analytics.top_guest ?? "-",
        description: "Highest lifetime payments",
        color: "success",
      },
      {
        title: "Avg Collection Time",
        value: `${Number(analytics.avg_collection_time ?? 0).toFixed(1)} Days`,
        description: "Average payment clearance time",
        color: "info",
      },
      {
        title: "Outstanding Risk Score",
        value: analytics.risk_score ?? "Low",
        description: "Risk based on pending dues",
        color: "warning",
      },
      {
        title: "Monthly Recovery Rate",
        value: `${Number(analytics.recovery_rate ?? 0).toFixed(1)}%`,
        description: "Recovered from pending bills",
        color: "primary",
      },
      {
        title: "Best Branch",
        value: "-",
        description: "Highest collection performance",
        color: "purple",
      },
      {
        title: "Avg Bill Value",
        value: formatDisplayCurrency(Number(analytics.avg_bill_value ?? 0)),
        description: "Average guest transaction value",
        color: "success",
      },
    ],
    table: tableResult.rows.map((row) => ({
      invoiceNo: row.invoice_no,
      guest: row.guest_name,
      phone: row.phone ?? "",
      amount: formatCurrency(Number(row.bill_amount ?? 0)),
      paid: formatCurrency(Number(row.paid_amount ?? 0)),
      pending: formatCurrency(Number(row.pending_amount ?? 0)),
      paymentMode: row.payment_mode,
      status: row.payment_status,
      date: new Date(row.bill_date).toLocaleDateString("en-GB", {
        day: "2-digit",
        month: "short",
        year: "numeric",
      }),
      serviceCount: Number(row.service_count ?? 0),
      productCount: Number(row.product_count ?? 0),
      packageCount: Number(row.package_count ?? 0),
      membershipCount: Number(row.membership_count ?? 0),
      services: row.services ?? "",
      products: row.products ?? "",
      packages: row.packages ?? "",
      memberships: row.memberships ?? "",
    })),
  };
},

async getStaffAttendanceReport(
  salonId: string,
  filters: { from?: string; to?: string }
) {
  const from = filters.from ?? new Date().toISOString().slice(0, 10);
  const to = filters.to ?? from;

  const fromDate = new Date(`${from}T00:00:00.000Z`);
  const toDate = new Date(`${to}T00:00:00.000Z`);
  const diffDays = Math.max(
    1,
    Math.floor((toDate.getTime() - fromDate.getTime()) / (1000 * 60 * 60 * 24)) + 1
  );
  const prevToDate = new Date(fromDate);
  prevToDate.setUTCDate(prevToDate.getUTCDate() - 1);
  const prevFromDate = new Date(prevToDate);
  prevFromDate.setUTCDate(prevFromDate.getUTCDate() - diffDays + 1);

  const prevFrom = prevFromDate.toISOString().slice(0, 10);
  const prevTo = prevToDate.toISOString().slice(0, 10);

  const values = [salonId, from, to, prevFrom, prevTo];

  const STAFF_ATTENDANCE_BASE_CTES = `
    WITH active_staff AS (
      SELECT
        st.id,
        st.employee_code,
        TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))) AS staff_name,
        COALESCE(st.designation, 'General') AS department,
        COALESCE(br.name, 'Main Branch') AS branch_name
      FROM staff st
      LEFT JOIN branches br
        ON br.id = st.branch_id
      WHERE
        st.salon_id = $1
        AND st.is_active = true
    ),
    attendance_range AS (
      SELECT
        a.id,
        a.staff_id,
        a.date AS attendance_date,
        a.check_in,
        a.check_out,
        a.hours_worked,
        COALESCE((SELECT SUM(EXTRACT(EPOCH FROM (COALESCE(b.actual_end, a.check_out, NOW()) - b.actual_start))) FROM attendance_breaks b WHERE b.attendance_id = a.id), 0) AS break_seconds,
        a.status,
        s.employee_code,
        s.staff_name,
        s.department,
        s.branch_name
      FROM attendance a
      JOIN active_staff s
        ON s.id = a.staff_id
      WHERE
        a.salon_id = $1
        AND a.date >= $2::date
        AND a.date <= $3::date
    ),
    previous_range AS (
      SELECT
        a.staff_id,
        a.date AS attendance_date,
        a.status
      FROM attendance a
      JOIN active_staff s
        ON s.id = a.staff_id
      WHERE
        a.salon_id = $1
        AND a.date >= $4::date
        AND a.date <= $5::date
    ),
    appointment_counts AS (
      SELECT
        a.staff_id,
        -- Must stay attendance.date's calendar day (IST, see attendance_range
        -- above), not the UTC session's — otherwise a late-evening IST
        -- appointment near the UTC day rollover joins to the wrong
        -- attendance_date below and silently drops out of that staff's count.
        DATE(a.scheduled_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')) AS appointment_date,
        COUNT(*) FILTER (WHERE a.status = 'paid') AS completed_appointments
      FROM appointments a
      JOIN active_staff s
        ON s.id = a.staff_id
      WHERE
        a.salon_id = $1
        AND DATE(a.scheduled_at) >= $2::date
        AND DATE(a.scheduled_at) <= $3::date
      GROUP BY a.staff_id, DATE(a.scheduled_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))
    ),
    merged AS (
      SELECT
        ar.*,
        COALESCE(ac.completed_appointments, 0) AS completed_appointments,
        CASE
          WHEN ar.check_in IS NULL THEN 0
          ELSE GREATEST(
            ROUND(
              EXTRACT(
                EPOCH FROM (
                  ar.check_in
                  - DATE_TRUNC('day', ar.check_in)
                  - INTERVAL '9 hour'
                )
              ) / 60
            ),
            0
          )::int
        END AS late_by_minutes,
        GREATEST(
          COALESCE(ROUND((COALESCE(ar.hours_worked, 0) - 9) * 60), 0),
          0
        )::int AS overtime_minutes
      FROM attendance_range ar
      LEFT JOIN appointment_counts ac
        ON ac.staff_id = ar.staff_id
       AND ac.appointment_date = ar.attendance_date
    )
  `;

  const cardsPromise = safeQuery(() =>
    pool.query(
      `
      ${STAFF_ATTENDANCE_BASE_CTES},
      current_stats AS (
        SELECT
          COUNT(*) FILTER (WHERE status = 'present') AS present_days,
          COUNT(*) FILTER (WHERE status = 'absent') AS absent_days,
          COUNT(*) FILTER (WHERE status = 'late') AS late_days,
          COUNT(*) FILTER (WHERE status IN ('present', 'absent', 'late', 'half_day')) AS tracked_days,
          COUNT(*) FILTER (WHERE status = 'present') + (COUNT(*) FILTER (WHERE status = 'half_day') * 0.5) AS attended_units,
          COALESCE(SUM(completed_appointments), 0) AS completed_appointments
        FROM merged
      ),
      previous_stats AS (
        SELECT
          COUNT(*) FILTER (WHERE status = 'present') AS present_days,
          COUNT(*) FILTER (WHERE status = 'absent') AS absent_days,
          COUNT(*) FILTER (WHERE status = 'late') AS late_days,
          COUNT(*) FILTER (WHERE status IN ('present', 'absent', 'late', 'half_day')) AS tracked_days,
          COUNT(*) FILTER (WHERE status = 'present') + (COUNT(*) FILTER (WHERE status = 'half_day') * 0.5) AS attended_units
        FROM previous_range
      )
      SELECT
        c.present_days,
        c.absent_days,
        c.late_days,
        COALESCE(ROUND((c.attended_units::numeric * 100) / NULLIF(c.tracked_days, 0), 1), 0) AS attendance_rate,
        COALESCE(ROUND((c.completed_appointments::numeric * 100) / NULLIF(c.present_days * 10, 0), 1), 0) AS productivity_score,
        p.present_days AS prev_present_days,
        p.absent_days AS prev_absent_days,
        p.late_days AS prev_late_days,
        COALESCE(ROUND((p.attended_units::numeric * 100) / NULLIF(p.tracked_days, 0), 1), 0) AS prev_attendance_rate,
        COALESCE(ROUND((c.completed_appointments::numeric * 100) / NULLIF(c.present_days * 10, 0), 1), 0) AS prev_productivity_score
      FROM current_stats c
      CROSS JOIN previous_stats p
      `,
      values
    )
  );

  const dailyAttendancePromise = safeQuery(() =>
    pool.query(
      `
      ${STAFF_ATTENDANCE_BASE_CTES}
      SELECT
        TO_CHAR(DATE_TRUNC('day', attendance_date), 'Dy') AS day,
        COUNT(*) FILTER (WHERE status = 'present') AS present,
        COUNT(*) FILTER (WHERE status = 'absent') AS absent
      FROM merged
      GROUP BY DATE_TRUNC('day', attendance_date)
      ORDER BY DATE_TRUNC('day', attendance_date)
      `,
      values
    )
  );

  const statusDistributionPromise = safeQuery(() =>
    pool.query(
      `
      ${STAFF_ATTENDANCE_BASE_CTES}
      SELECT
        CASE status
          WHEN 'present' THEN 'Present'
          WHEN 'absent' THEN 'Absent'
          WHEN 'late' THEN 'Late'
          WHEN 'half_day' THEN 'Half Day'
          WHEN 'on_leave' THEN 'Leave'
          ELSE INITCAP(status)
        END AS name,
        COUNT(*) AS value
      FROM merged
      GROUP BY status
      ORDER BY value DESC, name ASC
      `,
      values
    )
  );

  const departmentAttendancePromise = safeQuery(() =>
    pool.query(
      `
      ${STAFF_ATTENDANCE_BASE_CTES}
      SELECT
        department AS name,
        COUNT(*) FILTER (WHERE status = 'present') AS value
      FROM merged
      GROUP BY department
      ORDER BY value DESC, name ASC
      `,
      values
    )
  );

  const analyticsPromise = safeQuery(() =>
    pool.query(
      `
      ${STAFF_ATTENDANCE_BASE_CTES},
      punctual_staff AS (
        SELECT staff_name AS value
        FROM merged
        GROUP BY staff_id, staff_name
        ORDER BY
          COUNT(*) FILTER (WHERE status = 'late') ASC,
          COUNT(*) FILTER (WHERE status IN ('present', 'late', 'half_day')) DESC,
          staff_name ASC
        LIMIT 1
      ),
      avg_late AS (
        SELECT COALESCE(ROUND(AVG(late_by_minutes)), 0) AS value
        FROM merged
        WHERE status = 'late'
      ),
      absence_risk AS (
        SELECT
          CASE
            WHEN COALESCE((COUNT(*) FILTER (WHERE status = 'absent')::numeric * 100) / NULLIF(COUNT(*), 0), 0) < 5 THEN 'Low'
            WHEN COALESCE((COUNT(*) FILTER (WHERE status = 'absent')::numeric * 100) / NULLIF(COUNT(*), 0), 0) <= 10 THEN 'Medium'
            ELSE 'High'
          END AS value
        FROM merged
      ),
      attendance_growth AS (
        SELECT
          COALESCE(ROUND(
            (
              (
                (COUNT(*) FILTER (WHERE status = 'present') + (COUNT(*) FILTER (WHERE status = 'half_day') * 0.5))::numeric
                / NULLIF(COUNT(*) FILTER (WHERE status IN ('present', 'absent', 'late', 'half_day')), 0)
              )
              -
              (
                (SELECT (COUNT(*) FILTER (WHERE status = 'present') + (COUNT(*) FILTER (WHERE status = 'half_day') * 0.5))::numeric
                 FROM previous_range)
                / NULLIF((SELECT COUNT(*) FILTER (WHERE status IN ('present', 'absent', 'late', 'half_day')) FROM previous_range), 0)
              )
            ) * 100,
            1
          ), 0) AS value
        FROM merged
      ),
      best_department AS (
        SELECT department AS value
        FROM merged
        GROUP BY department
        ORDER BY
          (
            (COUNT(*) FILTER (WHERE status = 'present') + (COUNT(*) FILTER (WHERE status = 'half_day') * 0.5))::numeric
            / NULLIF(COUNT(*), 0)
          ) DESC,
          department ASC
        LIMIT 1
      ),
      top_performer AS (
        SELECT staff_name AS value
        FROM merged
        WHERE status IN ('present', 'late', 'half_day')
        GROUP BY staff_id, staff_name
        ORDER BY SUM(completed_appointments) DESC, staff_name ASC
        LIMIT 1
      )
      SELECT
        COALESCE((SELECT value FROM punctual_staff), '-') AS most_punctual_staff,
        COALESCE((SELECT value FROM avg_late), 0) AS avg_late_time,
        COALESCE((SELECT value FROM absence_risk), 'Low') AS absence_risk_level,
        COALESCE((SELECT value FROM attendance_growth), 0) AS attendance_growth,
        COALESCE((SELECT value FROM best_department), '-') AS best_department,
        COALESCE((SELECT value FROM top_performer), '-') AS top_performer
      `,
      values
    )
  );

  const tablePromise = safeQuery(() =>
    pool.query(
      `
      ${STAFF_ATTENDANCE_BASE_CTES}
      SELECT
        employee_code,
        staff_name,
        department,
        branch_name,
        attendance_date,
        check_in,
        check_out,
        hours_worked,
        break_seconds,
        late_by_minutes,
        overtime_minutes,
        completed_appointments,
        status
      FROM merged
      ORDER BY attendance_date DESC, staff_name ASC
      `,
      values
    )
  );

  const [
    cardsResult,
    dailyAttendanceResult,
    statusDistributionResult,
    departmentAttendanceResult,
    analyticsResult,
    tableResult,
  ] = await Promise.all([
    cardsPromise,
    dailyAttendancePromise,
    statusDistributionPromise,
    departmentAttendancePromise,
    analyticsPromise,
    tablePromise,
  ]);

  const row = cardsResult.rows[0] ?? {};
  const analytics = analyticsResult.rows[0] ?? {};

  const trend = (current: number, previous: number) => {
    if (!previous) return "0.0%";
    const change = ((current - previous) / previous) * 100;
    return `${change >= 0 ? "+" : ""}${change.toFixed(1)}%`;
  };

  const formatMinutes = (minutes: number) => `${Math.round(minutes)} Min`;
  const formatHours = (hours: number | null) => {
    const totalMinutes = Math.max(0, Math.round(Number(hours ?? 0) * 60));
    const h = Math.floor(totalMinutes / 60);
    const m = totalMinutes % 60;
    const parts: string[] = [];
    if (h > 0) parts.push(`${h} ${h === 1 ? "hour" : "hours"}`);
    if (m > 0 || h === 0) parts.push(`${m} min`);
    return parts.join(" ");
  };
  const attendanceLocale = await getSalonDateLocale(salonId);
  const formatTime = (value: string | null) => {
    if (!value) return "-";
    return new Date(value).toLocaleTimeString(attendanceLocale, {
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    });
  };
  const formatAttendance = (status: string) => {
    switch (status) {
      case "present": return "Present";
      case "absent": return "Absent";
      case "late": return "Late";
      case "half_day": return "Half Day";
      case "on_leave": return "Leave";
      default: return status;
    }
  };

  return {
    cards: [
      {
        title: "Total Present Days",
        value: String(Number(row.present_days ?? 0)),
        trend: trend(Number(row.present_days ?? 0), Number(row.prev_present_days ?? 0)),
        color: "success",
      },
      {
        title: "Total Absents",
        value: String(Number(row.absent_days ?? 0)),
        trend: trend(Number(row.absent_days ?? 0), Number(row.prev_absent_days ?? 0)),
        color: "danger",
      },
      {
        title: "Late Check-ins",
        value: String(Number(row.late_days ?? 0)),
        trend: trend(Number(row.late_days ?? 0), Number(row.prev_late_days ?? 0)),
        color: "warning",
      },
      {
        title: "Attendance Rate",
        value: `${Number(row.attendance_rate ?? 0).toFixed(1)}%`,
        trend: trend(Number(row.attendance_rate ?? 0), Number(row.prev_attendance_rate ?? 0)),
        color: "primary",
      },
      {
        title: "Productivity Score",
        value: `${Number(row.productivity_score ?? 0).toFixed(1)}%`,
        trend: trend(Number(row.productivity_score ?? 0), Number(row.prev_productivity_score ?? 0)),
        color: "purple",
      },
    ],
    charts: {
      dailyAttendance: dailyAttendanceResult.rows.map((item) => ({
        day: item.day,
        present: Number(item.present ?? 0),
        absent: Number(item.absent ?? 0),
      })),
      statusDistribution: statusDistributionResult.rows.map((item) => ({
        name: item.name,
        value: Number(item.value ?? 0),
      })),
      departmentAttendance: departmentAttendanceResult.rows.map((item) => ({
        name: item.name,
        value: Number(item.value ?? 0),
      })),
      attendanceSummary: statusDistributionResult.rows
        .filter((item) => ["Present", "Absent", "Late", "Half Day"].includes(item.name))
        .map((item) => ({
          name: item.name,
          value: Number(item.value ?? 0),
        })),
    },
    analytics: [
      {
        title: "Most Punctual Staff",
        value: analytics.most_punctual_staff ?? "-",
        description: "Highest on-time arrival rate",
        color: "success",
      },
      {
        title: "Avg Late Time",
        value: formatMinutes(Number(analytics.avg_late_time ?? 0)),
        description: "Average delay per late check-in",
        color: "warning",
      },
      {
        title: "Absence Risk Level",
        value: analytics.absence_risk_level ?? "Low",
        description: "Based on last 30 days pattern",
        color: "danger",
      },
      {
        title: "Attendance Growth",
        value: `${Number(analytics.attendance_growth ?? 0) >= 0 ? "+" : ""}${Number(analytics.attendance_growth ?? 0).toFixed(1)}%`,
        description: "Improvement vs last month",
        color: "primary",
      },
      {
        title: "Best Department",
        value: analytics.best_department ?? "-",
        description: "Highest attendance compliance",
        color: "purple",
      },
      {
        title: "Top Performer",
        value: analytics.top_performer ?? "-",
        description: "Best overall attendance score",
        color: "success",
      },
    ],
    table: tableResult.rows.map((item) => ({
      staffId: item.employee_code ?? "-",
      staff: item.staff_name ?? "-",
      department: item.department ?? "General",
      branch: item.branch_name ?? "Main Branch",
      date: new Date(item.attendance_date).toLocaleDateString("en-GB", {
        day: "2-digit",
        month: "short",
        year: "numeric",
      }),
      checkIn: formatTime(item.check_in),
      checkOut: formatTime(item.check_out),
      breakTime: formatHours(Number(item.break_seconds ?? 0) / 3600),
      workingHours: formatHours(item.hours_worked),
      lateBy: formatMinutes(Number(item.late_by_minutes ?? 0)),
      overtime: formatMinutes(Number(item.overtime_minutes ?? 0)),
      appointments: Number(item.completed_appointments ?? 0),
      attendance: formatAttendance(item.status),
    })),
  };
},

async getDayWiseCards(
  salonId: string,
  filters: {
    from?: string;
    to?: string;
  }
) {
  const range = buildDayWiseContext(filters);
  const values = [salonId, range.from, range.to, range.prevFrom, range.prevTo];

  const { rows } = await safeQuery(() =>
    pool.query(
      `
      ${DAY_WISE_BASE_CTES}
      SELECT
        COALESCE(SUM(net_amount), 0) AS total_revenue,
        COALESCE(SUM(collected_amount), 0) AS total_collections,
        COALESCE((SELECT COUNT(*) FROM current_appointments), 0) AS total_appointments,
        COUNT(DISTINCT client_id) AS customers_visited,
        COALESCE((SELECT SUM(net_amount) FROM previous_sales), 0) AS previous_revenue,
        COALESCE((SELECT SUM(collected_amount) FROM previous_sales), 0) AS previous_collections,
        COALESCE((SELECT COUNT(*) FROM previous_appointments), 0) AS previous_appointments,
        COALESCE((SELECT COUNT(DISTINCT client_id) FROM previous_sales), 0) AS previous_customers,
        COALESCE(COUNT(*), 0) AS invoice_count,
        COALESCE((SELECT COUNT(*) FROM previous_sales), 0) AS previous_invoice_count
      FROM current_sales
      `,
      values
    )
  );

  const row = rows[0] ?? {};

  const trend = (current: number, previous: number) => {
    if (previous <= 0) {
      return current > 0 ? "+100.0%" : "0.0%";
    }

    const value = ((current - previous) / previous) * 100;
    return `${value >= 0 ? "+" : ""}${value.toFixed(1)}%`;
  };

  const totalRevenue = Number(row.total_revenue ?? 0);
  const totalCollections = Number(row.total_collections ?? 0);
  const totalAppointments = Number(row.total_appointments ?? 0);
  const customersVisited = Number(row.customers_visited ?? 0);
  const invoiceCount = Number(row.invoice_count ?? 0);
  const avgRevenuePerCustomer =
    customersVisited > 0 ? totalRevenue / customersVisited : 0;
  const avgInvoiceValue =
    invoiceCount > 0 ? totalRevenue / invoiceCount : 0;
  const previousAvgRevenuePerCustomer =
    Number(row.previous_customers ?? 0) > 0
      ? Number(row.previous_revenue ?? 0) / Number(row.previous_customers ?? 1)
      : 0;
  const previousAvgInvoiceValue =
    Number(row.previous_invoice_count ?? 0) > 0
      ? Number(row.previous_revenue ?? 0) / Number(row.previous_invoice_count ?? 1)
      : 0;

  const formatCurrency = await getSalonMoneyFormatter(salonId, { decimals: 0 });

  return [
    {
      title: "Total Revenue",
      value: formatCurrency(totalRevenue),
      trend: trend(totalRevenue, Number(row.previous_revenue ?? 0)),
      color: "success",
      icon: "rupee-sign",
    },
    {
      title: "Total Collections",
      value: formatCurrency(totalCollections),
      trend: trend(totalCollections, Number(row.previous_collections ?? 0)),
      color: "primary",
      icon: "wallet",
    },
    {
      title: "Total Appointments",
      value: String(totalAppointments),
      trend: trend(totalAppointments, Number(row.previous_appointments ?? 0)),
      color: "warning",
      icon: "calendar-check",
    },
    {
      title: "Customers Visited",
      value: String(customersVisited),
      trend: trend(customersVisited, Number(row.previous_customers ?? 0)),
      color: "info",
      icon: "users",
    },
    {
      title: "Average Revenue Per Customer",
      value: formatCurrency(avgRevenuePerCustomer),
      trend: trend(avgRevenuePerCustomer, previousAvgRevenuePerCustomer),
      color: "purple",
      icon: "chart-line",
    },
    {
      title: "Average Invoice Value",
      value: formatCurrency(avgInvoiceValue),
      trend: trend(avgInvoiceValue, previousAvgInvoiceValue),
      color: "secondary",
      icon: "file-invoice",
    },
  ];
},

async getDayWiseRevenueTrend(
  salonId: string,
  filters: {
    from?: string;
    to?: string;
  }
) {
  const range = buildDayWiseContext(filters);
  const values = [salonId, range.from, range.to, range.prevFrom, range.prevTo];

  const { rows } = await safeQuery(() =>
    pool.query(
      `
      ${DAY_WISE_BASE_CTES}
      SELECT
        TO_CHAR(sale_day, 'Dy') AS day,
        COALESCE(SUM(net_amount), 0) AS revenue
      FROM current_sales
      GROUP BY sale_day
      ORDER BY sale_day
      `,
      values
    )
  );

  return rows.map((row) => ({
    day: row.day,
    revenue: Number(row.revenue ?? 0),
  }));
},

async getAppointmentTrend(
  salonId: string,
  filters: {
    from?: string;
    to?: string;
  }
) {
  const range = buildDayWiseContext(filters);
  const values = [salonId, range.from, range.to, range.prevFrom, range.prevTo];

  const { rows } = await safeQuery(() =>
    pool.query(
      `
      ${DAY_WISE_BASE_CTES}
      SELECT
        TO_CHAR(appointment_day, 'Dy') AS day,
        COUNT(*) AS appointments
      FROM current_appointments
      GROUP BY appointment_day
      ORDER BY appointment_day
      `,
      values
    )
  );

  return rows.map((row) => ({
    day: row.day,
    appointments: Number(row.appointments ?? 0),
  }));
},

async getStaffProductivity(
  salonId: string,
  filters: {
    from?: string;
    to?: string;
  }
) {
  const range = buildDayWiseContext(filters);
  const values = [salonId, range.from, range.to, range.prevFrom, range.prevTo];

  const { rows } = await safeQuery(() =>
    pool.query(
      `
      ${DAY_WISE_BASE_CTES}
      SELECT
        staff_name,
        COALESCE(revenue, 0) AS revenue,
        COALESCE(appointments, 0) AS appointments,
        COALESCE(services, 0) AS services
      FROM current_staff_productivity
      ORDER BY revenue DESC, staff_name ASC
      `,
      values
    )
  );

  return rows.map((row) => ({
    staffName: row.staff_name,
    revenue: Number(row.revenue ?? 0),
    appointments: Number(row.appointments ?? 0),
    services: Number(row.services ?? 0),
  }));
},

async getPaymentModeSummary(
  salonId: string,
  filters: {
    from?: string;
    to?: string;
  }
) {
  const range = buildDayWiseContext(filters);
  const values = [salonId, range.from, range.to, range.prevFrom, range.prevTo];

  const { rows } = await safeQuery(() =>
    pool.query(
      `
      ${DAY_WISE_BASE_CTES}
      SELECT
        payment_mode AS name,
        COALESCE(SUM(collected_amount), 0) AS value
      FROM current_sales
      GROUP BY payment_mode
      ORDER BY SUM(collected_amount) DESC, payment_mode ASC
      `,
      values
    )
  );

  return rows.map((row) => ({
    name: row.name,
    value: Number(row.value ?? 0),
  }));
},

async getDayWiseAnalytics(
  salonId: string,
  filters: {
    from?: string;
    to?: string;
  }
) {
  const range = buildDayWiseContext(filters);
  const values = [salonId, range.from, range.to, range.prevFrom, range.prevTo];

  const { rows } = await safeQuery(() =>
    pool.query(
      `
      ${DAY_WISE_BASE_CTES},
      best_revenue_day AS (
        SELECT
          TO_CHAR(sale_day, 'DD Mon YYYY') AS value
        FROM current_sales
        GROUP BY sale_day
        ORDER BY SUM(net_amount) DESC, sale_day DESC
        LIMIT 1
      ),
      best_staff AS (
        SELECT
          staff_name AS value
        FROM current_staff_productivity
        ORDER BY revenue DESC, staff_name ASC
        LIMIT 1
      ),
      payment_mode AS (
        SELECT
          payment_mode AS value
        FROM current_sales
        GROUP BY payment_mode
        ORDER BY SUM(collected_amount) DESC, payment_mode ASC
        LIMIT 1
      ),
      avg_collection AS (
        SELECT
          COALESCE(
            ROUND(
              SUM(collected_amount)
              /
              NULLIF(COUNT(DISTINCT sale_day), 0),
              2
            ),
            0
          ) AS value
        FROM current_sales
      ),
      peak_appointment_day AS (
        SELECT
          TO_CHAR(appointment_day, 'DD Mon YYYY') AS value
        FROM current_appointments
        GROUP BY appointment_day
        ORDER BY COUNT(*) DESC, appointment_day DESC
        LIMIT 1
      ),
      conversion AS (
        SELECT
          COALESCE(
            ROUND(
              (
                (SELECT COUNT(DISTINCT appointment_id) FROM current_sales WHERE appointment_id IS NOT NULL)::numeric
                /
                NULLIF((SELECT COUNT(*) FROM current_appointments), 0)
              ) * 100,
              2
            ),
            0
          ) AS value
      )
      SELECT
        COALESCE((SELECT value FROM best_revenue_day), '-') AS best_revenue_day,
        COALESCE((SELECT value FROM best_staff), '-') AS best_staff,
        COALESCE((SELECT value FROM payment_mode), 'Other') AS most_used_payment_mode,
        COALESCE((SELECT value FROM avg_collection), 0) AS average_daily_collection,
        COALESCE((SELECT value FROM peak_appointment_day), '-') AS peak_appointment_day,
        COALESCE((SELECT value FROM conversion), 0) AS customer_conversion_rate
      `,
      values
    )
  );

  const row = rows[0] ?? {};
  const formatCurrency = await getSalonMoneyFormatter(salonId, { decimals: 0 });

  return [
    {
      title: "Best Revenue Day",
      value: row.best_revenue_day ?? "-",
      subtitle: "Day with maximum sales",
      color: "success",
      icon: "calendar-days",
    },
    {
      title: "Best Performing Staff",
      value: row.best_staff ?? "-",
      subtitle: "Highest revenue generated",
      color: "primary",
      icon: "award",
    },
    {
      title: "Most Used Payment Mode",
      value: row.most_used_payment_mode ?? "Other",
      subtitle: "Highest collection source",
      color: "warning",
      icon: "credit-card",
    },
    {
      title: "Average Daily Collection",
      value: formatCurrency(Number(row.average_daily_collection ?? 0)),
      subtitle: "Based on selected period",
      color: "info",
      icon: "chart-line",
    },
    {
      title: "Peak Appointment Day",
      value: row.peak_appointment_day ?? "-",
      subtitle: "Most customer visits",
      color: "purple",
      icon: "users",
    },
    {
      title: "Customer Conversion Rate",
      value: `${Number(row.customer_conversion_rate ?? 0).toFixed(2)}%`,
      subtitle: "Appointments converted into completed sales",
      color: "danger",
      icon: "percent",
    },
  ];
},

async getDayWiseTable(
  salonId: string,
  filters: {
    from?: string;
    to?: string;
    search?: string;
    page?: number;
    limit?: number;
    sort_by?: string;
    sort_order?: "asc" | "desc";
  }
) {
  const range = buildDayWiseContext(filters);
  const page = 1;

  const values: any[] = [salonId, range.from, range.to, range.prevFrom, range.prevTo];

  const searchClause = filters.search
    ? `
      WHERE
        COALESCE(invoice_no, '') ILIKE $6
        OR COALESCE(customer_name, '') ILIKE $6
        OR COALESCE(mobile, '') ILIKE $6
    `
    : "";

  if (filters.search) {
    values.push(`%${filters.search}%`);
  }

  const sortMap: Record<string, string> = {
    invoiceNo: "invoice_no",
    date: "created_at",
    customerName: "customer_name",
    mobile: "mobile",
    appointmentCount: "appointment_count",
    grossAmount: "gross_amount",
    discount: "discount_amount",
    tax: "tax_amount",
    netAmount: "net_amount",
    paymentMode: "payment_mode",
    collectedAmount: "collected_amount",
    pendingAmount: "pending_amount",
    staffName: "staff_name",
    status: "status",
  };

  const sortColumn = sortMap[filters.sort_by ?? "date"] ?? "created_at";
  const sortOrder = String(filters.sort_order ?? "desc").toLowerCase() === "asc"
    ? "ASC"
    : "DESC";

  const countResult = await safeQuery(() =>
    pool.query(
      `
      ${DAY_WISE_BASE_CTES},
      table_rows AS (
        SELECT
          invoice_no,
          created_at,
          customer_name,
          mobile,
          CASE WHEN appointment_id IS NOT NULL THEN 1 ELSE 0 END AS appointment_count,
          services,
          products,
          gross_amount,
          discount_amount,
          tax_amount,
          net_amount,
          payment_mode,
          collected_amount,
          pending_amount,
          staff_name,
          status,
          notes
        FROM current_sales
      )
      SELECT COUNT(*) AS total
      FROM table_rows
      ${searchClause}
      `,
      values
    )
  );

  const rowsResult = await safeQuery(() =>
    pool.query(
      `
      ${DAY_WISE_BASE_CTES},
      table_rows AS (
        SELECT
          invoice_no,
          created_at,
          customer_name,
          mobile,
          CASE WHEN appointment_id IS NOT NULL THEN 1 ELSE 0 END AS appointment_count,
          services,
          products,
          gross_amount,
          discount_amount,
          tax_amount,
          net_amount,
          payment_mode,
          collected_amount,
          pending_amount,
          staff_name,
          status,
          notes
        FROM current_sales
      )
      SELECT
        invoice_no,
        created_at,
        customer_name,
        mobile,
        appointment_count,
        services,
        products,
        gross_amount,
        discount_amount,
        tax_amount,
        net_amount,
        payment_mode,
        collected_amount,
        pending_amount,
        staff_name,
        status,
        notes
      FROM table_rows
      ${searchClause}
      ORDER BY ${sortColumn} ${sortOrder}, created_at DESC
      `,
      values
    )
  );

  const total = Number(countResult.rows[0]?.total ?? 0);
  const limit = rowsResult.rows.length;
  const totalPages = total > 0 ? 1 : 0;

  return {
    rows: rowsResult.rows.map((row) => ({
      invoiceNo: row.invoice_no,
      date: row.created_at,
      customerName: row.customer_name,
      mobile: row.mobile,
      appointmentCount: Number(row.appointment_count ?? 0),
      services: row.services ?? "",
      products: row.products ?? "",
      grossAmount: Number(row.gross_amount ?? 0),
      discount: Number(row.discount_amount ?? 0),
      tax: Number(row.tax_amount ?? 0),
      netAmount: Number(row.net_amount ?? 0),
      paymentMode: row.payment_mode,
      collectedAmount: Number(row.collected_amount ?? 0),
      pendingAmount: Number(row.pending_amount ?? 0),
      staffName: row.staff_name,
      status: row.status,
      notes: row.notes ?? "",
    })),
    pagination: {
      page,
      limit,
      total,
      totalPages,
    },
  };
},

async getCouponRedemptionCards(
  salonId: string,
  filters: {
    from?: string;
    to?: string;
  }
) {
  const { values, ctes } = buildCouponRedemptionBase(
    salonId,
    filters
  );

  const sql = `
    ${ctes}
    SELECT
      COALESCE(COUNT(*), 0) AS total_redemptions,
      COALESCE(SUM(discount_amount), 0) AS total_discount,
      COALESCE(COUNT(DISTINCT coupon_code), 0) AS unique_coupons,
      COALESCE(COUNT(DISTINCT client_id), 0) AS unique_customers,
      COALESCE(AVG(discount_amount), 0) AS average_discount
    FROM coupon_sales
  `;

  const { rows } = await safeQuery(() =>
    pool.query(sql, values)
  );

  const row = rows[0] ?? {};

  const formatCurrency = await getSalonMoneyFormatter(salonId, { decimals: 0 });

  return [
    {
      title: "Total Redemptions",
      value: String(Number(row.total_redemptions ?? 0)),
      trend: "0.0%",
      color: "primary",
    },
    {
      title: "Total Discount Given",
      value: formatCurrency(Number(row.total_discount ?? 0)),
      trend: "0.0%",
      color: "success",
    },
    {
      title: "Unique Coupons",
      value: String(Number(row.unique_coupons ?? 0)),
      trend: "0.0%",
      color: "warning",
    },
    {
      title: "Unique Customers",
      value: String(Number(row.unique_customers ?? 0)),
      trend: "0.0%",
      color: "info",
    },
    {
      title: "Avg Discount",
      value: formatCurrency(Number(row.average_discount ?? 0)),
      trend: "0.0%",
      color: "purple",
    },
  ];
},

async getCouponRedemptionCharts(
  salonId: string,
  filters: {
    from?: string;
    to?: string;
  }
) {
  const { values, ctes } = buildCouponRedemptionBase(
    salonId,
    filters
  );

  const [
    trendResult,
    topCouponsResult,
    typeResult,
  ] = await Promise.all([
    safeQuery(() =>
      pool.query(
        `
        ${ctes}
        SELECT
          TO_CHAR(DATE_TRUNC('day', used_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')), 'Dy') AS day,
          COUNT(*) AS redemptions,
          COALESCE(SUM(discount_amount), 0) AS discount
        FROM coupon_sales
        GROUP BY DATE_TRUNC('day', used_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))
        ORDER BY DATE_TRUNC('day', used_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))
        `,
        values
      )
    ),
    safeQuery(() =>
      pool.query(
        `
        ${ctes}
        SELECT
          coupon_code AS day,
          COUNT(*) AS value,
          COALESCE(SUM(discount_amount), 0) AS amount
        FROM coupon_sales
        GROUP BY coupon_code
        ORDER BY value DESC, amount DESC, coupon_code ASC
        LIMIT 5
        `,
        values
      )
    ),
    safeQuery(() =>
      pool.query(
        `
        ${ctes}
        SELECT
          INITCAP(coupon_type) AS day,
          COUNT(*) AS value
        FROM coupon_sales
        GROUP BY coupon_type
        ORDER BY value DESC, day ASC
        `,
        values
      )
    ),
  ]);

  return {
    redemptionTrend: trendResult.rows.map((row) => ({
      day: row.day,
      redemptions: Number(row.redemptions ?? 0),
      discount: Number(row.discount ?? 0),
    })),
    topCoupons: topCouponsResult.rows.map((row) => ({
      day: row.day,
      value: Number(row.value ?? 0),
      amount: Number(row.amount ?? 0),
    })),
    couponTypeDistribution: typeResult.rows.map((row) => ({
      day: row.day,
      value: Number(row.value ?? 0),
    })),
  };
},

async getCouponRedemptionAnalytics(
  salonId: string,
  filters: {
    from?: string;
    to?: string;
  }
) {
  const { values, ctes } = buildCouponRedemptionBase(
    salonId,
    filters
  );

  const sql = `
    ${ctes},
    top_coupon AS (
      SELECT coupon_code, COUNT(*) AS redemptions, SUM(discount_amount) AS discount
      FROM coupon_sales
      GROUP BY coupon_code
      ORDER BY redemptions DESC, discount DESC
      LIMIT 1
    ),
    top_customer AS (
      SELECT customer_name, COUNT(*) AS redemptions
      FROM coupon_sales
      GROUP BY customer_name
      ORDER BY redemptions DESC, customer_name ASC
      LIMIT 1
    ),
    best_day AS (
      SELECT TO_CHAR(DATE_TRUNC('day', used_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')), 'DD Mon YYYY') AS label, COUNT(*) AS redemptions
      FROM coupon_sales
      GROUP BY DATE_TRUNC('day', used_at AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))
      ORDER BY redemptions DESC
      LIMIT 1
    )
    SELECT
      COALESCE((SELECT coupon_code FROM top_coupon), '-') AS top_coupon,
      COALESCE((SELECT redemptions FROM top_coupon), 0) AS top_coupon_redemptions,
      COALESCE((SELECT customer_name FROM top_customer), '-') AS top_customer,
      COALESCE((SELECT redemptions FROM top_customer), 0) AS top_customer_redemptions,
      COALESCE((SELECT label FROM best_day), '-') AS best_day,
      COALESCE((SELECT redemptions FROM best_day), 0) AS best_day_redemptions,
      COALESCE(AVG(order_amount), 0) AS average_order_amount,
      COALESCE(SUM(net_amount), 0) AS net_revenue
    FROM coupon_sales
  `;

  const { rows } = await safeQuery(() =>
    pool.query(sql, values)
  );

  const row = rows[0] ?? {};
  const formatCurrency = await getSalonMoneyFormatter(salonId, { decimals: 0 });

  return [
    {
      title: "Top Coupon",
      value: row.top_coupon ?? "-",
      subtitle: `${Number(row.top_coupon_redemptions ?? 0)} redemptions`,
      color: "primary",
      icon: "ticket-percent",
    },
    {
      title: "Top Customer",
      value: row.top_customer ?? "-",
      subtitle: `${Number(row.top_customer_redemptions ?? 0)} coupon orders`,
      color: "success",
      icon: "users",
    },
    {
      title: "Best Redemption Day",
      value: row.best_day ?? "-",
      subtitle: `${Number(row.best_day_redemptions ?? 0)} redemptions`,
      color: "warning",
      icon: "calendar-days",
    },
    {
      title: "Avg Coupon Order",
      value: formatCurrency(Number(row.average_order_amount ?? 0)),
      subtitle: "Average order subtotal with coupon",
      color: "info",
      icon: "chart-line",
    },
    {
      title: "Net Revenue",
      value: formatCurrency(Number(row.net_revenue ?? 0)),
      subtitle: "Revenue after coupon usage",
      color: "purple",
      icon: "wallet",
    },
  ];
},

async getCouponRedemptionTable(
  salonId: string,
  filters: {
    from?: string;
    to?: string;
  }
) {
  const { values, ctes } = buildCouponRedemptionBase(
    salonId,
    filters
  );

  const sql = `
    ${ctes}
    SELECT
      sale_id,
      invoice_no,
      coupon_code,
      coupon_type,
      coupon_value,
      customer_name,
      mobile,
      order_amount,
      discount_amount,
      net_amount,
      payment_method,
      staff_name,
      used_at,
      status
    FROM coupon_sales
    ORDER BY used_at DESC, invoice_no DESC
  `;

  const { rows } = await safeQuery(() =>
    pool.query(sql, values)
  );

  return {
    rows: rows.map((row) => ({
      saleId: row.sale_id,
      invoiceNo: row.invoice_no,
      couponCode: row.coupon_code,
      couponType: row.coupon_type,
      couponValue: Number(row.coupon_value ?? 0),
      customerName: row.customer_name,
      mobile: row.mobile,
      orderAmount: Number(row.order_amount ?? 0),
      discountAmount: Number(row.discount_amount ?? 0),
      netAmount: Number(row.net_amount ?? 0),
      paymentMethod: row.payment_method,
      staffName: row.staff_name,
      usedAt: row.used_at,
      status: row.status,
    })),
  };
},

async getBalanceReceivedReport(
  salonId: string,
  filters: {
    from?: string;
    to?: string;
    search?: string;
    page?: number;
    limit?: number;
    sort_by?: string;
    sort_order?: "asc" | "desc";
  }
) {
  const from = filters.from ?? new Date().toISOString().slice(0, 10);
  const to = filters.to ?? from;
  const page = 1;

  const fromDate = new Date(`${from}T00:00:00.000Z`);
  const toDate = new Date(`${to}T00:00:00.000Z`);
  const diffDays = Math.max(
    1,
    Math.floor((toDate.getTime() - fromDate.getTime()) / (1000 * 60 * 60 * 24)) + 1
  );

  const prevToDate = new Date(fromDate);
  prevToDate.setUTCDate(prevToDate.getUTCDate() - 1);

  const prevFromDate = new Date(prevToDate);
  prevFromDate.setUTCDate(prevFromDate.getUTCDate() - diffDays + 1);

  const prevFrom = prevFromDate.toISOString().slice(0, 10);
  const prevTo = prevToDate.toISOString().slice(0, 10);

  const values: any[] = [salonId, from, to, prevFrom, prevTo];

  const searchClause = filters.search
    ? `
      WHERE
        COALESCE(receipt_no, '') ILIKE $6
        OR COALESCE(customer_name, '') ILIKE $6
        OR COALESCE(mobile, '') ILIKE $6
        OR COALESCE(invoice_no, '') ILIKE $6
        OR COALESCE(staff_name, '') ILIKE $6
        OR COALESCE(payment_method, '') ILIKE $6
        OR COALESCE(payment_status, '') ILIKE $6
        OR COALESCE(notes, '') ILIKE $6
    `
    : "";

  if (filters.search) {
    values.push(`%${filters.search}%`);
  }

  const sortMap: Record<string, string> = {
    receiptNo: "receipt_no",
    paymentDate: "payment_date",
    customerName: "customer_name",
    invoiceNo: "invoice_no",
    staffName: "staff_name",
    paymentMethod: "payment_method",
    amountReceived: "amount_received",
    previousBalance: "previous_balance",
    remainingBalance: "remaining_balance",
    paymentStatus: "payment_status",
  };

  const sortColumn = sortMap[filters.sort_by ?? "paymentDate"] ?? "payment_date";
  const sortOrder = String(filters.sort_order ?? "desc").toLowerCase() === "asc"
    ? "ASC"
    : "DESC";

  let trendLabelExpr = `TO_CHAR(DATE_TRUNC('day', payment_date AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')), 'Dy')`;
  let trendDateExpr = `TO_CHAR(DATE_TRUNC('day', payment_date AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')), 'YYYY-MM-DD')`;
  let trendGroupExpr = `DATE_TRUNC('day', payment_date AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))`;

  if (diffDays > 31 && diffDays <= 120) {
    trendLabelExpr = `CONCAT('Week ', TO_CHAR(DATE_TRUNC('week', payment_date AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')), 'DD Mon'))`;
    trendDateExpr = `TO_CHAR(DATE_TRUNC('week', payment_date AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')), 'YYYY-MM-DD')`;
    trendGroupExpr = `DATE_TRUNC('week', payment_date AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))`;
  } else if (diffDays > 120) {
    trendLabelExpr = `TO_CHAR(DATE_TRUNC('month', payment_date AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')), 'Mon YYYY')`;
    trendDateExpr = `TO_CHAR(DATE_TRUNC('month', payment_date AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')), 'YYYY-MM-DD')`;
    trendGroupExpr = `DATE_TRUNC('month', payment_date AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))`;
  }

  const BALANCE_RECEIVED_BASE_CTES = `
    ${APPOINTMENT_BASE_CTES},
    appointment_staff AS (
      SELECT
        a.id AS appointment_id,
        CASE WHEN cardinality(${sharedBookingStaffSql("a")}) > 0
          THEN ${bookingStaffNamesSql("a")}
          ELSE COALESCE(
            NULLIF(TRIM(COALESCE(svc.value->>'staff_name', '')), ''),
            CONCAT_WS(' ', st.first_name, st.last_name),
            'Unknown'
          )
        END AS staff_name
      FROM appointments a
      LEFT JOIN LATERAL (
        SELECT svc.value
        FROM jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)
        LIMIT 1
      ) svc
        ON TRUE
      LEFT JOIN staff st
        ON st.id::text = COALESCE(
          NULLIF(svc.value->>'staff_id', ''),
          a.staff_id::text
        )
    ),
    latest_payment_due AS (
      SELECT
        p.appointment_id,
        MAX(p.due_amount) FILTER (
          WHERE p.created_at = (
            SELECT MAX(p2.created_at)
            FROM payments p2
            WHERE p2.appointment_id = p.appointment_id
          )
        )::numeric AS latest_due
      FROM payments p
      WHERE p.appointment_id IS NOT NULL
      GROUP BY p.appointment_id
    ),
    payment_base AS (
      SELECT
        p.id,
        p.appointment_id,
        p.client_id,
        -- payment_date is left as a real timestamptz (paid_at is timestamptz;
        -- created_at is timestamp-without-tz but was written under this app's
        -- forced-UTC DB session — see config/database.ts — so Postgres's
        -- implicit timestamp->timestamptz promotion in this COALESCE
        -- correctly reconstructs the true instant). It's also returned raw
        -- to JS as paymentDate further down, so it must stay a proper
        -- timestamptz, not get converted to a naive IST value here — a
        -- "timestamp without time zone" would be parsed by node-postgres
        -- using the server process's local clock, not IST. payment_day only
        -- feeds date-bucketing/filtering (never returned raw), so it's safe
        -- to bucket by the IST calendar day directly.
        COALESCE(p.paid_at, p.created_at) AS payment_date,
        DATE(COALESCE(p.paid_at, p.created_at) AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')) AS payment_day,
        COALESCE(p.paid_amount, p.net_amount, 0)::numeric AS amount_received,
        COALESCE(p.due_amount, 0)::numeric AS remaining_balance,
        (
          COALESCE(p.paid_amount, p.net_amount, 0)::numeric
          +
          COALESCE(p.due_amount, 0)::numeric
        ) AS previous_balance,
        COALESCE(p.notes, '') AS notes,
        LOWER(COALESCE(p.payment_method, 'cash')) AS payment_method_raw,
        LOWER(COALESCE(p.status, 'completed')) AS raw_payment_status,
        COALESCE(c.full_name, 'Walk-in Client') AS customer_name,
        COALESCE(c.phone_number, '') AS mobile,
        s.invoice_number AS invoice_no,
        COALESCE(ast.staff_name, 'Unknown') AS staff_name
      FROM payments p
      JOIN appointments a
        ON a.id = p.appointment_id
      LEFT JOIN sales s
        ON s.appointment_id = a.id
      LEFT JOIN clients c
        ON c.id = COALESCE(p.client_id, a.client_id)
      LEFT JOIN appointment_staff ast
        ON ast.appointment_id = a.id
      WHERE
        p.salon_id = $1
        AND p.appointment_id IS NOT NULL
        AND LOWER(COALESCE(a.status::text, '')) NOT IN ('cancelled', 'no-show')
        AND LOWER(COALESCE(p.status, '')) IN ('partial', 'completed')
        AND COALESCE(p.paid_amount, p.net_amount, 0) > 0
    ),
    normalized_payments AS (
      SELECT
        CONCAT('BR-', UPPER(LEFT(REPLACE(id::text, '-', ''), 8))) AS receipt_no,
        payment_date,
        payment_day,
        customer_name,
        mobile,
        invoice_no,
        staff_name,
        ${BALANCE_RECEIVED_PAYMENT_MODE_SQL} AS payment_method,
        ROUND(amount_received, 2) AS amount_received,
        ROUND(previous_balance, 2) AS previous_balance,
        ROUND(remaining_balance, 2) AS remaining_balance,
        CASE
          WHEN remaining_balance <= 0 THEN 'Paid'
          WHEN amount_received > 0 THEN 'Partial'
          ELSE 'Pending'
        END AS payment_status,
        notes,
        client_id,
        appointment_id
      FROM payment_base
    ),
    appointment_outstanding AS (
      SELECT
        m.id AS appointment_id,
        m.client_id,
        DATE(m.scheduled_at) AS scheduled_day,
        COALESCE(ast.staff_name, 'Unknown') AS staff_name,
        CASE
          WHEN LOWER(COALESCE(m.payment_state, '')) = 'paid' THEN 0::numeric
          WHEN lp.appointment_id IS NOT NULL THEN GREATEST(COALESCE(lp.latest_due, 0), 0)::numeric
          ELSE GREATEST(COALESCE(m.appointment_amount, 0), 0)::numeric
        END AS outstanding_balance,
        CASE
          WHEN LOWER(COALESCE(m.payment_state, '')) = 'paid' THEN 'Paid'
          WHEN LOWER(COALESCE(m.payment_state, '')) = 'partial' THEN 'Partial'
          ELSE 'Pending'
        END AS payment_status
      FROM metrics m
      LEFT JOIN latest_payment_due lp
        ON lp.appointment_id = m.id
      LEFT JOIN appointment_staff ast
        ON ast.appointment_id = m.id
      WHERE
        m.salon_id = $1
        AND LOWER(COALESCE(m.status::text, '')) NOT IN ('cancelled', 'no-show')
    ),
    current_period AS (
      SELECT *
      FROM normalized_payments
      WHERE payment_day >= $2 AND payment_day <= $3
    ),
    previous_period AS (
      SELECT *
      FROM normalized_payments
      WHERE payment_day >= $4 AND payment_day <= $5
    ),
    current_outstanding AS (
      SELECT *
      FROM appointment_outstanding
      WHERE scheduled_day >= $2 AND scheduled_day <= $3
    ),
    previous_outstanding AS (
      SELECT *
      FROM appointment_outstanding
      WHERE scheduled_day >= $4 AND scheduled_day <= $5
    ),
    current_customer_outstanding AS (
      SELECT
        client_id,
        COALESCE(SUM(outstanding_balance), 0) AS total_outstanding
      FROM current_outstanding
      GROUP BY client_id
    ),
    previous_customer_outstanding AS (
      SELECT
        client_id,
        COALESCE(SUM(outstanding_balance), 0) AS total_outstanding
      FROM previous_outstanding
      GROUP BY client_id
    )
  `;

  const summaryPromise = safeQuery(() =>
    pool.query(
      `
      ${BALANCE_RECEIVED_BASE_CTES}
      SELECT
        COALESCE(SUM(amount_received), 0) AS total_received,
        COALESCE(SUM(CASE WHEN payment_method = 'Cash' THEN amount_received ELSE 0 END), 0) AS cash_received,
        COALESCE(SUM(CASE WHEN payment_method IN ('Card', 'UPI', 'Bank', 'Wallet') THEN amount_received ELSE 0 END), 0) AS digital_received,
        COUNT(DISTINCT client_id) AS customers_paid,
        COALESCE((SELECT SUM(outstanding_balance) FROM current_outstanding), 0) AS pending_balance,
        COALESCE((SELECT SUM(outstanding_balance) FROM previous_outstanding), 0) AS previous_pending_balance,
        COALESCE((SELECT SUM(amount_received) FROM previous_period), 0) AS previous_total_received,
        COALESCE((SELECT SUM(CASE WHEN payment_method = 'Cash' THEN amount_received ELSE 0 END) FROM previous_period), 0) AS previous_cash_received,
        COALESCE((SELECT SUM(CASE WHEN payment_method IN ('Card', 'UPI', 'Bank', 'Wallet') THEN amount_received ELSE 0 END) FROM previous_period), 0) AS previous_digital_received,
        COALESCE((SELECT COUNT(DISTINCT client_id) FROM previous_period), 0) AS previous_customers_paid,
        COALESCE(
          ROUND(
            (
              COALESCE(SUM(amount_received), 0)
              /
              NULLIF(
                COALESCE(SUM(amount_received), 0)
                + COALESCE((SELECT SUM(outstanding_balance) FROM current_outstanding), 0),
                0
              )
            ) * 100,
            2
          ),
          0
        ) AS collection_rate
      FROM current_period
      `,
      values
    )
  );

  const dailyCollectionPromise = safeQuery(() =>
    pool.query(
      `
      ${BALANCE_RECEIVED_BASE_CTES}
      SELECT
        ${trendLabelExpr} AS day,
        ${trendDateExpr} AS date,
        COALESCE(SUM(amount_received), 0) AS amount
      FROM current_period
      GROUP BY ${trendGroupExpr}
      ORDER BY ${trendGroupExpr}
      `,
      values
    )
  );

  const paymentModePromise = safeQuery(() =>
    pool.query(
      `
      ${BALANCE_RECEIVED_BASE_CTES}
      SELECT
        payment_method AS name,
        COALESCE(SUM(amount_received), 0) AS value
      FROM current_period
      GROUP BY payment_method
      ORDER BY SUM(amount_received) DESC, payment_method ASC
      `,
      values
    )
  );

  const staffPerformancePromise = safeQuery(() =>
    pool.query(
      `
      ${BALANCE_RECEIVED_BASE_CTES}
      SELECT
        COALESCE(CASE WHEN share.is_shared
          THEN (SELECT NULLIF(TRIM(CONCAT_WS(' ', p.first_name, p.last_name)), '') FROM staff p WHERE p.id = share.staff_id)
          ELSE current_period.staff_name END, 'Unknown') AS name,
        ROUND(COALESCE(SUM(current_period.amount_received * share.fraction), 0), 2) AS value
      FROM current_period
      CROSS JOIN LATERAL ${bookingSharesSql("current_period.appointment_id")} share
      GROUP BY 1
      ORDER BY value DESC, name ASC
      `,
      values
    )
  );

  const paymentStatusPromise = safeQuery(() =>
    pool.query(
      `
      ${BALANCE_RECEIVED_BASE_CTES}
      SELECT * FROM (
        SELECT 'Paid' AS name, COUNT(*) FILTER (WHERE payment_status = 'Paid') AS value FROM current_outstanding
        UNION ALL
        SELECT 'Partial' AS name, COUNT(*) FILTER (WHERE payment_status = 'Partial') AS value FROM current_outstanding
        UNION ALL
        SELECT 'Pending' AS name, COUNT(*) FILTER (WHERE payment_status = 'Pending') AS value FROM current_outstanding
      ) status_rows
      `,
      values
    )
  );

  const analyticsPromise = safeQuery(() =>
    pool.query(
      `
      ${BALANCE_RECEIVED_BASE_CTES},
      highest_collection_day AS (
        SELECT
          TO_CHAR(payment_day, 'DD Mon YYYY') AS value
        FROM current_period
        GROUP BY payment_day
        ORDER BY SUM(amount_received) DESC, payment_day DESC
        LIMIT 1
      ),
      avg_collection AS (
        SELECT
          COALESCE(
            ROUND(
              SUM(amount_received) / NULLIF(COUNT(DISTINCT payment_day), 0),
              2
            ),
            0
          ) AS value
        FROM current_period
      ),
      cleared_customers AS (
        SELECT
          COUNT(*) FILTER (WHERE total_outstanding <= 0) AS value
        FROM current_customer_outstanding
      ),
      efficiency AS (
        SELECT
          COALESCE(
            ROUND(
              (
                COALESCE((SELECT SUM(amount_received) FROM current_period), 0)
                /
                NULLIF(
                  COALESCE((SELECT SUM(amount_received) FROM current_period), 0)
                  + COALESCE((SELECT SUM(outstanding_balance) FROM current_outstanding), 0),
                  0
                )
              ) * 100,
              2
            ),
            0
          ) AS value
      ),
      digital_share AS (
        SELECT
          COALESCE(
            ROUND(
              (
                COALESCE(SUM(CASE WHEN payment_method IN ('Card', 'UPI', 'Bank', 'Wallet') THEN amount_received ELSE 0 END), 0)
                /
                NULLIF(SUM(amount_received), 0)
              ) * 100,
              2
            ),
            0
          ) AS value
        FROM current_period
      )
      SELECT
        COALESCE((SELECT value FROM avg_collection), 0) AS avg_collection_per_day,
        COALESCE((SELECT value FROM cleared_customers), 0) AS customers_cleared,
        COALESCE((SELECT value FROM highest_collection_day), '-') AS highest_collection_day,
        COALESCE((SELECT value FROM efficiency), 0) AS collection_efficiency,
        COALESCE((SELECT SUM(outstanding_balance) FROM current_outstanding), 0) AS pending_balance,
        COALESCE((SELECT value FROM digital_share), 0) AS digital_payment_percentage
      `,
      values
    )
  );

  const tableCountPromise = safeQuery(() =>
    pool.query(
      `
      ${BALANCE_RECEIVED_BASE_CTES},
      table_rows AS (
        SELECT
          receipt_no,
          payment_date,
          customer_name,
          mobile,
          invoice_no,
          staff_name,
          payment_method,
          amount_received,
          previous_balance,
          remaining_balance,
          payment_status,
          notes
        FROM current_period
      )
      SELECT COUNT(*) AS total
      FROM table_rows
      ${searchClause}
      `,
      values
    )
  );

  const tableRowsPromise = safeQuery(() =>
    pool.query(
      `
      ${BALANCE_RECEIVED_BASE_CTES},
      table_rows AS (
        SELECT
          receipt_no,
          payment_date,
          customer_name,
          mobile,
          invoice_no,
          staff_name,
          payment_method,
          amount_received,
          previous_balance,
          remaining_balance,
          payment_status,
          notes
        FROM current_period
      )
      SELECT
        receipt_no,
        payment_date,
        customer_name,
        mobile,
        invoice_no,
        staff_name,
        payment_method,
        amount_received,
        previous_balance,
        remaining_balance,
        payment_status,
        notes
      FROM table_rows
      ${searchClause}
      ORDER BY ${sortColumn} ${sortOrder}, payment_date DESC
      `,
      values
    )
  );

  const [
    summaryResult,
    dailyCollectionResult,
    paymentModeResult,
    staffPerformanceResult,
    paymentStatusResult,
    analyticsResult,
    tableCountResult,
    tableRowsResult,
  ] = await Promise.all([
    summaryPromise,
    dailyCollectionPromise,
    paymentModePromise,
    staffPerformancePromise,
    paymentStatusPromise,
    analyticsPromise,
    tableCountPromise,
    tableRowsPromise,
  ]);

  const summary = summaryResult.rows[0] ?? {};
  const analytics = analyticsResult.rows[0] ?? {};
  const totalTableRows = Number(tableCountResult.rows[0]?.total ?? 0);
  const limit = tableRowsResult.rows.length;
  const totalPages = totalTableRows > 0 ? 1 : 0;

  const formatCurrency = await getSalonMoneyFormatter(salonId, { decimals: 0 });

  const formatPercent = (value: number) =>
    `${value >= 0 ? "+" : ""}${value.toFixed(1)}%`;

  const buildTrend = (current: number, previous: number) => {
    if (previous <= 0) {
      return current > 0 ? "+100.0%" : "0.0%";
    }

    return formatPercent(
      ((current - previous) / previous) * 100
    );
  };

  const totalReceived = Number(summary.total_received ?? 0);
  const cashReceived = Number(summary.cash_received ?? 0);
  const digitalReceived = Number(summary.digital_received ?? 0);
  const customersPaid = Number(summary.customers_paid ?? 0);
  const pendingBalance = Number(summary.pending_balance ?? 0);
  const previousPendingBalance = Number(summary.previous_pending_balance ?? 0);
  const collectionRate = Number(summary.collection_rate ?? 0);

  return {
    cards: [
      {
        title: "Total Balance Received",
        value: formatCurrency(totalReceived),
        trend: buildTrend(totalReceived, Number(summary.previous_total_received ?? 0)),
      },
      {
        title: "Cash Received",
        value: formatCurrency(cashReceived),
        trend: buildTrend(cashReceived, Number(summary.previous_cash_received ?? 0)),
      },
      {
        title: "Card / UPI Received",
        value: formatCurrency(digitalReceived),
        trend: buildTrend(digitalReceived, Number(summary.previous_digital_received ?? 0)),
      },
      {
        title: "Customers Paid",
        value: String(customersPaid),
        trend: buildTrend(customersPaid, Number(summary.previous_customers_paid ?? 0)),
      },
      {
        title: "Pending Balance",
        value: formatCurrency(pendingBalance),
        trend: buildTrend(pendingBalance, previousPendingBalance),
      },
      {
        title: "Collection Rate",
        value: `${collectionRate.toFixed(2)}%`,
        trend: "0.0%",
      },
    ],
    charts: {
      dailyBalanceCollection: dailyCollectionResult.rows.map((row) => ({
        day: row.day,
        date: row.date,
        amount: Number(row.amount ?? 0),
      })),
      paymentModeDistribution: paymentModeResult.rows.map((row) => ({
        name: row.name,
        value: Number(row.value ?? 0),
      })),
      staffCollectionPerformance: staffPerformanceResult.rows.map((row) => ({
        name: row.name,
        value: Number(row.value ?? 0),
      })),
      paymentStatus: paymentStatusResult.rows.map((row) => ({
        name: row.name,
        value: Number(row.value ?? 0),
      })),
    },
    analytics: [
      {
        title: "Average Collection Per Day",
        value: formatCurrency(Number(analytics.avg_collection_per_day ?? 0)),
        subtitle: "Average balance received each day",
        color: "primary",
        icon: "calendar-days",
      },
      {
        title: "Customers Cleared",
        value: String(Number(analytics.customers_cleared ?? 0)),
        subtitle: "Customers with zero outstanding balance",
        color: "success",
        icon: "user-check",
      },
      {
        title: "Highest Collection Day",
        value: analytics.highest_collection_day ?? "-",
        subtitle: "Best performing collection date",
        color: "warning",
        icon: "trophy",
      },
      {
        title: "Collection Efficiency %",
        value: `${Number(analytics.collection_efficiency ?? 0).toFixed(2)}%`,
        subtitle: "Received balance against total collectible balance",
        color: "info",
        icon: "gauge",
      },
      {
        title: "Pending Balance",
        value: formatCurrency(Number(analytics.pending_balance ?? 0)),
        subtitle: "Outstanding customer dues",
        color: "danger",
        icon: "wallet",
      },
      {
        title: "Digital Payment %",
        value: `${Number(analytics.digital_payment_percentage ?? 0).toFixed(2)}%`,
        subtitle: "Share of card, UPI, bank and wallet payments",
        color: "purple",
        icon: "smartphone",
      },
    ],
    table: {
      rows: tableRowsResult.rows.map((row) => ({
        receiptNo: row.receipt_no,
        paymentDate: row.payment_date,
        customerName: row.customer_name,
        mobile: row.mobile,
        invoiceNo: row.invoice_no,
        staffName: row.staff_name,
        paymentMethod: row.payment_method,
        amountReceived: Number(row.amount_received ?? 0),
        previousBalance: Number(row.previous_balance ?? 0),
        remainingBalance: Number(row.remaining_balance ?? 0),
        paymentStatus: row.payment_status,
        notes: row.notes ?? "",
      })),
      pagination: {
        page,
        limit,
        total: totalTableRows,
        totalPages,
      },
    },
  };
},

// ======================================================
// CLIENT RATING REPORT (independent report API)
// POST /api/report/client-rating — reads the reviews table directly
// (JOIN clients/staff for display names), one row per review. Only
// is_visible = true reviews are included, matching what the reviews module
// treats as client-facing/visible. Never calls into the reviews module's
// service/repository, and never touches the Appointment API/service.
// ======================================================

_buildClientRatingWhere(
  salonId: string,
  filters: { search?: string; staff_ids?: string[]; min_rating?: number; start_date?: string; end_date?: string }
): { where: string; values: any[]; nextIndex: number } {
  const values: any[] = [salonId];
  const where = ["r.salon_id = $1", "r.is_visible = true"];
  let idx = 2;

  if (filters.staff_ids && filters.staff_ids.length > 0) {
    where.push(`r.staff_id = ANY($${idx++}::uuid[])`);
    values.push(filters.staff_ids);
  }
  if (filters.min_rating !== undefined) {
    where.push(`r.rating >= $${idx++}`);
    values.push(filters.min_rating);
  }
  if (filters.start_date) {
    where.push(`r.created_at >= $${idx++}::date`);
    values.push(filters.start_date);
  }
  if (filters.end_date) {
    where.push(`r.created_at < ($${idx++}::date + interval '1 day')`);
    values.push(filters.end_date);
  }
  if (filters.search?.trim()) {
    where.push(`(
      COALESCE(c.full_name, '') ILIKE $${idx}
      OR COALESCE(c.client_code, '') ILIKE $${idx}
      OR COALESCE(c.phone_number, '') ILIKE $${idx}
      OR COALESCE(TRIM(CONCAT(st.first_name, ' ', st.last_name)), '') ILIKE $${idx}
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }

  return { where: where.join(" AND "), values, nextIndex: idx };
},

_CLIENT_RATING_JOIN: `
    FROM reviews r
    LEFT JOIN clients c ON c.id = r.client_id
    LEFT JOIN staff st ON st.id = r.staff_id
`,

async getClientRatingReportStats(
  salonId: string,
  filters: { start_date?: string; end_date?: string; search?: string; staff_ids?: string[]; min_rating?: number }
): Promise<ClientRatingReportStats> {
  const { where, values } = this._buildClientRatingWhere(salonId, filters);

  const query = `
    SELECT
      COUNT(*)::int AS total_reviews,
      COALESCE(AVG(r.rating), 0)::numeric(3,2) AS average_rating,
      COUNT(*) FILTER (WHERE r.rating >= 4)::int AS positive_reviews,
      COUNT(*) FILTER (WHERE r.rating <= 2)::int AS negative_reviews
    ${this._CLIENT_RATING_JOIN}
    WHERE ${where}
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  const r = rows[0] ?? {};
  return {
    total_reviews: Number(r.total_reviews ?? 0),
    average_rating: Number(r.average_rating ?? 0),
    positive_reviews: Number(r.positive_reviews ?? 0),
    negative_reviews: Number(r.negative_reviews ?? 0),
  };
},

async getClientRatingReportRows(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; search?: string;
    staff_ids?: string[]; min_rating?: number;
    page?: number; limit?: number; is_export?: boolean;
  }
): Promise<{
  items: ClientRatingReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values, nextIndex } = this._buildClientRatingWhere(salonId, filters);
  let idx = nextIndex;

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    SELECT
      c.id AS client_id,
      COALESCE(NULLIF(TRIM(c.full_name), ''), 'Walk-in') AS client_name,
      COALESCE(NULLIF(TRIM(CONCAT(COALESCE(c.phone_country_code, ''), ' ', COALESCE(c.phone_number, ''))), ''), '—') AS contact,
      st.id AS staff_id,
      NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), '') AS staff_name,
      r.rating,
      r.improvement_tags,
      r.review_text,
      r.created_at AS review_date,
      r.source,
      COALESCE((
        SELECT json_agg(json_build_object(
          'service_name', sr.service_name,
          'staff_name',   sr.staff_name,
          'rating',       sr.rating,
          'comment',      sr.comment
        ) ORDER BY sr.created_at)
        FROM review_service_ratings sr
        WHERE sr.review_id = r.id
      ), '[]'::json) AS service_ratings,
      COALESCE((
        SELECT SUM(s.total_amount::numeric)
        FROM sales s
        WHERE s.client_id = c.id AND s.status = 'completed' AND s.salon_id = r.salon_id
      ), 0) AS total_spend,
      COALESCE((
        SELECT COUNT(s.id)
        FROM sales s
        WHERE s.client_id = c.id AND s.status = 'completed' AND s.salon_id = r.salon_id
      ), 0) AS visits,
      COUNT(*) OVER() AS total_count
    ${this._CLIENT_RATING_JOIN}
    WHERE ${where}
    ORDER BY r.created_at DESC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: ClientRatingReportRow[] = rows.map((row: any) => ({
    client_id: row.client_id,
    client_name: row.client_name,
    contact: row.contact,
    staff_id: row.staff_id,
    staff_name: row.staff_name ?? "—",
    rating: Number(row.rating ?? 0),
    improvement_tags: row.improvement_tags ?? [],
    service_ratings: row.service_ratings ?? [],
    review_text: row.review_text,
    review_date: row.review_date,
    source: row.source,
    total_spend: Math.round(Number(row.total_spend ?? 0)),
    visits: Number(row.visits ?? 0),
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// ======================================================
// REBOOKING RATE REPORT (independent report API)
// Reads sales/sale_items/clients directly — never calls the Appointment
// API/service.
// ======================================================

_buildRebookingRateWhere(
  salonId: string,
  filters: { start_date?: string; end_date?: string; search?: string }
): { where: string; values: any[]; nextIndex: number } {
  const values: any[] = [salonId];
  // Same "completed visit" convention as Service Frequency / Lost
  // Customers — draft/cancelled/pending sales never count as a real visit.
  const where = ["s.salon_id = $1", "s.status = 'completed'", "s.client_id IS NOT NULL"];
  let idx = 2;

  if (filters.start_date) {
    where.push(`s.created_at >= $${idx++}::date`);
    values.push(filters.start_date);
  }
  if (filters.end_date) {
    where.push(`s.created_at < ($${idx++}::date + interval '1 day')`);
    values.push(filters.end_date);
  }
  if (filters.search?.trim()) {
    where.push(`(
      COALESCE(c.full_name, '') ILIKE $${idx}
      OR COALESCE(c.client_code, '') ILIKE $${idx}
      OR COALESCE(c.phone_number, '') ILIKE $${idx}
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }

  return { where: where.join(" AND "), values, nextIndex: idx };
},

// Shared aggregation CTE — stats and rows both build on this so they can
// never disagree about what "rebooked" means.
//
// `visits` looks at EVERY completed sale for a client (LEAD ordered by
// created_at, not scoped to the date/staff filters below) so the rebooking
// window always sees the client's real next visit, even if it falls
// outside the selected date range or was served by a different staff.
// `attributed` then explodes each visit to one row per distinct staff who
// served it (COALESCE(sli.staff_id, s.staff_id), the house convention),
// and the date/search/staff filters are applied only at that layer — a
// filtered-out visit still keeps its rebooking outcome, it just doesn't
// count toward these particular staff's stats.
_REBOOKING_RATE_AGG(where: string, rebookingDaysIdx: number, staffIdsIdx: number | null): string {
  const staffClause = staffIdsIdx ? `AND st.id = ANY($${staffIdsIdx}::uuid[])` : "";
  return `
    WITH visits AS (
      SELECT
        s.id AS sale_id,
        s.client_id,
        s.created_at,
        LEAD(s.created_at) OVER (PARTITION BY s.client_id ORDER BY s.created_at) AS next_visit_at
      FROM sales s
      WHERE s.salon_id = $1 AND s.status = 'completed' AND s.client_id IS NOT NULL
    ),
    scored AS (
      SELECT
        sale_id,
        (next_visit_at IS NOT NULL
          AND next_visit_at <= created_at + ($${rebookingDaysIdx}::int * INTERVAL '1 day')
        ) AS rebooked
      FROM visits
    ),
    attributed AS (
      SELECT DISTINCT
        s.id AS sale_id,
        member.staff_id,
        scored.rebooked
      FROM sales s
      JOIN clients c ON c.id = s.client_id
      LEFT JOIN sale_items sli ON sli.sale_id = s.id
      CROSS JOIN LATERAL unnest(${lineStaffIdsSql("sli", "s.staff_id")}) AS member(staff_id)
      JOIN scored ON scored.sale_id = s.id
      -- LEFT, not inner: a staff member who has since been removed from the
      -- roster still has real historical sales attributed to them (their id
      -- lives on in sales/sale_items) -- an inner join here silently dropped
      -- every one of their visits from both total_visits and
      -- rebooked_visits, which read as the rebooking window doing nothing.
      LEFT JOIN staff st ON st.id = member.staff_id
      WHERE ${where} ${staffClause}
        AND member.staff_id IS NOT NULL
    ),
    per_staff AS (
      SELECT
        attributed.staff_id,
        COALESCE(NULLIF(TRIM(CONCAT(COALESCE(stf.first_name, ''), ' ', COALESCE(stf.last_name, ''))), ''), 'Deleted Staff') AS staff_name,
        COUNT(*)::int AS total_visits,
        COUNT(*) FILTER (WHERE attributed.rebooked)::int AS rebooked_visits
      FROM attributed
      LEFT JOIN staff stf ON stf.id = attributed.staff_id
      GROUP BY attributed.staff_id, stf.first_name, stf.last_name
    )
  `;
},

async getRebookingRateReportStats(
  salonId: string,
  filters: { start_date?: string; end_date?: string; search?: string; staff_ids?: string[]; rebooking_days?: number }
): Promise<RebookingRateReportStats> {
  const { where, values, nextIndex } = this._buildRebookingRateWhere(salonId, filters);
  let idx = nextIndex;
  const rebookingDaysIdx = idx++;
  const rebookingDaysValue = Math.max(1, Number(filters.rebooking_days ?? 45));

  let staffIdsIdx: number | null = null;
  const staffValues: any[] = [];
  if (filters.staff_ids && filters.staff_ids.length > 0) {
    staffIdsIdx = idx++;
    staffValues.push(filters.staff_ids);
  }

  const query = `
    ${this._REBOOKING_RATE_AGG(where, rebookingDaysIdx, staffIdsIdx)}
    SELECT
      COALESCE(SUM(total_visits), 0)::int AS total_visits,
      COALESCE(SUM(rebooked_visits), 0)::int AS rebooked_visits,
      COUNT(*)::int AS staff_count
    FROM per_staff
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, rebookingDaysValue, ...staffValues]));
  const r = rows[0] ?? {};
  const totalVisits = Number(r.total_visits ?? 0);
  const rebookedVisits = Number(r.rebooked_visits ?? 0);
  return {
    total_visits: totalVisits,
    rebooked_visits: rebookedVisits,
    overall_rebooking_rate: totalVisits > 0 ? Math.round((rebookedVisits / totalVisits) * 10000) / 100 : 0,
    staff_count: Number(r.staff_count ?? 0),
  };
},

async getRebookingRateReportRows(
  salonId: string,
  filters: {
    start_date?: string; end_date?: string; search?: string; staff_ids?: string[];
    rebooking_days?: number; page?: number; limit?: number; is_export?: boolean;
    sort?: "rate_desc" | "rate_asc";
  }
): Promise<{
  items: RebookingRateReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values, nextIndex } = this._buildRebookingRateWhere(salonId, filters);
  let idx = nextIndex;
  const rebookingDaysIdx = idx++;
  const rebookingDaysValue = Math.max(1, Number(filters.rebooking_days ?? 45));

  let staffIdsIdx: number | null = null;
  const staffValues: any[] = [];
  if (filters.staff_ids && filters.staff_ids.length > 0) {
    staffIdsIdx = idx++;
    staffValues.push(filters.staff_ids);
  }

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const orderClause = filters.sort === "rate_asc"
    ? "ORDER BY rebooking_rate ASC, staff_name ASC"
    : filters.sort === "rate_desc"
    ? "ORDER BY rebooking_rate DESC, staff_name ASC"
    : "ORDER BY staff_name ASC";

  const query = `
    ${this._REBOOKING_RATE_AGG(where, rebookingDaysIdx, staffIdsIdx)}
    SELECT
      staff_id, staff_name, total_visits, rebooked_visits,
      CASE WHEN total_visits > 0
        THEN ROUND((rebooked_visits::numeric / total_visits) * 100, 2)
        ELSE 0
      END AS rebooking_rate,
      COUNT(*) OVER() AS total_count
    FROM per_staff
    ${orderClause}
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, rebookingDaysValue, ...staffValues, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: RebookingRateReportRow[] = rows.map((row: any) => ({
    staff_id: row.staff_id,
    staff_name: row.staff_name ?? "—",
    total_visits: Number(row.total_visits ?? 0),
    rebooked_visits: Number(row.rebooked_visits ?? 0),
    rebooking_rate: Number(row.rebooking_rate ?? 0),
  }));
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// ======================================================
// PAYROLL HISTORY REPORT (independent report API)
// POST /api/report/payroll-history — reads payroll_entries directly, one
// row per payroll entry (staff x period). Never calls the Appointment API.
// ======================================================

_buildPayrollHistoryWhere(
  salonId: string,
  filters: PayrollHistoryReportFilters
): { where: string; values: any[]; nextIndex: number } {
  const values: any[] = [salonId];
  const where = ["pe.salon_id = $1"];
  let idx = 2;

  if (filters.start_date) {
    where.push(`pe.period_end >= $${idx++}::date`);
    values.push(filters.start_date);
  }
  if (filters.end_date) {
    where.push(`pe.period_start <= $${idx++}::date`);
    values.push(filters.end_date);
  }
  if (filters.staff_ids && filters.staff_ids.length > 0) {
    where.push(`pe.staff_id = ANY($${idx++}::uuid[])`);
    values.push(filters.staff_ids);
  }
  if (filters.payment_methods && filters.payment_methods.length > 0) {
    where.push(`pe.payment_method = ANY($${idx++}::text[])`);
    values.push(filters.payment_methods);
  } else if (filters.payment_method) {
    where.push(`pe.payment_method = $${idx++}`);
    values.push(filters.payment_method);
  }
  if (filters.search?.trim()) {
    where.push(`(
      COALESCE(s.first_name, '') ILIKE $${idx}
      OR COALESCE(s.last_name, '') ILIKE $${idx}
    )`);
    values.push(`%${filters.search.trim()}%`);
    idx++;
  }

  return { where: where.join(" AND "), values, nextIndex: idx };
},

// payment_status (Paid/Partial/Unpaid) is derived from paid_amount vs the
// stored net pay, matching PayrollPage.tsx's paymentStatus() — never stored
// on payroll_entries itself, so it can't be pushed into
// _buildPayrollHistoryWhere and is built separately here.
_PAYROLL_NET_PAY_EXPR: `
  (pe.base_salary + pe.commission + pe.tips + pe.bonus - pe.salary_advance - pe.deductions)
`,

_buildPayrollStatusFilter(
  filters: PayrollHistoryReportFilters
): string {
  const netPayExpr = this._PAYROLL_NET_PAY_EXPR;
  const statuses = filters.payment_statuses && filters.payment_statuses.length > 0
    ? filters.payment_statuses
    : filters.payment_status ? [filters.payment_status] : [];
  if (statuses.length === 0) return "";
  const clauses = statuses.map((s) => {
    const v = s.toLowerCase();
    if (v === "paid") return `(${netPayExpr} - pe.paid_amount::numeric) <= 0`;
    if (v === "unpaid") return `pe.paid_amount::numeric <= 0`;
    return `pe.paid_amount::numeric > 0 AND (${netPayExpr} - pe.paid_amount::numeric) > 0`;
  });
  return `AND (${clauses.join(" OR ")})`;
},

async getPayrollHistoryReportStats(
  salonId: string,
  filters: PayrollHistoryReportFilters
): Promise<PayrollHistoryReportStats> {
  const { where, values } = this._buildPayrollHistoryWhere(salonId, filters);
  const netPayExpr = this._PAYROLL_NET_PAY_EXPR;
  const statusFilter = this._buildPayrollStatusFilter(filters);

  const query = `
    SELECT
      COUNT(*)::int AS total_entries,
      COALESCE(SUM(${netPayExpr}), 0) AS total_net_payroll,
      COALESCE(SUM(pe.paid_amount::numeric), 0) AS total_paid,
      COALESCE(SUM(GREATEST(${netPayExpr} - pe.paid_amount::numeric, 0)), 0) AS total_pending
    FROM payroll_entries pe
    JOIN staff s ON s.id = pe.staff_id
    WHERE ${where} ${statusFilter}
  `;

  const { rows } = await safeQuery(() => pool.query(query, values));
  const r = rows[0] ?? {};
  return {
    total_entries: Number(r.total_entries ?? 0),
    total_net_payroll: Number(r.total_net_payroll ?? 0),
    total_paid: Number(r.total_paid ?? 0),
    total_pending: Number(r.total_pending ?? 0),
  };
},

async getPayrollHistoryReportRows(
  salonId: string,
  filters: PayrollHistoryReportFilters
): Promise<{
  items: PayrollHistoryReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
}> {
  const { where, values, nextIndex } = this._buildPayrollHistoryWhere(salonId, filters);
  const netPayExpr = this._PAYROLL_NET_PAY_EXPR;
  const statusFilter = this._buildPayrollStatusFilter(filters);
  let idx = nextIndex;

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 25));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    SELECT
      pe.id,
      pe.staff_id,
      NULLIF(TRIM(CONCAT(COALESCE(s.first_name, ''), ' ', COALESCE(s.last_name, ''))), '') AS staff_name,
      s.designation AS staff_designation,
      pe.period_type,
      TO_CHAR(pe.period_start, 'YYYY-MM-DD') AS period_start,
      TO_CHAR(pe.period_end, 'YYYY-MM-DD') AS period_end,
      pe.base_salary,
      pe.commission,
      pe.tips,
      pe.bonus,
      pe.salary_advance,
      pe.deductions,
      ${netPayExpr} AS net_pay,
      pe.paid_amount,
      GREATEST(${netPayExpr} - pe.paid_amount::numeric, 0) AS pending_amount,
      pe.payment_method,
      TO_CHAR(pe.payment_date, 'YYYY-MM-DD') AS payment_date,
      COUNT(*) OVER() AS total_count
    FROM payroll_entries pe
    JOIN staff s ON s.id = pe.staff_id
    WHERE ${where} ${statusFilter}
    ORDER BY pe.period_start DESC, staff_name ASC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: PayrollHistoryReportRow[] = rows.map((row: any) => {
    const netPay = Number(row.net_pay ?? 0);
    const paidAmount = Number(row.paid_amount ?? 0);
    const pendingAmount = Number(row.pending_amount ?? 0);
    const payment_status = paidAmount <= 0 ? "unpaid" : pendingAmount <= 0 ? "paid" : "partial";
    return {
      id: row.id,
      staff_id: row.staff_id,
      staff_name: row.staff_name || "—",
      staff_designation: row.staff_designation ?? null,
      period_type: row.period_type,
      period_start: row.period_start,
      period_end: row.period_end,
      base_salary: Number(row.base_salary ?? 0),
      commission: Number(row.commission ?? 0),
      tips: Number(row.tips ?? 0),
      bonus: Number(row.bonus ?? 0),
      salary_advance: Number(row.salary_advance ?? 0),
      deductions: Number(row.deductions ?? 0),
      net_pay: netPay,
      paid_amount: paidAmount,
      pending_amount: pendingAmount,
      payment_status,
      payment_method: row.payment_method ?? null,
      payment_date: row.payment_date ?? null,
    };
  });
  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
  };
},

// Distinct staff who have EVER had a payroll entry in this salon — scoped
// only to salon_id, not the current date/filters, so the dropdown stays
// complete.
async getPayrollHistoryFiltersAvailable(salonId: string): Promise<{
  staff: PayrollHistoryFilterOption[];
}> {
  const { rows: staffRows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT s.id, TRIM(CONCAT(COALESCE(s.first_name, ''), ' ', COALESCE(s.last_name, ''))) AS label
     FROM payroll_entries pe
     JOIN staff s ON s.id = pe.staff_id
     WHERE pe.salon_id = $1
     ORDER BY label ASC`,
    [salonId]
  ));

  return {
    staff: staffRows.map((r: any) => ({ id: r.id, label: r.label })),
  };
},

// ======================================================
// CONSUMABLE ANALYTICS REPORT (independent report API)
// POST /api/report/consumable-analytics — per-client consumable product
// usage. consumable_usage only carries booking_id, not client_id, so the
// client comes from a join through appointments. Only rows tied to a real
// booking are included; manual stock adjustments/reverts (booking_id NULL)
// aren't attributable to a client and are excluded on purpose, not a gap.
// Only 'deduct' rows count as usage — a 'revert' row undoes an earlier
// deduction rather than representing separate consumption.
// ======================================================
async getConsumableAnalyticsReport(
  salonId: string,
  filters: ConsumableAnalyticsReportFilters
): Promise<{
  items: ConsumableAnalyticsReportRow[];
  pagination: { total: number; page: number; limit: number; total_pages: number };
  client_totals: ConsumableAnalyticsClientTotal[];
}> {
  const values: any[] = [salonId];
  const where = [
    "cu.salon_id = $1",
    "cu.booking_id IS NOT NULL",
    "cu.direction = 'deduct'",
  ];
  let idx = 2;

  if (filters.from) {
    where.push(`cu.created_at >= ($${idx++}::date::timestamp AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))`);
    values.push(filters.from);
  }
  if (filters.to) {
    where.push(`cu.created_at < (($${idx++}::date + interval '1 day')::timestamp AT TIME ZONE COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata'))`);
    values.push(filters.to);
  }
  if (filters.client_ids && filters.client_ids.length > 0) {
    where.push(`a.client_id = ANY($${idx++}::uuid[])`);
    values.push(filters.client_ids);
  }
  if (filters.product_ids && filters.product_ids.length > 0) {
    where.push(`cu.product_id = ANY($${idx++}::uuid[])`);
    values.push(filters.product_ids);
  }
  if (filters.service_ids && filters.service_ids.length > 0) {
    where.push(`cu.service_id = ANY($${idx++}::uuid[])`);
    values.push(filters.service_ids);
  }
  const whereClause = where.join(" AND ");

  const page = Math.max(1, Number(filters.page ?? 1));
  const requestedLimit = Math.max(1, Number(filters.limit ?? 20));
  const limit = filters.is_export ? undefined : Math.min(requestedLimit, 200);
  const offset = limit ? (page - 1) * limit : 0;
  const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
  const limitValues = limit ? [limit, offset] : [];

  const query = `
    SELECT
      cu.id,
      a.client_id,
      c.full_name AS client_name,
      cu.product_id,
      p.name AS product_name,
      cu.qty,
      cu.unit,
      cu.service_id,
      s.name AS service_name,
      cu.created_at AS usage_date,
      COUNT(*) OVER() AS total_count
    FROM consumable_usage cu
    JOIN appointments a ON a.id = cu.booking_id
    JOIN clients c ON c.id = a.client_id
    JOIN products p ON p.id = cu.product_id
    LEFT JOIN services s ON s.id = cu.service_id
    WHERE ${whereClause}
    ORDER BY cu.created_at DESC
    ${limitClause}
  `;

  const { rows } = await safeQuery(() => pool.query(query, [...values, ...limitValues]));
  const total = rows.length ? Number(rows[0].total_count) : 0;
  const items: ConsumableAnalyticsReportRow[] = rows.map((row: any) => ({
    id: row.id,
    client_id: row.client_id,
    client_name: row.client_name,
    product_id: row.product_id,
    product_name: row.product_name,
    qty: Number(row.qty ?? 0),
    unit: row.unit,
    service_id: row.service_id,
    service_name: row.service_name,
    usage_date: row.usage_date,
  }));

  // Total consumable quantity used per client — same filters, no pagination,
  // so it always reflects every matching row, not just the current page.
  const totalsQuery = `
    SELECT a.client_id, c.full_name AS client_name, SUM(cu.qty) AS total_qty
    FROM consumable_usage cu
    JOIN appointments a ON a.id = cu.booking_id
    JOIN clients c ON c.id = a.client_id
    JOIN products p ON p.id = cu.product_id
    LEFT JOIN services s ON s.id = cu.service_id
    WHERE ${whereClause}
    GROUP BY a.client_id, c.full_name
    ORDER BY total_qty DESC
  `;
  const { rows: totalRows } = await safeQuery(() => pool.query(totalsQuery, values));
  const client_totals: ConsumableAnalyticsClientTotal[] = totalRows.map((row: any) => ({
    client_id: row.client_id,
    client_name: row.client_name,
    total_qty: Number(row.total_qty ?? 0),
  }));

  const effectiveLimit = limit ?? Math.max(total, 1);
  return {
    items,
    pagination: {
      total,
      page: limit ? page : 1,
      limit: effectiveLimit,
      total_pages: Math.max(1, Math.ceil(total / effectiveLimit)),
    },
    client_totals,
  };
},

// Distinct clients/products/services with at least one qualifying
// consumable_usage row in this salon — populates the report's filter
// dropdowns. Scoped only to salon_id + booking_id/direction (not the
// current date/other filters), same "always show every option" reasoning
// as getPayrollHistoryFiltersAvailable above.
async getConsumableAnalyticsFiltersAvailable(salonId: string): Promise<{
  clients: { id: string; label: string }[];
  products: { id: string; label: string }[];
  services: { id: string; label: string }[];
}> {
  const baseWhere = `cu.salon_id = $1 AND cu.booking_id IS NOT NULL AND cu.direction = 'deduct'`;

  const { rows: clientRows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT c.id, c.full_name AS label
     FROM consumable_usage cu
     JOIN appointments a ON a.id = cu.booking_id
     JOIN clients c ON c.id = a.client_id
     WHERE ${baseWhere}
     ORDER BY label ASC`,
    [salonId]
  ));
  const { rows: productRows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT p.id, p.name AS label
     FROM consumable_usage cu
     JOIN products p ON p.id = cu.product_id
     WHERE ${baseWhere}
     ORDER BY label ASC`,
    [salonId]
  ));
  const { rows: serviceRows } = await safeQuery(() => pool.query(
    `SELECT DISTINCT s.id, s.name AS label
     FROM consumable_usage cu
     JOIN services s ON s.id = cu.service_id
     WHERE ${baseWhere}
     ORDER BY label ASC`,
    [salonId]
  ));

  return {
    clients: clientRows.map((r: any) => ({ id: r.id, label: r.label })),
    products: productRows.map((r: any) => ({ id: r.id, label: r.label })),
    services: serviceRows.map((r: any) => ({ id: r.id, label: r.label })),
  };
},

};
