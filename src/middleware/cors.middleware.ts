import cors, { CorsOptionsDelegate } from "cors";
import { Request } from "express";
import logger from "../config/logger";

// How long a browser may reuse a preflight answer. Without this Chrome repeats the OPTIONS request every few seconds.
const PREFLIGHT_MAX_AGE_SECONDS = 600;

const corsOptions: CorsOptionsDelegate<Request> = (req, callback) => {
  const originHeader = req.header("Origin");

  // Normalize origin (remove trailing slash if any)
  const origin = originHeader ? originHeader.replace(/\/$/, "") : undefined;

  // Allow all origins if CORS_ALLOW_ALL_ORIGINS=true (equivalent to Django's CORS_ALLOW_ALL_ORIGINS)
  const allowAll = process.env.CORS_ALLOW_ALL_ORIGINS === "true";

  // Retrieve dynamically to ensure env lets it load even if imported early
  const allowedOrigins: string[] = (process.env.CORS_ALLOWED_ORIGINS || process.env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((o) => o.trim().replace(/\/$/, ""))
    .filter((o) => o);

  // Log incoming request origin
  logger.debug(`CORS check - Incoming Origin: ${origin || "No Origin (Postman/Mobile)"}`);

  // Postman / mobile apps (no origin header)
  if (!origin) {
    logger.debug("CORS allowed: No origin detected (Postman or mobile request)");
    return callback(null, {
      origin: true,
      credentials: true,
    });
  }

  // Allow all origins when flag is set
  if (allowAll) {
    logger.debug(`CORS allowed for all origins (CORS_ALLOW_ALL_ORIGINS=true): ${origin}`);
    return callback(null, {
      origin: true,
      credentials: true,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization", "x-api-key", "x-timezone", "x-currency", "x-platform-context"],
      exposedHeaders: ["Content-Disposition"],
      maxAge: PREFLIGHT_MAX_AGE_SECONDS,
    });
  }

  if (allowedOrigins.includes(origin)) {
    logger.debug(`CORS allowed for origin: ${origin}`);

    callback(null, {
      origin: true,
      credentials: true,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization", "x-api-key", "x-timezone", "x-currency", "x-salon-id", "x-platform-context"],
      exposedHeaders: ["Content-Disposition"],
      maxAge: PREFLIGHT_MAX_AGE_SECONDS,
    });

  } else {
    logger.warn(`CORS blocked for origin: ${origin}. Allowed origins: ${allowedOrigins.join(", ")}`);
    callback(null, { origin: false });
  }
};

export const corsMiddleware = cors(corsOptions);
