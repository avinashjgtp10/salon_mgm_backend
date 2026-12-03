import { Request, Response, NextFunction } from 'express';
import { AppError } from '../../middleware/error.middleware';
import { sendSuccess } from '../utils/response.util';
import { paymentsService } from './payments.service';
import { paymentMethodChangeService } from './payment-method-change.service';
import { CreatePaymentBody } from './payments.types';

type AuthRequest = Request & { user?: { userId: string; role?: string; salonId?: string | null } };

export const paymentsController = {

  async create(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const userId = req.user?.userId;
      const salonId = req.user?.salonId;
      if (!userId) throw new AppError(401, 'Unauthorized', 'UNAUTHORIZED');
      if (!salonId) throw new AppError(403, 'Salon context required', 'NO_SALON_CONTEXT');

      const body = req.body as CreatePaymentBody;
      body.salon_id = salonId; // enforce JWT value — ignore whatever client sent
      if (typeof body.gross_amount !== 'number' || body.gross_amount < 0)
        throw new AppError(400, 'gross_amount must be a non-negative number', 'VALIDATION_ERROR');
      if (typeof body.net_amount !== 'number' || body.net_amount < 0)
        throw new AppError(400, 'net_amount must be a non-negative number', 'VALIDATION_ERROR');
      if (!body.payment_method)
        throw new AppError(400, 'payment_method is required', 'VALIDATION_ERROR');

      const payment = await paymentsService.create(body, userId);
      return sendSuccess(res, 201, payment, 'Payment recorded successfully');
    } catch (err) { return next(err); }
  },

  // PATCH /payments/appointment/:id/method  { from, to } — correct a wrongly chosen payment method on a paid bill
  async changeMethod(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const userId = req.user?.userId;
      const salonId = req.user?.salonId;
      if (!userId) throw new AppError(401, 'Unauthorized', 'UNAUTHORIZED');
      if (!salonId) throw new AppError(403, 'Salon context required', 'NO_SALON_CONTEXT');
      const result = await paymentMethodChangeService.change({
        salonId,
        appointmentId: String(req.params.id || '').trim(),
        from: req.body?.from,
        to: req.body?.to,
        amount: req.body?.amount,
        legs: req.body?.legs,
        userId,
      });
      return sendSuccess(res, 200, result, 'Payment method updated');
    } catch (err) { return next(err); }
  },

  // GET /payments/appointment/:appointmentId/collectors — who collected each payment (View Bill)
  async getCollectors(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const salonId = req.user?.salonId;
      if (!salonId) throw new AppError(403, 'Salon context required', 'NO_SALON_CONTEXT');
      const id = String(req.params.appointmentId || '').trim();
      if (!/^[0-9a-f-]{36}$/i.test(id)) throw new AppError(400, 'appointmentId must be a UUID', 'VALIDATION_ERROR');
      const collectors = await paymentsService.getCollectors(id, salonId);
      return sendSuccess(res, 200, collectors, 'Collectors fetched successfully');
    } catch (err) { return next(err); }
  },

  async getByAppointmentId(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const salonId = req.user?.salonId;
      if (!salonId) throw new AppError(403, 'Salon context required', 'NO_SALON_CONTEXT');
      const id = String(req.params.appointmentId || '').trim();
      if (!/^[0-9a-f-]{36}$/i.test(id)) throw new AppError(400, 'appointmentId must be a UUID', 'VALIDATION_ERROR');
      const payment = await paymentsService.getByAppointmentId(id, salonId);
      return sendSuccess(res, 200, payment, 'Payment fetched successfully');
    } catch (err) { return next(err); }
  },

  async listBySalon(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const salonId = req.user?.salonId;
      if (!salonId) throw new AppError(403, 'Salon context required', 'NO_SALON_CONTEXT');
      const payments = await paymentsService.listBySalon(salonId);
      return sendSuccess(res, 200, payments, 'Payments fetched successfully');
    } catch (err) { return next(err); }
  },
};
