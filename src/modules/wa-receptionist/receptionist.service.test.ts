import { receptionistService, afterIntroduction, offTopicMessage, CHANGE_ABANDONED, DISCOUNT_MESSAGE, HANDOFF_MESSAGE, TIMING, UNSURE_MESSAGE } from "./receptionist.service";
import { receptionistRepository } from "./receptionist.repository";
import { llmClient } from "../ai-assistant/llm.client";
import { inboxService } from "../marketing/whatsapp/inbox/inbox.service";
import { flowsService } from "../marketing/whatsapp/flows/flows.service";
import { notificationsService } from "../notifications/notifications.service";
import logger from "../../config/logger";
import { bookingsService } from "../bookings/bookings.service";

jest.mock("./receptionist.repository", () => ({
    receptionistRepository: Object.fromEntries(
        ["getSettings", "getChat", "touchChat", "pauseChat", "resumeChat", "markIntroduced", "claimReply", "finishReply", "recentMessages", "weeklyHours", "bookingFormSentRecently",
            "catalogue", "retailProducts", "packagesForSale", "membershipPlans", "bookingDraftsReady", "getBookingDraft", "saveBookingDraft", "takeConfirmedDraft", "clearBookingDraft", "clientsByPhoneKey", "upcomingAppointments"]
            .map((name) => [name, jest.fn()])
    ),
}));
jest.mock("../ai-assistant/llm.client", () => ({ llmClient: { chat: jest.fn() } }));
jest.mock("../bookings/bookings.service", () => ({ bookingsService: { getAvailability: jest.fn(), createBooking: jest.fn() } }));
jest.mock("../bookings/bookings.repository", () => ({
    bookingsRepository: {
        findSalonById: jest.fn().mockResolvedValue({ id: "s1" }),
        findActiveServices: jest.fn().mockResolvedValue([{ id: "svc1", name: "Haircut", price: 500, price_type: "fixed", duration: 45 }]),
        findActiveStaff: jest.fn().mockResolvedValue([{ id: "st1", first_name: "Priya", last_name: "Shah" }]),
    },
}));
jest.mock("../../middleware/moduleLock.middleware", () => ({ isModuleLocked: jest.fn().mockResolvedValue(false) }));
jest.mock("../ai-credentials/ai-credentials.service", () => ({ isLunoxEnabled: jest.fn().mockResolvedValue(true) }));
jest.mock("../branches/branches.repository", () => ({ branchesRepository: { listBySalonId: jest.fn().mockResolvedValue([]) } }));
jest.mock("../link-builder/link-builder.service", () => ({ linkBuilderService: { generate: jest.fn() } }));
jest.mock("../marketing/whatsapp/flows/flows.service", () => ({ flowsService: { getBookingFlow: jest.fn(), sendBookingFlow: jest.fn() } }));
jest.mock("../marketing/whatsapp/inbox/inbox.service", () => ({ inboxService: { sendReply: jest.fn(), markReadOnWhatsApp: jest.fn() } }));
jest.mock("../marketing/whatsapp/inbox/inbox.repository", () => ({ chatPhone: (p: string) => `+${p.replace(/\D/g, "")}` }));
jest.mock("../notifications/notifications.service", () => ({ notificationsService: { create: jest.fn() } }));
jest.mock("../salons/salons.repository", () => ({ salonsRepository: { findById: jest.fn().mockResolvedValue({ business_name: "Glow", phone: "9876543210", timezone: "Asia/Kolkata", currency: "INR", slug: null }) } }));
jest.mock("../settings/tax.util", () => ({ arePackageTaxesInclusive: jest.fn().mockResolvedValue(false) }));
jest.mock("../../config/currency", () => ({ formatMoney: (n: number) => `₹${n}` }));
jest.mock("../../config/socket", () => ({ getIO: () => ({ to: () => ({ emit: jest.fn() }) }) }));
jest.mock("../../config/logger", () => ({ __esModule: true, default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

const repo = receptionistRepository as unknown as Record<string, jest.Mock>;
const chat = llmClient.chat as jest.Mock;
const sendReply = inboxService.sendReply as jest.Mock;
const sendForm = flowsService.sendBookingFlow as jest.Mock;
const notify = notificationsService.create as jest.Mock;

const free = { paused: false, manual_resume_only: false, quiet_expired: false, introduced: true };
const message = (text: string) => ({ wamid: "w1", from: "919999999999", type: "text", text });
const answers = (action: string, text = "") => chat.mockResolvedValue({ content: JSON.stringify({ action, text }) });
const run = (text = "How much is a haircut?") => receptionistService.onInbound("s1", message(text));

beforeAll(() => { TIMING.settleMs = 0; });
beforeEach(() => {
    jest.clearAllMocks();
    repo.getSettings.mockResolvedValue({ enabled: true, reply_mode: "always" });
    repo.getChat.mockResolvedValue(free);
    repo.weeklyHours.mockResolvedValue([]);
    for (const name of ["retailProducts", "packagesForSale", "membershipPlans"]) repo[name].mockResolvedValue([]);
    repo.catalogue.mockResolvedValue([{ name: "Haircut", price: 500, duration: 45, category_name: "Hair" }]);
    repo.recentMessages.mockResolvedValue([{ direction: "INBOUND", body: "How much is a haircut?", wamid: "w1" }]);
    repo.claimReply.mockResolvedValue({ status: "claimed", id: "r1" });
    for (const name of ["touchChat", "pauseChat", "resumeChat", "markIntroduced", "finishReply"]) repo[name].mockResolvedValue(undefined);
    repo.bookingFormSentRecently.mockResolvedValue(false);
    sendReply.mockResolvedValue({});
    (inboxService.markReadOnWhatsApp as jest.Mock).mockResolvedValue({ ok: true });
    sendForm.mockResolvedValue({});
    (flowsService.getBookingFlow as jest.Mock).mockResolvedValue({ flow: { flow_id: "f" } });
    notify.mockResolvedValue(null);
    answers("reply", "A haircut is ₹500.");
});

describe("receptionist", () => {
    it("answers from the facts", async () => {
        await run();
        expect(sendReply).toHaveBeenCalledWith("s1", "919999999999", "A haircut is ₹500.");
        expect(repo.finishReply).toHaveBeenCalledWith("r1", "reply");
    });

    it("shows typing at once, and still replies if that fails", async () => {
        (inboxService.markReadOnWhatsApp as jest.Mock).mockRejectedValue(new Error("meta"));
        await run();
        expect(inboxService.markReadOnWhatsApp).toHaveBeenCalledWith("s1", "919999999999", true);
        expect(sendReply).toHaveBeenCalled();
    });

    it("shows no typing in a chat it won't answer", async () => {
        repo.getChat.mockResolvedValue({ ...free, paused: true });
        await run();
        expect(inboxService.markReadOnWhatsApp).not.toHaveBeenCalled();
    });

    it("logs one timing line, without the message or the number", async () => {
        await run();
        const lines = (logger.info as jest.Mock).mock.calls.map((c) => String(c[0]));
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatch(/^\[receptionist\] done, [\d.]+s total \| save to inbox .*checks .*wait .*history and limits .*salon data .*AI answer .*preparing .*send to WhatsApp /);
        expect(lines[0]).not.toMatch(/haircut|9999999999/i);
    });

    it("says why it stayed silent", async () => {
        repo.getChat.mockResolvedValue({ ...free, paused: true });
        await run();
        expect(String((logger.info as jest.Mock).mock.calls[0][0])).toContain("no reply (this chat is paused - press Resume AI in the Inbox)");
    });

    it("logs nothing for a salon with the assistant off", async () => {
        repo.getSettings.mockResolvedValue(null);
        await run();
        expect(logger.info).not.toHaveBeenCalled();
    });

    it("gives the model prices as this salon saved them", async () => {
        repo.catalogue.mockResolvedValue([
            { name: "Hair Colour", price: "250.00", price_type: "from", duration: 90 },
            { name: "Consultation", price: "100.00", price_type: "free", duration: 15 },
            { name: "Bridal", price: "0.00", price_type: "fixed", duration: 120 },
        ]);
        await run();
        const system = String(chat.mock.calls[0][0].messages[0].content);
        expect(system).toContain("Hair Colour — from ₹250 — 90");
        expect(system).toContain("Consultation — free — 15");
        expect(system).toContain("Bridal — price not listed — 120");
    });

    it("may call a free-priced service free, and nothing else", async () => {
        repo.catalogue.mockResolvedValue([{ name: "Consultation", price: 0, price_type: "free", duration: 15 }]);
        answers("reply", "Consultation is free.");
        await run();
        expect(sendReply.mock.calls[0][2]).toBe("Consultation is free.");
        sendReply.mockClear();
        answers("reply", "A haircut is free.");
        await run();
        expect(sendReply.mock.calls[0][2]).toBe(UNSURE_MESSAGE);
    });

    it("gives the model this salon's staff, products, packages and memberships", async () => {
        repo.retailProducts.mockResolvedValue([{ name: "Hydrating Shampoo", price: "65.00" }]);
        repo.packagesForSale.mockResolvedValue([{ name: "Spa Pack", base_price: "1000.00", discount: "100.00", gst_percentage: "18.00", expiry_days: 90, never_expires: false, includes: "Hair Spa x5" }]);
        repo.membershipPlans.mockResolvedValue([{ name: "Gold", price: "2000.00", valid_for: "365 days" }]);
        await run();
        const system = String(chat.mock.calls[0][0].messages[0].content);
        expect(system).toContain("Staff: Priya Shah");
        expect(system).toContain("Hydrating Shampoo — ₹65");
        expect(system).toContain("Spa Pack — ₹1062 — Hair Spa x5 — 90");
        expect(system).toContain("Gold — ₹2000 — 365 days");
        expect(system).toMatch(/Today is \w+day\./);
    });

    it("still answers when one list can't be loaded", async () => {
        repo.retailProducts.mockRejectedValue(new Error("missing column"));
        await run();
        expect(sendReply).toHaveBeenCalledWith("s1", "919999999999", "A haircut is ₹500.");
    });

    it("answers an off-topic message with its own words, not the model's, and doesn't bother staff", async () => {
        answers("off_topic", "Sure! Here is a joke...");
        await run("tell me a joke");
        expect(sendReply.mock.calls[0][2]).toBe(offTopicMessage("Glow"));
        expect(notify).not.toHaveBeenCalled();
        expect(repo.pauseChat).not.toHaveBeenCalled();
    });

    it("doesn't send advice", async () => {
        answers("reply", "I recommend a hair spa.");
        await run("what is good for my hair");
        expect(sendReply.mock.calls[0][2]).toBe(UNSURE_MESSAGE);
    });

    it("answers 'what services you provide' with the salon's categories, without the AI or staff", async () => {
        repo.catalogue.mockResolvedValue([
            { name: "Haircut", price: 500, duration: 45, category_name: "Hair" },
            { name: "Hair Spa", price: 900, duration: 60, category_name: "Hair" },
            { name: "Gold Facial", price: 900, duration: 60, category_name: "Facial" },
        ]);
        await run("what services you provide ");
        expect(chat).not.toHaveBeenCalled();
        expect(sendReply.mock.calls[0][2]).toBe("Our services include: Hair, Facial. Which one are you interested in? You can also type a service name.");
        expect(notify).not.toHaveBeenCalled();
    });

    it("gives the model the Salon FAQ", async () => {
        repo.getSettings.mockResolvedValue({ enabled: true, reply_mode: "always", faq: "Parking: behind the building." });
        await run();
        const system = String(chat.mock.calls[0][0].messages[0].content);
        expect(system).toContain("Salon FAQ, written by the salon");
        expect(system).toContain("Parking: behind the building.");
    });

    it.each([
        ["Hello! How can I help you today?", "How can I help you today?"],
        ["Hi there, a haircut is ₹500.", "A haircut is ₹500."],
        ["Hey! 👋 Hello. A haircut is ₹500.", "A haircut is ₹500."],
        ["Good morning! A haircut is ₹500.", "A haircut is ₹500."],
        ["Hello!", "How can I help you today?"],
        ["A haircut is ₹500.", "A haircut is ₹500."],
        ["Highlights are available.", "Highlights are available."],
    ])("greets only once after the introduction: %s", (reply, rest) => expect(afterIntroduction(reply)).toBe(rest));

    it("keeps the model's greeting when there is no introduction", async () => {
        answers("reply", "Hello! How can I help you today?");
        await run("hi");
        expect(sendReply.mock.calls[0][2]).toBe("Hello! How can I help you today?");
    });

    it("sends one greeting in the first reply", async () => {
        repo.getChat.mockResolvedValue({ ...free, introduced: false });
        answers("reply", "Hello! How can I help you today?");
        await run("hi");
        expect(sendReply.mock.calls[0][2]).toBe("Hi! This is Glow's automated assistant. How can I help you today?");
    });

    it("says it is automated in the first reply", async () => {
        repo.getChat.mockResolvedValue({ ...free, introduced: false });
        await run();
        expect(sendReply.mock.calls[0][2]).toMatch(/^Hi! This is Glow's automated assistant\. /);
        expect(repo.markIntroduced).toHaveBeenCalled();
    });

    it.each([
        ["no settings row", () => repo.getSettings.mockResolvedValue(null)],
        ["switched off", () => repo.getSettings.mockResolvedValue({ enabled: false, reply_mode: "always" })],
        ["closed-only mode with unknown hours", () => repo.getSettings.mockResolvedValue({ enabled: true, reply_mode: "closed_only" })],
        ["paused chat", () => repo.getChat.mockResolvedValue({ ...free, paused: true })],
        ["complaint pause, even after a quiet day", () => repo.getChat.mockResolvedValue({ ...free, paused: true, manual_resume_only: true, quiet_expired: true })],
        ["a newer message is waiting", () => repo.recentMessages.mockResolvedValue([{ direction: "INBOUND", body: "and colour?", wamid: "w2" }])],
        ["already answered elsewhere", () => repo.claimReply.mockResolvedValue({ status: "duplicate" })],
        ["salon daily limit", () => repo.claimReply.mockResolvedValue({ status: "salon_limit" })],
    ])("stays silent: %s", async (_name, arrange) => {
        arrange();
        await run();
        expect(sendReply).not.toHaveBeenCalled();
        expect(chat).not.toHaveBeenCalled();
    });

    it("resumes after 24 quiet hours", async () => {
        repo.getChat.mockResolvedValueOnce({ ...free, paused: true, quiet_expired: true }).mockResolvedValue(free);
        await run();
        expect(repo.resumeChat).toHaveBeenCalled();
        expect(sendReply).toHaveBeenCalled();
    });

    it("sends nothing if staff step in while the answer is being written", async () => {
        chat.mockImplementation(async () => {
            repo.getChat.mockResolvedValue({ ...free, paused: true });
            return { content: JSON.stringify({ action: "reply", text: "A haircut is ₹500." }) };
        });
        await run();
        expect(sendReply).not.toHaveBeenCalled();
        expect(repo.finishReply).toHaveBeenCalledWith("r1", "skipped");
    });

    it("hands a complaint to staff without asking the AI, until a person resumes it", async () => {
        await run("I want a refund");
        expect(chat).not.toHaveBeenCalled();
        expect(repo.pauseChat).toHaveBeenCalledWith("s1", "+919999999999", "complaint", true);
        expect(sendReply).toHaveBeenCalledWith("s1", "919999999999", HANDOFF_MESSAGE);
        expect(notify).toHaveBeenCalled();
    });

    it("sends nothing back to STOP", async () => {
        await run("stop");
        expect(repo.pauseChat).toHaveBeenCalledWith("s1", "+919999999999", "stop", true);
        expect(sendReply).not.toHaveBeenCalled();
    });

    it("answers a request for a lower price itself, tells staff, and stays in the chat", async () => {
        await run("can you lower the pricing a bit?");
        expect(chat).not.toHaveBeenCalled();
        expect(sendReply).toHaveBeenCalledWith("s1", "919999999999", DISCOUNT_MESSAGE);
        expect(notify).toHaveBeenCalled();
        expect(repo.pauseChat).not.toHaveBeenCalled();
    });

    it("keeps the chat open when it is only unsure", async () => {
        answers("handoff");
        await run("do you have parking?");
        expect(sendReply).toHaveBeenCalledWith("s1", "919999999999", UNSURE_MESSAGE);
        expect(notify).toHaveBeenCalled();
        expect(repo.pauseChat).not.toHaveBeenCalled();
    });

    it("replaces a made-up price with 'not sure', without pausing", async () => {
        answers("reply", "A haircut is ₹200.");
        await run();
        expect(sendReply).toHaveBeenCalledTimes(1);
        expect(sendReply.mock.calls[0][2]).toBe(UNSURE_MESSAGE);
        expect(repo.pauseChat).not.toHaveBeenCalled();
    });

    it("sends the booking form, and not twice within the hour", async () => {
        answers("booking_form");
        await run("I want to book");
        expect(sendForm).toHaveBeenCalledTimes(1);
        repo.bookingFormSentRecently.mockResolvedValue(true);
        await run("book please");
        expect(sendForm).toHaveBeenCalledTimes(1);
    });

    it("hands over when there is no booking form", async () => {
        (flowsService.getBookingFlow as jest.Mock).mockResolvedValue({ flow: null });
        answers("booking_form");
        await run("I want to book");
        expect(sendForm).not.toHaveBeenCalled();
        expect(sendReply.mock.calls[0][2]).toBe(HANDOFF_MESSAGE);
    });

    it("stays silent and tells staff when the AI is unavailable", async () => {
        chat.mockRejectedValue(new Error("quota"));
        await run();
        expect(sendReply).not.toHaveBeenCalled();
        expect(repo.pauseChat).not.toHaveBeenCalled();
        expect(notify).toHaveBeenCalled();
    });

    describe("booking in chat", () => {
        const draft = { step: "confirm", serviceId: "svc1", date: "2099-03-02", time: "2:30 PM", staffId: "st1", clientName: "Meera" };
        const create = bookingsService.createBooking as jest.Mock;

        // Sends a message that is also the newest line of the chat history, as it is in the real database.
        const say = (body: string) => {
            repo.recentMessages.mockResolvedValue([{ direction: "INBOUND", body, wamid: "w1" }]);
            return run(body);
        };

        beforeEach(() => {
            chat.mockReset();
            answers("reply", "A haircut is ₹500.");
            repo.getSettings.mockResolvedValue({ enabled: true, reply_mode: "always", booking_enabled: true });
            repo.bookingDraftsReady.mockResolvedValue(true);
            repo.getBookingDraft.mockResolvedValue(draft);
            repo.takeConfirmedDraft.mockResolvedValue(draft);
            repo.saveBookingDraft.mockResolvedValue(undefined);
            repo.clearBookingDraft.mockResolvedValue(undefined);
            repo.clientsByPhoneKey.mockResolvedValue([]);
            (bookingsService.getAvailability as jest.Mock).mockResolvedValue({ slots: ["2:30 PM"] });
            create.mockResolvedValue({ id: "a1" });
            repo.recentMessages.mockResolvedValue([{ direction: "INBOUND", body: "YES", wamid: "w1" }]);
        });

        it("books on YES without asking the AI", async () => {
            await run("YES");
            expect(chat).not.toHaveBeenCalled();
            expect(create).toHaveBeenCalledTimes(1);
            expect(sendReply.mock.calls[0][2]).toMatch(/^Booked!/);
            expect(repo.finishReply).toHaveBeenCalledWith("r1", "booked");
        });

        // The history the service reads is oldest first; the newest message is the one being answered.
        const chatLog = (...inbound: string[]) =>
            repo.recentMessages.mockResolvedValue([
                { direction: "OUTBOUND", body: "Reply YES to book", wamid: "o1" },
                ...inbound.map((body, i) => ({ direction: "INBOUND", body, wamid: i === inbound.length - 1 ? "w1" : `x${i}` })),
            ]);

        it("still books when thanks follows the YES straight away", async () => {
            chatLog("YES", "thanks 🙏");
            await run("thanks 🙏");
            expect(create).toHaveBeenCalledTimes(1);
        });

        it("does not book when the YES is followed by a change", async () => {
            chatLog("YES", "actually make it 5pm");
            chat.mockResolvedValue({ content: '{"intent":"book","time":"17:00"}' });
            await run("actually make it 5pm");
            expect(create).not.toHaveBeenCalled();
        });

        it("books nothing when the draft was already taken", async () => {
            repo.takeConfirmedDraft.mockResolvedValue(null);
            await run("YES");
            expect(create).not.toHaveBeenCalled();
            expect(sendReply).not.toHaveBeenCalled();
        });

        it("books nothing when staff have stepped in", async () => {
            repo.getChat.mockResolvedValueOnce(free).mockResolvedValueOnce(free).mockResolvedValue({ ...free, paused: true });
            await run("YES");
            expect(create).not.toHaveBeenCalled();
        });

        it("books nothing when the salon has booking switched off", async () => {
            repo.getSettings.mockResolvedValue({ enabled: true, reply_mode: "always", booking_enabled: false });
            await run("YES");
            expect(create).not.toHaveBeenCalled();
        });

        it("does not treat YES as a booking without a summary waiting", async () => {
            repo.getBookingDraft.mockResolvedValue(null);
            answers("reply", "Hello!");
            await run("YES");
            expect(create).not.toHaveBeenCalled();
        });

        it("reads a number from the service list without asking the AI", async () => {
            repo.getBookingDraft.mockResolvedValue({ step: "collect", serviceChoices: ["svc1"] });
            await run("1");
            expect(chat).not.toHaveBeenCalled();
            expect(sendReply.mock.calls[0][2]).toContain("Yes, we do Haircut");
        });

        it("takes 'no' to the stylist question as no preference, not as cancelling", async () => {
            repo.getBookingDraft.mockResolvedValue({ step: "collect", serviceId: "svc1", asking: "stylist" });
            await run("no");
            expect(chat).not.toHaveBeenCalled();
            expect(repo.saveBookingDraft).toHaveBeenCalledWith("s1", "+919999999999", expect.objectContaining({ staffId: null, serviceId: "svc1" }));
        });

        it("names the stylists when asked mid-booking, without asking the AI", async () => {
            repo.getBookingDraft.mockResolvedValue({ step: "collect", serviceId: "svc1", asking: "stylist" });
            await run("which stylist you have ??");
            expect(chat).not.toHaveBeenCalled();
            expect(sendReply.mock.calls[0][2]).toBe("We have Priya Shah. Who would you like, or does it not matter?");
        });

        it("drops the booking on NO", async () => {
            await say("no");
            expect(create).not.toHaveBeenCalled();
            expect(repo.clearBookingDraft).toHaveBeenCalled();
        });

        it("withdraws the summary when the client asks something else", async () => {
            chat.mockResolvedValueOnce({ content: '{"intent":"other"}' }).mockResolvedValue({ content: '{"action":"reply","text":"A haircut is ₹500."}' });
            await say("how much is it?");
            expect(repo.saveBookingDraft).toHaveBeenCalledWith("s1", "+919999999999", expect.objectContaining({ step: "collect" }));
            expect(create).not.toHaveBeenCalled();
            expect(sendReply.mock.calls[0][2]).toBe("A haircut is ₹500.");
        });

        it("passes a cancel request to staff when the number has no booking", async () => {
            repo.upcomingAppointments.mockResolvedValue([]);
            chat.mockResolvedValue({ content: '{"intent":"cancel"}' });
            await say("cancel my appointment tomorrow");
            expect(create).not.toHaveBeenCalled();
            expect(sendReply.mock.calls[0][2]).toBe(HANDOFF_MESSAGE);
        });

        const lastDetail = { step: "collect", serviceId: "svc1", date: "2099-03-02", time: "2:30 PM", clientName: "Shubh", asking: "stylist" };

        it("books as soon as the stylist is answered, with no YES", async () => {
            repo.getBookingDraft.mockResolvedValue(lastDetail);
            chat.mockResolvedValue({ content: '{"intent":"book","stylist":"any"}' });
            repo.recentMessages.mockResolvedValue([{ direction: "INBOUND", body: "anyone", wamid: "w1" }]);
            await run("anyone");
            expect(create).toHaveBeenCalledTimes(1);
            expect(create.mock.calls[0][0]).toMatchObject({ client_name: "Shubh" });
            expect(sendReply.mock.calls[0][2]).toMatch(/^Booked! Haircut on .* at 2:30 PM, .*500\. See you then\.$/);
            expect(repo.clearBookingDraft.mock.invocationCallOrder[0]).toBeLessThan(create.mock.invocationCallOrder[0]);
            expect(repo.finishReply).toHaveBeenCalledWith("r1", "booked");
        });

        it("books nothing directly when staff have stepped in", async () => {
            repo.getBookingDraft.mockResolvedValue(lastDetail);
            repo.getChat.mockResolvedValueOnce(free).mockResolvedValueOnce(free).mockResolvedValue({ ...free, paused: true });
            await run("no");
            expect(create).not.toHaveBeenCalled();
        });

        it.each(["I want to book an appointment", "book appointment", "appointment please"])("asks for the details on '%s' without the AI", async (text) => {
            repo.getBookingDraft.mockResolvedValue(null);
            await say(text);
            expect(chat).not.toHaveBeenCalled();
            expect(sendReply.mock.calls[0][2]).toBe("Can you tell me your name, service, time, and day?");
        });

        it("never lets the booking reader see a finished booking", async () => {
            repo.getBookingDraft.mockResolvedValue(null);
            repo.recentMessages.mockResolvedValue([
                { direction: "INBOUND", body: "haircut today 3:30", wamid: "x1" },
                { direction: "OUTBOUND", body: "Booked! Haircut on Monday at 3:30 PM. See you then.", wamid: "o1" },
                { direction: "INBOUND", body: "cancel my appointment tomorrow", wamid: "w1" },
            ]);
            repo.upcomingAppointments.mockResolvedValue([]);
            chat.mockResolvedValue({ content: '{"intent":"cancel"}' });
            await run("cancel my appointment tomorrow");
            const given = chat.mock.calls[0][0].messages[1].content;
            expect(given).toContain("cancel my appointment tomorrow");
            expect(given).not.toContain("3:30");
        });

        it("starts on 'cancel it' without the AI", async () => {
            repo.getBookingDraft.mockResolvedValue(null);
            repo.clientsByPhoneKey.mockResolvedValue([]);
            await say("cancel it");
            expect(chat).not.toHaveBeenCalled();
            // No booking for this number here, so it goes to the team, not to the "not sure" reply.
            expect(sendReply.mock.calls[0][2]).toBe(HANDOFF_MESSAGE);
        });

        it("keeps the booking when the client says no to cancelling", async () => {
            repo.getBookingDraft.mockResolvedValue({ step: "confirm", kind: "cancel", appointmentId: "a1" });
            await say("no");
            expect(repo.clearBookingDraft).toHaveBeenCalled();
            expect(sendReply.mock.calls[0][2]).toBe(CHANGE_ABANDONED);
        });

        it("sends a change request to staff, not the booking form, when booking in chat is off", async () => {
            repo.getSettings.mockResolvedValue({ enabled: true, reply_mode: "always", booking_enabled: false });
            answers("booking_form");
            await say("please reschedule my appointment");
            expect(sendForm).not.toHaveBeenCalled();
            expect(sendReply.mock.calls[0][2]).toBe(HANDOFF_MESSAGE);
        });

        it("starts a booking instead of sending the form, and saves its place after telling the client", async () => {
            repo.getBookingDraft.mockResolvedValue(null);
            chat.mockResolvedValueOnce({ content: '{"action":"booking_form"}' }).mockResolvedValue({ content: '{"intent":"book","service":"Haircut"}' });
            await say("I want a haircut");
            expect(sendForm).not.toHaveBeenCalled();
            expect(sendReply.mock.calls[0][2]).toBe("Yes, we do Haircut, it takes about 45 minutes. Can you tell me your name, time, and day?");
            expect(repo.saveBookingDraft).toHaveBeenCalled();
        });
    });

    it("never throws", async () => {
        repo.getSettings.mockRejectedValue(new Error("db down"));
        await expect(run()).resolves.toBeUndefined();
        repo.pauseChat.mockRejectedValue(new Error("db down"));
        await expect(receptionistService.pauseForStaff("s1", "+919999999999")).resolves.toBeUndefined();
    });
});
