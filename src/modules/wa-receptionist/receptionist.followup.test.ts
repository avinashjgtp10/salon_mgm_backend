import { followUpText, runFollowUpSweep } from "./receptionist.followup";
import { followUpRepository } from "./receptionist.followup.repository";
import { receptionistRepository } from "./receptionist.repository";
import { loadBookingContext } from "./receptionist.booking";
import { hoursFor, sendToClient } from "./receptionist.service";
import { isLunoxEnabled } from "../ai-credentials/ai-credentials.service";

jest.mock("./receptionist.followup.repository", () => ({ followUpRepository: { candidates: jest.fn(), claim: jest.fn(), deleteOldDrafts: jest.fn() } }));
jest.mock("./receptionist.repository", () => ({
    receptionistRepository: { recentMessages: jest.fn(), getChat: jest.fn(), claimReply: jest.fn(), finishReply: jest.fn(), markIntroduced: jest.fn() },
}));
jest.mock("./receptionist.booking", () => ({ loadBookingContext: jest.fn() }));
jest.mock("./receptionist.service", () => ({ LIMITS: { perChatPerHour: 20, perSalonPerDay: 200 }, hoursFor: jest.fn(), sendToClient: jest.fn() }));
jest.mock("../ai-credentials/ai-credentials.service", () => ({ isLunoxEnabled: jest.fn() }));
jest.mock("../marketing/whatsapp/inbox/inbox.repository", () => ({ chatPhone: (p: string) => p }));
jest.mock("../salons/salons.repository", () => ({ salonsRepository: { findById: jest.fn().mockResolvedValue({ business_name: "Glow", timezone: "Asia/Kolkata" }) } }));
jest.mock("../../config/logger", () => ({ __esModule: true, default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

const followUps = followUpRepository as unknown as Record<string, jest.Mock>;
const repo = receptionistRepository as unknown as Record<string, jest.Mock>;
const send = sendToClient as jest.Mock;
const context = loadBookingContext as jest.Mock;

const candidate = { salon_id: "s1", contact_phone: "+919999999999", draft: { step: "confirm" as const, serviceId: "svc1" }, version: "v1", reply_mode: "always" as const, last_inbound_wamid: "w1" };
const noon = new Date("2026-11-30T12:00:00+05:30");
const sweep = (now = noon) => runFollowUpSweep(now);

beforeEach(() => {
    jest.clearAllMocks();
    followUps.candidates.mockResolvedValue([candidate]);
    followUps.claim.mockResolvedValue(true);
    followUps.deleteOldDrafts.mockResolvedValue(undefined);
    (isLunoxEnabled as jest.Mock).mockResolvedValue(true);
    context.mockResolvedValue({ services: [{ id: "svc1", name: "Haircut" }] });
    repo.recentMessages.mockResolvedValue([{ direction: "INBOUND", wamid: "w1", body: "tomorrow" }, { direction: "OUTBOUND", wamid: "o1", body: "Which time?" }]);
    repo.getChat.mockResolvedValue({ paused: false });
    repo.claimReply.mockResolvedValue({ status: "claimed", id: "r1" });
    repo.finishReply.mockResolvedValue(undefined);
    repo.markIntroduced.mockResolvedValue(undefined);
    send.mockResolvedValue(undefined);
});

it("sends one message that names the service and how to stop", async () => {
    await expect(sweep()).resolves.toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith("s1", "+919999999999", followUpText("Glow", "Haircut"));
    expect(send.mock.calls[0][2]).toMatch(/automated assistant.*Haircut.*STOP/s);
    expect(repo.claimReply).toHaveBeenCalledWith(expect.objectContaining({ wamid: "followup:w1" }));
    expect(repo.finishReply).toHaveBeenCalledWith("r1", "followup");
});

it.each(["2026-11-30T08:59:00+05:30", "2026-11-30T21:00:00+05:30", "2026-11-30T02:00:00+05:30"])("sends nothing at night (%s), and leaves it for later", async (iso) => {
    await expect(sweep(new Date(iso))).resolves.toBe(0);
    expect(followUps.claim).not.toHaveBeenCalled();
});

it.each([
    ["LUNOX is off", () => (isLunoxEnabled as jest.Mock).mockResolvedValue(false)],
    ["the salon can't take online bookings now", () => context.mockResolvedValue(null)],
    ["another server took it", () => followUps.claim.mockResolvedValue(false)],
    ["the client wrote again", () => repo.recentMessages.mockResolvedValue([{ direction: "INBOUND", wamid: "w2" }])],
    ["staff paused the chat", () => repo.getChat.mockResolvedValue({ paused: true })],
    ["a limit is reached", () => repo.claimReply.mockResolvedValue({ status: "salon_limit" })],
])("sends nothing when %s", async (_name, arrange) => {
    arrange();
    await expect(sweep()).resolves.toBe(0);
    expect(send).not.toHaveBeenCalled();
});

it("stays quiet while open, or with unknown hours, in closed-only mode", async () => {
    followUps.candidates.mockResolvedValue([{ ...candidate, reply_mode: "closed_only" }]);
    (hoursFor as jest.Mock).mockResolvedValue({ slots: [] });
    await expect(sweep()).resolves.toBe(0);
    (hoursFor as jest.Mock).mockResolvedValue({ slots: [{ day_of_week: 1, is_open: true, open_time: "10:00", close_time: "20:00" }] });
    await expect(sweep()).resolves.toBe(0);
    await expect(sweep(new Date("2026-11-30T20:30:00+05:30"))).resolves.toBe(1); // closed, and still daytime enough
});

it("does not retry a failed send, and carries on with the others", async () => {
    followUps.candidates.mockResolvedValue([candidate, { ...candidate, salon_id: "s2" }]);
    send.mockRejectedValueOnce(new Error("window closed"));
    await expect(sweep()).resolves.toBe(1);
    expect(send).toHaveBeenCalledTimes(2);
    expect(repo.finishReply).toHaveBeenCalledWith("r1", "failed");
});
