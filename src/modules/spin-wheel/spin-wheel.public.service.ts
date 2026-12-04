// The customer side (no login): see the wheel, verify the mobile number by WhatsApp OTP, spin once.
//
// OTP state lives in Redis only, like modules/redemption-otp. The code goes out from SalonOx's own Meta account
// using the same approved AUTHENTICATION template as the redemption OTP.
import { randomBytes, randomUUID } from "crypto";
import pool from "../../config/database";
import redis from "../../config/redis";
import logger from "../../config/logger";
import { isValidNationalNumberForDial, nationalNumberErrorForDial, normalizeNationalNumberForDial } from "../../config/phoneRules";
import { normalizeCountryCode } from "../../config/salonTimezone";
import { AppError } from "../../middleware/error.middleware";
import { isModuleLocked } from "../../middleware/moduleLock.middleware";
import { getPlatformSalonId } from "../client-announcements/platform-salon";
import { clientsRepository } from "../clients/clients.repository";
import { generateUniqueReferralCode } from "../clients/clients.service";
import { clientPhoneKey } from "../clients/clients.phone";
import { configRepository } from "../marketing/whatsapp/config/config.repository";
import { sendOtpTemplate } from "../redemption-otp/redemption-otp.template";
import { compareOtp, generateOtp, hashOtp, isValidOtp } from "../utils/otp.util";
import { formatPhone, whatsappAutomationService } from "../whatsapp-automation/whatsapp-automation.service";
import { addDays, pickReward } from "./spin-wheel.calc";
import { spinWheelRepository as repo } from "./spin-wheel.repository";
import { salonToday } from "./spin-wheel.service";

const OTP_TTL_SECONDS = 10 * 60;
const SESSION_TTL_SECONDS = 15 * 60;
const COOLDOWN_SECONDS = 30;
const MAX_ATTEMPTS = 5;
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const k = {
    otp: (c: string, p: string) => `spin:otp:${c}:${p}`,
    tries: (c: string, p: string) => `spin:tries:${c}:${p}`,
    cooldown: (c: string, p: string) => `spin:cool:${c}:${p}`,
    session: (t: string) => `spin:session:${t}`,
    spinning: (c: string, p: string) => `spin:busy:${c}:${p}`,
};

type Participant = { campaignId: string; name: string; phone: string; dialCode: string; email: string | null };

const bad = (message: string, code = "VALIDATION_ERROR") => new AppError(400, message, code);

async function loadCampaign(slug: string) {
    const campaign = await repo.findBySlug(slug);
    if (!campaign || campaign.status === "draft"
        || (await isModuleLocked(campaign.salon_id, "marketing")) || (await isModuleLocked(campaign.salon_id, "spin_wheel"))) {
        throw new AppError(404, "This campaign was not found", "NOT_FOUND");
    }
    const today = await salonToday(campaign.salon_id);
    const state: "open" | "upcoming" | "paused" | "ended" =
        campaign.status === "completed" || campaign.end_date < today ? "ended"
            : campaign.status === "paused" ? "paused"
                : campaign.start_date > today ? "upcoming" : "open";
    return { campaign, today, state };
}

const assertOpen = (state: string) => {
    if (state !== "open") throw bad("This campaign is not open for spins right now", "CAMPAIGN_CLOSED");
};

function parsePhone(body: any) {
    const dialCode = `+${String(body?.phone_country_code ?? "+91").replace(/\D/g, "") || "91"}`;
    if (!isValidNationalNumberForDial(body?.phone_number, dialCode)) throw bad(nationalNumberErrorForDial(dialCode), "INVALID_PHONE");
    const phone = normalizeNationalNumberForDial(body?.phone_number, dialCode);
    return { dialCode, phone, key: clientPhoneKey(phone) };
}

async function platformWhatsApp() {
    const salonId = await getPlatformSalonId();
    const cfg = salonId ? await configRepository.findBySalonId(salonId) : null;
    if (!cfg?.phone_number_id || !cfg?.access_token) {
        logger.error("[spin-wheel] platform WhatsApp is not configured");
        throw new AppError(503, "Verification is not available right now. Please contact the salon.", "OTP_NOT_AVAILABLE");
    }
    return { phoneNumberId: cfg.phone_number_id as string, accessToken: cfg.access_token as string };
}

const publicEntry = (e: any) => ({
    reward_id: e.reward_id,
    won: e.status !== "no_prize",
    label: e.label,
    code: e.code,
    valid_from: e.valid_from,
    expires_at: e.expires_at,
    redeemed: e.status === "redeemed",
    min_bill: e.min_bill,
    item_name: e.item_name,
});

