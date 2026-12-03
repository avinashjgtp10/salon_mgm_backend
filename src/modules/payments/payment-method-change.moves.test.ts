import { movesBetween } from './payment-method-change.service';

jest.mock('../../config/database', () => ({ __esModule: true, default: {} }));

describe('movesBetween', () => {
  it('splits one method across several', () => {
    expect(movesBetween({ Cash: 1000 }, { Cash: 500, UPI: 300, Card: 200 })).toEqual([
      { from: 'Cash', to: 'UPI', amount: 300 },
      { from: 'Cash', to: 'Card', amount: 200 },
    ]);
  });

  it('merges several methods into one', () => {
    expect(movesBetween({ Cash: 600, UPI: 400 }, { Card: 1000 })).toEqual([
      { from: 'Cash', to: 'Card', amount: 600 },
      { from: 'UPI', to: 'Card', amount: 400 },
    ]);
  });

  it('leaves a method that keeps its amount alone', () => {
    expect(movesBetween({ Cash: 500, UPI: 300 }, { Cash: 500, Card: 300 })).toEqual([{ from: 'UPI', to: 'Card', amount: 300 }]);
  });

  it('does nothing when the breakdown is the same', () => {
    expect(movesBetween({ Cash: 0.1, UPI: 0.2 }, { UPI: 0.2, Cash: 0.1 })).toEqual([]);
  });
});
