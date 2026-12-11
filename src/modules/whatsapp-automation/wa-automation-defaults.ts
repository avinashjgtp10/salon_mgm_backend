import { AppError } from "../../middleware/error.middleware";
import { AutomationEventType } from "./whatsapp-automation.types";

// Predefined starting wording for the salon-owner-editable events (see
// PURCHASE_EVENTS in whatsapp-automation.types.ts) a salon can edit and submit
// to Meta for approval under their own WABA.
//
// All placeholders — for every one of these events, including the ones that
// DO go to Meta — use the same friendly named format bill_receipt already
// used ({{customer_name}}, {{salon_name}}, ...), never Meta's raw {{1}}/{{2}}
// numbering. Meta itself still requires strict sequential {{1}}, {{2}}, ...
// numbering on the template it actually approves — EVENT_VARIABLE_NAMES below
// maps each event's named placeholders to their fixed Meta position (matching
// exactly what each trigger() call site already fills positionally), and
// toMetaNumberedBody() converts a salon's named-placeholder wording into that
// numbered form only at submission time. The salon never sees or edits a raw
// {{n}}; the DB's body_text/pending_body_text stay in named form always.
const FEEDBACK_FORM_BASE_URL =
    process.env.FRONTEND_URL || process.env.APP_BASE_URL || "http://localhost:5173";

export const DEFAULT_PURCHASE_TEMPLATES: Record<
    | "client_welcome" | "package_purchased"
    | "membership_purchased" | "bill_receipt" | "appointment_confirmation" | "appointment_rescheduled"
    | "appointment_cancelled" | "appointment_no_show" | "payment_received" | "package_expiring_7d" | "package_expiring_24h"
    | "membership_expiring_7d" | "membership_expiring_24h" | "package_session_used"
    | "membership_session_used" | "package_appointment_reminder_24h" | "service_reminder_24h"
    | "reward_points_earned" | "referral_reward" | "ewallet_used" | "referral_credit_used" | "reward_points_used"
    | "birthday_wishes" | "anniversary_wishes" | "service_redo_reminder" | "spin_reward_code" | "gift_card_code" | "coupon_code"
    | "cash_counter_opened" | "cash_counter_closed"
    | "cash_counter_opened_updated" | "cash_counter_closed_updated"
    | "subscription_expiring",
    {
        label: string;
        category: "UTILITY" | "MARKETING";
        language: string;
        bodyText: string;
        button?: { text: string; urlBase: string };
    }
