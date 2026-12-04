import { Request, Response, NextFunction } from "express";
import { usersService } from "./users.service";
import { AppError } from "../../middleware/error.middleware";
import { sendSuccess } from "../utils/response.util";
import logger from "../../config/logger";
import { uploadAvatarToS3 } from "../utils/avatar.upload";

interface AuthRequest extends Request {
  user?: {
    userId: string;
    role?: string;
    salonId?: string | null;
  };
}

const getParamString = (value: unknown): string | null => {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (Array.isArray(value) && typeof value[0] === "string" && value[0].trim())
    return value[0].trim();
  return null;
};

export const usersController = {
  /**
   * GET /api/v1/users/profile
   * Protected
   */
  async me(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const userId = req.user?.userId;

      logger.debug("GET /users/profile called", {
        userId,
        method: req.method,
        path: req.originalUrl,
      });

      if (!userId) {
        logger.warn("GET /users/profile unauthorized (missing req.user.userId)", {
          method: req.method,
          path: req.originalUrl,
        });
        throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
      }

      // ?include=salon adds the business fields the Settings profile page needs, in this same call.
      const includeSalon = String(req.query.include ?? "").split(",").map((s) => s.trim()).includes("salon");
      const user = await usersService.me(userId, req.user?.salonId, { includeSalon });

      logger.debug("GET /users/profile success", {
        userId,
        method: req.method,
        path: req.originalUrl,
      });

      return sendSuccess(res, 200, user, "User profile fetched successfully");
    } catch (error) {
      logger.error("GET /users/profile error", {
        method: req.method,
        path: req.originalUrl,
        error,
      });
      return next(error);
    }
  },

  /**
   * GET /api/v1/users
   * Protected (admin in your route middleware)
   */
  async list(req: Request, res: Response, next: NextFunction) {
    try {
      logger.debug("GET /users called", {
        method: req.method,
        path: req.originalUrl,
      });

      const users = await usersService.list();

      logger.debug("GET /users success", {
        count: Array.isArray(users) ? users.length : undefined,
        method: req.method,
        path: req.originalUrl,
      });

      return sendSuccess(res, 200, users, "Users fetched successfully");
    } catch (error) {
      logger.error("GET /users error", {
        method: req.method,
        path: req.originalUrl,
        error,
      });
      return next(error);
    }
  },

      /**
   * PATCH /api/v1/users/:id/role
   * Protected (admin only in routes)
   */
  async updateRole(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const id = getParamString(req.params.id);
      const role = typeof req.body?.role === "string" ? req.body.role.trim() : "";

      logger.debug("PATCH /users/:id/role called", {
        id,
        byUserId: req.user?.userId,
        byRole: req.user?.role,
        method: req.method,
        path: req.originalUrl,
      });

      if (!id) {
        logger.warn("PATCH /users/:id/role validation failed (missing id)", {
          method: req.method,
          path: req.originalUrl,
        });
        throw new AppError(400, "User id is required", "USER_ID_REQUIRED");
      }

      if (!role) {
        logger.warn("PATCH /users/:id/role validation failed (missing role)", {
          id,
          method: req.method,
          path: req.originalUrl,
        });
        throw new AppError(400, "role is required", "ROLE_REQUIRED");
      }

      // ✅ only update role (no other fields)
      const updated = await usersService.update(id, { role });

      logger.info("PATCH /users/:id/role success", {
        id,
        newRole: role,
        method: req.method,
        path: req.originalUrl,
      });

      // ✅ uses your sendSuccess (responses.js style)
      return sendSuccess(res, 200, updated, "User role updated successfully");
    } catch (error) {
      logger.error("PATCH /users/:id/role error", {
        method: req.method,
        path: req.originalUrl,
        error,
      });
      return next(error);
    }
  },


  /**
   * GET /api/v1/users/:id
   * Protected
   */
  async getById(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const id = getParamString(req.params.id);

      logger.debug("GET /users/:id called", {
        id,
        method: req.method,
        path: req.originalUrl,
      });

      if (!id) {
        logger.warn("GET /users/:id validation failed (missing id)", {
          method: req.method,
          path: req.originalUrl,
        });
        throw new AppError(400, "User id is required", "USER_ID_REQUIRED");
      }

      if (!req.user?.userId) {
        throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
      }

      const user = await usersService.getByIdFor(req.user, id);

      logger.debug("GET /users/:id success", {
        id,
        method: req.method,
        path: req.originalUrl,
      });

      return sendSuccess(res, 200, user, "User fetched successfully");
    } catch (error) {
      logger.error("GET /users/:id error", {
        method: req.method,
        path: req.originalUrl,
        error,
      });
      return next(error);
    }
  },

  /**
   * PATCH /api/v1/users/:id
   * Protected
   */
  async update(req: Request, res: Response, next: NextFunction) {
    try {
      const id = getParamString(req.params.id);

      logger.debug("PATCH /users/:id called", {
        id,
        method: req.method,
        path: req.originalUrl,
      });

      if (!id) {
        logger.warn("PATCH /users/:id validation failed (missing id)", {
          method: req.method,
          path: req.originalUrl,
        });
        throw new AppError(400, "User id is required", "USER_ID_REQUIRED");
      }

      const updated = await usersService.update(id, req.body);

      logger.info("PATCH /users/:id success", {
        id,
        method: req.method,
        path: req.originalUrl,
      });

      return sendSuccess(res, 200, updated, "User updated successfully");
    } catch (error) {
      logger.error("PATCH /users/:id error", {
        method: req.method,
        path: req.originalUrl,
        error,
      });
      return next(error);
    }
  },

  /**
   * DELETE /api/v1/users/:id
   * Protected
   */
  async remove(req: Request, res: Response, next: NextFunction) {
    try {
      const id = getParamString(req.params.id);

      logger.debug("DELETE /users/:id called", {
        id,
        method: req.method,
        path: req.originalUrl,
      });

      if (!id) {
        logger.warn("DELETE /users/:id validation failed (missing id)", {
          method: req.method,
          path: req.originalUrl,
        });
        throw new AppError(400, "User id is required", "USER_ID_REQUIRED");
      }

      const result = await usersService.remove(id);

      logger.info("DELETE /users/:id success", {
        id,
        method: req.method,
        path: req.originalUrl,
      });

      return sendSuccess(res, 200, result, "User deleted successfully");
      // Strict REST option:
      // return res.sendStatus(204);
    } catch (error) {
      logger.error("DELETE /users/:id error", {
        method: req.method,
        path: req.originalUrl,
        error,
      });
      return next(error);
    }
  },

  /**
   * PATCH /api/v1/users/me
   * The authenticated user updates their own profile
   */
  async updateMe(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const userId = req.user?.userId;

      logger.debug("PATCH /users/me called", {
        userId,
        method: req.method,
        path: req.originalUrl,
      });

      if (!userId) {
        throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
      }

      const updated = await usersService.update(userId, req.body);

      logger.info("PATCH /users/me success", {
        userId,
        method: req.method,
        path: req.originalUrl,
      });

      return sendSuccess(res, 200, updated, "Profile updated successfully");
    } catch (error) {
      logger.error("PATCH /users/me error", {
        method: req.method,
        path: req.originalUrl,
        error,
      });
      return next(error);
    }
  },

  /**
   * POST /api/v1/users/me/change-password
   * Authenticated user changes their own password.
   */
  async changePassword(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const userId = req.user?.userId;

      logger.debug("POST /users/me/change-password called", { userId });

      if (!userId) throw new AppError(401, "Unauthorized", "UNAUTHORIZED");

      const { currentPassword, newPassword } = req.body;
      await usersService.changePassword(userId, currentPassword, newPassword);

      logger.info("POST /users/me/change-password success", { userId });
      return sendSuccess(res, 200, null, "Password updated successfully.");
    } catch (error) {
      logger.error("POST /users/me/change-password error", { error });
      return next(error);
    }
  },

  /**
   * POST /api/v1/users/me/avatar
   * Upload profile picture — file processed by multer, then stored to S3 (or local)
   */
  async uploadAvatar(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const userId = req.user?.userId;

      logger.debug("POST /users/me/avatar called", {
        userId,
        method: req.method,
        path: req.originalUrl,
      });

      if (!userId) {
        throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
      }

      const file = (req as any).file as Express.Multer.File | undefined;
      if (!file) {
        throw new AppError(400, "No image file provided", "FILE_REQUIRED");
      }

      const avatarUrl = await uploadAvatarToS3(file.path, userId, file.mimetype);

      // Persist the URL in the DB
      const updated = await usersService.update(userId, { avatarUrl });

      logger.info("POST /users/me/avatar success", {
        userId,
        avatarUrl,
        method: req.method,
        path: req.originalUrl,
      });

      return sendSuccess(res, 200, { avatarUrl: updated.avatarUrl }, "Avatar updated successfully");
    } catch (error) {
      logger.error("POST /users/me/avatar error", {
        method: req.method,
        path: req.originalUrl,
        error,
      });
      return next(error);
    }
  },
};

