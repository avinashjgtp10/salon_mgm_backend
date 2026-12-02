import { normalizePaymentMethod } from './payment-method.util';
import { describePaymentMethod } from '../payments/payment-method-label';
import { translator } from '../../config/i18n';

describe('Tabby as a payment method', () => {
  it('is recorded as a single "tabby" method on the invoice, however the label is typed', () => {
    expect(normalizePaymentMethod('Tabby', { Tabby: 120 })).toEqual({ method: 'tabby' });
    expect(normalizePaymentMethod('tabby').method).toBe('tabby');
  });

  it('is shown as "Tabby" in every language', () => {
    expect(describePaymentMethod('tabby', null, translator('en'))).toBe('Tabby');
    expect(describePaymentMethod('tabby', null, translator('ar'))).toBe('Tabby');
  });

  it('does not change how Cash, Card and UPI are recorded', () => {
    expect(normalizePaymentMethod('Cash').method).toBe('cash');
    expect(normalizePaymentMethod('Card').method).toBe('card');
    expect(normalizePaymentMethod('UPI').method).toBe('upi');
  });
});