> = {
    client_welcome: {
        label: "New Client Welcome",
        category: "UTILITY",
        language: "en",
        // Deliberately factual, not promotional ("share with friends, you'll
        // both get rewarded" reads as marketing copy) — this event submits
        // under category UTILITY, and Meta's content-policy check rejects a
        // UTILITY submission whose wording looks like a MARKETING message.
        bodyText: "Hi {{customer_name}},\nYour client profile at {{salon_name}} has been created.\nThis is an automated message about your new client profile.\nIf any detail here looks incorrect, please contact the salon.",
    },
    package_purchased: {
        label: "Package Purchased",
        category: "UTILITY",
        language: "en",
        bodyText: "Hi {{customer_name}},\nYour purchase of {{package_name}} is confirmed.\n\nPackage: {{package_name}}\nServices: {{services}}\nSessions: {{total_sessions}}\nValid Until: {{expiry_date}}\nAmount: ¤{{package_value}}\nInvoice: {{invoice_number}}\nIf any detail here looks incorrect, please contact the salon.\nThis is an automated message about your account activity.",
    },
    membership_purchased: {
        label: "Membership Purchased",
        category: "UTILITY",
        language: "en",
        bodyText: "Hi {{customer_name}},\n\nYour {{membership_name}} is now active.\n\nMembership: {{membership_name}}\nBenefit: {{benefit}}\nStart Date: {{start_date}}\nValid Until: {{expiry_date}}\nMembership Price: ¤{{membership_price}}\nInvoice: {{invoice_number}}\nIf any detail here looks incorrect, please contact the salon.\nThis is an automated message about your account activity.",
    },
    // Document-header Meta template — the bill PDF is submitted/sent as the
    // template's HEADER component (see wa-bill-receipt-template.helper.ts),
    // this bodyText is its BODY. {{items}} carries the server-built itemized
    // breakdown (one variable, multi-line value — Meta only restricts the
    // NUMBER/position of variables, not whether a given value spans multiple
    // lines). {{feedback_line}} carries either the real feedback link
    // (appointment-linked checkouts) or a fallback line (a true walk-in with
    // no appointment to attach one to).
    bill_receipt: {
        label: "Bill Receipt (Thank You + Feedback)",
        category: "UTILITY",
        language: "en",
        bodyText: "Hi {{customer_name}},\nYour bill from {{salon_name}} is attached with this message.\n{{items}}\n{{feedback_line}}\nIf any detail here looks incorrect, please contact the salon.",
    },
    appointment_confirmation: {
        label: "Appointment Confirmation",
        category: "UTILITY",
        language: "en",
        bodyText: "Hi {{customer_name}},\nYour appointment at {{salon_name}} is confirmed.\nDate: {{appointment_date}}\nTime: {{appointment_time}}\nService: {{service_name}}\nStaff: {{staff_name}}\nPlease arrive a few minutes before your appointment time.\nIf any detail here looks incorrect, please contact the salon.",
    },
    appointment_rescheduled: {
        label: "Appointment Rescheduled",
        category: "UTILITY",
        language: "en",
        bodyText: "Hi {{customer_name}},\nYour appointment at {{salon_name}} has been rescheduled.\nPrevious: {{old_date}} at {{old_time}}\nNew: {{new_date}} at {{new_time}}\nService: {{service_name}}\nStaff: {{staff_name}}\nPlease arrive a few minutes before your new appointment time.\nIf any detail here looks incorrect, please contact the salon.\nThis is an automated message about your booking.",
    },
    appointment_cancelled: {
        label: "Appointment Cancelled",
        category: "UTILITY",
        language: "en",
        bodyText: "Hi {{customer_name}},\nYour appointment at {{salon_name}} has been cancelled.\nDate: {{appointment_date}}\nTime: {{appointment_time}}\nService: {{service_name}}\nIf any detail here looks incorrect, please contact the salon.\nThis is an automated message about your booking.",
    },
    // Factual and non-promotional on purpose: submitted under UTILITY, and Meta
    // rejects a UTILITY template that reads like a marketing message.
    appointment_no_show: {
        label: "Appointment Missed",
        category: "UTILITY",
        language: "en",
        bodyText: "Hi {{customer_name}},\nYou did not attend your appointment at {{salon_name}}.\nDate: {{appointment_date}}\nTime: {{appointment_time}}\nService: {{service_name}}\nTo reschedule, reply to this message.\nIf any detail here looks incorrect, please contact the salon.",
    },
    payment_received: {
        label: "Payment Received (Appointment)",
        category: "UTILITY",
        language: "en",
        bodyText: "Hi {{customer_name}},\nYour bill of ¤{{amount}} at {{salon_name}} has been paid.\nAppointment: {{appointment_date}}\nTime: {{appointment_time}}\nIf any detail here looks incorrect, please contact the salon.\nThis is an automated message about your account activity.",
    },
    package_expiring_7d: {
        label: "Package Expiring (7 Days)",
        category: "UTILITY",
        language: "en",
        bodyText: "Hi {{customer_name}},\nYour {{package_name}} expires in 7 days.\nExpiry Date: {{expiry_date}}\nSessions Remaining: {{remaining_sessions}}\nIf any detail here looks incorrect, please contact the salon.",
    },
    package_expiring_24h: {
        label: "Package Expiring (Tomorrow)",
        category: "UTILITY",
        language: "en",
        bodyText: "Hi {{customer_name}},\nYour {{package_name}} expires tomorrow.\nSessions Remaining: {{remaining_sessions}}\nExpiry Date: {{expiry_date}}\nIf any detail here looks incorrect, please contact the salon.",
    },
    membership_expiring_7d: {
        label: "Membership Expiring (7 Days)",
        category: "UTILITY",
        language: "en",
        bodyText: "Hi {{customer_name}},\nYour {{membership_name}} membership expires in 7 days.\nExpiry Date: {{expiry_date}}\nBalance Remaining: ¤{{remaining_balance}}\nIf any detail here looks incorrect, please contact the salon.",
    },
    membership_expiring_24h: {
        label: "Membership Expiring (Tomorrow)",
        category: "UTILITY",
        language: "en",
        bodyText: "Hi {{customer_name}},\nYour {{membership_name}} membership expires tomorrow.\nRemaining Balance: ¤{{remaining_balance}}\nExpiry Date: {{expiry_date}}\nIf any detail here looks incorrect, please contact the salon.",
    },
    package_session_used: {
        label: "Package Session Used",
        category: "UTILITY",
        language: "en",
        bodyText: "Hi {{customer_name}},\nA session of {{service_name}} was used from your {{package_name}} at {{salon_name}}.\nSession Used: 1\nSessions Remaining: {{remaining_sessions}}\nServices Remaining: {{remaining_services_breakdown}}\nIf any detail here looks incorrect, please contact the salon.",
    },
    membership_session_used: {
        label: "Membership Session Used",
        category: "UTILITY",
        language: "en",
        bodyText: "Hi {{customer_name}},\nYour {{service_name}} service at {{salon_name}} was paid from your membership.\nAmount Used: ¤{{amount_used}}\nRemaining Balance: ¤{{remaining_balance}}\nIf any detail here looks incorrect, please contact the salon.",
    },
    package_appointment_reminder_24h: {
        label: "Package Appointment Reminder (Tomorrow)",
        category: "UTILITY",
        language: "en",
        bodyText: "Hi {{customer_name}},\nReminder: you have an appointment tomorrow at {{salon_name}}.\nDate: {{appointment_date}}\nTime: {{appointment_time}}\nService: {{service_name}}\nThis appointment will use 1 session from your {{package_name}}.\nPlease arrive a few minutes before your appointment time.",
    },
    service_reminder_24h: {
        label: "Appointment Reminder",
        category: "UTILITY",
        language: "en",
        // Sent 5 hours before the visit (see SERVICE_REMINDER_LEAD_HOURS), so the wording must not say "tomorrow".
        bodyText: "Hi {{customer_name}},\nThis is a reminder for your upcoming appointment at {{salon_name}}.\nDate: {{appointment_date}}\nTime: {{appointment_time}}\nService: {{service_name}}\nStaff: {{staff_name}}\nPlease arrive a few minutes before your appointment time.\nIf any detail here looks incorrect, please contact the salon.",
    },
    reward_points_earned: {
        label: "Reward Points Earned",
        category: "UTILITY",
        language: "en",
        bodyText: "Hi {{customer_name}},\n{{points_earned}} reward points were added to your account for your visit to {{salon_name}}.\nPoints Added: {{points_earned}}\nTotal Points: {{total_points}}\nIf any detail here looks incorrect, please contact the salon.",
    },
    referral_reward: {
        label: "Referral Reward Credited",
        category: "UTILITY",
        language: "en",
        bodyText: "Hi {{customer_name}},\nYour referral {{referred_customer_name}} has completed their qualifying visit at {{salon_name}}.\nReferral Reward: {{reward}}\nYour Total Reward Points: {{total_points}}\nIf any detail here looks incorrect, please contact the salon.",
    },
    ewallet_used: {
        label: "eWallet Used",
        category: "UTILITY",
        language: "en",
        bodyText: "Hi {{customer_name}},\nYour eWallet was used for a payment at {{salon_name}}.\nAmount Used: ¤{{amount_used}}\nRemaining Balance: ¤{{remaining_balance}}\nIf any detail here looks incorrect, please contact the salon.",
    },
    referral_credit_used: {
        label: "Referral Credit Used",
        category: "UTILITY",
        language: "en",
        bodyText: "Hi {{customer_name}},\nYour Referral Balance was used for a payment at {{salon_name}}.\nAmount Used: ¤{{amount_used}}\nRemaining Referral Balance: ¤{{remaining_balance}}\nIf any detail here looks incorrect, please contact the salon.",
    },
    spin_reward_code: {
        label: "Spin the Wheel Reward",
        category: "MARKETING",
        language: "en",
        bodyText: "Hi {{customer_name}},\nCongratulations! You won {{reward}} at {{salon_name}}.\nYour code: {{coupon_code}}\nValid till: {{expiry_date}}\nShow this code at the salon to redeem it. See you soon!",
    },
    gift_card_code: {
        label: "Gift Card",
        category: "MARKETING",
        language: "en",
        bodyText: "Hi {{customer_name}},\nYou have received a gift card worth {{amount}} from {{sender_name}}, to use at {{salon_name}}.\nYour code: {{coupon_code}}\nValid till: {{expiry_date}}\nShow this code at the salon to add it to your wallet. See you soon!",
    },
    coupon_code: {
        label: "Coupon Code",
        category: "MARKETING",
        language: "en",
        bodyText: "Hi {{customer_name}},\nHere is a special offer for you from {{salon_name}}: {{offer}}.\nYour code: {{coupon_code}}\nValid till: {{expiry_date}}\nShow this code at the salon to redeem it. See you soon!",
    },
    reward_points_used: {
        label: "Reward Points Used",
        category: "UTILITY",
        language: "en",
        bodyText: "Hi {{customer_name}},\nYour Reward Points were used for a payment at {{salon_name}}.\nPoints Used: {{points_used}}\nRemaining Points: {{remaining_points}}\nIf any detail here looks incorrect, please contact the salon.",
    },
    // "Upcoming" lifecycle-date events — MARKETING category (not UTILITY):
    // these are proactive wishes, not tied to a transaction, so they're
    // gated by the client's marketing opt-in (see MARKETING_EVENTS) and
    // billed/approved by Meta as marketing messages.
    birthday_wishes: {
        label: "Birthday Wishes",
        category: "MARKETING",
        language: "en",
        bodyText: "Hi {{customer_name}},\n🎉 Happy Birthday from all of us at {{salon_name}}!\nWishing you a wonderful day — we'd love to help you celebrate. Come visit us soon!",
    },
    anniversary_wishes: {
        label: "Anniversary Wishes",
        category: "MARKETING",
        language: "en",
        bodyText: "Hi {{customer_name}},\n🎉 Happy Anniversary from all of us at {{salon_name}}!\nWishing you many more wonderful years — we'd love to help you celebrate. Come visit us soon!",
    },
    // Owner-facing operational alerts — UTILITY (not MARKETING): a factual
    // record of a cash-register action, not a promotional message. Sent to
    // the salon owner's own WhatsApp number, never to a client.
    // Meta rejects a template whose body is too short relative to its
    // variable count ("too many variables for its length") — these two
    // originally packed 4-8 variables into terse "Label: {{var}}" lines with
    // almost no static text around them. Fixed two ways: more descriptive
    // static sentences, and (on the close side) collapsing the Cash/Card/UPI
    // lines into ONE pre-built multi-line variable instead of three separate
    // ones — same "one variable, multi-line value" trick bill_receipt's
    // {{items}} already uses, so the rendered message still shows each
    // payment method on its own line.
    // Re-engagement nudge, so it goes to Meta as MARKETING (and honours the client's marketing opt-out).
    service_redo_reminder: {
        label: "Service Reminder (Time to Redo)",
        category: "MARKETING",
        language: "en",
        bodyText: "Hi {{customer_name}},\nIt has been a while since your {{service_name}} at {{salon_name}} on {{last_visit_date}}.\nIt may be time for your next one. Reply to this message and we will help you book a slot.",
    },
    cash_counter_opened: {
        label: "Cash Counter Opened",
        category: "UTILITY",
        language: "en",
        bodyText: "*Cash Counter Opened — {{salon_name}}*\n\nYour cash counter has been opened and is now ready for today's transactions.\n\nDate: {{opening_date}}\nTime: {{opening_time}}\nOpening Cash Amount: {{opening_amount}}\n\nThis is an automated message about your cash counter.",
    },
    cash_counter_closed: {
        label: "Cash Counter Closed",
        category: "UTILITY",
        language: "en",
        bodyText: "*Cash Counter Closed — {{salon_name}}*\n\nYour cash counter has been closed for the day. Here is the collection summary for this session.\n\nDate: {{closing_date}}\nTime: {{closing_time}}\n\n*Collection Summary*\n{{collection_breakdown}}\n━━━━━━━━━━━━━━\n*Total Collection: {{total_collection}}*\nExpenses: {{expenses}}\nIn-Store Cash: {{in_store_cash}}\n\nThank you for reconciling today's cash counter.",
    },
    // Sent to the owner after an EDIT of an opened / closed counter is saved — carries the latest saved values.
    cash_counter_opened_updated: {
        label: "Cash Counter Updated (Opening)",
        category: "UTILITY",
        language: "en",
        bodyText: "*Cash Counter Updated — {{salon_name}}*\n\nYour cash counter opening details have been updated successfully.\n\nDate: {{opening_date}}\nTime: {{opening_time}}\nOpening Cash Amount: {{opening_amount}}\n\nThis is an automated message about your cash counter.",
    },
    cash_counter_closed_updated: {
        label: "Cash Counter Updated (Closing)",
        category: "UTILITY",
        language: "en",
        bodyText: "*Cash Counter Updated — {{salon_name}}*\n\nYour cash counter closing details have been updated successfully.\n\nDate: {{closing_date}}\nTime: {{closing_time}}\n\n*Updated Collection Summary*\n{{collection_breakdown}}\n━━━━━━━━━━━━━━\n*Total Collection: {{total_collection}}*\nExpenses: {{expenses}}\nIn-Store Cash: {{in_store_cash}}\n\nThank you for reconciling today's cash counter.",
    },
    // SalonOx -> salon owner (platform salon only; see PLATFORM_EVENTS). Sent by the daily subscription expiry sweep.
    subscription_expiring: {
        label: "Subscription Expiring",
        category: "UTILITY",
        language: "en",
        bodyText: "Hi *{{customer_name}}* 👋\n\nYour *SalonOx {{plan_name}}* subscription for *{{salon_name}}* is expiring on *{{expiry_date}}* (in {{days_remaining}} days).\n\nTo continue enjoying uninterrupted access to SalonOx, please renew your subscription before the expiry date.\n\n🔄 *Renew Subscription:* Settings → Billing\n\nNeed help with renewal or have any questions?\n\n📞 You can contact your assigned *SalonOx Coordinator* for assistance.\n\nThank you for being a valued SalonOx customer! 💜\n\n*Team SalonOx*",
    },
};

