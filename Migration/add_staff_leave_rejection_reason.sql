-- Leave rejection reason: why a manager turned a leave request down, shown to
-- the staff member who applied alongside the Rejected status.
--
-- `staff_leaves.reason` is already taken — it is the STAFF MEMBER's reason for
-- applying, written at create time and read by the manager when deciding. The
-- rejection needs its own column so neither overwrites the other.
--
-- NULL on every existing row, and on anything approved, cancelled or pending.
-- Only ever written together with status = 'rejected'.
--
-- Until this runs, the app still rejects leave normally: it sends the reason,
-- the update is refused because the column is missing, and it retries with the
-- status alone (see decide() in useSalonLeaveRequests.ts). The reason is simply
-- not stored, and the staff member sees the older "ask your manager" note.
--
-- Safe to re-run.

ALTER TABLE staff_leaves ADD COLUMN IF NOT EXISTS rejection_reason TEXT;
