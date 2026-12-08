import { summarize } from './refunds.calc';

describe('what can still be refunded', () => {
  it('is the money received less what was refunded', () => {
    expect(summarize(1000, 0, 250).refundable).toBe(750);
  });

  it('leaves out the part paid with gift card money', () => {
    expect(summarize(1000, 0, 0, 600)).toMatchObject({ received: 1000, gift_card_paid: 600, refundable: 400 });
    expect(summarize(1000, 0, 400, 600).refundable).toBe(0);
  });

  it('is nothing when a gift card paid the whole bill', () => {
    expect(summarize(500, 0, 0, 500).refundable).toBe(0);
  });

  it('never goes below nothing when more was refunded before the gift part was held back', () => {
    expect(summarize(1000, 0, 800, 600).refundable).toBe(0);
  });
});
