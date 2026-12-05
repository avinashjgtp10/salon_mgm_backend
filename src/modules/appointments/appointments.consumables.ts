import type { AppointmentServiceConsumableRecord, IncomingAppointmentServiceItem } from "./appointments.types";

/**
 * The recorded product usage to carry over on a save. A service row sent without a `consumables` key says nothing
 * about them (a calendar drag or resize: its list doesn't load them), so what is recorded stays, now under the row's
 * current staff member. An empty list still clears it, and a removed row's usage is dropped.
 */
export function keptConsumables(
    services: IncomingAppointmentServiceItem[],
    recorded: AppointmentServiceConsumableRecord[],
    branchId: string | null,
): AppointmentServiceConsumableRecord[] {
    const silent = new Map(services.filter((s) => s.id && s.consumables === undefined).map((s) => [s.id as string, s]));
    return recorded
        .filter((r) => silent.has(r.service_row_id))
        .map((r) => ({ ...r, staff_id: silent.get(r.service_row_id)!.staff_id ?? r.staff_id, branch_id: r.branch_id ?? branchId }));
}
