import { Request, Response, NextFunction } from "express";
import { pricingService } from "./pricing.service";
import { sendSuccess } from "../utils/response.util";
import { getSalonId } from "../utils/salon.util";
import { CalculateTotalsBody } from "./pricing.types";
import { normalizeDiscountAppliesTo } from "./pricing.engine";

export const pricingController = {
  async calculateTotals(req: Request, res: Response, next: NextFunction) {
    try {
      const salonId = await getSalonId(req);
      const body = req.body as CalculateTotalsBody;

      const data = await pricingService.calculateTotals(salonId, {
        client_id: body.client_id,
        appointment_id: body.appointment_id,
        serviceRows: body.serviceRows ?? [],
        packageRows: body.packageRows ?? [],
        productRows: body.productRows ?? [],
        membershipRows: body.membershipRows ?? [],
        discountType: body.discountType === 'percentage' ? 'percentage' : 'flat',
        discountValue: Number(body.discountValue) || 0,
        // undefined (older client, field absent) is meaningful here — it
        // selects the legacy scope rather than a bucket set. See
        // normalizeDiscountAppliesTo.
        discountAppliesTo: normalizeDiscountAppliesTo(body.discountAppliesTo),
        couponCode: body.couponCode,
        // Spin the Wheel code on this bill; this object is built field by field, so leaving it out drops the discount.
        spinRewardId: typeof body.spinRewardId === "string" ? body.spinRewardId : undefined,
        exCharges: Number(body.exCharges) || 0,
        travelCharge: Math.max(0, Number(body.travelCharge) || 0),
        tip: Number(body.tip) || 0,
        tipAddedToSalon: !!body.tipAddedToSalon,
        includeGst: body.includeGst !== false,
        applyEwallet: !!body.applyEwallet,
        eWalletRequested: Number(body.eWalletRequested) || 0,
        applyMembershipWallet: !!body.applyMembershipWallet,
        // Was omitted here entirely, so the preview always assumed the client's
        // full wallet balance and over-stated coverage whenever staff capped it.
        membershipWalletRequested: body.membershipWalletRequested !== undefined
          ? Number(body.membershipWalletRequested) || 0
          : undefined,
        applyMembershipDiscount: !!body.applyMembershipDiscount,
        // Same undefined-vs-0 care as membershipWalletRequested above: 0% is a
        // real instruction ("give no membership discount on this bill"), so it
        // must not collapse into "not specified" and quietly restore the
        // plan's full rate.
        membershipDiscountPercentRequested: body.membershipDiscountPercentRequested !== undefined
          ? Number(body.membershipDiscountPercentRequested) || 0
          : undefined,
        // Which specific percentage memberships staff ticked — omitted here
        // meant resolveMembershipDiscount always fell back to "every eligible
        // one", silently re-summing memberships staff never selected.
        membershipDiscountIds: Array.isArray(body.membershipDiscountIds) ? body.membershipDiscountIds : undefined,
        applyLoyaltyDiscount: !!body.applyLoyaltyDiscount,
        applyRewardPoints: !!body.applyRewardPoints,
        rewardPointsToRedeem: Number(body.rewardPointsToRedeem) || 0,
        applyReferralCredit: !!body.applyReferralCredit,
        referralCreditRequested: Number(body.referralCreditRequested) || 0,
      });

      sendSuccess(res, 200, data, "Totals calculated successfully");
    } catch (error) {
      next(error);
    }
  },
};
