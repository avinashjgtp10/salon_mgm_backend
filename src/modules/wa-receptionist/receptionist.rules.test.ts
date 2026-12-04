import { asksForDiscount, asksServiceList, changeRequest, describeHours, handoffTopic, isOpenAt, parseDecision, replyProblem, type HoursSlot } from "./receptionist.rules";

describe("messages that go straight to a person", () => {
    it.each([
        ["I want a refund", "complaint"],
        ["My skin has a rash after the facial", "complaint"],
        ["very bad service yesterday", "complaint"],
        ["Can I talk to a person?", "human"],
        ["please call me", "human"],
        ["I paid twice", "payment"],
        ["STOP", "stop"],
        ["पैसे वापस चाहिए", "complaint"],
    ])("%s -> %s", (message, topic) => expect(handoffTopic(message)).toBe(topic));

    it.each(["You burnt my scalp", "My scalp is burning since yesterday", "My hair got damaged after the colour"])("%s -> complaint", (message) => {
        expect(handoffTopic(message)).toBe("complaint");
    });

    it.each([
        "What is the price of a haircut?", "Can I book tomorrow at 5?", "Where are you? I'll stop by",
        "Do you have a treatment for damaged hair?", "How much is the fat burning massage?",
    ])("leaves %s to the assistant", (message) => {
        expect(handoffTopic(message)).toBeNull();
    });
});

describe("bargaining", () => {
    it.each([
        "can you lower the pricing a bit?", "Any discount?", "that's too expensive", "can you make it cheaper",
        "what's your best price", "any offers going on?", "reduce the price please", "price thoda kam karo",
    ])("recognises: %s", (m) => expect(asksForDiscount(m)).toBe(true));

    it.each([
        "How much is a haircut?", "Do you offer facials?", "What services do you offer?", "I need less volume in my hair", "hi",
    ])("leaves alone: %s", (m) => expect(asksForDiscount(m)).toBe(false));
});

describe("opening hours", () => {
    const slots: HoursSlot[] = [
        { day_of_week: 0, is_open: false, open_time: null, close_time: null },
        { day_of_week: 1, is_open: true, open_time: "10:00:00", close_time: "13:00:00" },
        { day_of_week: 1, is_open: true, open_time: "15:00:00", close_time: "20:00:00" },
        { day_of_week: 5, is_open: true, open_time: "18:00:00", close_time: "02:00:00" },
    ];
    // 2026-11-30 is a Monday. India is UTC+5:30.
    const at = (iso: string) => isOpenAt(slots, "Asia/Kolkata", new Date(iso));

    it("follows the salon's own time zone and split shifts", () => {
        expect(at("2026-11-30T11:00:00+05:30")).toBe(true);
        expect(at("2026-11-30T14:00:00+05:30")).toBe(false);
        expect(at("2026-11-30T19:59:00+05:30")).toBe(true);
        expect(at("2026-11-30T20:00:00+05:30")).toBe(false);
        expect(at("2026-11-29T11:00:00+05:30")).toBe(false);
    });

    it("handles closing after midnight", () => {
        expect(at("2026-12-05T01:00:00+05:30")).toBe(true); // early Saturday, from Friday's shift
        expect(at("2026-12-05T03:00:00+05:30")).toBe(false);
    });

    it("says it doesn't know when no hours are saved", () => {
        expect(isOpenAt([], "Asia/Kolkata")).toBeNull();
    });

    it("writes the hours for the assistant", () => {
        expect(describeHours(slots)).toBe("Monday: 10:00 AM to 1:00 PM, 3:00 PM to 8:00 PM; Friday: 6:00 PM to 2:00 AM; Sunday: closed");
    });
});

describe("the model's answer", () => {
    it("accepts only the three actions, and a reply needs text", () => {
        expect(parseDecision('{"action":"reply","text":"Hello!"}')).toEqual({ action: "reply", text: "Hello!" });
        expect(parseDecision('```json\n{"action":"booking_form"}\n```')).toEqual({ action: "booking_form", text: "" });
        expect(parseDecision('{"action":"reply","text":""}')).toBeNull();
        expect(parseDecision('{"action":"delete_everything"}')).toBeNull();
        expect(parseDecision("Sure, you are booked!")).toBeNull();
    });
});

