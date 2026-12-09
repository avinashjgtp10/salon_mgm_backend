import bcrypt from "bcrypt";
import { AppError } from "../../middleware/error.middleware";
import { usersRepo } from "./users.repository";
import { SafeUser, UpdateUserInput } from "./users.types";
import logger from "../../config/logger";
import { getEffectivePermissionsForUser } from "../../middleware/permission.middleware";
import { loadLockedModules } from "../../middleware/moduleLock.middleware";
import { isLunoxEnabled } from "../ai-credentials/ai-credentials.service";
import { rolesRepository } from "../roles/roles.repository";
import { salonsService } from "../salons/salons.service";


const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// A user's WhatsApp Alerts list: the primary users.phone plus up to this many numbers in total.
const MAX_ALERT_NUMBERS = 5;

// Cleans the extra alert numbers: digits only, 8-15 digits, no blanks, no repeats and none equal to the
// primary number. Anything wrong is rejected with a message naming the number, never silently dropped.
function normalizeAlertPhones(input: unknown, primary: string | null | undefined): string[] {
  const primaryDigits = String(primary ?? "").replace(/\D/g, "");
  const seen = new Set<string>(primaryDigits ? [primaryDigits] : []);
  const out: string[] = [];
  for (const raw of Array.isArray(input) ? input : []) {
    const digits = String(raw ?? "").replace(/\D/g, "");
    if (!digits) continue;   // a blank row is just removed
    if (digits.length < 8 || digits.length > 15 || digits.startsWith("0")) {
      throw new AppError(400, `"${raw}" is not a valid phone number`, "VALIDATION_ERROR");
    }
    if (seen.has(digits)) {
      throw new AppError(400, digits === primaryDigits ? "The main alerts number can't be added again" : `"${raw}" is entered more than once`, "VALIDATION_ERROR");
    }
    seen.add(digits);
    out.push(digits);
  }
  if (out.length + 1 > MAX_ALERT_NUMBERS) {
    throw new AppError(400, `You can add up to ${MAX_ALERT_NUMBERS - 1} additional alert numbers`, "VALIDATION_ERROR");
  }
  return out;
}

function toSafeUser(u: any, effectivePermissions: Record<string, boolean> | null = null): SafeUser {
  const fullName =
    (u.full_name?.trim()) ||
    [u.first_name, u.last_name]
      .filter(Boolean)
      .join(" ")
      .trim() ||
    "";

  return {
    id: u.id,
    email: u.email,
    phone: u.phone ?? null,
    alertPhones: u.alert_phones ?? [],
    firstName: u.first_name ?? "",
    lastName: u.last_name ?? null,
    fullName,
    role: u.role,
    roleName: u.role_name ?? null,
    avatarUrl: u.avatar_url ?? null,
    isVerified: u.is_verified ?? false,
    isActive: u.is_active ?? true,
    lastLogin: u.last_login ?? null,
    createdAt: u.created_at,
    updatedAt: u.updated_at,
    businessName: u.business_name ?? null,
    countryCode: u.country_code ?? null,
    isOnboardingComplete: u.is_onboarding_complete ?? false,
    custom_permissions: u.custom_permissions ?? null,
    effective_permissions: effectivePermissions,
  };
}

