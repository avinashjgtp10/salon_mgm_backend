/**
 * Proves a webhook delivery really came from Meta. Meta signs the exact bytes it sends with the App Secret of the
 * Meta app: `X-Hub-Signature-256: sha256=<hmac>`. Each salon saves its own App Secret, so the signature has to match
 * the secret of EVERY salon the delivery would affect — otherwise one salon's secret could be used to act on another.
 */
import crypto from 'crypto'

export type WebhookAccount = {
  salon_id:        string
  app_secret:      string | null
  phone_number_id: string | null
  waba_id:         string | null
}

export type FindAccounts = (salonId: string | null, phoneNumberIds: string[], wabaIds: string[]) => Promise<WebhookAccount[]>

export type SignatureFailure = 'no_signature' | 'no_raw_body' | 'unknown_account' | 'no_app_secret' | 'mismatch'

export type SignatureCheck =
  | { verified: true;  salonIds: string[] }
  | { verified: false; salonIds: string[]; reason: SignatureFailure }

// 'log' (default) processes everything and only reports failures; 'enforce' rejects them. Start in 'log': a salon with
// a missing or wrong App Secret would otherwise stop receiving messages without anyone noticing why.
export const signatureMode = (): 'log' | 'enforce' =>
  process.env.WHATSAPP_WEBHOOK_SIGNATURE_MODE?.trim().toLowerCase() === 'enforce' ? 'enforce' : 'log'

export function signatureMatches(rawBody: Buffer, header: string, appSecret: string): boolean {
  const provided = Buffer.from(header.trim())
  const expected = Buffer.from(`sha256=${crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex')}`)
  return provided.length === expected.length && crypto.timingSafeEqual(provided, expected)
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

/** Every (entry, change) pair in a delivery — Meta may put several in one request. */
export function webhookChanges(body: any): Array<{ entryId: string; field: string; value: any }> {
  const entries: any[] = Array.isArray(body?.entry) ? body.entry : []
  return entries.flatMap((entry) =>
    (Array.isArray(entry?.changes) ? entry.changes : []).map((change: any) => ({
      entryId: text(entry?.id), field: text(change?.field), value: change?.value,
    }))
  )
}

// The values the processing code reads to decide whose number an event is about.
const phoneIdsOf = (value: any): string[] =>
  [value?.metadata?.phone_number_id, value?.phone_number_id, value?.phone_number].map(text).filter(Boolean)

export async function checkWebhookSignature(
  input: { rawBody: Buffer | undefined; signature: string | undefined; body: unknown; routeSalonId: string | null },
  findAccounts: FindAccounts
): Promise<SignatureCheck> {
  const changes = webhookChanges(input.body)
  const accounts = await findAccounts(
    input.routeSalonId,
    [...new Set(changes.flatMap((c) => phoneIdsOf(c.value)))],
    [...new Set(changes.map((c) => c.entryId).filter(Boolean))]
  )

  // Each group is one thing the delivery touches; the signature must match a secret saved for each of them.
  const groups: WebhookAccount[][] = []
  if (input.routeSalonId) groups.push(accounts.filter((a) => a.salon_id === input.routeSalonId))
  let unknown = !input.routeSalonId && changes.length === 0
  for (const change of changes) {
    const byPhone = phoneIdsOf(change.value)
      .map((id) => accounts.filter((a) => text(a.phone_number_id) === id))
      .filter((g) => g.length > 0)
    if (byPhone.length) { groups.push(...byPhone); continue }
    // Account-level events carry no phone number id; the entry id is the WhatsApp Business Account.
    const byWaba = accounts.filter((a) => change.entryId !== '' && text(a.waba_id) === change.entryId)
    if (byWaba.length) groups.push(byWaba)
    else if (!input.routeSalonId) unknown = true
  }

  const salonIds = [...new Set(groups.flat().map((a) => a.salon_id))]
  const fail = (reason: SignatureFailure): SignatureCheck => ({ verified: false, salonIds, reason })

  if (unknown || groups.some((g) => g.length === 0)) return fail('unknown_account')
  if (!input.signature) return fail('no_signature')
  if (!input.rawBody) return fail('no_raw_body')

  for (const group of groups) {
    const secrets = group.map((a) => text(a.app_secret)).filter(Boolean)
    if (secrets.length === 0) return fail('no_app_secret')
    if (!secrets.some((s) => signatureMatches(input.rawBody as Buffer, input.signature as string, s))) return fail('mismatch')
  }
  return { verified: true, salonIds }
}
