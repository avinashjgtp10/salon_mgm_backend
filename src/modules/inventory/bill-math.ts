// The money of a purchase-order delivery, worked out from what the order line saved.

export const money = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

export interface OrderLineMoney {
    cost_price: unknown;
    discount_percent?: unknown;
    total_cost_wo_tax?: unknown;
    total_tax?: unknown;
}

export interface DeliveryLine {
    /** Cost of one unit after the line's discount, before tax. */
    purchase_price: number;
    tax_percent: number;
    /** What is owed for this line: after discount, with tax. */
    line_total: number;
}

/** `unitPrice` is the cost typed at delivery (before discount); left out, the order's cost is used. */
export function deliveryLine(line: OrderLineMoney, quantity: number, unitPrice?: number): DeliveryLine {
    const gross = unitPrice ?? (Number(line.cost_price) || 0);
    const net = gross * (1 - (Number(line.discount_percent) || 0) / 100);
    const base = Number(line.total_cost_wo_tax) || 0;
    const taxRatio = base > 0 ? (Number(line.total_tax) || 0) / base : 0;
    return { purchase_price: money(net), tax_percent: money(taxRatio * 100), line_total: money(net * quantity * (1 + taxRatio)) };
}

/** How the order's own totals change when a delivery is accepted at a different cost. */
export function priceChange(line: OrderLineMoney, quantity: number, unitPrice: number) {
    const before = deliveryLine(line, quantity);
    const after = deliveryLine(line, quantity, unitPrice);
    const preTax = money((unitPrice - (Number(line.cost_price) || 0)) * (1 - (Number(line.discount_percent) || 0) / 100) * quantity);
    return { preTax, tax: money(after.line_total - before.line_total - preTax) };
}
