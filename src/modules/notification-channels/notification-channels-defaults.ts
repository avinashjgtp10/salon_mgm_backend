// ============================================================
// SalonOx — Notification Channel Templates: Defaults
// ============================================================
// Default starting wording per (event, channel) — SMS and Email are always
// their own copy, never a truncated/rewrapped version of the other or of
// the WhatsApp default (see bill_receipt: SMS is a genuine short summary,
// not the email content cut short).
//
// Currency amounts are written "¤{{amount}}": the ¤ marker is replaced with the salon's ASCII-safe currency label
// (config/currency.ts, applyCurrencyMarker with sms:true) when the salon's copy is created — the rupee sign isn't in the
// GSM-7 SMS character set, so using it silently drops every default from a
// 160-char segment budget to a 70-char Unicode one. See smsSegments.ts on
// the frontend for the counter that surfaces this to a salon editing their
// own wording.
//
// EVENT_VARIABLE_NAMES/isPurchaseEventType are imported read-only from
// wa-automation-defaults.ts — this file never modifies that one.

import { DefaultPurchaseEventType, EVENT_VARIABLE_NAMES, isPurchaseEventType } from "../whatsapp-automation/wa-automation-defaults"

export { EVENT_VARIABLE_NAMES, isPurchaseEventType }
export type { DefaultPurchaseEventType }

