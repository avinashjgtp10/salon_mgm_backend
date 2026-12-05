import { Router, Request, Response, NextFunction } from "express";
import { authMiddleware } from "../../middleware/auth.middleware";
import { superAdminMiddleware } from "../../middleware/role.middleware";
import { AppError } from "../../middleware/error.middleware";
import { cleanTerms, MAX_TERMS, MAX_TERM_LENGTH, readGlossary, resetGlossary, saveGlossary } from "../../config/glossary";

// The "Do Not Translate" word list (see config/glossary.ts). Reading is public: the sign-in and booking pages need it
// too, and it holds nothing private. Changing it is for Super Admin.
const router = Router();

type AuthedRequest = Request & { user?: { userId: string } };
const wrap = (fn: (req: AuthedRequest) => Promise<unknown>) => async (req: AuthedRequest, res: Response, next: NextFunction) => {
    try { return res.json({ success: true, data: await fn(req) }); } catch (err: any) {
        if (err?.code === "42P01") return next(new AppError(503, "Run Migration/create_platform_translation_glossary.sql first", "MIGRATION_PENDING"));
        return next(err);
    }
};

function termsFrom(body: unknown): string[] {
    const list = (body as { terms?: unknown } | null)?.terms;
    if (!Array.isArray(list) || list.some((t) => typeof t !== "string")) {
        throw new AppError(400, "terms must be a list of words", "VALIDATION_ERROR");
    }
    const terms = cleanTerms(list as string[]);
    if (terms.length > MAX_TERMS) throw new AppError(400, `The list can hold ${MAX_TERMS} words at most`, "VALIDATION_ERROR");
    const long = terms.find((t) => t.length > MAX_TERM_LENGTH);
    if (long) throw new AppError(400, `"${long.slice(0, 30)}…" is longer than ${MAX_TERM_LENGTH} characters`, "VALIDATION_ERROR");
    return terms;
}

router.get("/", wrap(() => readGlossary()));
router.put("/", authMiddleware, superAdminMiddleware, wrap((req) => saveGlossary(termsFrom(req.body), req.user!.userId)));
router.delete("/", authMiddleware, superAdminMiddleware, wrap(() => resetGlossary()));

export default router;
