import {
  computeBillTotals, rowsTotal, BucketAmounts, LineItem,
  allocateMembershipDiscount, round2,
} from './pricing.engine';
import { membershipsRepository } from '../memberships/memberships.repository';
import type { MembershipAppliesTo } from '../memberships/memberships.types';
import { getActiveTaxes } from '../settings/tax.util';
import { ewalletRepository } from '../ewallet/ewallet.repository';
import { rewardPointsRepository } from '../reward-points/reward-points.repository';
import { referralRepository } from '../referral/referral.repository';
import { clientMembershipsRepository, resolveCategoryRestriction, resolveItemRestriction } from '../client-memberships/client-memberships.repository';
import { clientsRepository } from '../clients/clients.repository';
import { paymentsRepository } from '../payments/payments.repository';
import { couponsService } from '../coupons/coupons.service';
import { spinRedemption } from '../spin-wheel/spin-wheel.redemption';
import { toBillLines } from '../spin-wheel/spin-wheel.calc';
import { AppError } from '../../middleware/error.middleware';
import { CalculateTotalsBody, CalculateTotalsResponse } from './pricing.types';
import { getBillRoundingUnit } from "../../config/currency";

// Read-only mirror of AppointmentModal.tsx's membershipWalletMap allocation
// — NOT the same code path as payments.service.ts's deductWalletForBooking,
// which actually WRITES to membership_usage_log. This never touches the
// database: it only exists so the live preview can show the correct
// service/product split for tax purposes before checkout, without deducting
// anything. The real deduction still happens exactly once, at actual charge
// time, in payments.service.ts.
// Optional narrowing of appliesTo to specific categories — empty/null means
// unrestricted, preserving today's behavior for every plan that doesn't use
// this feature.
function matchesCategoryRestriction(row: LineItem, categoryIds: string[] | null, itemIds: string[] | null = []): boolean {
  if (!categoryIds?.length && !itemIds?.length) return true;
  return (!!categoryIds?.length && !!row.categoryId && categoryIds.includes(row.categoryId))
      || (!!itemIds?.length && !!row.itemId && itemIds.includes(row.itemId));
}

// Total ₹ value a bucket's rows are actually eligible to have the wallet
// applied against — same eligibility filter (package-covered services
// excluded, category/item restriction) used by the fill allocation below.
function eligibleWalletTotal(rows: LineItem[], skipPackageRows: boolean, categoryIds: string[] | null, itemIds: string[] | null = []): number {
  return rows.reduce((sum, row) => {
    if (skipPackageRows && row.isPackageService) return sum;
    if (!matchesCategoryRestriction(row, categoryIds, itemIds)) return sum;
    const rowTotal = row.total ?? row.price * (row.qty || 1);
    return rowTotal > 0 ? sum + rowTotal : sum;
  }, 0);
}

function splitMembershipWalletUsage(
  serviceRows: LineItem[],
  productRows: LineItem[],
  requestedAmount: number,
  coversServices: boolean,
  coversProducts: boolean,
  serviceCategoryIds: string[] | null = [],
  productCategoryIds: string[] | null = [],
  serviceItemIds: string[] | null = [],
  productItemIds: string[] | null = [],
): { serviceWalletUsed: number; productWalletUsed: number; totalWalletUsed: number } {
  const requested = Math.max(0, requestedAmount);
  const serviceEligible = coversServices ? eligibleWalletTotal(serviceRows, true, serviceCategoryIds, serviceItemIds) : 0;
  const productEligible = coversProducts ? eligibleWalletTotal(productRows, false, productCategoryIds, productItemIds) : 0;
  const combinedEligible = serviceEligible + productEligible;
  if (combinedEligible <= 0 || requested <= 0) {
    return { serviceWalletUsed: 0, productWalletUsed: 0, totalWalletUsed: 0 };
  }

  // Proportional split — the wallet covers the SAME percentage of both
  // service and product value, rather than fully draining one bucket before
  // touching the other. Used to be strict "services first" priority, which
  // could zero out a product's coverage entirely just because an unrelated
  // service also competed for the same shared balance (see
  // allocateMembershipDiscount for the matching rework on the discount side).
  // ratio is always exactly 1 when the balance covers everyone, same result
  // as before this rework for that common case.
  const ratio = Math.min(1, requested / combinedEligible);
  const serviceWalletUsed = round2(serviceEligible * ratio);
  const productWalletUsed = round2(productEligible * ratio);
  return { serviceWalletUsed, productWalletUsed, totalWalletUsed: round2(serviceWalletUsed + productWalletUsed) };
}

