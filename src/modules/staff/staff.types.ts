// ─── Enums ────────────────────────────────────────────────────────────────────

export type InvitationStatus = "pending" | "accepted" | "expired" | "cancelled";

export type CalendarColor =
    | "light_blue"
    | "blue"
    | "dark_blue"
    | "purple"
    | "violet"
    | "pink"
    | "hot_pink"
    | "rose"
    | "orange"
    | "yellow"
    | "lime"
    | "green"
    | "teal"
    | "cyan";

export type EmploymentType =
    | "full_time"
    | "part_time"
    | "contract"
    | "intern"
    | "freelance";

export type CompensationType = "none" | "hourly" | "salary" | "commission";

export type CommissionKind = "fixed_rate" | "percentage";

export type CommissionCategory =
    | "services"
    | "products"
    | "memberships"
    | "gift_cards"
    | "cancellation";

export type TimesheetAutomation = "workspace_default" | "enabled" | "disabled";

export type PayRunCalculation = "automatic" | "manual";

export type PaymentMethod = "pay_manually" | "bank_transfer";

export type EmergencyRelationship =
    | "spouse"
    | "parent"
    | "sibling"
    | "child"
    | "friend"
    | "colleague"
    | "other";

// ─── Staff ────────────────────────────────────────────────────────────────────

export type Staff = {
    id: string;
    user_id: string | null;
    salon_id: string;
    branch_id: string | null;
    role_id?: string | null;
    /** Roles & Permissions tier name ("Manager", "Staff", …) — joined in
     * staff.repository.ts's list() from role_id, not a real staff column. */
    role_name?: string | null;
    /** True if staff_permission_overrides has any row for this staff member
     * — joined in staff.repository.ts's list(), not a real staff column. */
    has_overrides?: boolean;
    employee_code: string | null;
    // Auto-generated on creation (STF-00001, ...), unique per salon, never
    // user-editable and never reused — separate from employee_code, which
    // stays a free-text field the salon can set themselves.
    staff_code: string;
    designation: string | null;
    specialization: string[];
    experience_years: number | null;
    commission_type: CommissionKind | null;
    commission_value: number | null;
    is_active: boolean;
    joined_date: string | null;
    created_at: string;
    updated_at: string;
    first_name: string | null;
    last_name: string | null;
    email: string;
    phone: string | null;
    phone_country_code: string | null;
    avatar_url: string | null;
    additional_phone: string | null;
    country: string | null;
    calendar_color: CalendarColor;
    notes: string | null;
    invitation_status: InvitationStatus;
    start_date_day: number | null;
    start_date_month: number | null;
    start_year: number | null;
    end_date_day: number | null;
    end_date_month: number | null;
    end_year: number | null;
    employment_type: EmploymentType | null;
    staff_external_id: string | null;
    password_hash: string | null;
    permission_level: string | null;
    allow_calendar_bookings: boolean;
    custom_permissions: Record<string, boolean> | null;
    gender: string | null;
    address: string | null;
    // Salon-owner-defined column order for the Scheduler's staff columns
    // (Reorder Staff popup) — independent of Staff List's own default sort.
    // NULL = never explicitly sequenced, sorts after any staff that have been.
    scheduler_order: number | null;
    // Populated only on the list endpoint (LEFT JOIN LATERAL against
    // staff_schedules — see staffRepository.list) so callers that already
    // fetch the staff list don't also need a separate per-staff
    // GET /staff/:id/scheduled call just to know working hours.
    schedule?: StaffScheduleSummary[];
};

export type StaffScheduleSummary = {
    day_of_week: number;
    date: string | null;
    start_time: string | null;
    end_time: string | null;
    is_available: boolean;
    breaks: ScheduleBreak[];
};

