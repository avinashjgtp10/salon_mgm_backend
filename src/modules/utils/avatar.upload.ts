import AWS from "aws-sdk";
import path from "path";
import fs from "fs";
import logger from "../../config/logger";

// ── S3 client ─────────────────────────────────────────────────────────────────
export const s3 = new AWS.S3({
  region: process.env.AWS_REGION || "us-east-1",
  // Without these a bad connection or bad keys can leave a request waiting forever.
  maxRetries: 1,
  httpOptions: { connectTimeout: 10_000, timeout: 60_000 }, // timeout = no data moving for 60s
  // If no explicit keys are set the SDK falls back to the EC2 instance's
  // IAM role credentials automatically (recommended on EC2)
  ...(process.env.AWS_ACCESS_KEY_ID && {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  }),
});

export const BUCKET = process.env.AWS_S3_BUCKET || "";

// ── Upload a file (from disk path) to S3 ─────────────────────────────────────
// `keyPrefix` defaults to "avatars" for existing callers (clients.controller
// passes just a bare id/key expecting that folder); pass a different prefix
// (e.g. "order-signatures") to reuse this same upload+fallback logic for
// other per-salon image uploads without dumping them into the avatars folder.
export async function uploadAvatarToS3(
  filePath: string,
  userId: string,
  mimetype: string,
  keyPrefix: string = "avatars",
): Promise<string> {
  const ext = path.extname(filePath);
  const key = `${keyPrefix}/${userId}${ext}`;

  logger.info("[avatarUpload] Uploading avatar to S3", { key, BUCKET });

  if (!BUCKET) {
    // Fallback: serve from local /uploads directory when S3 is not configured.
    // Relative path, not prefixed with config.publicBaseUrl — the frontend
    // resolves this against whatever origin it's being served from (see
    // resolveMediaUrl), and it no longer depends on a public tunnel being up
    // just to view images inside the app itself.
    logger.warn("[avatarUpload] AWS_S3_BUCKET not set — serving file locally");
    const filename = path.basename(filePath);
    return `/uploads/${filename}`;
  }

  const fileContent = fs.readFileSync(filePath);

  const params: AWS.S3.PutObjectRequest = {
    Bucket: BUCKET,
    Key: key,
    Body: fileContent,
    ContentType: mimetype,
  };

  const result = await s3.upload(params).promise();
  logger.info("[avatarUpload] Upload successful", { location: result.Location });

  // Clean up local temp file
  try { fs.unlinkSync(filePath); } catch { /* ignore */ }

  // The bucket is private (no public-read ACL/policy) — hand back our own
  // proxy URL (see media.controller.ts) instead of the raw S3 Location,
  // which 403s for anyone without the account's own credentials. Relative,
  // not prefixed with config.publicBaseUrl, for the same reason as the local
  // fallback above — see resolveMediaUrl on the frontend.
  return `/api/v1/media/${key}`;
}
