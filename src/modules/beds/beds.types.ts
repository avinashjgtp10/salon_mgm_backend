export const BED_MANUAL_STATUSES = ["available", "cleaning", "maintenance"] as const;
export type BedManualStatus = (typeof BED_MANUAL_STATUSES)[number];
// "occupied" is derived (an in-progress booking on the bed), never stored.
export type BedStatus = BedManualStatus | "occupied";

export interface Bed {
  id: string;
  salon_id: string;
  branch_id: string | null;
  branch_name?: string | null;
  room_id: string | null;
  room_name?: string | null;
  name: string;
  bed_type: string;
  is_active: boolean;
  status: BedStatus;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface Room {
  id: string;
  salon_id: string;
  branch_id: string | null;
  branch_name?: string | null;
  name: string;
  floor?: string | null;
  room_type?: string | null;
  capacity?: number | null;
  description?: string | null;
  unavailable?: boolean;
  unavailable_reason?: string | null;
  is_active: boolean;
  bed_count?: number;
  equipment_count?: number;
}

export interface BedListFilters {
  search?: string;
  status?: BedStatus[];
  bed_type?: string[];
  branch_id?: string[];
  room_id?: string[];
  is_active?: boolean;
}

export interface Actor { userId: string; salonId: string }

// Board view: what a bed looks like on a given day. "cleaning" is a manual hold, counted with maintenance in the totals.
export type BoardStatus = "available" | "occupied" | "reserved" | "maintenance" | "cleaning";
export interface BoardBooking {
  id: string; appointment_id: string; starts_at: string; ends_at: string; in_progress: boolean; client_name: string | null; client_phone: string | null;
  service_name: string | null; price: string | null; staff_names: string | null;
}
export interface BoardBed {
  day_bookings: BoardBooking[];
  id: string; name: string; bed_type: string; room_id: string | null; status: BoardStatus; bookings: number; next_booking: string | null;
  assigned_staff: Array<{ id: string; name: string }>; assigned_client_id: string | null; assigned_client_name: string | null;
}
// Ready = at least one bed can take a client; occupied = every usable bed is in use; unavailable = switched off by hand.
export type RoomAvailability = "ready" | "occupied" | "unavailable";
export interface BoardRoom extends Room { beds: BoardBed[]; availability: RoomAvailability }

export const EQUIPMENT_CONDITIONS = ["working", "needs_repair", "out_of_service"] as const;
export interface Equipment { id: string; room_id: string; name: string; quantity: number; condition: string; installed_on: string | null; notes: string | null }

export interface ScheduleItem {
  id: string; starts_at: string; ends_at: string; in_progress: boolean; completed_at: string | null; bed_id: string; bed_name: string;
  appointment_id: string; appointment_status: string; client_name: string | null; service_name: string | null; staff_name: string | null;
}