// Per-row form of the same fill-in-order allocation used within a single
// bucket — returns how much wallet each individual row absorbed, so the
// per-row tax preview can exclude the wallet-covered portion of a row from
// its taxable base (same as checkout does via payments.service.ts's
// walletUsedByItem). `totalWallet` here is that bucket's OWN proportional
// share from splitMembershipWalletUsage above (not the full requested
// amount), so within a bucket, earlier rows still fill first — only the
// cross-bucket (service vs product) split is proportional now.
function allocateWalletPerRow(
  rows: LineItem[], totalWallet: number, skipPackageRows: boolean,
  categoryIds: string[] | null = [],
  itemIds: string[] | null = [],
): number[] {
  let remaining = Math.max(0, totalWallet);
  return rows.map((row) => {
    if ((skipPackageRows && row.isPackageService) || remaining <= 0) return 0;
    if (!matchesCategoryRestriction(row, categoryIds, itemIds)) return 0;
    const rowTotal = row.total ?? row.price * (row.qty || 1);
    if (rowTotal <= 0) return 0;
    const used = Math.min(remaining, rowTotal);
    remaining -= used;
    return used;
  });
}

export interface MembershipDiscountPreview {
  total: number;
  /** Index-aligned with the serviceRows/productRows this was resolved against. */
  serviceDiscounts: number[];
  productDiscounts: number[];
}

