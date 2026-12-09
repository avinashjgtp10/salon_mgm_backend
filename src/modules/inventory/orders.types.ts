export type OrderTaxType = "inclusive" | "exclusive";

// draft: not yet sent to the supplier, still freely editable (not implemented
// as an edit flow yet, but distinct from "sent" so it doesn't count as a real
// open PO). sent: placed, awaiting delivery. partially_received/received: set
// by the Receive action below as order_items.received_qty fills up against
// qty. cancelled: terminal, blocks further receiving.
export type OrderStatus = "draft" | "sent" | "partially_received" | "received" | "cancelled";

export interface OrderItem {
    id: string;
    order_id: string;
    product_id: string;
    product_name?: string;
    product_code: string | null;
    qty: number;
    selling_price: number;
    discount_percent: number;
    cost_price: number;
    cost_wo_tax: number;
    total_cost_wo_tax: number;
    total_tax: number;
    // Set on Create Order, carried onto the purchase line when received.
    expiry_date: string | null;
    // How much of `qty` has actually arrived so far AS STOCK — written ONLY
    // by receive() (Product Inventory → Record Purchase → pick this
    // supplier's open order). Never exceeds qty (receive() clamps it).
    // Deliberately separate from verified_qty below.
    received_qty: number;
    // Cumulative damaged total FROM STOCK RECEIVING — same "only receive()
    // writes this" rule as received_qty.
    damaged_qty: number;
    // Cumulative refused units from stock receiving (see ReceiveOrderItemDTO).
    // Counted as accounted-for, never stocked in.
    rejected_qty: number;
    // What the Verify Order tab recorded as arrived — informational only,
    // never touches products.amount and is NOT what receive()'s "remaining
    // to stock in" math reads (that's still qty - received_qty -
    // damaged_qty). Lets a warehouse staffer log what physically showed up
    // without that count blocking or double-counting against the actual
    // stock-in step done later through Product Inventory.
    verified_qty: number;
    // Same relationship to damaged_qty that verified_qty has to received_qty.
    verified_damaged_qty: number;
    created_at: string;
}

export interface Order {
    id: string;
    salon_id: string;
    order_number: string;
    status: OrderStatus;
    supplier_id: string;
    supplier_name?: string;
    delivery_address: string | null;
    delivery_instructions: string | null;
    order_date: string;
    remark: string | null;
    ref_number: string | null;
    payment_terms_days: number | null;
    shipment_date: string | null;
    delivery_date: string | null;
    tax_type: OrderTaxType;
    tax_group: string | null;
    terms_conditions: string | null;
    signature_url: string | null;
    shipping_cost: number;
    total_quantity: number;
    total_price: number;
    created_by: string | null;
    // Set by ordersRepository.startVerification() when "Confirm Order" is
    // clicked on a "sent" order — gates whether it shows on the Verify Order
    // list before any items have actually been received (see list()'s
    // status filter). Purely presentational; not a status of its own.
    verification_started_at: string | null;
    created_at: string;
    updated_at: string;
    items?: OrderItem[];
    // Populated only by ordersRepository.getById() — derived from the
    // Purchase(s) created when this order was received (see
    // purchasesRepository.getOrderPaymentSummary). "unpaid" covers both a
    // not-yet-received order and a received-but-nothing-paid one; the Bill
    // PDF is only offered for "paid"/"partial".
    paid_amount?: number;
    pending_amount?: number;
    bill_payment_status?: "paid" | "partial" | "unpaid";
    // Only from the My Orders list (listWithPayments): the bills (purchase ids) this order produced, and when payment is due
    // ('YYYY-MM-DD', null until a bill exists).
    purchase_ids?: string[];
    due_date?: string | null;
}

export interface CreateOrderItemDTO {
    product_id: string;
    product_code?: string;
    qty: number;
    selling_price: number;
    discount_percent?: number;
    cost_price: number;
    expiry_date?: string | null;
}

export interface CreateOrderDTO {
    // Omitted/undefined means "sent" (placed) — the normal Create Order path.
    // "draft" is the only other value a caller may set directly (Save Draft).
    status?: "draft" | "sent";
    // Made by the client, one per new order. It becomes the order's id, so sending the same request again
    // returns the saved order instead of creating a second one.
    request_id?: string;
    supplier_id: string;
    delivery_address?: string;
    delivery_instructions?: string;
    order_date?: string;
    remark?: string;
    ref_number?: string;
    payment_terms_days?: number;
    shipment_date?: string;
    delivery_date?: string;
    tax_type: OrderTaxType;
    tax_group?: string;
    tax_rate?: number;
    terms_conditions?: string;
    signature_url?: string;
    shipping_cost?: number;
    items: CreateOrderItemDTO[];
}

// One line per order_item being received THIS time — a partial delivery
// sends only the items/quantities that actually arrived; a later call
// receives the rest. received_qty here is the delta for this delivery, not
// the new running total (the repository adds it on).
export interface ReceiveOrderItemDTO {
    order_item_id: string;
    received_qty: number;
    // Arrived but unsellable this delivery — never added to products.amount,
    // just accumulated on order_items.damaged_qty. Optional so a plain
    // "receive N good units" call still works without sending 0 explicitly.
    damaged_qty?: number;
    // Arrived but refused this delivery — same stock rule as damaged_qty
    // (never added to products.amount) but tracked separately so reports can
    // tell "broken in transit" from "wrong/refused item".
    rejected_qty?: number;
    // The cost of one unit accepted at delivery, before discount; defaults to the order line's cost.
    unit_price?: number;
    // Optional override; defaults to the expiry saved on the order line.
    expiry_date?: string | null;
    // Saved on the product in the same transaction as the delivery (only for lines with good units), so the screen
    // needs no follow-up calls. The product's supply price and this supplier's listed price follow unit_price.
    retail_price?: number | null;
    product_type?: "retail" | "consumable" | "both";
}

export interface ReceiveOrderDTO {
    items: ReceiveOrderItemDTO[];
    // Made by the client, one per delivery. Sending the same one again does not add the stock twice.
    receipt_id?: string;
    purchase_date?: string;
    // Free-text receiving note, stored on this delivery's history entry.
    notes?: string | null;
    // Staff member who received this delivery — carried onto the Purchase row.
    received_by_staff_id?: string | null;
}

export interface ListOrderFilters {
    search?: string;
    // Array form powers the Orders page's "Receiving" tab (a queue of
    // Sent/Partially Received orders) — a single OrderStatus still works for
    // the plain status-filter dropdown.
    status?: OrderStatus | OrderStatus[];
    // Powers PurchaseModal.tsx's "does this supplier have orders awaiting
    // receipt?" check — narrows to one supplier's orders.
    supplier_id?: string;
    page?: number;
    limit?: number;
}

export interface OrderSignature {
    id: string;
    salon_id: string;
    url: string;
    created_by: string | null;
    created_at: string;
}
