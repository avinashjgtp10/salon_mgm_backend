import crypto from 'crypto'
import { checkWebhookSignature, signatureMode, type WebhookAccount } from './webhooks.signature'

const A: WebhookAccount = { salon_id: 'salon-a', app_secret: 'secret-a', phone_number_id: '111', waba_id: 'waba-a' }
const B: WebhookAccount = { salon_id: 'salon-b', app_secret: 'secret-b', phone_number_id: '222', waba_id: 'waba-b' }

// Stands in for the database query: returns the accounts matching the salon id, phone number ids or WABA ids.
const finder = (accounts: WebhookAccount[]) => async (salonId: string | null, phones: string[], wabas: string[]) =>
  accounts.filter((a) => a.salon_id === salonId || phones.includes(a.phone_number_id!) || wabas.includes(a.waba_id!))

const messageChange = (phoneNumberId: string) => ({
  field: 'messages', value: { metadata: { phone_number_id: phoneNumberId }, messages: [{ id: 'wamid.1' }] },
})
const delivery = (...changes: any[]) => ({ object: 'whatsapp_business_account', entry: [{ id: 'waba-a', changes }] })

function run(body: unknown, secret: string | null, routeSalonId: string | null = null, accounts = [A, B]) {
  const rawBody = Buffer.from(JSON.stringify(body))
  const signature = secret ? `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}` : undefined
  return checkWebhookSignature({ rawBody, signature, body, routeSalonId }, finder(accounts))
}

describe('webhook signature', () => {
  it('accepts a delivery signed with the salon secret, on both routes', async () => {
    await expect(run(delivery(messageChange('111')), 'secret-a')).resolves.toEqual({ verified: true, salonIds: ['salon-a'] })
    await expect(run(delivery(messageChange('111')), 'secret-a', 'salon-a')).resolves.toMatchObject({ verified: true })
  })

  it('rejects a missing or wrong signature', async () => {
    await expect(run(delivery(messageChange('111')), null)).resolves.toMatchObject({ verified: false, reason: 'no_signature' })
    await expect(run(delivery(messageChange('111')), 'guess')).resolves.toMatchObject({ verified: false, reason: 'mismatch' })
  })

  it('rejects a body changed after signing', async () => {
    const signed = Buffer.from(JSON.stringify(delivery(messageChange('111'))))
    const signature = `sha256=${crypto.createHmac('sha256', 'secret-a').update(signed).digest('hex')}`
    const tampered = delivery(messageChange('111'), messageChange('111'))
    await expect(checkWebhookSignature({ rawBody: Buffer.from(JSON.stringify(tampered)), signature, body: tampered, routeSalonId: null }, finder([A])))
      .resolves.toMatchObject({ verified: false, reason: 'mismatch' })
  })

  it("does not let one salon's secret act on another salon", async () => {
    // Salon A signs a delivery about salon B's number, on the shared URL and on A's own URL.
    await expect(run(delivery(messageChange('222')), 'secret-a')).resolves.toMatchObject({ verified: false })
    await expect(run(delivery(messageChange('222')), 'secret-a', 'salon-a')).resolves.toMatchObject({ verified: false })
    // ...or hides B's event behind one of its own.
    await expect(run(delivery(messageChange('111'), messageChange('222')), 'secret-a')).resolves.toMatchObject({ verified: false })
    // A's secret on B's URL.
    await expect(run(delivery(messageChange('999')), 'secret-a', 'salon-b')).resolves.toMatchObject({ verified: false })
  })

  it('accepts two salons that share one Meta app', async () => {
    const shared = [A, { ...B, app_secret: 'secret-a' }]
    await expect(run(delivery(messageChange('111'), messageChange('222')), 'secret-a', null, shared)).resolves.toMatchObject({ verified: true })
  })

  it('checks account-level events by business account id', async () => {
    const event = delivery({ field: 'business_capability_update', value: { max_daily_conversations_per_business: 1000 } })
    await expect(run(event, 'secret-a')).resolves.toMatchObject({ verified: true, salonIds: ['salon-a'] })
    await expect(run(event, 'secret-b')).resolves.toMatchObject({ verified: false })
  })

  it('reports why it cannot check', async () => {
    await expect(run(delivery(messageChange('111')), 'secret-a', null, [{ ...A, app_secret: null }]))
      .resolves.toMatchObject({ verified: false, reason: 'no_app_secret' })
    await expect(run({ entry: [{ id: 'nobody', changes: [messageChange('999')] }] }, 'secret-a'))
      .resolves.toMatchObject({ verified: false, reason: 'unknown_account' })
    await expect(run({}, 'secret-a')).resolves.toMatchObject({ verified: false, reason: 'unknown_account' })
  })

  it('only enforces when explicitly switched on', () => {
    const before = process.env.WHATSAPP_WEBHOOK_SIGNATURE_MODE
    delete process.env.WHATSAPP_WEBHOOK_SIGNATURE_MODE
    expect(signatureMode()).toBe('log')
    process.env.WHATSAPP_WEBHOOK_SIGNATURE_MODE = 'enforce'
    expect(signatureMode()).toBe('enforce')
    if (before === undefined) delete process.env.WHATSAPP_WEBHOOK_SIGNATURE_MODE
    else process.env.WHATSAPP_WEBHOOK_SIGNATURE_MODE = before
  })
})