// Resolves how much discount a client's percentage membership — or, failing
// that, an unlocked salon-wide loyalty plan — would grant on these rows, AND
// which specific rows it lands on. Read-only: the balance is only actually
// decremented at charge time, by payments.service.ts's applyMembershipDiscountForBooking
// — but both call the shared allocateMembershipDiscount so the two can never
// disagree about which rows got how much.
export async function resolveMembershipDiscount(
  salonId: string,
  clientId: string,
  serviceRows: LineItem[],
  productRows: LineItem[],
  applyPercentage: boolean,
  applyLoyalty: boolean,
  // Staff's edit of the discount RATE for this bill, from the Available
  // Benefits panel — e.g. a 20% plan applied at 10%, or at 30%, just this
  // once. It replaces the plan's own percentage and nothing else: the eligible
  // rows, the restrictions and the discount balance all still decide the rest.
  // null/undefined (the normal case) means "use the plan's own %".
  //
  // It may go ABOVE the plan's rate — that's a deliberate goodwill gesture,
  // same as the manual bill discount — but two hard limits still hold, and
  // both are the allocator's, not this function's: no row can be discounted
  // past its own value (the rate is capped at 100%), and a discount-balance
  // plan still can't hand out more than it has left, so a raised rate just
  // drains the pool faster and then stops. A validity plan has no pool, so
  // there the rate is the only limit.
  //
  // It does NOT touch the Loyalty discount, which is a separate plan behind
  // its own card with its own rate.
  requestedPercent?: number | null,
  // Which of the client's several eligible percentage memberships staff
  // actually ticked in Available Benefits — undefined/null means "every
  // eligible one" (the old all-or-nothing behavior, kept for callers that
  // predate per-membership selection). An explicit empty array means "none
  // ticked yet", which must return the same as applyPercentage=false, not
  // silently fall back to "all".
  selectedMembershipIds?: string[] | null,
): Promise<MembershipDiscountPreview> {
  const empty = (): MembershipDiscountPreview => ({
    total: 0,
    serviceDiscounts: serviceRows.map(() => 0),
    productDiscounts: productRows.map(() => 0),
  });

  // Service rows in order, then product rows — either zeroed out per the
  // plan's applies_to setting. Package-covered service rows are already ₹0 so
  // they fall out naturally (allocateMembershipDiscount skips non-positive
  // amounts). Combining into one ordered list mirrors the exact fill order
  // the real ledger-writing deduction uses, so a balance that runs out
  // mid-bill runs out at the identical row in both the preview and the charge.
  const allocate = (
    percent: number, balance: number, appliesTo: MembershipAppliesTo,
    serviceCategoryIds: string[], productCategoryIds: string[],
    serviceIds: string[] = [], productIds: string[] = [],
  ): MembershipDiscountPreview => {
    const covers = (r: LineItem, categoryIds: string[], itemIds: string[]) => {
      if (!categoryIds.length && !itemIds.length) return true;
      return (!!r.categoryId && categoryIds.includes(r.categoryId)) || (!!r.itemId && itemIds.includes(r.itemId));
    };
    const serviceAmounts = appliesTo === 'products'
      ? serviceRows.map(() => 0)
      : serviceRows.map((r) => (r.isPackageService || !covers(r, serviceCategoryIds, serviceIds) ? 0 : (r.total ?? r.price * (r.qty || 1))));
    const productAmounts = appliesTo === 'services'
      ? productRows.map(() => 0)
      : productRows.map((r) => (!covers(r, productCategoryIds, productIds) ? 0 : (r.total ?? r.price * (r.qty || 1))));
    const { total, discounts } = allocateMembershipDiscount([...serviceAmounts, ...productAmounts], percent, balance);
    return {
      total,
      serviceDiscounts: discounts.slice(0, serviceRows.length),
      productDiscounts: discounts.slice(serviceRows.length),
    };
  };

  // Discount Balance and Loyalty are independently toggled by staff and
  // stack additively when both are on — see applyMembershipDiscountForBooking
  // (payments.service.ts) for the same contract at actual charge time. Each
  // source's % is computed off the SAME original line amount, not chained.
  // Independent lookups (different tables, neither reads the other's result)
  // — resolved in parallel when both are toggled on, instead of one after
  // the other.
  const [allPercentageMemberships, loyalty] = await Promise.all([
    applyPercentage ? clientMembershipsRepository.findAllActivePercentageForClient(clientId, salonId) : Promise.resolve([]),
    applyLoyalty ? membershipsRepository.findLoyaltyEligibility(clientId, salonId) : Promise.resolve(null),
  ]);
  // Narrow to just what staff ticked, when the caller tells us — an explicit
  // [] here (nothing ticked yet) must yield no memberships, not "all of them".
  const percentageMemberships = selectedMembershipIds
    ? allPercentageMemberships.filter((m) => selectedMembershipIds.includes(m.id))
    : allPercentageMemberships;

  const previews: MembershipDiscountPreview[] = [];

  // Every SELECTED percentage membership applies at once, each only to the
  // rows its own applicable-services restriction actually covers — a client
  // with "Hair Cut only" AND "Facial only" memberships gets both discounts
  // when both are ticked, not whichever one used to win a single-membership
  // pick. Overlapping restrictions stack additively on a shared row, same as
  // percentage + loyalty already do below; that's an accepted tradeoff of
  // this model, not new here. The staff-edited rate (requestedPercent) only
  // ever overrides ONE plan's rate unambiguously when there's exactly one
  // selected membership — with several stacking at once, each keeps its own
  // plan rate instead.
  for (const percentageMembership of percentageMemberships) {
    const planPercent = percentageMembership.discountPercent ?? 0;
    // Validity model: nothing is consumed, so there is no pool to bound the
    // allocation — same uncapped treatment loyalty already gets below. The
    // membership's expiry is what ends it, and that's enforced upstream in
    // findAllActivePercentageForClient (an expired one isn't returned at all).
    const planBalance = percentageMembership.benefitType === 'validity'
      ? Infinity
      : percentageMembership.discountBalanceRemaining;
    previews.push(allocate(
      // Staff's rate for this bill, or the plan's own when they haven't set
      // one. 100% is the ceiling because that's a full write-off of the line;
      // allocateMembershipDiscount clamps there too, so anything higher would
      // silently mean the same thing.
      (percentageMemberships.length === 1 && requestedPercent !== null && requestedPercent !== undefined)
        ? Math.max(0, Math.min(100, requestedPercent))
        : planPercent,
      planBalance,
      percentageMembership.appliesTo,
      percentageMembership.serviceCategoryIds,
      percentageMembership.productCategoryIds,
      percentageMembership.serviceIds,
      percentageMembership.productIds,
    ));
  }

  // Loyalty is uncapped once unlocked, so there is no balance to bound it.
  // Its rate is its own — the Membership Discount card's editable % belongs
  // to the percentage plan above and must not silently re-rate this one.
  if (loyalty?.eligible) {
    previews.push(allocate(
      loyalty.discountPercent, Infinity, loyalty.appliesTo,
      loyalty.serviceCategoryIds, loyalty.productCategoryIds,
      loyalty.serviceIds, loyalty.productIds,
    ));
  }

  if (!previews.length) return empty();
  if (previews.length === 1) return previews[0];

  return {
    total: previews.reduce((s, p) => s + p.total, 0),
    serviceDiscounts: serviceRows.map((_, i) => previews.reduce((s, p) => s + p.serviceDiscounts[i], 0)),
    productDiscounts: productRows.map((_, i) => previews.reduce((s, p) => s + p.productDiscounts[i], 0)),
  };
}

