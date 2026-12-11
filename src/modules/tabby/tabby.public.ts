import { NextFunction, Request, Response, Router } from 'express';
import { AppError } from '../../middleware/error.middleware';
import { bookingReadRateLimit, bookingWriteRateLimit } from '../bookings/bookings.rate-limit';
import { validateCreateBooking } from '../bookings/bookings.validator';
import { sendSuccess } from '../utils/response.util';
import { checkOnlineEligibility, getOnlineHoldStatus, getOnlineTabbyConfig, startOnlineCheckout } from './tabby.online';

// UNAUTHENTICATED, like the rest of public booking: anyone with a salon's booking link can reach these.
// The salon comes from the request, but nothing here trusts the browser for money (the amount is always
// worked out on the server) and nothing returns a secret (only the public key and flags).
const router = Router();

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v: unknown, max = 255) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Whether the booking page may offer "Pay with Tabby" for this salon, plus what Tabby's on-page snippet needs. */
router.get('/config', bookingReadRateLimit, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const salonId = str(req.query.salon_id, 64);
    if (!uuid.test(salonId)) throw new AppError(400, 'salon_id is required', 'VALIDATION_ERROR');
    return sendSuccess(res, 200, await getOnlineTabbyConfig(salonId), 'Tabby config fetched');
  } catch (err) { return next(err); }
});

/** The background "is this client eligible" check, run once the services and contact details are known. */
router.post('/eligibility', bookingWriteRateLimit, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const b = req.body ?? {};
    const serviceIds = Array.isArray(b.service_ids) ? b.service_ids.filter((x: unknown) => typeof x === 'string' && uuid.test(x)) : [];
    if (!uuid.test(str(b.salon_id, 64)) || serviceIds.length === 0 || serviceIds.length > 20) {
      throw new AppError(400, 'salon_id and service_ids are required', 'VALIDATION_ERROR');
    }
    const data = await checkOnlineEligibility({
      salon_id: str(b.salon_id, 64), service_ids: serviceIds, home_service: b.home_service === true,
      client_email: str(b.client_email), client_phone: str(b.client_phone, 32),
      service_options: Array.isArray(b.service_options)
        ? b.service_options
          .filter((o: any) => uuid.test(str(o?.service_id, 64)) && Number.isInteger(o?.duration) && o.duration > 0)
          .map((o: any) => ({ service_id: o.service_id, duration: o.duration }))
        : undefined,
    });
    return sendSuccess(res, 200, data, 'Eligibility checked');
  } catch (err) { return next(err); }
});

/** Holds the slot and returns the Tabby page to send the client to. Same body as a normal booking. */
router.post('/checkout', bookingWriteRateLimit, validateCreateBooking, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const lang = req.body?.lang === 'ar' ? 'ar' : 'en';
    // Optional for a normal booking, but Tabby needs it for the payment.
    if (!req.body?.client_email) throw new AppError(400, 'Please enter your email to pay with Tabby.', 'VALIDATION_ERROR');
    return sendSuccess(res, 200, await startOnlineCheckout(req.body, lang), 'Tabby checkout started');
  } catch (err) { return next(err); }
});

/** The return page polls this. The signed token ties it to this one booking. */
router.get('/status/:holdId', bookingReadRateLimit, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const holdId = str(req.params.holdId, 64);
    if (!uuid.test(holdId)) throw new AppError(400, 'Invalid booking', 'VALIDATION_ERROR');
    return sendSuccess(res, 200, await getOnlineHoldStatus(holdId, str(req.query.token, 128)), 'Status fetched');
  } catch (err) { return next(err); }
});

export default router;