export type DefaultPurchaseEventType = keyof typeof DEFAULT_PURCHASE_TEMPLATES;

export function isPurchaseEventType(eventType: AutomationEventType): eventType is DefaultPurchaseEventType {
    return eventType in DEFAULT_PURCHASE_TEMPLATES;
}

// ── Named-placeholder ↔ Meta {{n}} mapping ─────────────────────────────────
// Ordered so index+1 == the Meta template position — MUST match exactly what
// each event's trigger() call site fills positionally ('1', '2', '3', ...).
export const EVENT_VARIABLE_NAMES: Record<DefaultPurchaseEventType, string[]> = {
    client_welcome:       ["customer_name", "salon_name", "referral_code"],
    package_purchased:    ["customer_name", "package_name", "services", "total_sessions", "expiry_date", "package_value", "invoice_number"],
    membership_purchased: ["customer_name", "membership_name", "benefit", "start_date", "expiry_date", "membership_price", "invoice_number"],
    bill_receipt:         ["customer_name", "salon_name", "items", "feedback_line"],
    appointment_confirmation: ["customer_name", "salon_name", "appointment_date", "appointment_time", "service_name", "staff_name"],
    appointment_rescheduled:  ["customer_name", "salon_name", "old_date", "old_time", "new_date", "new_time", "service_name", "staff_name"],
    appointment_cancelled:    ["customer_name", "salon_name", "appointment_date", "appointment_time", "service_name"],
    appointment_no_show:      ["customer_name", "salon_name", "appointment_date", "appointment_time", "service_name"],
    payment_received:         ["customer_name", "amount", "salon_name", "appointment_date", "appointment_time"],
    package_expiring_7d:     ["customer_name", "package_name", "expiry_date", "remaining_sessions"],
    package_expiring_24h:    ["customer_name", "package_name", "remaining_sessions", "expiry_date"],
    membership_expiring_7d:  ["customer_name", "membership_name", "expiry_date", "remaining_balance"],
    membership_expiring_24h: ["customer_name", "membership_name", "remaining_balance", "expiry_date"],
    package_session_used:    ["customer_name", "service_name", "package_name", "remaining_sessions", "salon_name", "remaining_services_breakdown"],
    membership_session_used: ["customer_name", "service_name", "amount_used", "remaining_balance", "salon_name"],
    package_appointment_reminder_24h: ["customer_name", "salon_name", "appointment_date", "appointment_time", "service_name", "package_name"],
    service_reminder_24h:             ["customer_name", "salon_name", "appointment_date", "appointment_time", "service_name", "staff_name"],
    reward_points_earned: ["customer_name", "points_earned", "salon_name", "total_points"],
    referral_reward:      ["customer_name", "referred_customer_name", "salon_name", "reward", "total_points"],
    ewallet_used:         ["customer_name", "amount_used", "salon_name", "remaining_balance"],
    referral_credit_used: ["customer_name", "amount_used", "salon_name", "remaining_balance"],
    reward_points_used:   ["customer_name", "points_used", "salon_name", "remaining_points"],
    spin_reward_code:     ["customer_name", "reward", "salon_name", "coupon_code", "expiry_date"],
    gift_card_code:       ["customer_name", "amount", "sender_name", "salon_name", "coupon_code", "expiry_date"],
    coupon_code:          ["customer_name", "offer", "salon_name", "coupon_code", "expiry_date"],
  birthday_wishes:      ["customer_name", "salon_name"],
  anniversary_wishes:   ["customer_name", "salon_name"],
  service_redo_reminder: ["customer_name", "salon_name", "service_name", "last_visit_date"],
  cash_counter_opened:  ["salon_name", "opening_date", "opening_time", "opening_amount"],
  cash_counter_closed:  ["salon_name", "closing_date", "closing_time", "collection_breakdown", "total_collection", "expenses", "in_store_cash"],
  cash_counter_opened_updated: ["salon_name", "opening_date", "opening_time", "opening_amount"],
  cash_counter_closed_updated: ["salon_name", "closing_date", "closing_time", "collection_breakdown", "total_collection", "expenses", "in_store_cash"],
  // The owner's first name, then (in this order, matching subscription-expiry-whatsapp.ts) salon, plan, end date, days left.
  subscription_expiring: ["customer_name", "salon_name", "plan_name", "expiry_date", "days_remaining"],
};

