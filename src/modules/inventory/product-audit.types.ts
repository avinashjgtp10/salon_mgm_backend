// Product Audit — count physical stock against system quantities and
// reconcile differences. Read-only against products.amount right up until
// approval: an audit can be freely edited/submitted/rejected/reopened
// without touching real inventory, but productAuditService.approve() (see
// product-audit.repository.ts#approveWithAdjustments) is the one moment a
// physical count becomes the official stock — it applies every item's
// variance to products.amount and writes matching Stock Ledger entries,
// atomically with the status flip to 'complete'.

export type ProductAuditStatus = "in_progress" | "pending_review" | "complete" | "rejected";

export type ProductAuditItem = {
    id: string;
    audit_id: string;
    product_id: string;
    product_name: string;
    sku: string | null;
    measure_unit: string | null;
    category: string | null;
    system_qty: number;
    physical_qty: number | null;
    reason: string | null;
    created_at: string;
    updated_at: string;
};

export type ProductAuditHistoryEntry = {
    id: string;
    audit_id: string;
    actor_id: string | null;
    actor_name: string | null;
    action: string;
    note: string | null;
    created_at: string;
};

export type ProductAudit = {
    id: string;
    salon_id: string;
    branch_id: string;
    name: string;
    notes: string | null;
    status: ProductAuditStatus;
    auditor_id: string;
    auditor_staff_id?: string | null;
    auditor_name: string | null;
    reviewer_id: string | null;
    reviewer_staff_id?: string | null;
    reviewer_name: string | null;
    rejection_reason: string | null;
    created_at: string;
    updated_at: string;
};

export type ProductAuditWithDetail = ProductAudit & {
    items: ProductAuditItem[];
    history: ProductAuditHistoryEntry[];
};

export type ProductAuditListRow = ProductAudit & {
    item_count: number;
    diff_count: number;
};

export type CreateProductAuditBody = {
    branch_id: string;
    name: string;
    notes?: string;
    /** Defaults to the creating user when omitted — same "creator can assign
     *  to someone else" convention as appointments.staff_id. */
    auditor_id?: string;
    /** Preferred over auditor_id: any staff member of the salon, with or without a login account. */
    auditor_staff_id?: string;
};

export type AddAuditItemsBody = {
    product_ids: string[];
};

export type UpdateAuditItemBody = {
    physical_qty: number | null;
    reason?: string | null;
};

export type SubmitAuditItemUpdate = {
    item_id: string;
    /** How long ago the count was typed, in milliseconds. */
    counted_ago_ms?: number;
    physical_qty: number | null;
    reason?: string | null;
};

export type SubmitAuditBody = {
    /** Every locally-edited row's latest value, applied atomically with the
     *  submit itself — the frontend holds edits in local state and only
     *  calls the API here, once, instead of a PATCH per field/row. */
    items?: SubmitAuditItemUpdate[];
};

export type RejectAuditBody = {
    reason: string;
};

export type ListProductAuditsFilters = {
    branch_id?: string;
    status?: ProductAuditStatus;
    search?: string;
    page?: number;
    limit?: number;
};
