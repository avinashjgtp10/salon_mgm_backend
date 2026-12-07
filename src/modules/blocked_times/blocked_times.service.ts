import logger from "../../config/logger";
import { AppError } from "../../middleware/error.middleware";
import { blockedTimesRepository } from "./blocked_times.repository";
import { shiftProblem } from "./blocked_times.shift";
import type {
  BlockedTime,
  CreateBlockedTimeBody,
  UpdateBlockedTimeBody,
  BlockedTimeFilters,
} from "./blocked_times.types";

// A block on another salon's staff member would close their calendar to bookings
async function requireSalonStaff(staffId: string, salonId: string): Promise<void> {
  if (!(await blockedTimesRepository.isSalonStaff(staffId, salonId)))
    throw new AppError(404, "Staff not found", "NOT_FOUND");
}

async function requireWithinShift(staffId: string, date: string, startTime: string, endTime: string): Promise<void> {
  const problem = shiftProblem(await blockedTimesRepository.findShiftRows(staffId, date), startTime, endTime);
  if (problem) throw new AppError(400, problem, "OUTSIDE_SHIFT");
}

// The DATE column arrives as a Date at local midnight.
const ymd = (v: unknown): string =>
  v instanceof Date
    ? `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, "0")}-${String(v.getDate()).padStart(2, "0")}`
    : String(v).slice(0, 10);

export const blockedTimesService = {

  async create(params: {
    requesterUserId: string;
    body: CreateBlockedTimeBody;
  }): Promise<BlockedTime> {
    const { requesterUserId, body } = params;
    await requireSalonStaff(body.staff_id, body.salon_id);
    await requireWithinShift(body.staff_id, body.date, body.start_time, body.end_time);

    // Prevent creating a duplicate overlapping block for the same staff/date
    const overlap = await blockedTimesRepository.hasOverlap({
      staffId: body.staff_id,
      date: body.date,
      startTime: body.start_time,
      endTime: body.end_time,
    });
    if (overlap) {
      throw new AppError(
        409,
        "A blocked time already exists that overlaps this period for the selected staff.",
        "CONFLICT"
      );
    }

    const record = await blockedTimesRepository.create(body, requesterUserId);
    logger.info("blockedTimesService.create success", { id: record.id });
    return record;
  },

  async list(filters: BlockedTimeFilters): Promise<BlockedTime[]> {
    if (!filters.salon_id && !filters.staff_id) {
      throw new AppError(400, "salon_id or staff_id is required", "VALIDATION_ERROR");
    }
    return blockedTimesRepository.list(filters);
  },

  async getById(id: string, salonId: string): Promise<BlockedTime> {
    const record = await blockedTimesRepository.findById(id, salonId);
    if (!record) throw new AppError(404, "Blocked time not found", "NOT_FOUND");
    return record;
  },

  async update(params: {
    id: string;
    salonId: string;
    requesterUserId: string;
    patch: UpdateBlockedTimeBody;
  }): Promise<BlockedTime> {
    const { id, salonId, patch } = params;

    // 404 rather than 403, so another salon can't learn that the record exists
    const existing = await blockedTimesRepository.findById(id, salonId);
    if (!existing) throw new AppError(404, "Blocked time not found", "NOT_FOUND");
    if (patch.staff_id) await requireSalonStaff(patch.staff_id, salonId);

    // Validate no overlap with other blocks (excluding self)
    const newStart = patch.start_time ?? existing.start_time;
    const newEnd = patch.end_time ?? existing.end_time;
    const newDate = patch.date ?? ymd(existing.date);
    const newStaffId = patch.staff_id ?? existing.staff_id;

    // Only when the slot actually moves: an older block outside today's shift can still have its reason changed.
    const moved = newStaffId !== existing.staff_id || newDate !== ymd(existing.date)
      || newStart.slice(0, 5) !== String(existing.start_time).slice(0, 5)
      || newEnd.slice(0, 5) !== String(existing.end_time).slice(0, 5);
    if (moved) await requireWithinShift(newStaffId, newDate, newStart, newEnd);

    if (patch.start_time || patch.end_time || patch.date || patch.staff_id) {
      const overlap = await blockedTimesRepository.hasOverlap({
        staffId: newStaffId,
        date: newDate,
        startTime: newStart,
        endTime: newEnd,
        excludeId: id,
      });
      if (overlap) {
        throw new AppError(
          409,
          "Updated blocked time overlaps an existing block for this staff.",
          "CONFLICT"
        );
      }
    }

    const record = await blockedTimesRepository.update(id, salonId, patch);
    if (!record) throw new AppError(404, "Blocked time not found", "NOT_FOUND");
    logger.info("blockedTimesService.update success", { id });
    return record;
  },

  async delete(id: string, salonId: string): Promise<BlockedTime> {
    const deleted = await blockedTimesRepository.deleteById(id, salonId);
    if (!deleted) throw new AppError(404, "Blocked time not found", "NOT_FOUND");

    logger.info("blockedTimesService.delete success", { id });
    return deleted;
  },
};
