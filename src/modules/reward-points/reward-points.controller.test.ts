import { clientsRepository } from '../clients/clients.repository';
import { rewardPointsController } from './reward-points.controller';
import { rewardPointsRepository } from './reward-points.repository';

jest.mock('../clients/clients.repository', () => ({ clientsRepository: { findById: jest.fn() } }));
jest.mock('./reward-points.repository', () => ({ rewardPointsRepository: { listLedger: jest.fn() } }));
jest.mock('../utils/response.util', () => ({ sendSuccess: jest.fn() }));
jest.mock('../../middleware/error.middleware', () => ({
  AppError: class extends Error { constructor(public statusCode: number, message: string) { super(message); } },
}));

const findClient = clientsRepository.findById as jest.Mock;
const listLedger = rewardPointsRepository.listLedger as jest.Mock;

const call = async () => {
  const next = jest.fn();
  await rewardPointsController.listLedger({ user: { userId: 'u1', salonId: 'salon-1' }, params: { clientId: 'client-1' }, query: {} } as any, {} as any, next);
  return next;
};

describe('reward points history', () => {
  beforeEach(() => jest.clearAllMocks());

  it("refuses a client who isn't this salon's", async () => {
    findClient.mockResolvedValue(null);
    const next = await call();
    expect(findClient).toHaveBeenCalledWith('client-1', 'salon-1');
    expect(next.mock.calls[0][0]).toMatchObject({ statusCode: 404 });
    expect(listLedger).not.toHaveBeenCalled();
  });

  it("returns the history of the salon's own client", async () => {
    findClient.mockResolvedValue({ id: 'client-1' });
    listLedger.mockResolvedValue([]);
    const next = await call();
    expect(next).not.toHaveBeenCalled();
    expect(listLedger).toHaveBeenCalledWith('client-1', undefined);
  });
});