export const DEFAULT_SMS_TEMPLATES: Record<DefaultPurchaseEventType, string> = {
  client_welcome:
    "Hi {{customer_name}}, welcome to {{salon_name}}! Your referral code is {{referral_code}}.",
  package_purchased:
    "Hi {{customer_name}}, thanks for purchasing {{package_name}} ({{total_sessions}} sessions, valid till {{expiry_date}}). Invoice: {{invoice_number}}.",
  membership_purchased:
    "Hi {{customer_name}}, your {{membership_name}} is now active, valid till {{expiry_date}}. Invoice: {{invoice_number}}.",
  // Deliberately short — a concise summary, not the email content cut down.
  // No {{items}} breakdown here on purpose; the feedback_line already
  // carries an optional link.
  bill_receipt:
    "Hi {{customer_name}}, thanks for visiting {{salon_name}}! Your bill is settled. {{feedback_line}}",
  appointment_confirmation:
    "Hi {{customer_name}}, your appointment at {{salon_name}} is confirmed. Date: {{appointment_date}}, Time: {{appointment_time}}, Service: {{service_name}}.",
  appointment_rescheduled:
    "Hi {{customer_name}}, your {{salon_name}} appointment moved to {{new_date}} {{new_time}} (was {{old_date}} {{old_time}}).",
  appointment_cancelled:
    "Hi {{customer_name}}, your {{appointment_date}} {{appointment_time}} appointment at {{salon_name}} has been cancelled.",
  appointment_no_show:
    "Hi {{customer_name}}, we missed you at {{salon_name}} for your {{appointment_date}} {{appointment_time}} appointment. Reply to reschedule.",
  payment_received:
    "Hi {{customer_name}}, your bill of ¤{{amount}} at {{salon_name}} has been paid. Thank you!",
  package_expiring_7d:
    "Hi {{customer_name}}, your {{package_name}} expires on {{expiry_date}} ({{remaining_sessions}} sessions left). Book now!",
  package_expiring_24h:
    "Hi {{customer_name}}, your {{package_name}} expires tomorrow ({{remaining_sessions}} sessions left). Book now!",
  membership_expiring_7d:
    "Hi {{customer_name}}, your {{membership_name}} membership expires on {{expiry_date}} (¤{{remaining_balance}} left).",
  membership_expiring_24h:
    "Hi {{customer_name}}, your {{membership_name}} membership expires tomorrow (¤{{remaining_balance}} left).",
  package_session_used:
    "Hi {{customer_name}}, your {{service_name}} session from {{package_name}} is used. {{remaining_sessions}} session(s) left.",
  membership_session_used:
    "Hi {{customer_name}}, ¤{{amount_used}} used from your membership for {{service_name}}. Balance: ¤{{remaining_balance}}.",
  package_appointment_reminder_24h:
    "Reminder: {{customer_name}}, your {{service_name}} appointment at {{salon_name}} is tomorrow at {{appointment_time}} (uses 1 session from {{package_name}}).",
  service_reminder_24h:
    "Reminder: {{customer_name}}, your {{service_name}} appointment at {{salon_name}} is on {{appointment_date}} at {{appointment_time}}.",
  service_redo_reminder:
    "Hi {{customer_name}}, it has been a while since your {{service_name}} at {{salon_name}} ({{last_visit_date}}). Time for your next one? Reply to book.",
  reward_points_earned:
    "Hi {{customer_name}}, you earned {{points_earned}} reward points at {{salon_name}}! Total: {{total_points}}.",
  referral_reward:
    "Hi {{customer_name}}, you earned a referral reward for {{referred_customer_name}}'s visit to {{salon_name}}! Reward: {{reward}}.",
  ewallet_used:
    "Hi {{customer_name}}, ¤{{amount_used}} used from your eWallet at {{salon_name}}. Balance: ¤{{remaining_balance}}.",
  referral_credit_used:
    "Hi {{customer_name}}, ¤{{amount_used}} used from your Referral Balance at {{salon_name}}. Balance: ¤{{remaining_balance}}.",
  reward_points_used:
    "Hi {{customer_name}}, {{points_used}} reward points used at {{salon_name}}. Remaining: {{remaining_points}}.",
  birthday_wishes:
    "Happy Birthday {{customer_name}}! Wishing you a wonderful day from all of us at {{salon_name}}. Come celebrate with us soon!",
  anniversary_wishes:
    "Happy Anniversary {{customer_name}}! Wishing you many more wonderful years from all of us at {{salon_name}}.",
  cash_counter_opened:
    "Cash Counter Opened - {{salon_name}}. {{opening_date}} {{opening_time}}. Opening Cash: {{opening_amount}}.",
  cash_counter_closed:
    "Cash Counter Closed - {{salon_name}}. {{closing_date}} {{closing_time}}. {{collection_breakdown}}. Total: {{total_collection}}. Expenses: {{expenses}}. In-Store Cash: {{in_store_cash}}.",
  cash_counter_opened_updated:
    "Cash Counter Updated - {{salon_name}}. Opening details updated. {{opening_date}} {{opening_time}}. Opening Cash: {{opening_amount}}.",
  cash_counter_closed_updated:
    "Cash Counter Updated - {{salon_name}}. Closing details updated. {{closing_date}} {{closing_time}}. {{collection_breakdown}}. Total: {{total_collection}}. Expenses: {{expenses}}. In-Store Cash: {{in_store_cash}}.",
  spin_reward_code:
    "Hi {{customer_name}}, you won {{reward}} at {{salon_name}}! Code: {{coupon_code}}, valid till {{expiry_date}}.",
  coupon_code:
    "Hi {{customer_name}}, {{offer}} at {{salon_name}}. Code: {{coupon_code}}, valid till {{expiry_date}}.",
  gift_card_code:
    "Hi {{customer_name}}, {{sender_name}} sent you a {{amount}} gift card for {{salon_name}}. Code: {{coupon_code}}, valid till {{expiry_date}}.",
  // SalonOx -> owner message (platform event): its email is sent by the subscription expiry sweep itself, never from here.
  subscription_expiring:
    "Hi {{customer_name}}, your SalonOx subscription ({{plan_name}}) for {{salon_name}} expires on {{expiry_date}} (in {{days_remaining}} days).",
}