export type CreateStaffBody = {
    first_name: string;
    // Optional — only required when Staff Login is being enabled (a
    // password is set); see validateCreateStaff / staffService.create.
    email?: string;
    last_name?: string;
    phone?: string;
    phone_country_code?: string;
    additional_phone?: string;
    country?: string;
    calendar_color?: CalendarColor;
    job_title?: string;
    staff_external_id?: string;
    employment_type?: EmploymentType;
    branch_id?: string;
    employee_code?: string;
    experience_years?: number;
    specialization?: string[];
    password?: string;
    permission_level?: string;
    allow_calendar_bookings?: boolean;
    custom_permissions?: Record<string, boolean> | null;
    /** ISO date string "YYYY-MM-DD" — date of joining */
    joined_date?: string;
    gender?: string;
    address?: string;
    avatar_url?: string;
    /** Set by the frontend once the staff member's email OTP has been verified during creation. */
    email_verified?: boolean;
};

export type BlockedTimeInput = {
    date: string;
    start_time: string;
    end_time: string;
    reason?: string | null;
};

export type UpdateStaffBody = Partial<CreateStaffBody> & {
    blocked_times?: BlockedTimeInput[];
};

// ─── Import ───────────────────────────────────────────────────────────────────

export type StaffImportResult = {
    total_rows: number;
    imported: number;
    updated: number;
    skipped: number;
    errors: Array<{ row: number; field?: string; email?: string; code: string; message: string }>;
};

// ─── Address ──────────────────────────────────────────────────────────────────

export type StaffAddress = {
    id: string;
    staff_id: string;
    address_name: string;
    address: string;
    created_at: string;
    updated_at: string;
};

export type CreateStaffAddressBody = {
    address_name: string;
    address: string;
};

export type UpdateStaffAddressBody = Partial<CreateStaffAddressBody>;

// ─── Emergency Contact ────────────────────────────────────────────────────────

export type StaffEmergencyContact = {
    id: string;
    staff_id: string;
    full_name: string;
    relationship: EmergencyRelationship;
    email: string | null;
    phone_country_code: string | null;
    phone_number: string;
    created_at: string;
    updated_at: string;
};

export type CreateEmergencyContactBody = {
    full_name: string;
    relationship: EmergencyRelationship;
    phone_number: string;
    email?: string;
    phone_country_code?: string;
};

export type UpdateEmergencyContactBody = Partial<CreateEmergencyContactBody>;

// ─── Wage Settings ────────────────────────────────────────────────────────────

export type StaffWageSettings = {
    id: string;
    staff_id: string;
    wages_enabled: boolean;
    compensation_type: CompensationType;
    hourly_rate: number | null;
    salary_amount: number | null;
    location_restriction: TimesheetAutomation;
    auto_clock_in: TimesheetAutomation;
    auto_clock_out: TimesheetAutomation;
    automated_breaks: TimesheetAutomation;
    created_at: string;
    updated_at: string;
};

export type UpdateWageSettingsBody = {
    wages_enabled?: boolean;
    compensation_type?: CompensationType;
    hourly_rate?: number | null;
    salary_amount?: number | null;
    location_restriction?: TimesheetAutomation;
    auto_clock_in?: TimesheetAutomation;
    auto_clock_out?: TimesheetAutomation;
    automated_breaks?: TimesheetAutomation;
};

// ─── Commission Settings ──────────────────────────────────────────────────────

export type StaffCommissionSettings = {
    id: string;
    staff_id: string;
    category: CommissionCategory;
    is_enabled: boolean;
    commission_kind: CommissionKind;
    default_rate: number;
    revenue_target: number;
    use_default_calculation: boolean;
    pass_cancellation_fee_late: boolean;
    pass_cancellation_fee_noshow: boolean;
    min_monthly_revenue: number;
    created_at: string;
    updated_at: string;
};

export type CommissionSlab = {
    id: string;
    staff_id: string;
    salon_id: string;
    category: CommissionCategory;
    revenue_target: number;
    commission_kind: CommissionKind;
    commission_value: number;
    is_enabled: boolean;
    created_at: string;
    updated_at: string;
};

export type UpsertCommissionSlabsBody = {
    category: CommissionCategory;
    salon_id: string;
    slabs: {
        revenue_target: number;
        commission_kind: CommissionKind;
        commission_value: number;
    }[];
    min_monthly_revenue?: number;
};

export type UpdateCommissionBody = {
    category: CommissionCategory;
    is_enabled?: boolean;
    commission_kind?: CommissionKind;
    default_rate?: number;
    revenue_target?: number;
    min_monthly_revenue?: number;
    use_default_calculation?: boolean;
    pass_cancellation_fee_late?: boolean;
    pass_cancellation_fee_noshow?: boolean;
};

