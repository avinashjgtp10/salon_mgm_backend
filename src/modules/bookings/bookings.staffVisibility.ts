import { bookingsRepository } from "./bookings.repository";
import { PublicBookingRequest } from "./bookings.types";

// "Show staff on booking page" switched off. Applied only where the public web booking page talks to the server:
// WhatsApp booking shares the booking service and keeps offering staff.

export async function staffHidden(salonId: string): Promise<boolean> {
    return (await bookingsRepository.findBookingPolicy(salonId))?.show_staff_on_booking_page === false;
}

/** The salon details without its staff list when staff are hidden. */
export function withoutStaffList<T extends { salon: any; staff: unknown[] }>(details: T): T {
    return details.salon?.show_staff_on_booking_page === false ? { ...details, staff: [] } : details;
}

/** A booking request with any staff choice dropped (an old link, a left-open tab), so each service is auto-assigned. */
export async function withoutHiddenStaffChoice(body: PublicBookingRequest): Promise<PublicBookingRequest> {
    if (!(await staffHidden(body.salon_id))) return body;
    return {
        ...body,
        staff_id: undefined,
        service_staff: body.service_staff?.map((row) => ({ service_id: row.service_id })),
    };
}

/** The customer's manage-booking view without staff names. The assigned staff id stays: rescheduling needs it. */
export async function withoutStaffNames<T extends { salon_id: string }>(appointment: T) {
    if (!(await staffHidden(appointment.salon_id))) return appointment;
    const services = (appointment as any).services;
    return {
        ...appointment,
        staff_name: null,
        ...(Array.isArray(services) ? { services: services.map(({ staff_name, co_staff_names, ...line }: any) => line) } : {}),
        hide_staff: true,
    };
}
