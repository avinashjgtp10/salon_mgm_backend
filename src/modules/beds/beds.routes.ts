import { Router, Request, Response, NextFunction } from "express";
import { authMiddleware } from "../../middleware/auth.middleware";
import { roleMiddleware } from "../../middleware/role.middleware";
import { requirePermission, requireAnyPermission } from "../../middleware/permission.middleware";
import { requireModule } from "../../middleware/moduleLock.middleware";
import { AppError } from "../../middleware/error.middleware";
import { sendSuccess } from "../utils/response.util";
import { bedsService as s } from "./beds.service";
import { BED_MANUAL_STATUSES, type Actor, type BedStatus } from "./beds.types";

// Catalog → Beds. Salon-scoped through the JWT; permission keys in Migration/create_beds.sql.
const router = Router();
const guard = [authMiddleware, roleMiddleware("salon_owner", "admin", "staff"), requireModule("beds")];
// The bed picker in the appointment form only needs to LIST beds, so booking staff may read too.
const view = requireAnyPermission(["view_beds", "manage_bed_assignments", "create_appointment", "edit_appointment", "view_calendar"]);
const add = requirePermission("add_bed");
const edit = requirePermission("edit_bed");
const del = requirePermission("delete_bed");

type R = Request & { user?: { userId: string; salonId?: string | null } };
const actor = (req: R): Actor => {
  if (!req.user?.userId) throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
  if (!req.user.salonId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
  return { userId: req.user.userId, salonId: req.user.salonId };
};
const csv = (v: unknown) => String(v || "").split(",").map((x) => x.trim()).filter(Boolean);
const h = (status: number, msg: string, fn: (req: R) => Promise<unknown>) =>
  async (req: Request, res: Response, next: NextFunction) => {
    try { return sendSuccess(res, status, await fn(req as R), msg); } catch (e) { return next(e); }
  };

// Static paths first — otherwise "/:id" swallows them.
const assign = requireAnyPermission(["edit_bed", "manage_bed_assignments"]);
router.get("/staff-options", ...guard, assign, h(200, "Staff fetched", (r) => s.staffOptions(actor(r).salonId)));
router.patch("/equipment/:eid", ...guard, edit, h(200, "Equipment updated", (r) => s.updateEquipment(actor(r), String(r.params.eid), r.body ?? {})));
router.delete("/equipment/:eid", ...guard, edit, h(200, "Equipment deleted", (r) => s.removeEquipment(actor(r), String(r.params.eid))));
router.get("/availability", ...guard, view, h(200, "Availability fetched", (r) => s.availability(actor(r).salonId, r.query as any)));
router.get("/board", ...guard, view, h(200, "Board fetched", (r) => s.board(actor(r).salonId, r.query, csv(r.query.branch_id).length ? csv(r.query.branch_id) : undefined)));
router.get("/report/summary", ...guard, view, h(200, "Summary fetched", (r) => s.summary(actor(r).salonId, csv(r.query.branch_id).length ? csv(r.query.branch_id) : undefined)));
router.get("/report/utilization", ...guard, view, h(200, "Utilization fetched", (r) => s.utilization(actor(r).salonId, r.query, csv(r.query.branch_id).length ? csv(r.query.branch_id) : undefined)));

router.get("/rooms", ...guard, view, h(200, "Rooms fetched", (r) => s.listRooms(actor(r).salonId, csv(r.query.branch_id).length ? csv(r.query.branch_id) : undefined)));
router.post("/rooms", ...guard, add, h(201, "Room created", (r) => s.createRoom(actor(r), r.body ?? {})));
router.patch("/rooms/:id", ...guard, edit, h(200, "Room updated", (r) => s.updateRoom(actor(r), String(r.params.id), r.body ?? {})));
router.get("/rooms/:id/schedule", ...guard, view, h(200, "Schedule fetched", (r) => s.roomSchedule(actor(r).salonId, String(r.params.id), r.query)));
router.get("/rooms/:id/equipment", ...guard, view, h(200, "Equipment fetched", (r) => s.listEquipment(actor(r).salonId, String(r.params.id))));
router.post("/rooms/:id/equipment", ...guard, edit, h(201, "Equipment added", (r) => s.addEquipment(actor(r), String(r.params.id), r.body ?? {})));
router.delete("/rooms/:id", ...guard, del, h(200, "Room deleted", (r) => s.removeRoom(actor(r), String(r.params.id))));

router.get("/", ...guard, view, h(200, "Beds fetched", (r) => {
  const q = r.query;
  return s.list(actor(r).salonId, {
    search: String(q.search || "").trim() || undefined,
    status: csv(q.status).filter((x): x is BedStatus => [...BED_MANUAL_STATUSES, "occupied"].includes(x as BedStatus)),
    bed_type: csv(q.bed_type).length ? csv(q.bed_type) : undefined,
    branch_id: csv(q.branch_id).length ? csv(q.branch_id) : undefined,
    room_id: csv(q.room_id).length ? csv(q.room_id) : undefined,
    is_active: q.is_active === undefined ? undefined : q.is_active === "true",
  });
}));
router.post("/", ...guard, add, h(201, "Bed created", (r) => s.create(actor(r), r.body ?? {})));
router.get("/:id", ...guard, view, h(200, "Bed fetched", (r) => s.get(actor(r).salonId, String(r.params.id))));
router.patch("/:id", ...guard, edit, h(200, "Bed updated", (r) => s.update(actor(r), String(r.params.id), r.body ?? {})));
router.patch("/:id/assignment", ...guard, assign, h(200, "Assignment updated", (r) => s.assign(actor(r), String(r.params.id), r.body ?? {})));
router.patch("/:id/status", ...guard, edit, h(200, "Bed status updated", (r) => s.setStatus(actor(r), String(r.params.id), r.body ?? {})));
router.delete("/:id", ...guard, del, h(200, "Bed deleted", (r) => s.remove(actor(r), String(r.params.id))));

export default router;
