import type { DiscountScope, LineItem } from './pricing.engine';

export interface CalculateTotalsBody {
  client_id?: string;
  // When editing an already-saved, partially-paid appointment — lets the
  // engine surface how much of the eWallet/points/referral/membership-wallet
  // usage shown is already locked in from a prior payment on this same
  // booking, rather than being freshly available. See
  // payments.repository.ts::getConsumedBenefitsForAppointment.
  appointment_id?: string;

  serviceRows: LineItem[];
  packageRows: LineItem[];
  productRows: LineItem[];
  membershipRows: LineItem[];

  discountType: 'percentage' | 'flat';
  discountValue: number;
  // Buckets (or "bill") the discount applies to. Omitted by older clients →
  // legacy scope; see ComputeBillTotalsInput.discountAppliesTo.
  discountAppliesTo?: DiscountScope[];

  couponCode?: string;

  // Spin the Wheel reward ticked in Offers & Benefits.
  spinRewardId?: string;

  exCharges: number;
  /** Home Service travel charge; absent for a salon visit. */
  travelCharge?: number;
  tip: number;
  // "Add Tip to Salon" checkbox — see ComputeBillTotalsInput.tipAddedToSalon.
  tipAddedToSalon?: boolean;
  // Per-transaction "no GST this time" override — when false, tax is zero for
  // this bill only; does not touch salon-wide tax settings.
  includeGst: boolean;

  applyEwallet?: boolean;
  eWalletRequested?: number;

  applyMembershipWallet?: boolean;
  // Requested amount to apply — never trusted as-is, always clamped
  // server-side to the client's real combined membership-wallet balance
  // (pricing.service.ts). Omit to default to the full available balance.
  membershipWalletRequested?: number;

  // Percentage/loyalty membership discount.
  applyMembershipDiscount?: boolean;
  // Staff's edit of the discount RATE for this bill (Available Benefits
  // panel) — a percentage, not an amount: "apply this 20% plan at 10% today".
  // Omit to use the plan's own rate, which is what it was before this became
  // editable. Clamped server-side to the plan's rate, so it can only reduce.
  membershipDiscountPercentRequested?: number;
  // Which of the client's several eligible percentage memberships staff
  // actually ticked in Available Benefits — undefined means "every eligible
  // one" (pre-existing callers), an explicit [] means "none ticked yet".
  membershipDiscountIds?: string[];
  // Independent sibling flag for the salon-wide Loyalty discount — stacks
  // additively with applyMembershipDiscount above when both are set.
  applyLoyaltyDiscount?: boolean;

  applyRewardPoints?: boolean;
  rewardPointsToRedeem?: number;

  applyReferralCredit?: boolean;
  referralCreditRequested?: number;
}

export interface CalculateTotalsResponse {
  catalogTotal: number;
  itemDiscountTotal: number;
  subtotal: number;
  manualDiscount: number;
  // Post-tax value the bill discount was computed against — see
  // BillTotalsResult.discountBase. Drives the modal's flat-amount clamp and
  // the "X% of ₹N eligible" hint.
  discountBase: number;
  totalDisc: number;
  taxable: number;
  gstAmount: number;
  taxBreakdown: { name: string; rate: number; amount: number; inclusive: boolean }[];
  // The fully-reduced bill total (Svc Discount, Extra Charges/Tip, Referral
  // Discount, Membership Wallet, eWallet, Reward Points all already applied)
  // — this IS what used to be a separate `effectiveTotal`/"Amount to Pay".
  // There is no longer a distinct "gross bill before redemptions" field.
  grandTotal: number;
  roundOff: number;
  // Raw (unrounded) ceiling for sequentially capping Membership Wallet →
  // eWallet → Reward Points → Referral Credit against what's actually still
  // owed — see pricing.engine.ts's BillTotalsResult doc comment. Never
  // rounded, never shown as its own Sale Summary row.
  preRedemptionTotal: number;
  // Display-only Subtotal with membership-wallet-covered amounts netted out —
  // see pricing.engine.ts's BillTotalsResult doc comment.
  displaySubtotal: number;

  // Per-row GST + taxable base, index-aligned with the serviceRows/packageRows/
  // productRows/membershipRows the caller sent — lets the live sale-building
  // screen show each item's own tax before checkout, matching what the saved
  // sale_items will carry. See pricing.engine.ts's per-row allocation.
  rowTax?: { service: number[]; packages: number[]; product: number[]; membership: number[] };
  rowTaxableAmount?: { service: number[]; packages: number[]; product: number[]; membership: number[] };

  // Per-row membership discount (Discount Balance/Loyalty), index-aligned
  // with serviceRows/productRows — same fill-in-order split already folded
  // into rowTax above, exposed separately so the UI can show "-₹X Membership"
  // against the row it actually reduced instead of only a bill-level total.
  rowMembershipDiscount?: { service: number[]; product: number[] };

  // Per-row membership WALLET coverage — same fill-in-order split (services
  // first, then products) already folded into rowTax above, exposed
  // separately so the UI can show a row's own wallet-covered amount without
  // re-deriving the fill order client-side (which can disagree with this
  // authoritative split once services and products compete for the same
  // balance — see AppointmentModal.tsx's membershipWalletMap).
  rowMembershipWallet?: { service: number[]; product: number[] };

  // Server-clamped amounts actually applied — authoritative, may be lower
  // than what was requested (real balance, coupon rejected, etc).
  appliedEWallet: number;
  appliedMembershipWallet: number;
  appliedRewardPointsValue: number;
  appliedReferralCredit: number;
  // Pre-tax discount actually granted by a percentage/loyalty membership —
  // already reflected inside totalDisc/taxable/grandTotal above, unlike the
  // applied* redemptions which are only subtracted in effectiveTotal.
  appliedMembershipDiscount: number;

  // Referral first-bill-discount eligibility preview (payments.service.ts
  // already computes this server-side at charge time — exposed here so the
  // frontend stops locally guessing at it).
  referralDiscountPreview: number;

  // Non-fatal per-field rejection reasons — the field itself is zeroed out
  // in the totals above rather than failing the whole request.
  couponRejectedReason?: string;
  spinDiscount?: number;
  spinRewardCode?: string;
  /** The reward is already used on this bill, so it can't be changed. */
  spinRewardLocked?: boolean;
  spinRejectedReason?: string;
  referralCreditRejectedReason?: string;

  // Informational only — amounts already consumed by prior payments on
  // appointment_id (if provided), not subtracted from the applied* fields
  // above (those are already correct against current real balances).
  alreadyAppliedThisAppointment?: {
    ewalletUsed: number;
    membershipWalletUsed: number;
    rewardPointsUsed: number;
    referralCreditUsed: number;
  };
}
