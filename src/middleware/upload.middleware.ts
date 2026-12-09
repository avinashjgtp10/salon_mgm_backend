import multer from "multer";
import path from "path";
import fs from "fs";
import { AppError } from "./error.middleware";

// __dirname-relative traversal breaks once esbuild bundles this file into a
// single dist/index.js: the extra directory level collapses and "../../uploads"
// escapes past the app root entirely (e.g. /app/dist -> /uploads). process.cwd()
// is stable across both the bundled prod build (WORKDIR /app) and local
// ts-node-dev (run from the repo root).
const uploadDir = path.join(process.cwd(), "uploads");
fs.mkdirSync(uploadDir, { recursive: true });

const storage = multer.diskStorage({
    destination: (_req, _file, cb) => {
        cb(null, uploadDir);
    },
    filename: (_req, file, cb) => {
        const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9);
        cb(null, file.fieldname + "-" + uniqueSuffix + path.extname(file.originalname));
    },
});

const fileFilter = (
    _req: any,
    file: Express.Multer.File,
    cb: multer.FileFilterCallback
) => {
    // SVG and web pages can carry script, and the saved file keeps the original extension.
    const unsafe = file.mimetype.includes("svg") || /\.(svgz?|x?html?|xml|js)$/i.test(file.originalname);
    if (file.mimetype.startsWith("image/") && !unsafe) {
        cb(null, true);
    } else {
        cb(new AppError(400, "Only image files are allowed", "VALIDATION_ERROR"));
    }
};

export const uploadMiddleware = multer({
    storage,
    fileFilter,
    limits: {
        fileSize: 5 * 1024 * 1024, // 5 MB
    },
});

/** Work Gallery videos. The saved file keeps its extension, which is how a video is recognised later. */
export const videoUploadMiddleware = multer({
    storage,
    fileFilter: (_req: any, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
        if (/^video\/(mp4|webm|quicktime)$/.test(file.mimetype) && /\.(mp4|webm|mov)$/i.test(file.originalname)) cb(null, true);
        else cb(new AppError(400, "Only MP4, WEBM or MOV videos are allowed", "VALIDATION_ERROR"));
    },
    limits: {
        fileSize: 50 * 1024 * 1024, // 50 MB
    },
});