// The "days remaining" slot of the subscription_expiring template. The wording first approved on Meta put the WHOLE phrase in it
// ("in 3 days" / "in 1 day" / "today", written as "..., {{days_left}}."); the current wording writes the unit itself
// ("(in {{days_remaining}} days)"), so it needs the bare number. Which one applies is read from the LIVE (approved) wording, so
// the value switches by itself the moment the new wording is approved, and a message is never "expires on 1 Dec, 3".
export function daysRemainingValue(liveBodyText: string | null | undefined, days: number): string {
    const n = Math.max(Math.floor(days), 0);
    const writesTheUnit = /\bin\s*\{\{\s*(?:days_remaining|days_left)\s*\}\}\s*days?\b/i.test(liveBodyText ?? "");
    if (writesTheUnit) return String(n);
    return n === 0 ? "today" : n === 1 ? "in 1 day" : `in ${n} days`;
}

// Converts a salon's named-placeholder wording into Meta's required
// sequential {{1}}, {{2}}, ... form, right before submission — the DB copy
// (body_text/pending_body_text) is never touched, only this transient
// submission payload. Each name always maps to its fixed position (matching
// the meaning trigger() already sends there), regardless of how many times
// it's used or where it appears in the salon's edited text — so reordering
// sentences is always safe, dropping a placeholder is not (see validation).
export function toMetaNumberedBody(bodyText: string, eventType: DefaultPurchaseEventType): string {
    const names = EVENT_VARIABLE_NAMES[eventType];
    if (!names) throw new AppError(400, `"${eventType}" does not go through Meta submission`, "VALIDATION_ERROR");

    let result = bodyText;
    names.forEach((name, idx) => {
        const re = new RegExp(`\\{\\{\\s*${name}\\s*\\}\\}`, "gi");
        result = result.replace(re, `{{${idx + 1}}}`);
    });
    return result;
}

