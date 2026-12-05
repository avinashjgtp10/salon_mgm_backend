// Time can only be blocked inside the staff member's scheduled shift. Pure rules: no database.
// Resolved the same way the Calendar draws the day (frontend useStaffSchedule.buildStaffSchedules).

export type ShiftRow = { is_available: boolean; start_time: string | null; end_time: string | null };

const time12 = (hhmm: string): string => {
  const [h, m] = hhmm.split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`;
};

/**
 * Why `start`–`end` ("HH:MM") can't be blocked, or null when it can. `rows` are the staff member's schedule rows that
 * apply to the date, the one for that exact date first, then the weekly one. With no shift set at all, nothing is
 * refused: the Calendar treats such staff as open.
 */
export function shiftProblem(rows: ShiftRow[], start: string, end: string): string | null {
  // An unavailable row that has hours is not a whole day off, so it doesn't replace the shift.
  const shift = rows.find((r) => r.is_available || (!r.start_time && !r.end_time));
  if (!shift) return null;
  if (!shift.is_available) return "This staff member has a day off on this date, so time can't be blocked.";
  if (!shift.start_time || !shift.end_time) return null;

  const from = shift.start_time.slice(0, 5);
  const to = shift.end_time.slice(0, 5);
  const blockStart = start.slice(0, 5);
  const blockEnd = end.slice(0, 5);
  // A shift that ends past midnight is the evening part plus the early part of the day.
  const inside = from <= to
    ? blockStart >= from && blockEnd <= to
    : blockStart >= from || blockEnd <= to;
  return inside ? null : `Blocked time must be within the staff member's shift (${time12(from)} – ${time12(to)}).`;
}
