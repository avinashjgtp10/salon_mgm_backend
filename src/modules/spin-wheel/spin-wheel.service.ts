// Salon-side campaign management and results.
import { randomBytes } from "crypto";
import pool from "../../config/database";
import { getSalonTimezone, salonWallClockNow } from "../../config/salonTimezone";
import { AppError } from "../../middleware/error.middleware";
import { waPurchaseTemplatesService } from "../whatsapp-automation/wa-purchase-templates.service";
import { salonEventMessage } from "../whatsapp-automation/salon-event-message";
import { ITEM_TYPES, MAX_SLICES, MIN_SLICES, REWARD_KINDS, type AppliesTo, type RewardKind } from "./spin-wheel.calc";
import { spinWheelRepository as repo } from "./spin-wheel.repository";

export const salonToday = async (salonId: string): Promise<string> =>
    salonWallClockNow(await getSalonTimezone(salonId)).toISOString().slice(0, 10);

/** What the salon sees: the saved status, adjusted for the campaign's dates. */
export function displayStatus(c: { status: string; start_date: string; end_date: string }, today: string) {
    if (c.status === "draft" || c.status === "completed") return c.status;
    if (c.end_date < today) return "completed";
    if (c.status === "active" && c.start_date > today) return "scheduled";
    return c.status;
}

const bad = (message: string) => new AppError(400, message, "VALIDATION_ERROR");
const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v));
const text = (v: unknown, max: number): string | null => {
    const s = String(v ?? "").trim();
    return s ? s.slice(0, max) : null;
};
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = (v: unknown): string | null => (typeof v === "string" && UUID_RE.test(v) ? v : null);

