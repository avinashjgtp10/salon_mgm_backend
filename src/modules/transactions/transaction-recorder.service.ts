import { salesRepository } from "../sales/sales.repository";
import logger from "../../config/logger";
import { normalizePaymentMethod } from "./payment-method.util";
import { paymentMethodsService } from "../payment-methods/payment-methods.service";
import {
  RecordTransactionInput,
  RecordTransactionResult,
  SaleRecordFailedError,
} from "./transaction.types";

/**
 * The single write path for "a sale happened" — replaces the 4 independent
 * copies that used to live in payments.service.ts, appointments.service.ts
 * (checkout fallback), client-packages.service.ts, and
 * client-memberships.service.ts. Every one of those had its own subtly
 * different payment_method normalization (or none at all), which is why
 * ~300 real paid appointments never got a sales row: the raw frontend label
 * ("Cash+Card", "eWallet", ...) hit sales_payment_method_check directly and
 * failed, silently, inside a try/catch.
 */
export async function recordTransaction(input: RecordTransactionInput): Promise<RecordTransactionResult> {
  // Idempotency: never create a SECOND sale row for the same appointment —
  // but an existing one is refreshed to the current bill rather than left
  // frozen at whatever it was when first created. Without this, editing a
  // paid appointment and collecting the difference left Sales Summary,
  // Client History's Sales list, and invoice reprint all showing the stale
  // original total/items forever, even though the appointment itself was
  // correctly updated.
  if (input.appointment_id) {
    const existing = await salesRepository.findByAppointmentId(input.appointment_id);
    if (existing) {
      const updated = await salesRepository.update(existing.id, {
        discount_amount: input.discount_amount != null ? String(input.discount_amount) : undefined,
        tax_amount:      input.tax_amount      != null ? String(input.tax_amount)      : undefined,
        tip_amount:      input.tip_amount      != null ? String(input.tip_amount)      : undefined,
        tip_added_to_salon: input.tip_added_to_salon,
        tip_breakdown:   input.tip_breakdown,
        ex_charges:      input.ex_charges      != null ? String(input.ex_charges)      : undefined,
        travel_charge:   input.travel_charge   != null ? String(input.travel_charge)   : undefined,
        // Previously frozen at whatever a paid appointment's coupon/discount
        // was when its sale row was FIRST created — editing/topping-up an
        // already-paid appointment (e.g. a new coupon applied on the top-up)
        // never updated it. Re-passed here every time, same as the fields above.
        coupon_code:      input.coupon_code,
        discount_percent: input.discount_percent != null ? String(input.discount_percent) : undefined,
        discount_type:    input.discount_type,
        manual_discount_amount:   input.manual_discount_amount   != null ? String(input.manual_discount_amount)   : undefined,
        coupon_id:                input.coupon_id,
        coupon_discount_amount:   input.coupon_discount_amount   != null ? String(input.coupon_discount_amount)   : undefined,
        coupon_discount_type:     input.coupon_discount_type,
        referral_discount_amount: input.referral_discount_amount != null ? String(input.referral_discount_amount) : undefined,
        referral_id:              input.referral_id,
        referral_source:          input.referral_source,
        items: input.items.map((item) => ({
          item_type: item.item_type,
          item_id: item.item_id,
          staff_id: item.staff_id,
          co_staff_ids: item.co_staff_ids,
          staff_shares: item.staff_shares,
          name: item.name,
          quantity: item.quantity,
          unit_price: String(item.unit_price),
          discount_amount: item.discount_amount != null ? String(item.discount_amount) : undefined,
          tax_amount: item.tax_amount != null ? String(item.tax_amount) : undefined,
          taxable_amount: item.taxable_amount != null ? String(item.taxable_amount) : undefined,
        })),
      }, input.updated_by ?? input.created_by ?? null, input.stock_shortfall);
      const items = await salesRepository.findItemsBySaleId(updated.id);
      const enriched = await salesRepository.findById(updated.id);
      return { sale: enriched ?? updated, items, wasIdempotentReuse: true };
    }
  }

  const customNames = await paymentMethodsService.nameMap(input.salon_id);
  const { method, reference } = normalizePaymentMethod(input.payment_label, input.split_details, input.source_amounts, customNames);

  try {
    const sale = await salesRepository.create(
      {
        salon_id: input.salon_id,
        client_id: input.client_id,
        appointment_id: input.appointment_id,
        staff_id: input.staff_id,
        status: "completed",
        discount_amount: input.discount_amount != null ? String(input.discount_amount) : undefined,
        tax_amount: input.tax_amount != null ? String(input.tax_amount) : undefined,
        tip_amount: input.tip_amount != null ? String(input.tip_amount) : undefined,
        tip_added_to_salon: input.tip_added_to_salon,
        tip_breakdown: input.tip_breakdown,
        ex_charges: input.ex_charges != null ? String(input.ex_charges) : undefined,
        travel_charge: input.travel_charge != null ? String(input.travel_charge) : undefined,
        payment_method: method,
        payment_reference: reference,
        notes: input.notes,
        created_at: input.created_at,
        coupon_code: input.coupon_code,
        discount_percent: input.discount_percent != null ? String(input.discount_percent) : undefined,
        discount_type: input.discount_type,
        manual_discount_amount:   input.manual_discount_amount   != null ? String(input.manual_discount_amount)   : undefined,
        coupon_id:                input.coupon_id,
        coupon_discount_amount:   input.coupon_discount_amount   != null ? String(input.coupon_discount_amount)   : undefined,
        coupon_discount_type:     input.coupon_discount_type,
        referral_discount_amount: input.referral_discount_amount != null ? String(input.referral_discount_amount) : undefined,
        referral_id:              input.referral_id,
        referral_source:          input.referral_source,
        items: input.items.map((item) => ({
          item_type: item.item_type,
          item_id: item.item_id,
          staff_id: item.staff_id,
          co_staff_ids: item.co_staff_ids,
          staff_shares: item.staff_shares,
          name: item.name,
          quantity: item.quantity,
          unit_price: String(item.unit_price),
          discount_amount: item.discount_amount != null ? String(item.discount_amount) : undefined,
          tax_amount: item.tax_amount != null ? String(item.tax_amount) : undefined,
          taxable_amount: item.taxable_amount != null ? String(item.taxable_amount) : undefined,
        })),
      },
      input.created_by ?? null
    );

    const items = await salesRepository.findItemsBySaleId(sale.id);
    const enriched = await salesRepository.findById(sale.id);
    return { sale: enriched ?? sale, items, wasIdempotentReuse: false };
  } catch (err) {
    // "Not enough stock" is for the person at the till: passed on as it is.
    if ((err as any)?.code === "INSUFFICIENT_STOCK") throw err;
    logger.error("[SALE_RECORD_FAILED] recordTransaction insert failed", {
      origin: input.origin,
      appointment_id: input.appointment_id,
      salon_id: input.salon_id,
      payment_label: input.payment_label,
      error: err,
    });
    throw new SaleRecordFailedError(input.origin, err);
  }
}
