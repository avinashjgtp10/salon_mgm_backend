// The receptionist's safety rules, enforced in code: the model is asked to follow them, but is never trusted to.
import { hasProtocolContent, isDegenerateReply } from "../ai-assistant/reply-validation";

// ─── Messages a person must deal with ─────────────────────────────────────────
export type HandoffTopic = "complaint" | "payment" | "human" | "stop";

const TOPICS: Array<[HandoffTopic, RegExp]> = [
    ["stop", /^\s*(stop|unsubscribe)\s*[.!]*\s*$/i],
    ["complaint", /\b(complain\w*|refund(?:s|ed|ing)?(?!\w)(?!\s+polic)|money back|worst|terrible|horrible|pathetic|rude|unhappy|disappoint\w*|not happy|bad (service|experience|job)|ruined|(you|they|he|she) (have )?(damaged|burn(t|ed))|(got|is|was) (damaged|burn(t|ed)) (after|because|by)|burning (sensation|feeling|skin|scalp)|(skin|scalp|face) (is )?burning|allerg\w*|rash\w*|bleed\w*|injur\w*|infection|swelling|legal|police|consumer court)\b|शिकायत|रिफंड|पैसे वापस|شكوى|استرداد/i],
    ["human", /\b(talk|speak|chat|connect)\b.{0,30}\b(human|person|someone|somebody|staff|manager|owner|team|agent|reception\w*)\b|\b(real|actual) (person|human)\b|\bcall me\b|\bhuman\b(?!\s+(?:hair|extensions?|wigs?))/i],
    ["payment", /\b(paid|charged|overcharged|double charged|transaction|deducted|invoice|receipt|payments? (?:failed|issue|problem|pending|not|done|made|was|got))\b/i],
];

export const handoffTopic = (message: string): HandoffTopic | null => TOPICS.find(([, re]) => re.test(message))?.[0] ?? null;

// ─── Bargaining ───────────────────────────────────────────────────────────────
// The assistant can never change a price or make an offer, so it says so itself instead of leaving it to the model.
// "Do you offer facials?" is not bargaining, so "offer" counts only in phrases that ask for a deal.
const BARGAINING = /\b(discounts?|cheaper|negotiat\w*|concession|(best|last|final) (price|rate)|(any|some|special) (offers?|deals?)|offers? (available|going on|today|running)|too (expensive|costly|high|much)|(lower|reduce|decrease)\b.{0,25}\b(price|pricing|rate|cost|amount|charges?)|(price|pricing|rate|cost)\b.{0,25}\b(lower|reduced?|less)|kam kar\w*)\b|छूट|डिस्काउंट|خصم/i;

export const asksForDiscount = (message: string): boolean => BARGAINING.test(message);

// ─── "What services do you have?" ─────────────────────────────────────────────
// Only the general question, as a whole message. Anything that names a kind of service goes on to be answered properly.
const SERVICE_LIST = /^\s*(?:(?:hi|hii|hello|hey)\b[\s,!.]*)?(?:(?:so|and|ok|okay)\s+)?(?:(?:can you |could you |please |pls )?(?:tell|show|send|give)(?: me)?\s+)?(?:(?:what|which)(?:\s+(?:all|kinds? of|types? of|are(?: the| your)?))*\s+(?:services?|treatments?)(?:\s+(?:do|does|are|can|you|u|ur|your|the|salon|have|has|provide|offer|available|there|here|at|in|get|i))*|what\s+(?:do|can)\s+(?:you|u)\s+(?:do|offer|provide)(?:\s+here)?|(?:what are\s+)?(?:(?:your|the)\s+)?(?:services?\s+(?:list|menu)|list of (?:your )?services)|(?:what are\s+)?your services)(?:\s+(?:please|pls))?[\s?.!]*$/i;

export const asksServiceList = (message: string): boolean => SERVICE_LIST.test(message);