// Placeholders a salon may leave out. Only the LAST position(s) of an event can be listed here (dropping an earlier one would
// leave a gap in Meta's {{n}} numbering), and the event's send path must send only as many values as the live wording uses.
// bill_receipt's {{feedback_line}} is our own feedback link, which a salon may not want next to (or instead of) its own.
const OPTIONAL_VARIABLE_NAMES: Partial<Record<DefaultPurchaseEventType, string[]>> = {
    bill_receipt: ["feedback_line"],
    // Naming the referral code makes Meta class the welcome as MARKETING (billed higher, and limited per recipient).
    client_welcome: ["referral_code"],
};

// Drops the values of optional placeholders the live (Meta-approved) wording doesn't use, because Meta rejects a send whose
// value count differs from the approved template. Unknown wording (null/empty) keeps every value, as before.
export function variablesForLiveBody(
    variables: Record<string, string>,
    liveBodyText: string | null | undefined,
    eventType: DefaultPurchaseEventType,
): Record<string, string> {
    if (!liveBodyText) return variables;
    const result = { ...variables };
    for (const name of OPTIONAL_VARIABLE_NAMES[eventType] ?? []) {
        if (!new RegExp(`\\{\\{\\s*${name}\\s*\\}\\}`, "i").test(liveBodyText)) {
            delete result[String(EVENT_VARIABLE_NAMES[eventType].indexOf(name) + 1)];
        }
    }
    return result;
}

