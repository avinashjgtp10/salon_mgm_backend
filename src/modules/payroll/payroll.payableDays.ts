// Pay for a fixed monthly salary follows the days the person was meant to work (see QA plan P1-14):
//   payable days = rostered days - absent days - 0.5 x half days
//   base pay     = salary / rostered days x payable days
// Approved leave counts as paid for now (unpaid leave types arrive with the leave work). Late counts as present.

export interface AttendanceDayCounts {
    rostered_days: number;
    absent_days: number;
    half_days: number;
    /** Days actually worked on a rostered day: Present or Late = 1, Half Day = 0.5. Optional so older callers still compile. */
    present_days?: number;
    /** Days of approved leave that are not paid (Unpaid type, or beyond the quota). Taken off the payable days like an absence. */
    unpaid_leave_days?: number;
}

export function payableDays(counts: AttendanceDayCounts): number {
    const days = counts.rostered_days - counts.absent_days - 0.5 * counts.half_days - (counts.unpaid_leave_days ?? 0);
    return Math.max(0, Math.min(counts.rostered_days, days));
}

/** Fixed-salary base pay for the period. With no roster, or nothing to take off, the salary is paid in full, exactly as before. */
export function salaryBase(salary: number, counts: AttendanceDayCounts | undefined): number {
    if (!counts || counts.rostered_days <= 0) return salary;
    const payable = payableDays(counts);
    if (payable >= counts.rostered_days) return salary;
    return Math.round((salary / counts.rostered_days) * payable * 100) / 100;
}

/** Flat bonus for a clean month (QA plan P1-16/P1-17): paid only when the person was rostered and had no absence and no half day. */
export function attendanceBonusAmount(bonus: number, counts: AttendanceDayCounts | undefined): number {
    if (!counts || !(bonus > 0) || counts.rostered_days <= 0) return 0;
    return counts.absent_days === 0 && counts.half_days === 0 ? bonus : 0;
}

/** Commission is held back when the person worked fewer days than the owner's minimum (QA plan P1-18). 0 = no minimum. */
export function belowCommissionThreshold(thresholdDays: number, counts: AttendanceDayCounts | undefined): boolean {
    if (!(thresholdDays > 0) || !counts || counts.rostered_days <= 0) return false;
    return (counts.present_days ?? counts.rostered_days) < thresholdDays;
}
