// How much each line of a bill can be refunded. Pure functions: no database.
//
// The bill's real charge (money received + still due) is shared across its
// lines in proportion to what each line was charged for. That way coupon, bill
// discount, wallet, round-off and extra charges all reach every line fairly,
// and refunding every line returns exactly what the bill charged.

import { RefundLine, RefundSummary } from "./refunds.types";
import { coStaffOf, lineStaff, percentsFor } from "../commission/sharedService";

export const REFUNDABLE_TYPES = ["service", "product"];

export const round2 = (v: number): number => Math.round((v + Number.EPSILON) * 100) / 100;
/** Refunded quantities can be fractions (a typed part of an item's price). */
const round6 = (v: number): number => Math.round(v * 1_000_000) / 1_000_000;

const num = (v: unknown): number => Number(v) || 0;

export type SaleItemRow = {
    item_type: string;
    item_id?: string | null;
    staff_id?: string | null;
    co_staff_ids?: string[] | null;
    staff_shares?: Record<string, number> | null;
    name: string;
    quantity: unknown;
    unit_price: unknown;
    total_price?: unknown;
    tax_amount?: unknown;
    taxable_amount?: unknown;
};

/** A service on the appointment that a package paid for — the client owes (and can get back) nothing for it. */
export type CoveredService = { service_id?: string | null; price: unknown; quantity?: unknown; qty?: unknown };

export type PriorRefundLine = { line_key: string; quantity: unknown; amount: unknown };

// Built from the line's own content, never from sale_items.id: those rows are
// re-inserted whenever the sale is rewritten.
// Extra staff are added only when there are any, so keys saved by earlier refunds still match.
export const lineKey = (i: SaleItemRow): string => {
    const shared = coStaffOf(i);
    return [i.item_type, i.item_id ?? "", i.name, num(i.unit_price).toFixed(2), i.staff_id ?? "", ...(shared.length ? [shared.join(",")] : [])].join("|");
};

/**
 * Identical sale rows are refunded as one line even when their staff percentages differ (the key leaves percentages
 * out, so the SQL in refunds.netPool.ts stays the same). The merged line carries their average, weighted by value.
 */
function mergedShares(items: SaleItemRow[]): Record<string, number> | null {
    const staff = lineStaff(items[0]);
    const typed = items.map((i) => percentsFor(i.staff_shares, staff));
    if (!typed.some(Boolean)) return null;
    const weights = items.map((i) => num(i.total_price));
    const total = weights.reduce((s, w) => s + w, 0);
    return Object.fromEntries(staff.map((id, n) => [id, items.reduce(
        (sum, _, k) => sum + (typed[k]?.[n] ?? 100 / staff.length) * (total > 0 ? weights[k] / total : 1 / items.length), 0)]));
}

/** Share of the bill's tax that was added on top of prices (the rest was already inside them). */
export function exclusiveTaxShare(taxBreakdown: unknown): number {
    const rows = Array.isArray(taxBreakdown) ? taxBreakdown : [];
    const total = rows.reduce((s: number, r: any) => s + num(r?.amount), 0);
    if (total <= 0) return 1;
    return rows.filter((r: any) => !r?.inclusive).reduce((s: number, r: any) => s + num(r?.amount), 0) / total;
}