export const DEFAULT_EMAIL_TEMPLATES: Record<DefaultPurchaseEventType, { subject: string; body: string }> = {
  client_welcome: {
    subject: "Welcome to {{salon_name}}!",
    body: "Hi {{customer_name}},\n\nWelcome to {{salon_name}}! We're happy to have you with us.\n\nYour referral code: {{referral_code}}\n\nThank you for choosing us — we look forward to seeing you soon.",
  },
  package_purchased: {
    subject: "Your {{package_name}} purchase is confirmed",
    body: "Hi {{customer_name}},\n\nThank you for purchasing our {{package_name}}!\n\nPackage: {{package_name}}\nServices: {{services}}\nSessions: {{total_sessions}}\nValid Until: {{expiry_date}}\nAmount: ¤{{package_value}}\nInvoice: {{invoice_number}}\n\nWe look forward to seeing you again. Book your next visit with us!",
  },
  membership_purchased: {
    subject: "Your {{membership_name}} membership is active",
    body: "Hi {{customer_name}},\n\nYour {{membership_name}} is now active!\n\nMembership: {{membership_name}}\nBenefit: {{benefit}}\nStart Date: {{start_date}}\nValid Until: {{expiry_date}}\nMembership Price: ¤{{membership_price}}\nInvoice: {{invoice_number}}\n\nEnjoy your exclusive membership benefits on your future visits!",
  },
  bill_receipt: {
    subject: "Thank you for visiting {{salon_name}}",
    body: "Hi {{customer_name}},\n\nThank you for visiting {{salon_name}}. We hope you had a great experience! Your bill is attached with this email.\n\n{{items}}\n\n{{feedback_line}}\n\nThank you for choosing {{salon_name}} — we appreciate you!",
  },
  // Tokens beyond the six shared with WhatsApp (amounts, address, maps link,
  // booking id, cancellation policy, manage link) are supplied per-send via
  // extraVariables. Any of them can be absent — an unmatched {{token}} renders
  // as an empty string — so this body stays valid for call sites that don't
  // provide them, e.g. a staff-created calendar appointment.
  appointment_confirmation: {
    subject: "Appointment Confirmed at {{salon_name}} — {{appointment_date}}",
    body: "Hi {{customer_name}},\n\nYour appointment has been successfully confirmed.\n\nAppointment Details:\nSalon: {{salon_name}}\nDate: {{appointment_date}}\nTime: {{appointment_time}}\nService: {{service_name}}\nStaff: {{staff_name}}\nBooking ID: {{booking_id}}\n\nPayment:\nTotal: {{appointment_amount}}\nPaid: {{paid_amount}}\nDue at the salon: {{remaining_amount}}\n\nWhere to find us:\n{{salon_address}}\n{{google_maps_link}}\n\nNeed to make a change?\n{{manage_booking_link}}\n\n{{cancellation_policy}}\n\nWe look forward to seeing you!",
  },
  appointment_rescheduled: {
    subject: "Your appointment at {{salon_name}} has been rescheduled",
    body: "Hi {{customer_name}},\n\nYour appointment at {{salon_name}} has been rescheduled.\n\nPrevious: {{old_date}} at {{old_time}}\nNew: {{new_date}} at {{new_time}}\nService: {{service_name}}\nStaff: {{staff_name}}\n\nWe look forward to seeing you!",
  },
  appointment_cancelled: {
    // Transcribed from email.service.ts's sendAppointmentCancelledEmail —
    // the one event with genuine prior client-facing content to preserve.
    subject: "Your Appointment has been Cancelled — {{salon_name}}",
    body: "Hi {{customer_name}},\n\nYour appointment at {{salon_name}} has been cancelled.\n\nDate: {{appointment_date}}\nTime: {{appointment_time}}\nService: {{service_name}}\n\nPlease contact us if you'd like to rebook or if you have any questions.",
  },
  appointment_no_show: {
    subject: "We missed you at {{salon_name}}",
    body: "Hi {{customer_name}},\n\nWe missed you at {{salon_name}} for your appointment.\n\nDate: {{appointment_date}}\nTime: {{appointment_time}}\nService: {{service_name}}\n\nIf you would still like to visit, please reply to this email or contact us and we will be happy to reschedule.",
  },
  payment_received: {
    // Transcribed from email.service.ts's sendAppointmentCompletedEmail,
    // adapted to this event's actual variable set (that method's own params
    // — services/amount only — don't include appointment_date/time).
    subject: "Your Appointment Receipt — {{salon_name}}",
    body: "Hi {{customer_name}},\n\nThank you for visiting {{salon_name}}. Here's your receipt:\n\nAmount Paid: ¤{{amount}}\nAppointment: {{appointment_date}} at {{appointment_time}}\n\nWe hope to see you again soon!",
  },
  package_expiring_7d: {
    subject: "Your {{package_name}} expires in 7 days",
    body: "Hi {{customer_name}},\n\nYour {{package_name}} is expiring in 7 days.\n\nExpiry Date: {{expiry_date}}\nSessions Remaining: {{remaining_sessions}}\n\nDon't miss out on your remaining sessions! Book your next visit today.",
  },
  package_expiring_24h: {
    subject: "Your {{package_name}} expires tomorrow",
    body: "Hi {{customer_name}},\n\nYour {{package_name}} expires tomorrow.\n\nSessions Remaining: {{remaining_sessions}}\nExpiry Date: {{expiry_date}}\n\nYou still have time to use your remaining sessions. Book your appointment now.",
  },
  membership_expiring_7d: {
    subject: "Your {{membership_name}} membership expires in 7 days",
    body: "Hi {{customer_name}},\n\nYour {{membership_name}} membership expires in 7 days.\n\nExpiry Date: {{expiry_date}}\nBalance Remaining: ¤{{remaining_balance}}\n\nMake the most of your remaining membership benefits before it expires.",
  },
  membership_expiring_24h: {
    subject: "Your {{membership_name}} membership expires tomorrow",
    body: "Hi {{customer_name}},\n\nYour {{membership_name}} membership expires tomorrow.\n\nRemaining Balance: ¤{{remaining_balance}}\nExpiry Date: {{expiry_date}}\n\nDon't let your remaining membership balance go unused.",
  },
  package_session_used: {
    subject: "Session used — {{package_name}}",
    body: "Hi {{customer_name}},\n\nYour {{service_name}} service has been successfully redeemed from your {{package_name}}.\n\nSessions Remaining: {{remaining_sessions}}\nServices Remaining: {{remaining_services_breakdown}}\n\nThank you for visiting {{salon_name}} — we appreciate you!",
  },
  membership_session_used: {
    subject: "Membership balance used at {{salon_name}}",
    body: "Hi {{customer_name}},\n\nYour {{service_name}} service has been successfully redeemed from your membership.\n\nAmount Used: ¤{{amount_used}}\nRemaining Balance: ¤{{remaining_balance}}\n\nThank you for visiting {{salon_name}} — we appreciate you!",
  },
  package_appointment_reminder_24h: {
    subject: "Reminder: Your appointment tomorrow at {{salon_name}}",
    body: "Hi {{customer_name}},\n\nJust a reminder that you have an appointment tomorrow at {{salon_name}}.\n\nDate: {{appointment_date}}\nTime: {{appointment_time}}\nService: {{service_name}}\n\nThis appointment will use 1 session from your {{package_name}}. See you tomorrow!",
  },
  service_reminder_24h: {
    subject: "Reminder: Your upcoming appointment at {{salon_name}}",
    body: "Hi {{customer_name}},\n\nThis is a reminder for your upcoming appointment at {{salon_name}}.\n\nDate: {{appointment_date}}\nTime: {{appointment_time}}\nService: {{service_name}}\nStaff: {{staff_name}}\n\nWe look forward to seeing you!",
  },
  service_redo_reminder: {
    subject: "Time for your next {{service_name}} at {{salon_name}}?",
    body: "Hi {{customer_name}},\n\nIt has been a while since your {{service_name}} at {{salon_name}} on {{last_visit_date}}.\n\nIt may be time for your next one. Reply to this email or contact us and we will help you book a slot.",
  },
  reward_points_earned: {
    subject: "You earned {{points_earned}} reward points!",
    body: "Hi {{customer_name}},\n\nYou've earned {{points_earned}} reward points from your recent visit to {{salon_name}}.\n\nPoints Earned: {{points_earned}}\nTotal Points: {{total_points}}\n\nKeep visiting and earning rewards!",
  },
  referral_reward: {
    subject: "Your referral reward has been credited",
    body: "Hi {{customer_name}},\n\nGreat news! Your referral {{referred_customer_name}} has completed their qualifying visit at {{salon_name}}.\n\nReferral Reward: {{reward}}\nYour Total Reward Points: {{total_points}}\n\nThank you for spreading the word!",
  },
  ewallet_used: {
    subject: "eWallet used at {{salon_name}}",
    body: "Hi {{customer_name}},\n\nYour eWallet was used for a payment at {{salon_name}}.\n\nAmount Used: ¤{{amount_used}}\nRemaining Balance: ¤{{remaining_balance}}\n\nThank you for choosing {{salon_name}} — we appreciate you!",
  },
  referral_credit_used: {
    subject: "Referral Balance used at {{salon_name}}",
    body: "Hi {{customer_name}},\n\nYour Referral Balance was used for a payment at {{salon_name}}.\n\nAmount Used: ¤{{amount_used}}\nRemaining Referral Balance: ¤{{remaining_balance}}\n\nThank you for choosing {{salon_name}} — we appreciate you!",
  },
  reward_points_used: {
    subject: "Reward Points used at {{salon_name}}",
    body: "Hi {{customer_name}},\n\nYour Reward Points were used for a payment at {{salon_name}}.\n\nPoints Used: {{points_used}}\nRemaining Points: {{remaining_points}}\n\nThank you for choosing {{salon_name}} — we appreciate you!",
  },
  birthday_wishes: {
    subject: "Happy Birthday from {{salon_name}}!",
    body: "Hi {{customer_name}},\n\n🎉 Happy Birthday from all of us at {{salon_name}}!\n\nWishing you a wonderful day — we'd love to help you celebrate. Come visit us soon!",
  },
  anniversary_wishes: {
    subject: "Happy Anniversary from {{salon_name}}!",
    body: "Hi {{customer_name}},\n\n🎉 Happy Anniversary from all of us at {{salon_name}}!\n\nWishing you many more wonderful years — we'd love to help you celebrate. Come visit us soon!",
  },
  cash_counter_opened: {
    subject: "Cash Counter Opened — {{salon_name}}",
    body: "Cash Counter Opened — {{salon_name}}\n\nYour cash counter has been opened and is now ready for today's transactions.\n\nDate: {{opening_date}}\nTime: {{opening_time}}\nOpening Cash Amount: {{opening_amount}}\n\nHave a great business day ahead!",
  },
  cash_counter_closed: {
    subject: "Cash Counter Closed — {{salon_name}}",
    body: "Cash Counter Closed — {{salon_name}}\n\nYour cash counter has been closed for the day. Here is the collection summary for this session.\n\nDate: {{closing_date}}\nTime: {{closing_time}}\n\nCollection Summary\n{{collection_breakdown}}\n\nTotal Collection: {{total_collection}}\nExpenses: {{expenses}}\nIn-Store Cash: {{in_store_cash}}\n\nThank you for reconciling today's cash counter.",
  },
  cash_counter_opened_updated: {
    subject: "Cash Counter Updated — {{salon_name}}",
    body: "Cash Counter Updated — {{salon_name}}\n\nYour cash counter opening details have been updated successfully.\n\nDate: {{opening_date}}\nTime: {{opening_time}}\nOpening Cash Amount: {{opening_amount}}\n\nThank you!",
  },
  cash_counter_closed_updated: {
    subject: "Cash Counter Updated — {{salon_name}}",
    body: "Cash Counter Updated — {{salon_name}}\n\nYour cash counter closing details have been updated successfully.\n\nDate: {{closing_date}}\nTime: {{closing_time}}\n\nUpdated Collection Summary\n{{collection_breakdown}}\n\nTotal Collection: {{total_collection}}\nExpenses: {{expenses}}\nIn-Store Cash: {{in_store_cash}}\n\nThank you for reconciling today's cash counter.",
  },
  coupon_code: {
    subject: "An offer from {{salon_name}}",
    body: "Hi {{customer_name}},\n\nHere is a special offer for you from {{salon_name}}: {{offer}}.\n\nYour code: {{coupon_code}}\nValid till: {{expiry_date}}\n\nShow this code at the salon to redeem it.",
  },
  gift_card_code: {
    subject: "A gift card for {{salon_name}}",
    body: "Hi {{customer_name}},\n\n{{sender_name}} sent you a gift card worth {{amount}} for {{salon_name}}.\n\nYour code: {{coupon_code}}\nValid till: {{expiry_date}}\n\nShow this code at the salon to add it to your wallet.",
  },
  spin_reward_code: {
    subject: "Your reward from {{salon_name}}",
    body: "Hi {{customer_name}},\n\nYou won {{reward}} at {{salon_name}}.\n\nYour code: {{coupon_code}}\nValid till: {{expiry_date}}\n\nShow this code at the salon to redeem it.",
  },
  subscription_expiring: {
    subject: "Your SalonOx subscription expires in {{days_remaining}} days",
    body: "Hi {{customer_name}},\n\nYour SalonOx subscription ({{plan_name}}) for {{salon_name}} expires on {{expiry_date}} (in {{days_remaining}} days).\n\nRenew from Settings > Billing to keep using SalonOx without interruption.",
  },
}

// The 2 events that already had genuine client-facing email content before
// this feature existed — seeded enabled=true (computed from the salon's
// *current* preference, see repository.findOrSeedTemplate) so no salon
// regresses. Every other event's email default seeds enabled=false — no
// email for it ever existed before, so "not configured" correctly means
// "don't send" rather than surprising a salon with new mail.
export const EMAIL_DEFAULT_ENABLED_EVENTS: DefaultPurchaseEventType[] = [
  "appointment_cancelled",
  "payment_received",
]
