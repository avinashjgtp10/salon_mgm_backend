import { webhooksService } from './webhooks.service'
import { webhooksRepository } from './webhooks.repository'

jest.mock('./webhooks.repository', () => ({ webhooksRepository: { findSalonByPhoneNumberId: jest.fn(), hasInboundMessage: jest.fn() } }))
jest.mock('../../../wa-receptionist/receptionist.service', () => ({ receptionistService: {} }))
jest.mock('../inbox/inbox.service', () => ({ inboxService: {} }))
jest.mock('../inbox/inbox.repository', () => ({ inboxRepository: {} }))
jest.mock('../flows/flows.service', () => ({ flowsService: {} }))
jest.mock('../../../whatsapp-automation/whatsapp-automation.service', () => ({ whatsappAutomationService: {} }))
jest.mock('../../../notifications/notifications.service', () => ({ notificationsService: {} }))
jest.mock('../../../service-chains/service-chains.runner', () => ({ applyChainDeliveryStatus: jest.fn() }))
jest.mock('../../../../config/database', () => ({ __esModule: true, default: { query: jest.fn() } }))
jest.mock('../../../../config/i18n', () => ({ salonTranslator: jest.fn() }))
jest.mock('../../../../config/logger', () => ({ __esModule: true, default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }))

const findSalon = webhooksRepository.findSalonByPhoneNumberId as jest.Mock
const seen = webhooksRepository.hasInboundMessage as jest.Mock

const text = (id: string) => ({ id, from: '919999999999', type: 'text', text: { body: 'hi' } })
const change = (...messages: any[]) => ({ field: 'messages', value: { metadata: { phone_number_id: '111' }, messages } })

describe('webhook processing', () => {
  let inbound: jest.SpyInstance

  beforeEach(() => {
    jest.clearAllMocks()
    findSalon.mockResolvedValue('salon-a')
    seen.mockResolvedValue(false)
    inbound = jest.spyOn(webhooksService, 'processInboundMessage').mockResolvedValue(undefined)
  })
  afterEach(() => inbound.mockRestore())

  it('handles every entry and change in a delivery', async () => {
    await webhooksService.handleWebhook({ entry: [{ changes: [change(text('1')), change(text('2'))] }, { changes: [change(text('3'))] }] })
    expect(inbound.mock.calls.map((c) => c[1].id)).toEqual(['1', '2', '3'])
  })

  it('ignores a salon id sent in the request body', async () => {
    await webhooksService.handleWebhook({ _salonId: 'victim', entry: [{ changes: [change(text('1'))] }] })
    expect(inbound).toHaveBeenCalledWith('salon-a', expect.anything(), undefined, false)
  })

  it('treats a delivery as unverified unless told its signature checked out', async () => {
    await webhooksService.handleWebhook({ entry: [{ changes: [change(text('1'))] }] }, null, true)
    expect(inbound.mock.calls[0][3]).toBe(true)
  })

  it('skips a message that is already stored', async () => {
    seen.mockResolvedValue(true)
    await webhooksService.handleWebhook({ entry: [{ changes: [change(text('1'))] }] })
    expect(inbound).not.toHaveBeenCalled()
  })

  it('handles the same message once when it arrives twice at the same time', async () => {
    const body = { entry: [{ changes: [change(text('1'))] }] }
    await Promise.all([webhooksService.handleWebhook(body), webhooksService.handleWebhook(body)])
    expect(inbound).toHaveBeenCalledTimes(1)
  })

  it('still handles the message when the duplicate check fails', async () => {
    seen.mockRejectedValue(new Error('db'))
    await webhooksService.handleWebhook({ entry: [{ changes: [change(text('1'))] }] })
    expect(inbound).toHaveBeenCalledTimes(1)
  })

  it('carries on after one message fails', async () => {
    inbound.mockRejectedValueOnce(new Error('boom'))
    await webhooksService.handleWebhook({ entry: [{ changes: [change(text('1'), text('2'))] }] })
    expect(inbound).toHaveBeenCalledTimes(2)
  })
})
