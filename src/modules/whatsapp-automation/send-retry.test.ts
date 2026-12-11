import { whatsappAutomationService } from './whatsapp-automation.service'
import { whatsappAutomationRepository } from './whatsapp-automation.repository'
import { whatsappMetaApi } from '../marketing/whatsapp/shared/whatsapp.api'

jest.mock('../../config/database', () => ({ __esModule: true, default: { query: jest.fn(), connect: jest.fn() } }))
jest.mock('../../config/redis', () => ({ __esModule: true, default: {}, redis: {} }))
jest.mock('../notification-channels/notification-channels.service', () => ({ notificationChannelsService: {} }))
jest.mock('./whatsapp-automation.repository', () => ({ whatsappAutomationRepository: { markFailed: jest.fn(), markSent: jest.fn() } }))
jest.mock('../marketing/whatsapp/shared/whatsapp.api', () => ({ whatsappMetaApi: { sendTemplateMessage: jest.fn() } }))

const send = () => whatsappAutomationService.sendWithRetry({
  logId: 'l1', phoneNumberId: 'p', accessToken: 't', to: '919999999999', templateName: 'x', language: 'en', variables: {},
})
const metaError = (code: number) => Object.assign(new Error('x'), { response: { data: { error: { code, message: `(#${code}) no` } } } })
const sendMock = whatsappMetaApi.sendTemplateMessage as jest.Mock
const failedMock = whatsappAutomationRepository.markFailed as jest.Mock

describe('automation send retries', () => {
  beforeEach(() => { jest.useFakeTimers(); jest.clearAllMocks() })
  afterEach(() => jest.useRealTimers())

  it('stops at once on an error that cannot succeed later', async () => {
    sendMock.mockRejectedValue(metaError(100))
    await send()
    expect(sendMock).toHaveBeenCalledTimes(1)
    expect(failedMock).toHaveBeenCalledWith('l1', '(#100) no', expect.anything(), null)
  })

  it('says the wording is out of date for a variable count mismatch', async () => {
    sendMock.mockRejectedValue(metaError(132000))
    await send()
    expect(failedMock.mock.calls[0][1]).toMatch(/out of date/)
  })

  it('still retries a temporary error four times', async () => {
    sendMock.mockRejectedValue(metaError(131000))
    const done = send()
    await jest.advanceTimersByTimeAsync(25 * 60_000)
    await done
    expect(sendMock).toHaveBeenCalledTimes(4)
  })
})