export const pricingService = {
  async calculateTotals(salonId: string, body: CalculateTotalsBody): Promise<CalculateTotalsResponse> {
    // The frontend sends serviceRows/productRows as its own ServiceItem[]/
    // ProductItem[] row shapes, which carry the real catalog id under
    // service_id/productId (inconsistent casing between the two, not
    // itemId) — normalize once here so every consumer below can filter by a
    // single itemId field, mirroring how categoryId already arrives
    // pre-populated on these rows. Every remaining use of
    // body.serviceRows/body.productRows in this function must go through
    // these normalized consts instead, or itemId silently goes missing for
    // whichever site skips it.
    //
    // A row a client just picked from the catalog but hasn't saved yet only
    // has the catalog id under the row's own `id` field — ServiceRow.tsx's
    // selectService() writes `onChange(row.tempId, "id", service.id)`, never
    // service_id (that field is only populated once the appointment is
    // saved and reloaded — see useAppointment.ts's svcTypeId/product_id,
    // which fall back to row.id/p.id the same way). Without this fallback,
    // an item-restricted membership (serviceIds/productIds, as opposed to a
    // whole-category restriction) never matched ANY row on a bill that
    // hadn't been saved+reloaded yet — the live Quick Sale/Calendar preview
    // showed the benefit as not applying even though the real charge (which
    // reads the saved appointment's already-normalized service_id) would
    // have applied it correctly.
    const serviceRows: LineItem[] = (body.serviceRows ?? []).map((r: any) => ({ ...r, itemId: r.itemId ?? r.service_id ?? r.id }));
    const productRows: LineItem[] = (body.productRows ?? []).map((r: any) => ({ ...r, itemId: r.itemId ?? r.productId ?? r.id }));
    const actualAmounts: BucketAmounts = {
      service: rowsTotal(serviceRows),
      packages: rowsTotal(body.packageRows ?? []),
      product: rowsTotal(productRows),
      membership: rowsTotal(body.membershipRows ?? []),
    };
    const rawSubtotal = actualAmounts.service + actualAmounts.packages + actualAmounts.product + actualAmounts.membership;

    // ── Coupon: validated server-side, never trust a pre-computed ₹ amount ──
    let couponDiscount = 0;
    let couponRejectedReason: string | undefined;
    if (body.couponCode) {
      try {
        const result = await couponsService.validate({ code: body.couponCode, orderAmount: rawSubtotal, salonId });
        couponDiscount = result.discountAmount;
      } catch (err: any) {
        // Human-readable message first (e.g. "Minimum order amount of ₹500
        // required for this coupon") — previously this preferred err.code
        // (e.g. "MIN_ORDER_NOT_MET"), and the frontend never read this field
        // at all, so a coupon silently losing validity (crossing a min/max
        // order-amount threshold, expiring, hitting its usage limit) as the
        // bill changed showed no explanation whatsoever: couponDiscount just
        // dropped to 0 and the Coupon/Total Discount row quietly vanished.
        couponRejectedReason = err instanceof AppError ? (err.message ?? err.code) : 'Could not validate coupon';
      }
    }

    // Spin the Wheel reward: worked out server-side and added to the coupon channel (pre-tax).
    const spin = await spinRedemption.preview(salonId, {
      appointmentId: body.appointment_id,
      clientId: body.client_id,
      entryId: body.spinRewardId,
      bill: {
        // The catalog id, under whichever name a saved or freshly picked row carries it.
        services: toBillLines(body.serviceRows, ['service_id', 'serviceId', 'itemId', 'id']),
        products: toBillLines(body.productRows, ['productId', 'product_id', 'itemId', 'id']),
        packages: toBillLines(body.packageRows, ['packageId', 'package_id', 'itemId', 'id']),
        memberships: toBillLines(body.membershipRows, ['membershipId', 'membership_id', 'itemId', 'id']),
      },
    });
    // A reopened bill sends the saved code back as a coupon; it is the same discount.
    if (spin.locked && body.couponCode === spin.code) { couponDiscount = 0; couponRejectedReason = undefined; }
    const spinDiscount = Math.min(spin.amount, Math.max(0, rawSubtotal - couponDiscount));
    couponDiscount += spinDiscount;

    // ── Sequential benefit preview ───────────────────────────────────────────
    // Membership wallet / eWallet / reward points / referral credit used to
    // each be previewed independently, capped only against their OWN balance
    // — never against how much of the bill was actually still left after the
    // others. That let the preview show a combined value that could vastly
    // exceed the bill (e.g. membership alone fully covers it, but eWallet and
    // reward points still showed as fully applied on top) — and since
    // payments.service.ts's real charge-time logic now caps sequentially too
    // (same order: Membership, eWallet, Reward Points, Referral), this preview
    // has to match or it would mislead staff about what's about to happen.
    // The ceiling here uses the same discount/tax/exCharges/tip as the real
    // grand total but without any wallet-coverage tax exclusion (that
    // exclusion only ever shifts the GST portion, not the whole bill, so this
    // is a safe, slightly conservative estimate) — recomputed exactly below
    // once every applied amount is known.
    // ── Membership discount (percentage / loyalty) ─────────────────────────
    // Unlike every benefit below, this is a PRE-TAX price reduction, so it has
    // to be resolved before the ceiling is computed — it changes the taxable
    // base and therefore the grand total the redemptions get capped against.
    // Membership discount and referral-eligibility below don't read each
    // other's output — resolved via Promise.all instead of two sequential
    // awaits, mirroring the reward-points block's existing Promise.all further
    // down in this same function.
    const zeroDiscountPreview = {
      total: 0,
      serviceDiscounts: serviceRows.map(() => 0),
      productDiscounts: productRows.map(() => 0),
    };
    const [membershipDiscountResult, referralDiscountPreview] = await Promise.all([
      (async () => {
        if (!((body.applyMembershipDiscount || body.applyLoyaltyDiscount) && body.client_id)) return zeroDiscountPreview;
        try {
          return await resolveMembershipDiscount(
            salonId, body.client_id, serviceRows, productRows,
            !!body.applyMembershipDiscount, !!body.applyLoyaltyDiscount,
            body.membershipDiscountPercentRequested,
            body.membershipDiscountIds,
          );
        } catch {
          return zeroDiscountPreview; // non-fatal — preview simply shows no discount
        }
      })(),
      // ── Referral first-bill discount eligibility preview — mirrors
      // payments.service.ts's charge-time logic exactly, but read-only (no
      // ledger writes, no markRefereeRewarded — those only happen at actual
      // payment time). Only applies on the first-ever payment for this
      // appointment, so an appointment_id with prior payments is disqualified.
      // Resolved here, before the preliminary ceiling call below, because it's
      // now part of the same waterfall the ceiling needs to already reflect
      // (Referral Discount is applied before Membership Wallet/eWallet/Reward
      // Points, per pricing.engine.ts's computeBillTotals).
      (async (): Promise<number> => {
        if (!body.client_id) return 0;
        try {
          const existingPaid = body.appointment_id
            ? await paymentsRepository.getTotalPaidForAppointment(body.appointment_id)
            : 0;
          if (existingPaid !== 0) return 0;
          const client = await clientsRepository.findById(body.client_id, salonId);
          if (!client?.referred_by_client_id || client.referral_referee_rewarded) return 0;
          const refConfig = await referralRepository.getConfig(salonId);
          if (refConfig.active && refConfig.referee_reward_amount > 0 && rawSubtotal >= refConfig.min_bill_amount) {
            return Math.min(refConfig.referee_reward_amount, rawSubtotal);
          }
          return 0;
        } catch {
          return 0; // non-fatal — preview omits the hint rather than failing
        }
      })(),
    ]);
    const appliedMembershipDiscount = membershipDiscountResult.total;
    const membershipServiceDiscounts = membershipDiscountResult.serviceDiscounts;
    const membershipProductDiscounts = membershipDiscountResult.productDiscounts;
    const membershipServiceDiscountUsed = membershipServiceDiscounts.reduce((s, v) => s + v, 0);
    const membershipProductDiscountUsed = membershipProductDiscounts.reduce((s, v) => s + v, 0);

    // Fetched once and reused for both the preliminary and final
    // computeBillTotals calls below — nothing in this request mutates tax
    // config in between, so a second identical getActiveTaxes(salonId) call
    // (previously right before the final computeBillTotals) was pure waste.
    const taxes = body.includeGst ? await getActiveTaxes(salonId).catch(() => []) : [];
    const preliminaryTotals = computeBillTotals({
      actualAmounts,
      discountType: body.discountType,
      discountValue: body.discountValue,
      discountAppliesTo: body.discountAppliesTo,
      couponDiscount,
      membershipDiscountAmount: appliedMembershipDiscount,
      membershipServiceDiscountUsed,
      membershipProductDiscountUsed,
      referralDiscount: referralDiscountPreview,
      taxes,
      exCharges: body.exCharges ?? 0,
      travelCharge: body.travelCharge ?? 0,
      tip: body.tip ?? 0,
      tipAddedToSalon: !!body.tipAddedToSalon,
      roundSubtotalBeforeDiscount: false,
      roundingUnit: await getBillRoundingUnit(salonId),
    });
    // Ceiling for the sequential Membership Wallet → eWallet → Reward Points →
    // Referral Credit capping below — rooted in the raw pre-redemption total,
    // NOT grandTotal (which now already has those redemptions subtracted and
    // would double-count if used as the ceiling here).
    let remaining = preliminaryTotals.preRedemptionTotal;

    // ── Membership wallet: read-only balance preview, no deduction ─────────
    // Mirrors payments.service.ts's own eligibility gate (applies_to) and the
    // frontend's row-by-row allocation, so the preview's service/product
    // split — and therefore the tax it implies — matches what checkout will
    // actually charge.
    let appliedMembershipWallet = 0;
    let membershipServiceWalletUsed = 0;
    let membershipProductWalletUsed = 0;
    let membershipServiceCategoryIds: string[] | null = [];
    let membershipProductCategoryIds: string[] | null = [];
    let membershipServiceItemIds: string[] | null = [];
    let membershipProductItemIds: string[] | null = [];
    if (body.applyMembershipWallet && body.client_id && remaining > 0) {
      try {
        const memberships = await clientMembershipsRepository.findAllActiveWithBalanceForClient(body.client_id, salonId);
        const totalBalance = memberships.reduce((s, m) => s + (Number(m.membershipWalletBalance) || 0), 0);
        const withBalance = memberships.filter((m) => Number(m.membershipWalletBalance) > 0);
        const coversServices = withBalance.some((m) => m.appliesTo !== 'products');
        const coversProducts = withBalance.some((m) => m.appliesTo !== 'services');
        membershipServiceCategoryIds = coversServices ? resolveCategoryRestriction(withBalance, 'service') : [];
        membershipProductCategoryIds = coversProducts ? resolveCategoryRestriction(withBalance, 'product') : [];
        membershipServiceItemIds = coversServices ? resolveItemRestriction(withBalance, 'service') : [];
        membershipProductItemIds = coversProducts ? resolveItemRestriction(withBalance, 'product') : [];
        const requested = Math.min(body.membershipWalletRequested ?? totalBalance, totalBalance, remaining);
        const split = splitMembershipWalletUsage(
          serviceRows, productRows, requested, coversServices, coversProducts,
          membershipServiceCategoryIds, membershipProductCategoryIds,
          membershipServiceItemIds, membershipProductItemIds,
        );
        membershipServiceWalletUsed = split.serviceWalletUsed;
        membershipProductWalletUsed = split.productWalletUsed;
        appliedMembershipWallet = split.totalWalletUsed;
      } catch { /* non-fatal */ }
    }
    remaining = Math.max(0, remaining - appliedMembershipWallet);

    // ── eWallet: clamp requested amount to the client's real balance AND to
    // what's still left on the bill after membership wallet coverage above ──
    let appliedEWallet = 0;
    if (body.applyEwallet && body.client_id && (body.eWalletRequested ?? 0) > 0 && remaining > 0) {
      try {
        const balance = await ewalletRepository.getBalance(body.client_id);
        appliedEWallet = Math.min(body.eWalletRequested ?? 0, balance, remaining);
      } catch { /* non-fatal — treat as unavailable */ }
    }
    remaining = Math.max(0, remaining - appliedEWallet);

    // ── Reward points: clamp requested points to real balance, convert to ₹ ─
    let appliedRewardPointsValue = 0;
    if (body.applyRewardPoints && body.client_id && (body.rewardPointsToRedeem ?? 0) > 0 && remaining > 0) {
      try {
        const [rpConfig, rpBalance] = await Promise.all([
          rewardPointsRepository.getConfig(salonId),
          rewardPointsRepository.getBalance(body.client_id),
        ]);
        let pointsToRedeem = Math.min(body.rewardPointsToRedeem ?? 0, rpBalance);
        if (pointsToRedeem > 0 && rpConfig.redeem_points > 0) {
          let value = (pointsToRedeem / rpConfig.redeem_points) * rpConfig.redeem_value;
          // Same max_redeem_percent-of-preRedemptionTotal cap as
          // payments.service.ts's charge-time logic, so the preview never
          // shows a bigger redemption than checkout will actually allow.
          const percentCap = preliminaryTotals.preRedemptionTotal * (rpConfig.max_redeem_percent / 100);
          const cap = Math.min(remaining, percentCap);
          if (value > cap) {
            // Cap the ₹ value at the lower of what's left / the percent cap,
            // then work backward to how many points that actually costs —
            // floor so this only ever slightly UNDER-redeems in the preview,
            // matching the real charge-time logic.
            pointsToRedeem = Math.floor((cap / rpConfig.redeem_value) * rpConfig.redeem_points);
            value = (pointsToRedeem / rpConfig.redeem_points) * rpConfig.redeem_value;
          }
          appliedRewardPointsValue = value;
        }
      } catch { /* non-fatal */ }
    }
    remaining = Math.max(0, remaining - appliedRewardPointsValue);

    // ── Referral credit: clamp requested ₹ to real balance, to what's still
    // left on the bill, AND to the same max_redeem_percent cap payments.service.ts
    // enforces at charge time, so the preview never shows a bigger redemption
    // than checkout will actually allow ───────────────────────────────────────
    let appliedReferralCredit = 0;
    let referralCreditRejectedReason: string | undefined;
    if (body.applyReferralCredit) {
      if (!body.client_id) {
        referralCreditRejectedReason = 'No client selected';
      } else if ((body.referralCreditRequested ?? 0) > 0 && remaining > 0) {
        try {
          const [referralConfig, balance] = await Promise.all([
            referralRepository.getConfig(salonId),
            referralRepository.getBalance(body.client_id),
          ]);
          if (referralConfig.redeem_enabled) {
            const percentCap = preliminaryTotals.preRedemptionTotal * (referralConfig.max_redeem_percent / 100);
            const cap = Math.min(remaining, percentCap);
            appliedReferralCredit = Math.min(body.referralCreditRequested ?? 0, balance, cap);
          }
        } catch { /* non-fatal */ }
      }
    }
    remaining = Math.max(0, remaining - appliedReferralCredit);

    // ── Tax ──────────────────────────────────────────────────────────────────
    // (already fetched once above, before the preliminary totals — reused here)

    // Per-row wallet coverage (same fill-in-order split as the aggregates
    // above) so each row's tax preview excludes the wallet-covered portion,
    // matching what checkout will actually store per sale_item.
    const svcWalletPerRow = allocateWalletPerRow(serviceRows, membershipServiceWalletUsed, true, membershipServiceCategoryIds, membershipServiceItemIds);
    const prodWalletPerRow = allocateWalletPerRow(productRows, membershipProductWalletUsed, false, membershipProductCategoryIds, membershipProductItemIds);

    const result = computeBillTotals({
      actualAmounts,
      discountType: body.discountType,
      discountValue: body.discountValue,
      discountAppliesTo: body.discountAppliesTo,
      couponDiscount,
      membershipDiscountAmount: appliedMembershipDiscount,
      membershipServiceDiscountUsed,
      membershipProductDiscountUsed,
      referralDiscount: referralDiscountPreview,
      taxes,
      exCharges: body.exCharges ?? 0,
      travelCharge: body.travelCharge ?? 0,
      tip: body.tip ?? 0,
      tipAddedToSalon: !!body.tipAddedToSalon,
      eWalletUsed: appliedEWallet,
      membershipWalletUsed: appliedMembershipWallet,
      membershipServiceWalletUsed,
      membershipProductWalletUsed,
      rewardPointsRedeemedValue: appliedRewardPointsValue,
      referralCreditUsed: appliedReferralCredit,
      // Frontend-matching rounding order (this is the new preview path, not
      // the legacy payments.service.ts call site) — see the doc comment on
      // this flag in pricing.engine.ts.
      roundSubtotalBeforeDiscount: false,
      roundingUnit: await getBillRoundingUnit(salonId),
      rows: {
        service: serviceRows.map((r, i) => ({
          ...r, walletUsed: svcWalletPerRow[i] ?? 0, membershipDiscountUsed: membershipServiceDiscounts[i] ?? 0,
        })),
        packages: body.packageRows ?? [],
        product: productRows.map((r, i) => ({
          ...r, walletUsed: prodWalletPerRow[i] ?? 0, membershipDiscountUsed: membershipProductDiscounts[i] ?? 0,
        })),
        membership: body.membershipRows ?? [],
      },
    });

    let alreadyAppliedThisAppointment: CalculateTotalsResponse['alreadyAppliedThisAppointment'];
    if (body.appointment_id) {
      try {
        const consumed = await paymentsRepository.getConsumedBenefitsForAppointment(body.appointment_id);
        alreadyAppliedThisAppointment = consumed;
      } catch { /* non-fatal — omit if lookup fails */ }
    }

    // result.grandTotal/preRedemptionTotal are the pure revenue figures (tip
    // excluded — matches sales.total_amount, which is what every dashboard/
    // report reads). This preview response feeds the frontend's displayed
    // "Grand Total"/"Amount to Pay" AND what PaymentPanel asks the cashier to
    // collect, so tip is added back on here, display-side only — the actual
    // charge is independently recomputed and capped server-side at checkout
    // (see payments.service.ts's payableCeiling), this is read-only preview.
    const previewTipAmt = body.tip ?? 0;

    return {
      ...result,
      grandTotal: result.grandTotal + previewTipAmt,
      preRedemptionTotal: result.preRedemptionTotal + previewTipAmt,
      rowMembershipDiscount: { service: membershipServiceDiscounts, product: membershipProductDiscounts },
      // Per-row membership WALLET coverage — same fill-in-order split
      // (services first, then products) already baked into rowTax above,
      // exposed separately so the UI can show a row's own wallet-covered
      // amount instead of re-deriving the fill order client-side, which can
      // silently disagree with this authoritative split (e.g. showing a
      // product still "fully covered" after an added service row actually
      // took over that wallet share server-side — see AppointmentModal.tsx's
      // membershipWalletMap).
      rowMembershipWallet: { service: svcWalletPerRow, product: prodWalletPerRow },
      appliedEWallet,
      appliedMembershipWallet,
      appliedRewardPointsValue,
      appliedReferralCredit,
      appliedMembershipDiscount,
      referralDiscountPreview,
      couponRejectedReason,
      spinDiscount,
      spinRewardCode: spin.code,
      spinRewardLocked: spin.locked,
      spinRejectedReason: spin.reason,
      referralCreditRejectedReason,
      alreadyAppliedThisAppointment,
    };
  },
};
