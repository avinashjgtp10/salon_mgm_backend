import type { NextFunction, Request, Response } from "express";
import logger from "../../config/logger";
import { getIO, salonRoom } from "../../config/socket";
import { activityLogsRepository } from "./activity-logs.repository";
import { buildDescription, labelFrom, parseActivity, parseDownload, toIPv4, type ParsedActivity } from "./activity-logs.rules";

type RecordLabel = Awaited<ReturnType<typeof activityLogsRepository.findRecordLabel>>;

async function record(req: Request, parsed: ParsedActivity, responseBody: any, before: RecordLabel, ipAddress: string | null): Promise<void> {
  // Set by authMiddleware on the route. Public requests (online booking, webhooks) have no user and are not logged.
  const user = (req as any).user;
  if (!user?.userId || !user?.salonId) return;
  // Super Admin work is not the salon's activity: both Client Announcements and "login as" a salon or user.
  if (user.platformContext || user.impersonatedBy === "super_admin") return;

  const data = responseBody?.data;
  // The name read before the change is only used when that record belongs to the caller's salon.
  const previous = before && before.salonId === String(user.salonId) ? before.label : null;
  const label = labelFrom(data) ?? labelFrom(req.body) ?? previous;

  await activityLogsRepository.insert({
    salonId: String(user.salonId),
    userId: String(user.userId),
    userRole: user.role ?? null,
    action: parsed.action,
    module: parsed.module,
    entityId: parsed.entityId ?? (typeof data?.id === "string" ? data.id : null),
    description: buildDescription(parsed, label),
    ipAddress,
  });

  // Deliberately carries no data: the web app then re-reads the list through the permission-checked API.
  try {
    getIO().to(salonRoom(String(user.salonId))).emit("activity_log:changed");
  } catch {
    // Socket server not started (tests, scripts).
  }
}

/**
 * Records every successful add / edit / update / delete. One middleware covers all modules, so individual
 * controllers need no logging code. Logging never fails or changes the request itself.
 */
export async function activityLogger(req: Request, res: Response, next: NextFunction): Promise<void> {
  const parsed = parseActivity(req.method, req.originalUrl || "") ?? parseDownload(req.method, req.originalUrl || "");
  if (!parsed) return next();

  // Read now, while the connection is certainly open. req.ip honours the proxy header (app.set("trust proxy", 1)).
  const ipAddress = toIPv4(req.ip);

  // A deleted (or partly updated) record may not be readable afterwards, so take its name first.
  let before: RecordLabel = null;
  if (parsed.isRecordUrl && parsed.entityId && req.headers.authorization) {
    try {
      before = await activityLogsRepository.findRecordLabel(parsed.resource, parsed.entityId);
    } catch (err: any) {
      logger.warn("[activity-log] label lookup failed", { resource: parsed.resource, message: err?.message });
    }
  }

  let responseBody: unknown;
  const originalJson = res.json.bind(res);
  res.json = (body?: any) => {
    responseBody = body;
    return originalJson(body);
  };

  // "finish" fires after the response is sent, so the user never waits for the log to be written.
  res.on("finish", () => {
    if (res.statusCode >= 400) return;
    record(req, parsed, responseBody, before, ipAddress).catch((err) =>
      logger.warn("[activity-log] write failed", { url: req.originalUrl, message: err?.message }),
    );
  });

  next();
}
