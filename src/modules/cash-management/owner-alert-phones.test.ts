import { resolveOwnerNotifyPhones } from './cash-management.service'
import { usersRepo } from '../users/users.repository'
import { configRepository } from '../marketing/whatsapp/config/config.repository'

jest.mock('../../config/database', () => ({ __esModule: true, default: { query: jest.fn(), connect: jest.fn() } }))
jest.mock('../../config/redis', () => ({ __esModule: true, default: {}, redis: {} }))
jest.mock('../users/users.repository', () => ({ usersRepo: { findById: jest.fn() } }))
jest.mock('../marketing/whatsapp/config/config.repository', () => ({ configRepository: { findBySalonId: jest.fn() } }))
jest.mock('../whatsapp-automation/whatsapp-automation.service', () => ({ whatsappAutomationService: {} }))
jest.mock('../salon-dashboard/salon-dashboard.service', () => ({ salonDashboardService: {} }))

const salon = { id: 's1', owner_id: 'o1', phone: '9000000001' }
const owner = (phone: string, alert_phones: string[] = []) => (usersRepo.findById as jest.Mock).mockResolvedValue({ phone, alert_phones })

describe('who gets the cash counter alert', () => {
  beforeEach(() => (configRepository.findBySalonId as jest.Mock).mockResolvedValue({ display_phone: '+91 87546 30666' }))

  it('leaves out the number the salon sends from', async () => {
    owner('8754630666', ['9111111111'])
    await expect(resolveOwnerNotifyPhones(salon)).resolves.toEqual({ phones: ['9111111111'], ownNumber: '8754630666' })
  })

  it('falls back to the business phone when the owner number is the sender', async () => {
    owner('+91 8754630666')
    await expect(resolveOwnerNotifyPhones(salon)).resolves.toEqual({ phones: ['9000000001'], ownNumber: '+91 8754630666' })
  })

  it('leaves nobody when every number is the sender', async () => {
    owner('8754630666')
    const result = await resolveOwnerNotifyPhones({ ...salon, phone: '8754630666' })
    expect(result.phones).toEqual([])
  })

  it('changes nothing when the sending number is not known', async () => {
    ;(configRepository.findBySalonId as jest.Mock).mockResolvedValue(null)
    owner('8754630666')
    await expect(resolveOwnerNotifyPhones(salon)).resolves.toEqual({ phones: ['8754630666'], ownNumber: null })
  })
})
