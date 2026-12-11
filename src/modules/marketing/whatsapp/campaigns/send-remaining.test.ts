import { campaignsService } from './campaigns.service'
import { campaignsRepository } from './campaigns.repository'
import { campaignQueue } from '../queue/campaign.queue'

jest.mock('../../../../config/database', () => ({ __esModule: true, default: { query: jest.fn().mockResolvedValue({ rows: [{}] }), connect: jest.fn() } }))
jest.mock('../queue/campaign.queue', () => ({ campaignQueue: { add: jest.fn() } }))
jest.mock('./campaigns.repository', () => ({
  campaignsRepository: { findById: jest.fn(), getPendingContactIds: jest.fn(), updateStatusIf: jest.fn(), countSentToday: jest.fn().mockResolvedValue(0) },
}))

const repo = campaignsRepository as jest.Mocked<typeof campaignsRepository>

describe('sending what a finished campaign never sent', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    repo.findById.mockResolvedValue({ id: 'c1', status: 'COMPLETED', batch_size: 2 } as any)
    repo.updateStatusIf.mockResolvedValue({ id: 'c1', status: 'SENDING' } as any)
  })

  it('queues only the contacts still pending, in batches', async () => {
    repo.getPendingContactIds.mockResolvedValue(['a', 'b', 'c'])
    await campaignsService.resume('c1', 's1')
    expect(repo.updateStatusIf).toHaveBeenCalledWith('c1', ['COMPLETED', 'FAILED'], 'SENDING')
    expect((campaignQueue.add as jest.Mock).mock.calls.map(c => c[1].contactIds)).toEqual([['a', 'b'], ['c']])
  })

  it('refuses when nothing is left', async () => {
    repo.getPendingContactIds.mockResolvedValue([])
    await expect(campaignsService.resume('c1', 's1')).rejects.toThrow('already been tried')
    expect(campaignQueue.add).not.toHaveBeenCalled()
  })
})