// Every required named placeholder for this event must appear at least once
// (a salon can reword freely and reuse a name, but can't drop one — trigger()
// always fills every position, so a missing placeholder would leave that data
// point unrenderable and, worse, could shift Meta's {{n}} numbering into a
// gap it rejects). The exceptions are OPTIONAL_VARIABLE_NAMES above. Also
// rejects any {{...}} token that isn't a recognized name for this event,
// catching typos before they reach Meta as an opaque rejection.
export function validateNamedPlaceholders(bodyText: string, eventType: DefaultPurchaseEventType): void {
    const names = EVENT_VARIABLE_NAMES[eventType];
    if (!names) return;

    const found = [...bodyText.matchAll(/\{\{\s*([a-zA-Z_]+)\s*\}\}/g)].map((m) => m[1].toLowerCase());
    const nameSet = new Set(names.map((n) => n.toLowerCase()));

    const unknown = [...new Set(found.filter((n) => !nameSet.has(n)))];
    if (unknown.length > 0) {
        throw new AppError(400, `Unknown variable(s): ${unknown.map((n) => `{{${n}}}`).join(", ")}`, "VALIDATION_ERROR");
    }

    const optional = OPTIONAL_VARIABLE_NAMES[eventType] ?? [];
    const missing = names.filter((n) => !optional.includes(n) && !found.includes(n.toLowerCase()));
    if (missing.length > 0) {
        throw new AppError(400, `Missing required variable(s): ${missing.map((n) => `{{${n}}}`).join(", ")}`, "VALIDATION_ERROR");
    }
}

