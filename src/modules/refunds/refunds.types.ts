export type RefundMethodLeg = { method: string; amount: number };

export type CreateRefundBody = {
    request_id: string;
    reason: string;
    items: { line_key: string; quantity: number; restock?: boolean }[];
    /** A typed amount lower than what the picked items come to. Left out for a refund of their full price. */
    amount?: number;
    payment_methods: RefundMethodLeg[];
};

/** One refundable (or listed but locked) line of a bill. Identical sale rows are merged into one line. */
export type RefundLine = {
    line_key: string;
    item_type: string;
    item_id: string | null;
    staff_id: string | null;
    /** Extra staff sharing a service line. */
    co_staff_ids?: string[];
    /** Their percentages ({ staffId: percent }); null means an equal split. */
    staff_shares?: Record<string, number> | null;
    name: string;
    /** Quantity on the bill. */
    quantity: number;
    /** Quantity the client actually paid for (package-covered units are left out). */
    billable_quantity: number;
    /** Quantity that can still be refunded. */
    available_quantity: number;
    /** What the client was charged for this line, after discounts, including tax. */
    value: number;
    tax: number;
    refunded_amount: number;
    /** value - refunded_amount */
    remaining_amount: number;
    refundable: boolean;
};

export type RefundSummary = {
    /** Money the bill charged (received + still due). */
    billed: number;
    /** Real money received from the client, including eWallet. */
    received: number;
    due: number;
    refunded: number;
    /** The part of `received` that was gift card money. It is never refunded, or a card could be turned into cash. */
    gift_card_paid: number;
    /** received - gift_card_paid - refunded: the most that can still be refunded. */
    refundable: number;
};

export type RefundRecord = {
    id: string;
    amount: number;
    tax_amount: number;
    reason: string;
    payment_methods: RefundMethodLeg[];
    created_at: string;
    created_by_name: string | null;
    items: { name: string; item_type: string; quantity: number; amount: number; restocked: boolean }[];
};