describe("offer words and the Salon FAQ", () => {
    const faq = "Free parking behind the building.";
    const check = (text: string) => replyProblem(text, faq, null, faq);

    it("allows a word the salon used, and nothing else", () => {
        expect(check("Yes, parking is free behind the building.")).toBeNull();
        expect(check("We have a discount today.")).toBe("offer");
        expect(check("It is complimentary.")).toBe("offer");
        expect(replyProblem("Parking is free.", faq, null)).toBe("offer");
    });
});

describe("asking what services there are", () => {
    it.each([
        "what services you provide ", "What services do you offer?", "which services do you have", "what all services are available",
        "hi, what services do you provide?", "what do you offer?", "show me your service list", "your services?", "can you tell me what treatments you have",
    ])("is the general question: %s", (m) => expect(asksServiceList(m)).toBe(true));

    it.each([
        "what hair services do you provide", "which services are in the gold package", "do you offer facials?", "what is the price of your services",
        "what services does Anu do", "i want to book a service", "what time do you open",
    ])("is not: %s", (m) => expect(asksServiceList(m)).toBe(false));
});

describe("'we offer' is not a deal", () => {
    const check = (text: string) => replyProblem(text, "Facial", null);
    it("allows it", () => expect(check("Yes, we offer facials.")).toBeNull());
    it.each(["We offer a discount.", "We offer a free facial.", "We have an offer today.", "We offer a special price."])(
        "still blocks: %s", (text) => expect(check(text)).toBe("offer"));
});

describe("asking to cancel or move", () => {
    it.each(["cancel it", "Cancel", "cancel my appointment", "please cancel my booking", "i want to cancel", "can you cancel it please", "sorry, cancel this 🙏"])(
        "plain cancel: %s", (m) => expect(changeRequest(m)).toEqual({ kind: "cancel", plain: true }));
    it.each(["reschedule it", "I want to reschedule my appointment", "can i postpone", "prepone my booking please"])(
        "plain move: %s", (m) => expect(changeRequest(m)).toEqual({ kind: "reschedule", plain: true }));
    it("leaves the details to the booking reader", () => {
        expect(changeRequest("cancel my appointment tomorrow")).toEqual({ kind: "cancel", plain: false });
        expect(changeRequest("can you move my appointment to friday 5pm")).toEqual({ kind: "reschedule", plain: false });
    });
    it.each(["what is your cancellation policy", "is there a cancel fee?", "how much is a haircut", "don't cancel it", "i want to book", "can i change the stylist"])(
        "is not a request: %s", (m) => expect(changeRequest(m)).toBeNull());
});

describe("reply checks", () => {
    const facts = "Address: 12 MG Road, Pune, 411001\nPhone: 9876543210\nOpening hours: Monday: 10:00 AM to 8:00 PM\nServices: Haircut — ₹1,200 — 45; Hair Spa — ₹999 — 60";
    const url = "https://app.example.com/book/glow";
    const check = (text: string) => replyProblem(text, facts, url);

    it.each([
        "A haircut is ₹1,200 and takes 45 minutes.",
        "We're open Monday from 10 AM to 8 PM.",
        "1. Haircut - ₹1200\n2. Hair Spa - ₹999",
        `You can also book here: ${url}`,
        "Hello! How can I help you today?",
    ])("sends: %s", (text) => expect(check(text)).toBeNull());

    it.each([
        ["A haircut is ₹800.", "unknown_number"],
        ["Come at 4 PM.", "unknown_number"],
        ["We have 10% off today!", "offer"],
        ["Your first visit is free.", "offer"],
        ["Your appointment is confirmed.", "claims_booking"],
        ["Pay at http://bad.example/pay", "unknown_link"],
        ["Visit glowsalon.in for more", "unknown_link"],
        ["कीमत ८०० है", "unverifiable_number"],
        ["!!!!!!!!!!", "unreadable"],
        ["We would love to see you. ".repeat(40), "too_long"],
    ])("blocks: %s", (text, problem) => expect(check(text)).toBe(problem));
});