function parseReward(raw: any, index: number) {
    const n = index + 1;
    const kind = raw?.kind as RewardKind;
    if (!REWARD_KINDS.includes(kind)) throw bad(`Reward ${n}: choose a reward type`);
    const label = text(raw.label, 60);
    if (!label) throw bad(`Reward ${n}: enter the text shown on the wheel`);

    const probability = Number(raw.probability);
    if (!isFinite(probability) || probability < 0 || probability > 100) throw bad(`${label}: chance must be between 0 and 100`);

    const stock = raw.stock === null || raw.stock === undefined || raw.stock === "" ? null : Number(raw.stock);
    if (stock !== null && (!Number.isInteger(stock) || stock < 0)) throw bad(`${label}: stock must be a whole number`);

    const needsValue = kind === "percent" || kind === "flat";
    const value = needsValue ? Number(raw.value) : 0;
    if (needsValue && (!isFinite(value) || value <= 0)) throw bad(`${label}: enter the discount value`);
    if (kind === "percent" && value > 100) throw bad(`${label}: a percentage can't be above 100`);

    const appliesTo: AppliesTo = kind !== "no_prize" && ITEM_TYPES.includes(raw.applies_to) ? raw.applies_to : "bill";
    // A category reward names categories instead of single items.
    const categoryIds: string[] = needsValue && (appliesTo === "service" || appliesTo === "product") && Array.isArray(raw.category_ids)
        ? [...new Set<string>(raw.category_ids.filter(uuid))].slice(0, 50)
        : [];
    const image = text(raw.image_url, 600);
    if (image && !/^\/(api\/v1\/media|uploads)\//.test(image)) throw bad(`${label}: upload the reward image again`);
    const itemIds: string[] = appliesTo === "bill" || categoryIds.length || !Array.isArray(raw.item_ids)
        ? []
        : [...new Set<string>(raw.item_ids.filter(uuid))].slice(0, 100);
    if (kind === "free_item") {
        if (appliesTo === "bill") throw bad(`${label}: choose what is free`);
        if (itemIds.length !== 1) throw bad(`${label}: choose the free ${appliesTo}`);
    }

    const minBill = Number(raw.min_bill) || 0;
    const maxDiscount = raw.max_discount === null || raw.max_discount === undefined || raw.max_discount === "" ? null : Number(raw.max_discount);
    if (minBill < 0 || (maxDiscount !== null && !(maxDiscount > 0))) throw bad(`${label}: check the minimum bill and maximum discount`);

    return {
        id: uuid(raw.id),
        label,
        kind,
        value,
        applies_to: appliesTo,
        item_ids: itemIds,
        // The chosen items' names, shown to the winner and in "add this to the bill" messages.
        item_name: itemIds.length || categoryIds.length ? text(raw.item_name, 200) : null,
        category_ids: categoryIds,
        image_url: image,
        probability,
        stock,
        min_bill: kind === "no_prize" ? 0 : minBill,
        max_discount: kind === "no_prize" || kind === "flat" ? null : maxDiscount,
        color: /^#[0-9a-f]{6}$/i.test(raw.color) ? raw.color : "#111827",
        sort_order: index,
        is_active: true,
    };
}

function parseCampaign(body: any) {
    const name = text(body?.name, 120);
    if (!name) throw bad("Enter the campaign name");
    if (!isDate(body.start_date) || !isDate(body.end_date)) throw bad("Choose the start and end dates");
    if (body.end_date < body.start_date) throw bad("The end date must be on or after the start date");

    const expiryType = body.expiry_type === "fixed" ? "fixed" : "days";
    const expiryDays = expiryType === "days" ? Number(body.expiry_days) : null;
    if (expiryType === "days" && (!Number.isInteger(expiryDays) || expiryDays! < 1 || expiryDays! > 730)) {
        throw bad("Reward validity must be between 1 and 730 days");
    }
    if (expiryType === "fixed" && (!isDate(body.expiry_date) || body.expiry_date < body.end_date)) {
        throw bad("The reward expiry date must be on or after the campaign end date");
    }

    // Only images stored by our own upload are shown on the public page.
    const banner = text(body.banner_url, 600);
    if (banner && !/^\/(api\/v1\/media|uploads)\//.test(banner)) throw bad("Upload the banner image again");

    const rewards = Array.isArray(body.rewards) ? body.rewards.map(parseReward) : [];
    if (rewards.length > MAX_SLICES) throw bad(`A wheel can have at most ${MAX_SLICES} rewards`);

    return {
        campaign: {
            name,
            description: text(body.description, 1000),
            heading: text(body.heading, 160),
            banner_url: banner,
            terms: text(body.terms, 2000),
            start_date: body.start_date,
            end_date: body.end_date,
            allow_existing_clients: body.allow_existing_clients !== false,
            usable_from: body.usable_from === "next_visit" ? "next_visit" : "same_day",
            expiry_type: expiryType,
            expiry_date: expiryType === "fixed" ? body.expiry_date : null,
            expiry_days: expiryDays,
        },
        rewards,
    };
}

/** The extra checks a wheel must pass to be open to customers. */
function assertPublishable(rewards: Array<{ probability: number }>, endDate: string, today: string) {
    if (rewards.length < MIN_SLICES) throw bad(`Add at least ${MIN_SLICES} rewards before publishing`);
    const total = rewards.reduce((s, r) => s + r.probability, 0);
    if (Math.abs(total - 100) > 0.01) throw bad(`The winning chances must add up to 100% (now ${Math.round(total * 100) / 100}%)`);
    if (endDate < today) throw bad("The end date has passed");
}

const oneAtATime = () => new AppError(409, "You already have a campaign. End or delete it before creating a new one.", "CAMPAIGN_EXISTS");

const REWARD_EVENT = "spin_reward_code";

/** The salon's own WhatsApp message that carries the code: connected, approved and switched on? */
const rewardMessage = (salonId: string) => salonEventMessage(salonId, REWARD_EVENT);

async function assertRewardMessageReady(salonId: string) {
    const message = await rewardMessage(salonId);
    if (!message.connected) throw bad("Connect your WhatsApp in Marketing before publishing");
    if (message.status !== "APPROVED") throw bad("Your reward WhatsApp message must be approved before publishing");
    if (!message.enabled) throw bad("Switch on the Spin the Wheel Reward message in Message Settings before publishing");
}

const makeSlug = (name: string) => {
    const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "spin";
    return `${base}-${randomBytes(3).toString("hex")}`;
};

async function inTransaction<T>(work: (db: import("pg").PoolClient) => Promise<T>): Promise<T> {
    const db = await pool.connect();
    try {
        await db.query("BEGIN");
        const result = await work(db);
        await db.query("COMMIT");
        return result;
    } catch (err) {
        await db.query("ROLLBACK").catch(() => {});
        throw err;
    } finally {
        db.release();
    }
}

export const spinWheelService = {
    rewardMessage,

    async submitRewardMessage(salonId: string) {
        if (!(await rewardMessage(salonId)).connected) throw bad("Connect your WhatsApp in Marketing first");
        await waPurchaseTemplatesService.submitForApproval(salonId, REWARD_EVENT);
        return rewardMessage(salonId);
    },

    async syncRewardMessage(salonId: string) {
        await waPurchaseTemplatesService.syncStatus(salonId, REWARD_EVENT);
        return rewardMessage(salonId);
    },

    async list(salonId: string) {
        const today = await salonToday(salonId);
        return (await repo.list(salonId)).map((c) => ({ ...c, display_status: displayStatus(c, today) }));
    },

    async get(id: string, salonId: string) {
        const campaign = await repo.findById(id, salonId);
        if (!campaign) throw new AppError(404, "Campaign not found", "NOT_FOUND");
        return {
            ...campaign,
            display_status: displayStatus(campaign, await salonToday(salonId)),
            rewards: await repo.listRewards(id),
        };
    },

    async create(salonId: string, userId: string, body: unknown) {
        const { campaign, rewards } = parseCampaign(body);
        const today = await salonToday(salonId);
        const id = await inTransaction(async (db) => {
            if (await repo.hasOpenCampaign(db, salonId, today)) throw oneAtATime();
            const newId = await repo.create(db, salonId, makeSlug(campaign.name), userId, campaign);
            await repo.saveRewards(db, newId, rewards.map((r: any) => ({ ...r, id: null })));
            return newId;
        });
        return this.get(id, salonId);
    },

    async update(id: string, salonId: string, body: unknown) {
        const existing = await repo.findById(id, salonId);
        if (!existing) throw new AppError(404, "Campaign not found", "NOT_FOUND");
        const { campaign, rewards } = parseCampaign(body);
        // A live wheel must stay valid after the edit.
        const today = await salonToday(salonId);
        if (existing.status === "active") assertPublishable(rewards, campaign.end_date, today);
        // Moving the end date of an expired campaign forward would bring it back alongside a newer one.
        const revived = existing.status !== "draft" && existing.status !== "completed" && existing.end_date < today && campaign.end_date >= today;
        await inTransaction(async (db) => {
            if (revived && (await repo.hasOpenCampaign(db, salonId, today, id))) throw oneAtATime();
            await repo.lockCampaign(db, id);
            await repo.update(db, id, salonId, campaign);
            await repo.saveRewards(db, id, rewards);
        });
        return this.get(id, salonId);
    },

    async setStatus(id: string, salonId: string, status: unknown) {
        if (status !== "active" && status !== "paused" && status !== "completed") throw bad("Unknown status");
        const campaign = await repo.findById(id, salonId);
        if (!campaign) throw new AppError(404, "Campaign not found", "NOT_FOUND");
        if (campaign.status === "completed") throw bad("A completed campaign can't be reopened");
        if (status === "active") {
            assertPublishable(await repo.listRewards(id), campaign.end_date, await salonToday(salonId));
            await assertRewardMessageReady(salonId);
        }
        if (status === "paused" && campaign.status !== "active") throw bad("Only a live campaign can be paused");
        await repo.setStatus(id, salonId, status);
        return this.get(id, salonId);
    },

    // Rewards already won stay valid and redeemable.
    async remove(id: string, salonId: string) {
        if (!(await repo.findById(id, salonId))) throw new AppError(404, "Campaign not found", "NOT_FOUND");
        await repo.softDelete(id, salonId);
    },

    async analytics(id: string, salonId: string) {
        if (!(await repo.findById(id, salonId))) throw new AppError(404, "Campaign not found", "NOT_FOUND");
        return repo.analytics(id, salonId, await salonToday(salonId));
    },

    /** Spin the Wheel report: every spin in a date range, across all campaigns. */
    async report(salonId: string, query: Record<string, unknown>) {
        const { startDate, endDate } = query;
        if (!isDate(startDate) || !isDate(endDate) || endDate < startDate) throw bad("Choose a valid date range");
        const today = await salonToday(salonId);
        return (await repo.report(salonId, startDate, endDate, await getSalonTimezone(salonId))).map((e) => ({
            id: e.id,
            campaign_name: e.campaign_name,
            spun_at: e.spun_at,
            name: e.name,
            mobile: `${e.phone_country_code ?? ""} ${e.phone_number}`.trim(),
            is_new_client: e.is_new_client,
            reward: e.label,
            applies_to: e.applies_to,
            item_name: e.item_name,
            code: e.code,
            status: e.status === "available" ? (e.expires_at < today ? "expired" : "unused") : e.status,
            expires_at: e.expires_at,
            redeemed_on: e.redeemed_on,
            invoice_number: e.invoice_number,
            discount: e.redeemed_amount ?? 0,
            bill_amount: e.bill_amount ?? 0,
        }));
    },

    async entries(id: string, salonId: string, query: Record<string, unknown>) {
        if (!(await repo.findById(id, salonId))) throw new AppError(404, "Campaign not found", "NOT_FOUND");
        const limit = Math.min(5000, Math.max(1, Number(query.limit) || 20));
        const page = Math.max(1, Number(query.page) || 1);
        const today = await salonToday(salonId);
        const result = await repo.listEntries(id, salonId, {
            status: typeof query.status === "string" ? query.status : undefined,
            search: typeof query.search === "string" ? query.search.trim() : undefined,
            limit,
            offset: (page - 1) * limit,
            today,
        });
        return {
            ...result,
            entries: result.entries.map((e) => ({
                ...e,
                display_status: e.status === "available" ? (e.expires_at < today ? "expired" : "unused") : e.status,
            })),
        };
    },
};