export function buildRefundLines(params: {
    saleItems: SaleItemRow[];
    coveredServices: CoveredService[];
    taxBreakdown: unknown;
    billed: number;
    priorRefunds: PriorRefundLine[];
}): RefundLine[] {
    const { saleItems, coveredServices, taxBreakdown, billed, priorRefunds } = params;
    // Older and imported bills have no per-line taxable amount at all; they are
    // weighted by their line totals instead.
    const hasTaxable = saleItems.some((i) => num(i.taxable_amount) > 0);
    const exclusiveShare = exclusiveTaxShare(taxBreakdown);

    const groups = new Map<string, { first: SaleItemRow; items: SaleItemRow[]; quantity: number; weight: number; tax: number; covered: number }>();
    for (const item of saleItems) {
        const key = lineKey(item);
        const group = groups.get(key) ?? { first: item, items: [], quantity: 0, weight: 0, tax: 0, covered: 0 };
        group.items.push(item);
        group.quantity += num(item.quantity);
        group.tax += num(item.tax_amount);
        group.weight += hasTaxable
            ? num(item.taxable_amount) + num(item.tax_amount) * exclusiveShare
            : num(item.total_price);
        groups.set(key, group);
    }

    // Take package-covered units off the matching service lines.
    for (const covered of coveredServices) {
        let units = num(covered.quantity) || num(covered.qty) || 1;
        for (const group of groups.values()) {
            if (units <= 0) break;
            const f = group.first;
            if (f.item_type !== "service" || (f.item_id ?? "") !== (covered.service_id ?? "")) continue;
            if (Math.abs(num(f.unit_price) - num(covered.price)) > 0.005) continue;
            const take = Math.min(units, group.quantity - group.covered);
            group.covered += take;
            units -= take;
            if (!hasTaxable) group.weight = Math.max(0, group.weight - take * num(f.unit_price));
        }
    }

    const entries = [...groups.entries()];
    const weightSum = entries.reduce((s, [, g]) => s + Math.max(0, g.weight), 0);
    const lastWeighted = entries.reduce((last, [, g], i) => (g.weight > 0 ? i : last), -1);
    let allocated = 0;

    return entries.map(([key, g], i) => {
        let value = weightSum > 0 && g.weight > 0 ? round2((billed * g.weight) / weightSum) : 0;
        // The last charged line takes the rounding remainder, so lines add up to the bill.
        if (i === lastWeighted) value = Math.max(0, round2(billed - allocated));
        allocated = round2(allocated + value);

        const prior = priorRefunds.filter((r) => r.line_key === key);
        const refundedQty = prior.reduce((s, r) => s + num(r.quantity), 0);
        const refundedAmount = round2(prior.reduce((s, r) => s + num(r.amount), 0));
        const billable = Math.max(0, g.quantity - g.covered);
        const available = Math.max(0, round6(billable - refundedQty));
        const remaining = Math.max(0, round2(value - refundedAmount));

        return {
            line_key: key,
            item_type: g.first.item_type,
            item_id: g.first.item_id ?? null,
            staff_id: g.first.staff_id ?? null,
            co_staff_ids: coStaffOf(g.first),
            staff_shares: mergedShares(g.items),
            name: g.first.name,
            quantity: g.quantity,
            billable_quantity: billable,
            available_quantity: available,
            value,
            tax: round2(g.tax),
            refunded_amount: refundedAmount,
            remaining_amount: remaining,
            refundable: REFUNDABLE_TYPES.includes(g.first.item_type) && available > 0 && remaining > 0,
        };
    });
}

export function summarize(received: number, due: number, refunded: number, giftCardPaid = 0): RefundSummary {
    const gift = Math.min(Math.max(0, giftCardPaid), Math.max(0, received));
    return {
        billed: round2(received + due),
        received: round2(received),
        due: round2(due),
        refunded: round2(refunded),
        gift_card_paid: round2(gift),
        refundable: Math.max(0, round2(received - gift - refunded)),
    };
}

/** Refund amount for `quantity` units of a line. The last units take whatever is left, so no paisa is stranded. */
export function amountForQuantity(line: RefundLine, quantity: number): number {
    if (quantity >= line.available_quantity) return line.remaining_amount;
    return Math.min(line.remaining_amount, round2((line.value * quantity) / line.billable_quantity));
}

/**
 * The quantity recorded when only `amount` of the picked units' price is given back: the same share of those units
 * (200 of a 500 service = 0.4). The rest of the line stays refundable, and reports lower the line by the same share.
 */
export function partialQuantity(line: RefundLine, quantity: number, amount: number): number {
    const worth = amountForQuantity(line, quantity);
    const share = worth > 0 ? Math.min(1, amount / worth) : 1;
    return Math.max(0.000001, round6(quantity * share));
}

export type PricedSelection = { line: RefundLine; quantity: number; amount: number; tax: number };

/**
 * Prices the picked lines. When they come to more than can still be refunded
 * (a partly paid bill), every line is scaled down by the same ratio.
 * The caller must have checked each quantity against the line first.
 */
export function priceSelection(
    picks: { line: RefundLine; quantity: number }[],
    refundable: number,
): { items: PricedSelection[]; total: number; tax: number } {
    const raw = picks.map((p) => amountForQuantity(p.line, p.quantity));
    const rawTotal = round2(raw.reduce((s, v) => s + v, 0));
    const total = Math.min(rawTotal, refundable);
    let allocated = 0;
    const items = picks.map((p, i) => {
        const amount = i === picks.length - 1
            ? Math.max(0, round2(total - allocated))
            : rawTotal > 0 ? round2((raw[i] * total) / rawTotal) : 0;
        allocated = round2(allocated + amount);
        const tax = p.line.value > 0 ? round2((p.line.tax * amount) / p.line.value) : 0;
        return { line: p.line, quantity: p.quantity, amount, tax };
    });
    return { items, total: round2(total), tax: round2(items.reduce((s, i) => s + i.tax, 0)) };
}