// bill_receipt's feedback link base — same mechanism the removed review_request
// event used, reused here since receipt-send.helper.ts builds the same kind of
// link (see generateFeedbackToken() in reviews/feedback-token.util.ts).
export { FEEDBACK_FORM_BASE_URL };

// Wording shipped earlier and since replaced. A salon whose template is still an untouched draft holding one of these is moved
// to the current default (see findOrSeedSalonPurchaseTemplate). These were too short for the number of variables in them, and Meta
// refuses a template with "too many variables for its length".
export const SUPERSEDED_DEFAULT_BODIES: Record<string, string[]> = {
    cash_counter_opened: ["*Cash Counter Opened — {{salon_name}}*\n\nYour cash counter has been opened and is now ready for today's transactions.\n\nDate: {{opening_date}}\nTime: {{opening_time}}\nOpening Cash Amount: {{opening_amount}}"],
    cash_counter_opened_updated: ["*Cash Counter Updated — {{salon_name}}*\n\nYour cash counter opening details have been updated successfully.\n\nDate: {{opening_date}}\nTime: {{opening_time}}\nOpening Cash Amount: {{opening_amount}}"],
    client_welcome: ["Hi {{customer_name}},\nYour client profile at {{salon_name}} has been created.\nReferral code on your profile: {{referral_code}}", "Hi {{customer_name}},\nYour client profile at {{salon_name}} has been created.\nReferral code on your profile: {{referral_code}}\nThis is an automated message about your new client profile."],
    package_purchased: ["Hi {{customer_name}},\nYour purchase of {{package_name}} is confirmed.\n\nPackage: {{package_name}}\nServices: {{services}}\nSessions: {{total_sessions}}\nValid Until: {{expiry_date}}\nAmount: ¤{{package_value}}\nInvoice: {{invoice_number}}"],
    membership_purchased: ["Hi {{customer_name}},\n\nYour {{membership_name}} is now active.\n\nMembership: {{membership_name}}\nBenefit: {{benefit}}\nStart Date: {{start_date}}\nValid Until: {{expiry_date}}\nMembership Price: ¤{{membership_price}}\nInvoice: {{invoice_number}}"],
    bill_receipt: ["Hi {{customer_name}},\nYour bill from {{salon_name}} is attached with this message.\n{{items}}\n{{feedback_line}}"],
    appointment_confirmation: ["Hi {{customer_name}},\nYour appointment at {{salon_name}} is confirmed.\nDate: {{appointment_date}}\nTime: {{appointment_time}}\nService: {{service_name}}\nStaff: {{staff_name}}"],
    appointment_rescheduled: ["Hi {{customer_name}},\nYour appointment at {{salon_name}} has been rescheduled.\nPrevious: {{old_date}} at {{old_time}}\nNew: {{new_date}} at {{new_time}}\nService: {{service_name}}\nStaff: {{staff_name}}"],
    appointment_cancelled: ["Hi {{customer_name}},\nYour appointment at {{salon_name}} has been cancelled.\nDate: {{appointment_date}}\nTime: {{appointment_time}}\nService: {{service_name}}"],
    appointment_no_show: ["Hi {{customer_name}},\nYou did not attend your appointment at {{salon_name}}.\nDate: {{appointment_date}}\nTime: {{appointment_time}}\nService: {{service_name}}\nTo reschedule, reply to this message."],
    payment_received: ["Hi {{customer_name}},\nYour bill of ¤{{amount}} at {{salon_name}} has been paid.\nAppointment: {{appointment_date}}\nTime: {{appointment_time}}"],
    package_expiring_7d: ["Hi {{customer_name}},\nYour {{package_name}} expires in 7 days.\nExpiry Date: {{expiry_date}}\nSessions Remaining: {{remaining_sessions}}"],
    package_expiring_24h: ["Hi {{customer_name}},\nYour {{package_name}} expires tomorrow.\nSessions Remaining: {{remaining_sessions}}\nExpiry Date: {{expiry_date}}"],
    membership_expiring_7d: ["Hi {{customer_name}},\nYour {{membership_name}} membership expires in 7 days.\nExpiry Date: {{expiry_date}}\nBalance Remaining: ¤{{remaining_balance}}"],
    membership_expiring_24h: ["Hi {{customer_name}},\nYour {{membership_name}} membership expires tomorrow.\nRemaining Balance: ¤{{remaining_balance}}\nExpiry Date: {{expiry_date}}"],
    package_session_used: ["Hi {{customer_name}},\nA session of {{service_name}} was used from your {{package_name}} at {{salon_name}}.\nSession Used: 1\nSessions Remaining: {{remaining_sessions}}\nServices Remaining: {{remaining_services_breakdown}}"],
    membership_session_used: ["Hi {{customer_name}},\nYour {{service_name}} service at {{salon_name}} was paid from your membership.\nAmount Used: ¤{{amount_used}}\nRemaining Balance: ¤{{remaining_balance}}"],
    package_appointment_reminder_24h: ["Hi {{customer_name}},\nReminder: you have an appointment tomorrow at {{salon_name}}.\nDate: {{appointment_date}}\nTime: {{appointment_time}}\nService: {{service_name}}\nThis appointment will use 1 session from your {{package_name}}."],
    service_reminder_24h: ["Hi {{customer_name}},\nThis is a reminder for your upcoming appointment at {{salon_name}}.\nDate: {{appointment_date}}\nTime: {{appointment_time}}\nService: {{service_name}}\nStaff: {{staff_name}}"],
    reward_points_earned: ["Hi {{customer_name}},\n{{points_earned}} reward points were added to your account for your visit to {{salon_name}}.\nPoints Added: {{points_earned}}\nTotal Points: {{total_points}}"],
    referral_reward: ["Hi {{customer_name}},\nYour referral {{referred_customer_name}} has completed their qualifying visit at {{salon_name}}.\nReferral Reward: {{reward}}\nYour Total Reward Points: {{total_points}}"],
    ewallet_used: ["Hi {{customer_name}},\nYour eWallet was used for a payment at {{salon_name}}.\nAmount Used: ¤{{amount_used}}\nRemaining Balance: ¤{{remaining_balance}}"],
    referral_credit_used: ["Hi {{customer_name}},\nYour Referral Balance was used for a payment at {{salon_name}}.\nAmount Used: ¤{{amount_used}}\nRemaining Referral Balance: ¤{{remaining_balance}}"],
    reward_points_used: ["Hi {{customer_name}},\nYour Reward Points were used for a payment at {{salon_name}}.\nPoints Used: {{points_used}}\nRemaining Points: {{remaining_points}}"],
};