// ─── Pay Run Settings ─────────────────────────────────────────────────────────

export type StaffPayRunSettings = {
    id: string;
    staff_id: string;
    pay_runs_enabled: boolean;
    payment_method: PaymentMethod;
    calculation_type: PayRunCalculation;
    deduct_payment_processing_fees: boolean;
    deduct_new_client_fees: boolean;
    record_cash_advances: boolean;
    created_at: string;
    updated_at: string;
};

export type UpdatePayRunBody = {
    pay_runs_enabled?: boolean;
    payment_method?: PaymentMethod;
    calculation_type?: PayRunCalculation;
    deduct_payment_processing_fees?: boolean;
    deduct_new_client_fees?: boolean;
    record_cash_advances?: boolean;
};

// ─── Schedule ─────────────────────────────────────────────────────────────────

export type ScheduleBreak = {
    start_time: string;
    end_time: string;
};

export type StaffSchedule = {
    id: string;
    staff_id: string;
    day_of_week: number; // 0=Sun ... 6=Sat
    start_time: string | null;
    end_time: string | null;
    is_available: boolean;
    notes: string | null;
    breaks: ScheduleBreak[];
    created_at: string;
    updated_at: string;
};

export type UpsertScheduleItem = {
    day_of_week: number;
    is_available: boolean;
    start_time?: string | null;
    end_time?: string | null;
    notes?: string;
    /** Optional concrete calendar date (YYYY-MM-DD) for date-based scheduling */
    date?: string | null;
    breaks?: ScheduleBreak[];
};

export type UpsertStaffSchedulesBody = {
    items: UpsertScheduleItem[];
};

// ─── Leave ────────────────────────────────────────────────────────────────────

export type StaffLeave = {
    id: string;
    staff_id: string;
    start_date: string;
    end_date: string;
    /** The staff member's own reason for applying. */
    reason: string | null;
    /** Why a manager rejected it. Only ever set alongside status 'rejected'. */
    rejection_reason: string | null;
    leave_type: string;
    status: string;
    created_at: string;
};

export type CreateStaffLeaveBody = {
    start_date: string;
    end_date: string;
    leave_type: string;
    status?: string;
    reason?: string;
};

// rejection_reason is updatable but never set at create time: a request is
// only rejected after it exists.
export type UpdateStaffLeaveBody = Partial<CreateStaffLeaveBody> & {
    rejection_reason?: string | null;
};

// ─── Invitation ───────────────────────────────────────────────────────────────

export type StaffInvitation = {
    id: string;
    staff_id: string;
    salon_id: string;
    token: string;
    email: string;
    expires_at: string;
    status: InvitationStatus;
    accepted_at: string | null;
    created_at: string;
};

export type AcceptInvitationBody = {
    token: string;
    first_name: string;
    password: string;
    last_name?: string;
};

// ─── Pagination ───────────────────────────────────────────────────────────────

export type StaffListQuery = {
    page?: number;
    limit?: number;
    search?: string;
    invitation_status?: InvitationStatus;
    employment_type?: EmploymentType;
    is_active?: boolean;
    branch_id?: string;
    // Staff Members list's "Bookable / Non-bookable" filter — server-side so
    // pagination totals stay correct while that filter is applied (see
    // StaffListPage.tsx, which used to filter this client-side over an
    // already-fetched, unpaginated list).
    allow_calendar_bookings?: boolean;
    sort_by?: "first_name" | "last_name" | "email" | "created_at" | "invitation_status" | "designation" | "joined_date";
    sort_order?: "ASC" | "DESC";
    // Response projection. Omitted = the full staff row (Calendar, Edit Staff and
    // others rely on schedule/blocked_times etc.). "select" = { id, name } only,
    // for pickers/filters. "list" = just what the Staff list grid shows.
    fields?: "select" | "list";
};

// ─── Scheduler staff order ──────────────────────────────────────────────────

export type UpdateSchedulerOrderBody = {
    /** Staff ids in the desired display order — index becomes scheduler_order. */
    staffIds: string[];
};