async function findOrCreateClient(campaign: any, p: Participant) {
    const { phoneMatch } = await clientsRepository.findActiveByPhoneOrEmail(p.phone, null, campaign.salon_id);
    if (phoneMatch) {
        if ((phoneMatch as any).is_blocked) throw new AppError(403, "Please contact the salon to take part.", "CLIENT_BLOCKED");
        if (!campaign.allow_existing_clients) throw bad("This offer is for new customers only", "NEW_CLIENTS_ONLY");
        return { id: phoneMatch.id as string, isNew: false };
    }
    // An email already on another client is left off rather than refusing the spin.
    const email = p.email && !(await clientsRepository.findActiveByEmail(p.email, campaign.salon_id)) ? p.email : null;
    const [first, ...rest] = p.name.split(/\s+/);
    const client = await clientsRepository.create(
        { first_name: first, last_name: rest.join(" ") || null, email, phone_number: p.phone, phone_country_code: p.dialCode, client_source: "spin_wheel" } as any,
        campaign.salon_id,
        { code: await generateUniqueReferralCode(first, campaign.salon_id), rewardStatus: null },
    );
    return { id: client.id as string, isNew: true };
}

// From the salon's own WhatsApp number, using its approved "Spin the Wheel Reward" message. Never throws: the reward is
// saved and shown on screen either way, and a failed send appears in the salon's message log.
async function sendRewardMessage(campaign: any, p: Participant, clientId: string, entry: any) {
    await whatsappAutomationService.trigger({
        salonId: campaign.salon_id,
        eventType: "spin_reward_code",
        clientId,
        phone: p.phone,
        countryCode: p.dialCode,
        variables: {
            "1": p.name,
            "2": entry.label,
            "3": campaign.business_name,
            "4": entry.code,
            "5": entry.expires_at.split("-").reverse().join("/"),
        },
        referenceId: entry.id,
        referenceType: "spin_entry",
        dedupeByReference: true,
        whatsappOnly: true,
    });
}