// ─── "I want an appointment" ─────────────────────────────────────────────────
// Only the bare request. One that names a service, day or time goes to the booking reader.
const PLAIN_BOOK = /^\s*(?:(?:hi|hii|hello|hey|ok|okay)\b[\s,!.]*)?(?:(?:please|pls|plz)\s+)?(?:(?:i\s+(?:want|need|would like)(?:\s+to)?|i'd like(?:\s+to)?|i wanna|(?:can|could)\s+(?:you|u|i|we))\s+)?(?:(?:please|pls|plz)\s+)?(?:(?:book|make|take|get|schedule|fix)\s+)?(?:(?:an?|my|one)\s+)?(?:new\s+)?(?:appointment|appoinment|apointment|appointement|booking|appt)(?:\s+(?:please|pls|plz))?[\s?.!🙏]*$/iu;
export const asksToBook = (message: string): boolean => PLAIN_BOOK.test(message);

// ─── Cancelling or moving a booking ──────────────────────────────────────────
// `plain`: the whole message is just the request ("cancel it"), so code can act on it without the AI.
// Otherwise it also says something more (a day, a time), which the booking reader has to pick out.
export type ChangeRequest = { kind: "cancel" | "reschedule"; plain: boolean };

const PLAIN_CHANGE = /^\s*(?:(?:hi|hii|hello|hey|ok|okay|sorry)\b[\s,!.]*)?(?:(?:please|pls|plz)\s+)?(?:(?:i\s+(?:want|need|have|would like)\s+to|i'd like to|i wanna|(?:can|could)\s+(?:you|u|i|we))\s+)?(?:(?:please|pls|plz)\s+)?(cancel|re-?schedule|postpone|prepone)(?:\s+(?:it|this|that|(?:(?:my|the|this|that)\s+)?(?:appointment|booking|appt)))?(?:\s+(?:please|pls|plz))?[\s?.!🙏]*$/iu;
const CHANGE_WORDS = /\b(?:(cancel)|(re-?schedule|postpone|prepone)|(?:move|change|shift)\b[^.?!]*\b(?:appointment|booking|appt))\b/i;
// Asking about the rules is a question, not a request to change anything.
const ABOUT_THE_RULES = /\b(?:policy|fees?|charges?|penalty|notice|how much|do not|don'?t)\b/i;

export function changeRequest(message: string): ChangeRequest | null {
    const plain = PLAIN_CHANGE.exec(message);
    if (plain) return { kind: plain[1].toLowerCase() === "cancel" ? "cancel" : "reschedule", plain: true };
    const found = CHANGE_WORDS.exec(message);
    if (!found || ABOUT_THE_RULES.test(message)) return null;
    return { kind: found[1] ? "cancel" : "reschedule", plain: false };
}

// ─── Opening hours ────────────────────────────────────────────────────────────
export type HoursSlot = { day_of_week: number; is_open: boolean; open_time: string | null; close_time: string | null };

const minutes = (t: string) => {
    const [h, m] = t.split(":").map(Number);
    return h * 60 + (m || 0);
};

export function localDayAndMinute(tz: string, now: Date): { day: number; minute: number } {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
    return { day: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday")), minute: Number(get("hour")) * 60 + Number(get("minute")) };
}

/** Is the salon open at `now`? null = no hours saved, so it can't be known. day_of_week: 0 = Sunday. */
export function isOpenAt(slots: HoursSlot[], tz: string, now = new Date()): boolean | null {
    if (slots.length === 0) return null;
    const { day, minute } = localDayAndMinute(tz, now);
    const covers = (slot: HoursSlot, at: number) => {
        if (!slot.is_open || !slot.open_time || !slot.close_time) return false;
        const open = minutes(slot.open_time);
        let close = minutes(slot.close_time);
        if (close <= open) close += 24 * 60; // closes after midnight
        return at >= open && at < close;
    };
    const yesterday = (day + 6) % 7;
    return slots.some((s) => (s.day_of_week === day && covers(s, minute)) || (s.day_of_week === yesterday && covers(s, minute + 24 * 60)));
}

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const clock = (t: string) => {
    const total = minutes(t);
    const h = Math.floor(total / 60) % 24;
    return `${h % 12 || 12}:${String(total % 60).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};

export function describeHours(slots: HoursSlot[]): string {
    return [1, 2, 3, 4, 5, 6, 0]
        .map((day) => {
            const rows = slots.filter((s) => s.day_of_week === day);
            if (rows.length === 0) return null;
            const open = rows.filter((s) => s.is_open && s.open_time && s.close_time);
            return `${DAY_NAMES[day]}: ${open.length ? open.map((s) => `${clock(s.open_time!)} to ${clock(s.close_time!)}`).join(", ") : "closed"}`;
        })
        .filter(Boolean)
        .join("; ");
}

// ─── The model's answer ───────────────────────────────────────────────────────
export type Decision = { action: "reply" | "booking_form" | "handoff" | "off_topic"; text: string };

export function parseDecision(raw: string | null | undefined): Decision | null {
    if (!raw) return null;
    let out: any;
    try {
        out = JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""));
    } catch {
        return null;
    }
    if (!["reply", "booking_form", "handoff", "off_topic"].includes(out?.action)) return null;
    const text = typeof out.text === "string" ? out.text.trim() : "";
    if (out.action === "reply" && !text) return null;
    return { action: out.action, text };
}

const MAX_REPLY_CHARS = 700;
const LINK = /(https?:\/\/[^\s)]+|www\.[^\s)]+|\b[a-z0-9-]+\.(com|in|net|org|io|co|me|ly|ae|app)\b(\/[^\s)]*)?)/gi;
// "07:00" and "7" are the same number; "1,200" is 1200.
const numbersIn = (s: string): string[] => (s.replace(/(\d),(?=\d)/g, "$1").match(/\d+/g) ?? []).map((n) => String(Number(n)));

const OFFER_WORDS = /%|\b(discounts?|offers?|free|cashback|complimentary)\b/gi;
// "We offer facials" names no deal. "We offer 20% off" or "a free facial" is still caught by the other words.
const PLAIN_OFFER = /\b(?:we|you)(?:\s+(?:also|do))?\s+offer\b(?!s)/gi;
const offerWords = (s: string): string[] => (s.replace(PLAIN_OFFER, " ").match(OFFER_WORDS) ?? []).map((w) => w.toLowerCase().replace(/^(discount|offer)s$/, "$1"));
// The assistant gives no advice or opinions of its own.
const ADVICE = /\b(recommend\w*|suggest\w*|advise\w*|you should|you could try|i think|in my opinion|personally)\b/i;

/**
 * Why a reply may not be sent, or null. `facts` is exactly what the model was given about the salon. `faq` is the part
 * the salon wrote itself: an offer word such as "free" is allowed only when the salon used it there ("free parking").
 */
export function replyProblem(text: string, facts: string, bookingUrl: string | null, faq = ""): string | null {
    if (!text.trim() || isDegenerateReply(text) || hasProtocolContent(text)) return "unreadable";
    if (text.length > MAX_REPLY_CHARS) return "too_long";

    const withoutBookingLink = bookingUrl ? text.split(bookingUrl).join(" ") : text;
    if ((withoutBookingLink.match(LINK) ?? []).length > 0) return "unknown_link";

    const salonWrote = new Set(offerWords(faq));
    if (offerWords(withoutBookingLink).some((w) => !salonWrote.has(w))) return "offer";
    // "We offer an offer" style deals: the article gives it away.
    if (/\boffer\s+(?:a|an)\s+(?:special\s+)?(?:deal|price|rate)\b/i.test(withoutBookingLink)) return "offer";
    if (ADVICE.test(withoutBookingLink) && !ADVICE.test(faq)) return "advice";
    if (/\b(booked|confirmed|reserved|scheduled)\b/i.test(withoutBookingLink.replace(/\b(?:fully|all|completely)\s+(?:booked|scheduled|reserved)\b|\bbooked\s+(?:out|up)\b/gi, " "))) return "claims_booking";

    // Digits in other scripts can't be compared with the facts, so they are not allowed through.
    if (/(?![0-9])\p{Nd}/u.test(withoutBookingLink)) return "unverifiable_number";
    // Every number (price, time, duration, phone) must be one the model was given. List numbering is ignored.
    const known = new Set(numbersIn(facts));
    const body = withoutBookingLink.replace(/^\s*\d{1,2}[.)]\s+/gm, "");
    if (numbersIn(body).some((n) => !known.has(n))) return "unknown_number";
    return null;
}
