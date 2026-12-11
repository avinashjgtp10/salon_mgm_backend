import type { Sale, SaleItem, SaleItemType, TipBreakdownEntry } from "../sales/sales.types";

export type TransactionOrigin =
  | "calendar_checkout"
  | "quick_sell"
  | "package_purchase"
  | "membership_purchase";

export interface TransactionItemInput {
  item_type: SaleItemType;
  item_id?: string;
  staff_id?: string;
  /** Extra staff sharing a service line. */
  co_staff_ids?: string[];
  /** Their percentages ({ staffId: percent }); empty means an equal split. */
  staff_shares?: Record<string, number> | null;
  name: string;
  quantity: number;
  unit_price: number;
  discount_amount?: number;
  /** This item's own GST, computed by pricing.engine.ts's per-row allocation (see rowTax on BillTotalsResult) — distinct from the whole sale's tax_amount below. */
  tax_amount?: number;
  /** This item's own post-discount/post-wallet base that tax_amount was computed on. */
  taxable_amount?: number;
}

export interface RecordTransactionInput {
  /** Who is saving an edit of an existing sale; shown on the stock rows it writes. */
  updated_by?: string | null;
  /** "clamp" when money has already been taken, so the sale must be recorded even if stock has run out. */
  stock_shortfall?: "reject" | "clamp";
  salon_id: string;
  client_id?: string;
  appointment_id?: string;
  staff_id?: string;
  origin: TransactionOrigin;
  items: TransactionItemInput[];
  /** Raw, as captured from the UI — normalization happens inside recordTransaction, not by the caller. */
  payment_label: string;
  /** Method -> amount, when the payment was split across more than one method. */
  split_details?: Record<string, number>;
  /**
   * ₹ of this transaction actually offset by an already-purchased Package's
   * sessions / a Membership's wallet+discount benefit — computed by the
   * caller from real catalog/ledger amounts, never from the frontend's own
   * payment_label. Folded into payment_method/payment_reference by
   * normalizePaymentMethod() so reports show "Package"/"Membership"/
   * "Package + Cash" instead of silently mislabeling these as wallet/cash.
   */
  source_amounts?: { package?: number; membership?: number };
  discount_amount?: number;
  /** Must be pre-computed by the caller — tax rules differ enough by origin that this function does not recompute it. */
  tax_amount?: number;
  /** Passes through to staff, not the salon — stored but never counted
   *  toward sales.total_amount (revenue). Unlike ex_charges, there is no
   *  toggle that folds it in; the exclusion is unconditional. */
  tip_amount?: number;
  /** Formerly the "Add Tip to Salon" checkbox's stored value — that control
   *  has been removed and tip_amount is now always excluded from revenue
   *  regardless of this flag. Kept on the type/stored for historical rows
   *  only; no longer read anywhere to affect a total. */
  tip_added_to_salon?: boolean;
  /** Optional per-staff split of tip_amount — see TipBreakdownEntry. */
  tip_breakdown?: TipBreakdownEntry[] | null;
  /** A client-facing surcharge the business keeps — unlike tip_amount, this DOES count as revenue. */
  ex_charges?: number;
  /** Home Service travel charge; counts as revenue, like ex_charges. */
  travel_charge?: number;
  coupon_code?: string;
  discount_percent?: number;
  discount_type?: string;
  /** Bill-level "Service/Bill Discount" alone, excluding coupon/referral/membership. */
  manual_discount_amount?: number;
  /** Real coupons.id, resolved server-side by looking up coupon_code — never trusted from the frontend. */
  coupon_id?: string;
  coupon_discount_amount?: number;
  coupon_discount_type?: string;
  referral_discount_amount?: number;
  /** The referring client's id (clients.id), when referral_discount_amount > 0. */
  referral_id?: string;
  referral_source?: string;
  notes?: string;
  created_at?: string;
  created_by?: string | null;
}

export interface RecordTransactionResult {
  sale: Sale;
  items: SaleItem[];
  /** True if an existing sale for this appointment_id was found and reused instead of creating a new one. */
  wasIdempotentReuse: boolean;
}

export class SaleRecordFailedError extends Error {
  constructor(public readonly origin: TransactionOrigin, public readonly cause: unknown) {
    super(`[SALE_RECORD_FAILED] Failed to record transaction for origin=${origin}: ${(cause as any)?.message ?? cause}`);
    this.name = "SaleRecordFailedError";
  }
}

export class UnrecognizedPaymentMethodError extends Error {
  constructor(public readonly label: string) {
    super(`[UNRECOGNIZED_PAYMENT_METHOD] Cannot record a transaction with unrecognized payment label: "${label}"`);
    this.name = "UnrecognizedPaymentMethodError";
  }
}