export const spinWheelPublicService = {
    async info(slug: string) {
        const { campaign, state } = await loadCampaign(slug);
        const rewards = await repo.listRewards(campaign.id);
        return {
            state,
            name: campaign.name,
            heading: campaign.heading,
            description: campaign.description,
            terms: campaign.terms,
            banner_url: campaign.banner_url,
            start_date: campaign.start_date,
            end_date: campaign.end_date,
            salon: { id: campaign.salon_id, name: campaign.business_name, logo_url: campaign.logo_url, phone: campaign.salon_phone, country: normalizeCountryCode(campaign.salon_country) ?? null },
            // Chances and stock never leave the server.
            slices: rewards.map((r) => ({ id: r.id, label: r.label, color: r.color })),
        };
    },

    async requestOtp(slug: string, body: any) {
        const { campaign, state } = await loadCampaign(slug);
        assertOpen(state);
        const name = String(body?.name ?? "").trim().slice(0, 160);
        if (name.length < 2) throw bad("Enter your name");
        const email = String(body?.email ?? "").trim().toLowerCase().slice(0, 200) || null;
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad("Enter a valid email address");
        const { dialCode, phone, key } = parsePhone(body);

        const first = await redis.set(k.cooldown(campaign.id, key), "1", "EX", COOLDOWN_SECONDS, "NX");
        if (!first) throw new AppError(429, `Please wait ${COOLDOWN_SECONDS} seconds before requesting another code`, "OTP_COOLDOWN");

        const code = generateOtp();
        const participant: Participant = { campaignId: campaign.id, name, phone, dialCode, email };
        await redis.set(k.otp(campaign.id, key), JSON.stringify({ hash: await hashOtp(code), participant }), "EX", OTP_TTL_SECONDS);
        await redis.del(k.tries(campaign.id, key));

        try {
            await sendOtpTemplate({ ...(await platformWhatsApp()), to: formatPhone(phone, dialCode), code });
        } catch (err: any) {
            await redis.del(k.otp(campaign.id, key), k.cooldown(campaign.id, key));
            if (err instanceof AppError) throw err;
            logger.error("[spin-wheel] OTP send failed", { campaignId: campaign.id, error: err?.response?.data?.error?.message ?? err?.message });
            throw new AppError(502, "Could not send the code on WhatsApp. Check your number and try again.", "OTP_SEND_FAILED");
        }
        return { expires_in: OTP_TTL_SECONDS, resend_in: COOLDOWN_SECONDS };
    },

    async verifyOtp(slug: string, body: any) {
        const { campaign } = await loadCampaign(slug);
        const { key } = parsePhone(body);
        const code = String(body?.code ?? "").trim();
        if (!isValidOtp(code)) throw bad("Enter the 6-digit code");

        const raw = await redis.get(k.otp(campaign.id, key));
        if (!raw) throw bad("Code expired or not requested. Request a new one.", "OTP_NOT_FOUND");
        const tries = await redis.incr(k.tries(campaign.id, key));
        if (tries === 1) await redis.expire(k.tries(campaign.id, key), OTP_TTL_SECONDS);
        if (tries > MAX_ATTEMPTS) {
            await redis.del(k.otp(campaign.id, key));
            throw new AppError(429, "Too many wrong attempts. Request a new code.", "OTP_LOCKED");
        }
        const stored = JSON.parse(raw) as { hash: string; participant: Participant };
        if (!(await compareOtp(code, stored.hash))) throw bad("Incorrect code", "OTP_INVALID");
        await redis.del(k.otp(campaign.id, key), k.tries(campaign.id, key));

        const token = randomUUID();
        await redis.set(k.session(token), JSON.stringify(stored.participant), "EX", SESSION_TTL_SECONDS);
        // Someone who already spun gets their reward back instead of a second spin.
        const entry = await repo.findEntryByPhone(campaign.id, key);
        return { token, entry: entry ? publicEntry(entry) : null };
    },

    async spin(slug: string, body: any) {
        const { campaign, today, state } = await loadCampaign(slug);
        const raw = await redis.get(k.session(String(body?.token ?? "")));
        const participant = raw ? (JSON.parse(raw) as Participant) : null;
        if (!participant || participant.campaignId !== campaign.id) {
            throw bad("Please verify your mobile number again", "SESSION_EXPIRED");
        }
        const key = clientPhoneKey(participant.phone);
        const previous = await repo.findEntryByPhone(campaign.id, key);
        if (previous) return publicEntry(previous);
        assertOpen(state);

        const free = await redis.set(k.spinning(campaign.id, key), "1", "EX", 30, "NX");
        if (!free) throw new AppError(429, "Your spin is already in progress", "SPIN_IN_PROGRESS");
        try {
            // Before the campaign lock: creating a client needs a database connection of its own.
            const client = await findOrCreateClient(campaign, participant);

            const db = await pool.connect();
            try {
                await db.query("BEGIN");
                await repo.lockCampaign(db, campaign.id);
                const reward = pickReward(await repo.listRewards(campaign.id, db));
                if (!reward) throw bad("All the prizes in this campaign have been claimed", "SOLD_OUT");
                const won = reward.kind !== "no_prize";
                const code = won ? `SPIN${Array.from(randomBytes(6), (b) => CODE_CHARS[b % CODE_CHARS.length]).join("")}` : null;
                await repo.insertEntry(db, {
                    campaign_id: campaign.id,
                    salon_id: campaign.salon_id,
                    reward_id: reward.id,
                    client_id: client.id,
                    is_new_client: client.isNew,
                    name: participant.name,
                    phone_country_code: participant.dialCode,
                    phone_number: participant.phone,
                    phone_key: key,
                    email: participant.email,
                    kind: reward.kind,
                    label: reward.label,
                    value: reward.value,
                    value_type: reward.value_type,
                    service_id: reward.service_id,
                    product_id: reward.product_id,
                    item_name: reward.item_name,
                    min_bill: reward.min_bill,
                    max_discount: reward.max_discount,
                    eligible_service_ids: reward.eligible_service_ids,
                    code,
                    valid_from: won ? (campaign.usable_from === "next_visit" ? addDays(today, 1) : today) : null,
                    expires_at: won ? (campaign.expiry_type === "fixed" ? campaign.expiry_date : addDays(today, campaign.expiry_days)) : null,
                    status: won ? "available" : "no_prize",
                });
                await db.query("COMMIT");
            } catch (err) {
                await db.query("ROLLBACK").catch(() => {});
                throw err;
            } finally {
                db.release();
            }

            const entry = await repo.findEntryByPhone(campaign.id, key);
            if (entry!.status === "available") void sendRewardMessage(campaign, participant, client.id, entry);
            return publicEntry(entry);
        } finally {
            await redis.del(k.spinning(campaign.id, key)).catch(() => {});
        }
    },
};
