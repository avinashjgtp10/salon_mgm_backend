import { Request, Response, NextFunction } from 'express'
import { webhooksService } from './webhooks.service'
import logger from '../../../../config/logger'
import { summarizeWebhook } from './webhooks.log'
import { webhooksRepository } from './webhooks.repository'
import { checkWebhookSignature, signatureMode, type SignatureCheck } from './webhooks.signature'

// Salons whose signature has verified since this server started: logged once each, so it is easy to see who is ready.
const verifiedSalons = new Set<string>()

async function verifySignature(req: Request, routeSalonId: string | null): Promise<SignatureCheck> {
  const check = await checkWebhookSignature(
    {
      rawBody: (req as Request & { rawBody?: Buffer }).rawBody,
      signature: req.header('x-hub-signature-256'),
      body: req.body,
      routeSalonId,
    },
    webhooksRepository.findSignatureAccounts
  )
  if (check.verified) {
    for (const salonId of check.salonIds.filter((id) => !verifiedSalons.has(id))) {
      verifiedSalons.add(salonId)
      logger.info('✅ [WEBHOOK] signature verified', { salonId })
    }
  } else {
    // Never log the secret, the signature or the payload.
    logger.warn('⚠️ [WEBHOOK] signature check failed', {
      reason: check.reason, salonIds: check.salonIds, route: routeSalonId ? 'per-salon' : 'global', mode: signatureMode(),
    })
  }
  return check
}

function processInBackground(body: unknown, routeSalonId: string | null, verified: boolean) {
  void webhooksService.handleWebhook(body, routeSalonId, verified).catch(err =>
    logger.error('webhook processing failed', { err })
  )
}

async function receive(req: Request, res: Response, routeSalonId: string | null) {
  if (signatureMode() === 'log') {
    // Answer Meta straight away and process everything; the check only reports.
    res.status(200).json({ success: true })
    const result = await verifySignature(req, routeSalonId).catch((err: any) => {
      logger.warn('[WEBHOOK] signature check could not run', { message: err?.message })
      return null
    })
    processInBackground(req.body, routeSalonId, result?.verified === true)
    return
  }

  let check: SignatureCheck
  try {
    check = await verifySignature(req, routeSalonId)
  } catch (err: any) {
    // Not a verdict on the signature: ask Meta to send it again.
    logger.error('[WEBHOOK] signature check could not run', { message: err?.message })
    res.status(500).json({ success: false })
    return
  }
  if (!check.verified) {
    res.status(401).json({ success: false })
    return
  }
  res.status(200).json({ success: true })
  processInBackground(req.body, routeSalonId, true)
}

export const webhooksController = {

  // ── Global verify — Meta App Dashboard calls this ─────────────────────────
  // GET /api/v1/webhooks/whatsapp
  // Looks up salon by hub.verify_token → returns challenge
  async verifyGlobal(req: Request, res: Response, next: NextFunction) {
    try {
      const mode      = req.query['hub.mode']         as string
      const token     = req.query['hub.verify_token'] as string
      const challenge = req.query['hub.challenge']    as string
      const result    = await webhooksService.verifyGlobal(mode, token, challenge)
      return res.status(200).send(result)
    } catch (e) { return next(e) }
  },

  // ── Global handle — Meta App Dashboard POSTs all events here ──────────────
  // POST /api/v1/webhooks/whatsapp
  // Salon identified by phone_number_id in the payload
  async handleGlobal(req: Request, res: Response) {
    // Logged unconditionally, before any parsing/processing — this is the one
    // line that proves Meta is calling us at all. Everything downstream only
    // logs on specific branches (FAILED status, capability updates), so a
    // silent delivery mystery with zero webhook log lines is otherwise
    // indistinguishable from "Meta never called us".
    logger.info('📩 [WEBHOOK] Incoming payload', summarizeWebhook(req.body))
    await receive(req, res, null)
  },

  // ── Per-salon verify — backward compat ───────────────────────────────────
  async verify(req: Request, res: Response, next: NextFunction) {
    try {
      const salonId   = req.params.salonId as string
      const mode      = req.query['hub.mode']         as string
      const token     = req.query['hub.verify_token'] as string
      const challenge = req.query['hub.challenge']    as string
      const result    = await webhooksService.verify(salonId, mode, token, challenge)
      return res.status(200).send(result)
    } catch (e) { return next(e) }
  },

  // ── Per-salon handle — backward compat ───────────────────────────────────
  async handle(req: Request, res: Response) {
    logger.info('📩 [WEBHOOK] Incoming payload (per-salon)', { salonId: req.params.salonId, ...summarizeWebhook(req.body) })
    await receive(req, res, req.params.salonId as string)
  },
}