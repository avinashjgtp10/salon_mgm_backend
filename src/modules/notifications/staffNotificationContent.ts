import { translator, type Translator } from "../../config/i18n";
export interface StaffAppointmentRow {
  user_id: string;
  staff_id: string;
  appointment_staff_id: string | null;
  client_name: string | null;
  invoice_number: string | number | null;
  status: string;
  service_name: string | null;
  services: { staff_id?: string | number | null; co_staff_ids?: string[] | null; name?: string; title?: string }[] | null;
  is_home_service?: boolean | null;
  scheduled_at?: Date | string | null;
  home_service_travel_minutes?: number | null;
}

/** How the salon writes dates and times; needed for a Home Service departure line. */
export interface SalonClock {
  timeZone: string;
  locale: string;
}

// "Leave by …" for a Home Service that is still going ahead. A paid one still needs it until the visit
// starts (Quick Sale or prepaid); a cancelled or missed one doesn't.
function departureLine(row: StaffAppointmentRow, t: Translator, clock: SalonClock): string | null {
  if (!row.is_home_service || !row.scheduled_at || !row.home_service_travel_minutes) return null;
  const start = new Date(row.scheduled_at);
  const paidAhead = row.status === "paid" && start.getTime() > Date.now();
  if (row.status !== "booked" && row.status !== "partial" && !paidAhead) return null;
  const leave = new Date(start.getTime() - row.home_service_travel_minutes * 60000);
  const time = (d: Date) => d.toLocaleTimeString(clock.locale, { timeZone: clock.timeZone, hour: "numeric", minute: "2-digit" });
  const date = start.toLocaleDateString("en-GB", { timeZone: clock.timeZone, day: "2-digit", month: "2-digit", year: "numeric" }).replace(/\//g, "-");
  return t("notify.homeServiceLeaveBy", { leaveBy: time(leave), time: time(start), date });
}

export interface StaffNotificationContent {
  userId: string;
  title: string;
  body: string;
}

/** Staff see only the first two letters of a client's name. */
export function maskClientName(value: string): string {
  const letters = Array.from(value);
  return letters.slice(0, 2).join("") + "*".repeat(Math.max(0, letters.length - 2));
}

/** `t`: the salon's translator (English when omitted). Status words come from notify.status.*; an unknown status is shown as it is. */
export function buildStaffNotificationContent(rows: StaffAppointmentRow[], t: Translator = translator("en"), clock?: SalonClock): StaffNotificationContent[] {
  const statusWord = (status: string) => { const key = `notify.status.${status}`; const out = t(key); return out === key ? status : out; };
  const groups = new Map<string, { row: StaffAppointmentRow; names: string[] }>();
  for (const row of rows) {
    const services = Array.isArray(row.services) ? row.services : [];
    const hasAssignments = services.some(service => String(service.staff_id ?? "").trim());
    const ownServices = hasAssignments
      ? services.filter(service => String(service.staff_id ?? "").trim() === row.staff_id || !!service.co_staff_ids?.includes(row.staff_id))
      : row.appointment_staff_id === row.staff_id ? services : [];
    const names = ownServices.map(service => service.name?.trim() || service.title?.trim() || t("notify.service"));
    if (!hasAssignments && !services.length && row.appointment_staff_id === row.staff_id) {
      names.push(row.service_name?.trim() || t("notify.service"));
    }
    if (!names.length) continue;
    const group = groups.get(row.user_id) ?? { row, names: [] };
    group.names.push(...names);
    groups.set(row.user_id, group);
  }
  return [...groups].map(([userId, { row, names }]) => {
    const name = maskClientName(row.client_name?.trim() || t("notify.walkIn"));
    const number = String(row.invoice_number ?? "").trim();
    const invoice = number ? (number.startsWith("INV-") ? number : `INV-${number.padStart(5, "0")}`) : t("notify.invoiceNotGenerated");
    const departure = clock ? departureLine(row, t, clock) : null;
    const summary = `${name} — ${names.join(", ")}`;
    // First, so a phone that cuts the notification short still shows when to leave.
    return { userId, title: `${invoice} · ${statusWord(row.status)}`, body: departure ? `${departure}\n${summary}` : summary };
  });
}