export const usersService = {

  async me(userId: string, sessionSalonId?: string | null, opts?: { includeSalon?: boolean }) {
    logger.debug(`Fetching current user profile`, { userId });

    const user = await usersRepo.findByIdWithStaffPermissions(userId, sessionSalonId);

    if (!user) {
      logger.warn(`User not found`, { userId });
      throw new AppError(404, "User not found", "USER_NOT_FOUND");
    }

    // effective_permissions is the frontend's single source of truth for
    // usePermissions() — computed via the exact same resolution the backend
    // uses to enforce every request, so the UI can never drift from what's
    // actually allowed. Only meaningful for staff (owner/admin bypass
    // everything, so there's nothing useful to compute for them).
    let effectivePermissions: Record<string, boolean> | null = null;
    if (user.role === "staff" && user.staff_salon_id) {
      const catalog = await rolesRepository.listPermissions();
      effectivePermissions = await getEffectivePermissionsForUser(
        userId,
        user.staff_salon_id,
        catalog.map((p) => p.key)
      );
    }

    // Salon Customization: which modules are locked for this salon. The session's
    // salon wins (owner, staff and impersonation all carry it); a user with no
    // salon yet (super admin, mid-onboarding) simply has none.
    const lockSalonId = sessionSalonId ?? user.staff_salon_id ?? null;
    const lockedModules = lockSalonId ? Array.from(await loadLockedModules(lockSalonId)) : [];

    // LUNOX (AI) is on only for salons Super Admin has saved a Cloudflare key for; the UI shows "Upgrade" otherwise.
    const aiEnabled = lockSalonId ? await isLunoxEnabled(lockSalonId).catch(() => false) : false;

    const safeUser = { ...toSafeUser(user, effectivePermissions), locked_modules: lockedModules, ai_enabled: aiEnabled };
    if (!opts?.includeSalon) {
      logger.debug(`User profile fetched successfully`, { userId });
      return safeUser;
    }

    // Exactly what GET /salons/current returns (owner's own salon, else the session's salon, slug
    // ensured), so the app can load the user and the salon in ONE request instead of two. A user with
    // no salon yet (not onboarded, super admin) simply gets salon: null.
    // Only requested with ?include=salon, so every other /users/profile caller is unaffected.
    const salon = await salonsService.mySalon(userId, sessionSalonId).catch(() => null);

    logger.debug(`User profile (with salon) fetched successfully`, { userId });
    return { ...safeUser, salon };
  },

  async list() {
    logger.info(`Fetching all users`);

    const users = await usersRepo.findAll();

    logger.info(`Users fetched`, { count: users.length });

    return users.map((u) => toSafeUser(u));
  },

  async getById(id: string) {
    logger.info(`Fetching user by id`, { id });

    const user = await usersRepo.findById(id);

    if (!user) {
      logger.warn(`User not found`, { id });
      throw new AppError(404, "User not found", "USER_NOT_FOUND");
    }

    return toSafeUser(user);
  },

  // GET /users/:id. Only a platform admin may read any user; everyone else is limited to themselves and the people of
  // their own salon. An unrelated user gets the same 404 as a missing one, so ids can't be probed.
  async getByIdFor(requester: { userId: string; role?: string; salonId?: string | null }, id: string) {
    const allowed =
      requester.role === "admin" ||
      requester.userId === id ||
      (UUID_RE.test(id) && (await usersRepo.belongsToCallerSalon(id, requester.userId, requester.salonId ?? null)));

    if (!allowed) {
      logger.warn(`User lookup refused - not in the caller's salon`, { id, byUserId: requester.userId });
      throw new AppError(404, "User not found", "USER_NOT_FOUND");
    }

    return this.getById(id);
  },

  async update(id: string, input: UpdateUserInput) {
    logger.info(`Updating user`, { id });

    const updates: Record<string, any> = {};

    if (input.firstName !== undefined)
      updates["first_name"] = input.firstName.trim();

    if (input.lastName !== undefined)
      updates["last_name"] = input.lastName?.trim() || null;

    // Rebuild full_name when either name part changes
    if (input.firstName !== undefined || input.lastName !== undefined) {
      const first = (input.firstName ?? "").trim();
      const last  = (input.lastName  ?? "").trim();
      updates["full_name"] = [first, last].filter(Boolean).join(" ") || first;
    }

    if (input.phone !== undefined)
      updates["phone"] = input.phone || null;

    if ((input as any).alertPhones !== undefined) {
      // Compared against the primary number being saved now, else the one already stored.
      const primary = input.phone !== undefined ? input.phone : (await usersRepo.findById(id))?.phone;
      updates["alert_phones"] = normalizeAlertPhones((input as any).alertPhones, primary);
    }

    if (input.avatarUrl !== undefined)
      updates["avatar_url"] = input.avatarUrl;

    if (input.isActive !== undefined)
      updates["is_active"] = input.isActive;

    if (input.role !== undefined)
      updates["role"] = input.role;

    // Profile fields
    if ((input as any).businessName !== undefined)
      updates["business_name"] = (input as any).businessName || null;



    if ((input as any).countryCode !== undefined)
      updates["country_code"] = (input as any).countryCode || null;

    const updated = await usersRepo.updateById(id, updates);

    if (!updated) {
      logger.warn(`User update failed - not found`, { id });
      throw new AppError(404, "User not found", "USER_NOT_FOUND");
    }

    logger.info(`User updated successfully`, { id });

    return toSafeUser(updated);
  },

  async remove(id: string) {
    logger.info(`Deleting user`, { id });

    const ok = await usersRepo.deleteById(id);

    if (!ok) {
      logger.warn(`Delete failed - user not found`, { id });
      throw new AppError(404, "User not found", "USER_NOT_FOUND");
    }

    logger.info(`User deleted successfully`, { id });

    return true;
  },

  async changePassword(userId: string, currentPassword: string, newPassword: string) {
    logger.info(`Changing password`, { userId });

    const user = await usersRepo.findById(userId);
    if (!user) throw new AppError(404, "User not found", "USER_NOT_FOUND");

    const isMatch = await bcrypt.compare(currentPassword, user.password_hash);
    if (!isMatch) {
      throw new AppError(400, "Current password is incorrect", "INVALID_PASSWORD");
    }

    const isSameAsCurrent = await bcrypt.compare(newPassword, user.password_hash);
    if (isSameAsCurrent) {
      throw new AppError(400, "New password must be different from your current password", "SAME_PASSWORD");
    }

    const hash = await bcrypt.hash(newPassword, 12);
    await usersRepo.updateById(userId, { password_hash: hash });

    logger.info(`Password changed successfully`, { userId });
  },
};
