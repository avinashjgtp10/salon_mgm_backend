// A template is not sent to the same number again within this many hours, whichever campaign / resend / schedule it comes from.
export const TEMPLATE_COOLDOWN_HOURS = 24

// Last 10 digits of a number, so "+91 98765 43210", "919876543210" and "9876543210" are one person.
export const phoneDigits = (phone: unknown): string => String(phone ?? '').replace(/[^0-9]/g, '').slice(-10)
