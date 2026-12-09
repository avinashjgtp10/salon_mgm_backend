import { NextFunction, Request, Response } from 'express';
import { AppError } from '../../middleware/error.middleware';
import { sendSuccess } from '../utils/response.util';
import { getSalonId } from '../utils/tenant.util';
import { tabbyRepository } from './tabby.repository';
import { tabbyService } from './tabby.service';

type AuthRequest = Request & { user?: { userId: string; role?: string; salonId?: string | null } };

// The salon always comes from the signed-in user's token (getSalonId), never from
// the request body or URL, so one salon can't read or change another's Tabby setup.
export const tabbyController = {

  async getConfig(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const data = await tabbyService.getConfigViews(getSalonId(req));
      return sendSuccess(res, 200, data, 'Tabby settings fetched successfully');
    } catch (err) { return next(err); }
  },

  async saveConfig(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const view = await tabbyService.saveConfig(getSalonId(req), req.body ?? {});
      return sendSuccess(res, 200, view, 'Tabby settings saved successfully');
    } catch (err) { return next(err); }
  },

  async testConnection(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const result = await tabbyService.testConnection(getSalonId(req), req.body?.environment);
      return sendSuccess(res, 200, result, result.ok ? 'Connection test passed' : 'Connection test failed');
    } catch (err) { return next(err); }
  },

  async setActive(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      if (typeof req.body?.active !== 'boolean') throw new AppError(400, 'active must be true or false', 'VALIDATION_ERROR');
      const view = await tabbyService.setActive(getSalonId(req), req.body.environment, req.body.active);
      return sendSuccess(res, 200, view, req.body.active ? 'Tabby enabled' : 'Tabby disabled');
    } catch (err) { return next(err); }
  },

  /** Payment history / reconciliation list: provider ids, amounts, status. Never any key. */
  async listPayments(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
      const offset = Math.max(0, Number(req.query.offset) || 0);
      const rows = await tabbyRepository.listPayments(getSalonId(req), limit, offset);
      return sendSuccess(res, 200, rows, 'Tabby payments fetched successfully');
    } catch (err) { return next(err); }
  },

  /**
   * Cheap read for checkout screens: is Tabby switched on for in-store payments?
   * Returns flags only, never keys or the merchant code.
   */
  async availability(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const row = await tabbyRepository.findActiveConfig(getSalonId(req));
      const ready = !!row && !!row.encrypted_secret_key && !!row.merchant_code;
      return sendSuccess(res, 200, {
        pos_available: ready && row!.pos_enabled,
        online_available: ready && row!.online_enabled,
        currency: row?.currency ?? 'AED',
        environment: row?.environment ?? null,
      }, 'Tabby availability fetched successfully');
    } catch (err) { return next(err); }
  },
};
