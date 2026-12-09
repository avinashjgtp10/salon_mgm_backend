// src/modules/clients/clients.routes.ts
import { Router } from "express";
import { authMiddleware } from "../../middleware/auth.middleware";
import { requireModule } from "../../middleware/moduleLock.middleware";
import { roleMiddleware } from "../../middleware/role.middleware";
import { requirePermission, requireAnyPermission } from "../../middleware/permission.middleware";
import { uploadMiddleware } from "../../middleware/upload.middleware";
import { clientsController } from "./clients.controller";
import { upload } from "./clients.upload";
import { clientNotesController } from "../client-notes/client-notes.controller";
import { clientCommunicationController } from "../client-communication/client-communication.controller";
import { reviewsController } from "../reviews/reviews.controller";
import {
    validateCreateClient,
    validateUpdateClient,
    validateClientsListQuery,
    validateMergeClients,
    validateBlockClients,
    validateUnblockClients,
    validateSearchClients,
} from "./clients.validator";
import { managersOnlyClientAddresses } from "./clientAddressPrivacy";

const router = Router();
const ownerAdmin = roleMiddleware("salon_owner", "admin");
const ownerAdminStaff = roleMiddleware("salon_owner", "admin", "staff");
// Quick Sale and Calendar both need to look up/select a client to build a
// sale or appointment, even for staff who weren't separately granted Client
// view access — same reasoning already applied to Services/Products/
// Packages/Memberships. This was the gap: everywhere else got this
// treatment, Clients didn't, which broke booking/checkout for anyone
// granted only create_sales. create_appointment is also OR'd in — a role
// scoped to just "Create Booking Appointment" (Calendar permissions rename
// ticket) hit a real 403 searching for a client while building a brand-new
// booking, since it has neither view_clients nor create_sales.
const viewClients = requireAnyPermission(["view_clients", "create_sales", "create_appointment", "manage_calendar", "calendar_view_client"]);

// Quick Sale's client panel has its own independent Edit / History keys (quick_sale_edit_client,
// quick_sale_client_history). They are NOT the Clients module's edit_clients / view_client_history:
// either key grants the action, and neither one switches the other on.
// The Calendar booking flow has the same three independent keys (calendar_view_client / calendar_edit_client /
// calendar_client_history).
const editClients = requireAnyPermission(["edit_clients", "quick_sale_edit_client", "calendar_edit_client"]);
const viewClientHistory = requireAnyPermission(["view_client_history", "quick_sale_client_history", "calendar_client_history"]);

router.use(authMiddleware, requireModule("clients"));
// Client addresses are for managers and receptionists only, in every response below.
router.use(managersOnlyClientAddresses);

// LIST + CREATE
router.get("/", authMiddleware, ownerAdminStaff, viewClients, validateClientsListQuery, clientsController.list);
router.post("/", authMiddleware, ownerAdminStaff, requirePermission("create_clients"), validateCreateClient, clientsController.create);

// Avatar upload (stateless — must be BEFORE /:clientId)
router.post("/upload-avatar", authMiddleware, ownerAdmin, uploadMiddleware.single("avatar"), clientsController.uploadAvatar);

// EXPORT (same filters)
// export_clients is a self-contained permission covering every export
// format (csv/excel/pdf) for this module — unlike most other modules, the
// System export_csv/export_excel/export_pdf master keys are NOT also
// required here. Requiring them made a role with Export Client switched ON
// still fail (403) whenever the matching System format key was off, which
// read as "the permission doesn't work".
router.get("/export", authMiddleware, ownerAdminStaff, requirePermission("export_clients"), validateClientsListQuery, clientsController.export);

// IMPORT — role widened from owner/admin-only to ownerAdminStaff so
// import_clients is actually meaningful to grant a staff member (see the
// Clients permissions ticket). import_file (System) is now a global master
// gate, required in addition to import_clients.
router.post("/import", authMiddleware, ownerAdminStaff, requirePermission("import_clients"), requirePermission("import_file"), upload.single("file"), clientsController.import);

