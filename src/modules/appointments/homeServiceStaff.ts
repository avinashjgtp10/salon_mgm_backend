type Row = { staff_id?: string | null; co_staff_ids?: string[] | null };
type Assignments = {
    staff_id?: string | null;
    services?: Row[] | null;
    package_items?: Row[] | null;
    membership_items?: Row[] | null;
};

/**
 * Everyone doing the visit: the appointment's staff member, each service's, and
 * any sharing a service. Matches who appointmentStaffNotifications() alerts:
 * once rows name their own staff, they are what counts.
 */
export function visitStaffIds(appointment: Assignments): string[] {
    const rows = [...(appointment.services ?? []), ...(appointment.package_items ?? []), ...(appointment.membership_items ?? [])];
    const fromRows = rows.flatMap((row) => [row.staff_id, ...(row.co_staff_ids ?? [])]).filter(Boolean).map(String);
    const ids = fromRows.length ? fromRows : appointment.staff_id ? [String(appointment.staff_id)] : [];
    return [...new Set(ids)];
}

export function staffChanges(before: Assignments, after: Assignments): { removed: string[]; added: string[] } {
    const was = visitStaffIds(before);
    const now = visitStaffIds(after);
    return { removed: was.filter((id) => !now.includes(id)), added: now.filter((id) => !was.includes(id)) };
}