// GET /api/v1/clients/duplicates?phone_number=...
router.get("/duplicates", authMiddleware, ownerAdminStaff, requirePermission("view_clients"), clientsController.findDuplicates);

// MERGE
router.post("/merge", authMiddleware, ownerAdmin, validateMergeClients, clientsController.merge);
router.post("/merge-duplicates", authMiddleware, ownerAdmin, clientsController.mergeAllDuplicates);

// BLOCK / UNBLOCK — role widened from owner/admin-only to ownerAdminStaff,
// plus a real permission check added (previously none at all — see the
// Clients permissions ticket).
router.post("/block", authMiddleware, ownerAdminStaff, requirePermission("block_client"), validateBlockClients, clientsController.block);
router.patch("/block", authMiddleware, ownerAdminStaff, requirePermission("block_client"), validateBlockClients, clientsController.block);
router.post("/unblock", authMiddleware, ownerAdminStaff, requirePermission("block_client"), validateUnblockClients, clientsController.unblock);

// SEARCH — must be BEFORE /:clientId
router.get("/search", authMiddleware, ownerAdminStaff, viewClients, validateSearchClients, clientsController.search);

// Match many phone numbers to clients in one request (bulk imports). Same access as search.
router.post("/lookup-phones", authMiddleware, ownerAdminStaff, viewClients, clientsController.lookupPhones);

// Smart Filter for campaigns — must be BEFORE /:clientId
router.get("/filter", authMiddleware, ownerAdmin, clientsController.filterForCampaign);

// Clients with history stats (for Client History page filters) — must be BEFORE /:clientId
router.get(
    "/with-history-stats",
    authMiddleware,
    ownerAdminStaff,
    viewClientHistory,
    clientsController.listWithHistoryStats
);

// HISTORY for one client — must be BEFORE /:clientId
router.get(
    "/:clientId/history",
    authMiddleware,
    ownerAdminStaff,
    viewClientHistory,
    clientsController.getHistory
);

// Coupons of one client (Client History > Coupons)
router.get("/:clientId/coupons", authMiddleware, ownerAdminStaff, viewClientHistory, clientsController.getCoupons);

// Referral-code lookup (for the "Referred by" field) — must be BEFORE /:clientId
router.get("/referral/:code", authMiddleware, ownerAdminStaff, requirePermission("view_clients"), clientsController.lookupReferralCode);

// Client profile lookup (packages/memberships/history/loyalty in one call) via
// POST body instead of a GET query string — must be BEFORE /:clientId
router.post(
    "/:clientId/details",
    authMiddleware,
    ownerAdminStaff,
    viewClients,
    clientsController.getByIdDetails
);

// GET / PATCH / DELETE by id
router.get("/:clientId", authMiddleware, ownerAdminStaff, viewClients, clientsController.getById);
router.patch("/:clientId", authMiddleware, ownerAdminStaff, editClients, validateUpdateClient, clientsController.update);
router.delete("/:clientId", authMiddleware, ownerAdminStaff, requirePermission("delete_clients"), clientsController.remove);

// NOTES
router.get("/:clientId/notes", authMiddleware, ownerAdminStaff, requirePermission("view_clients"), clientNotesController.list);
router.post("/:clientId/notes", authMiddleware, ownerAdminStaff, editClients, clientNotesController.create);
router.patch("/:clientId/notes/:id", authMiddleware, ownerAdminStaff, editClients, clientNotesController.update);
router.delete("/:clientId/notes/:id", authMiddleware, ownerAdminStaff, editClients, clientNotesController.delete);

// COMMUNICATIONS
router.get("/:clientId/communications", authMiddleware, ownerAdminStaff, requirePermission("view_clients"), clientCommunicationController.list);

// FEEDBACK & REVIEW
router.get("/:clientId/reviews", authMiddleware, ownerAdminStaff, requirePermission("view_clients"), reviewsController.listForClient);

export default router;