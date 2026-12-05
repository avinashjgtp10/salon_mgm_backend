// Spin the Wheel: shared types and the pure rules (which slice wins, what a won reward takes off a bill).
import { randomInt } from "crypto";

export type RewardKind = "percent" | "flat" | "free_item" | "no_prize";

export const REWARD_KINDS: RewardKind[] = ["percent", "flat", "free_item", "no_prize"];

/** The kinds of thing on a bill that a reward can be tied to. */
export type ItemType = "service" | "product" | "package" | "membership";
export type AppliesTo = "bill" | ItemType;

export const ITEM_TYPES: ItemType[] = ["service", "product", "package", "membership"];

export const MIN_SLICES = 2;
export const MAX_SLICES = 10;

export type RewardRules = {
    kind: RewardKind;
    value: number;
    applies_to: AppliesTo;
    /** The chosen items of that type; empty means any item of that type. */
    item_ids: string[];
    item_name: string | null;
    min_bill: number;
    max_discount: number | null;
};

export type BillLine = { itemId?: string | null; amount: number; qty: number; isPackageService?: boolean };

export type Bill = { services: BillLine[]; products: BillLine[]; packages: BillLine[]; memberships: BillLine[] };

export type Quote = { ok: true; amount: number } | { ok: false; reason: string };

const round2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
const sum = (lines: BillLine[]) => lines.reduce((s, l) => s + (Number(l.amount) || 0), 0);

/** Builds a Bill from raw cart / appointment rows, whichever field names they use for the catalog id and quantity. */
export function toBillLines(rows: any[] | null | undefined, idKeys: string[]): BillLine[] {
    return (rows ?? []).map((r) => {
        const qty = Number(r.qty) || Number(r.quantity) || 1;
        const total = Number(r.total);
        const amount = r.total !== undefined && r.total !== null && isFinite(total) ? total : (Number(r.price) || 0) * qty;
        const key = idKeys.find((k) => r[k]);
        return { itemId: key ? String(r[key]) : null, amount, qty, isPackageService: !!(r.isPackageService ?? r.is_package_service) };
    });
}

const ANY: Record<ItemType, string> = { service: "a service", product: "a product", package: "a package", membership: "a membership" };

/** What a reward takes off this bill (a pre-tax amount, like a coupon), or why it can't be used on it. */
export function quoteReward(reward: RewardRules, bill: Bill, money: (v: number) => string): Quote {
    if (reward.kind === "no_prize") return { ok: false, reason: "This spin did not win a reward" };

    // Services already covered by a bought package cost nothing here, so a reward can't discount them.
    const payable = (lines: BillLine[]) => lines.filter((l) => !l.isPackageService && l.amount > 0);
    const lines: Record<ItemType, BillLine[]> = {
        service: payable(bill.services), product: payable(bill.products),
        package: payable(bill.packages), membership: payable(bill.memberships),
    };
    const subtotal = sum(ITEM_TYPES.flatMap((t) => lines[t]));
    if (subtotal <= 0) return { ok: false, reason: "Add items to the bill to use this reward" };
    if (reward.min_bill > 0 && subtotal < reward.min_bill) {
        return { ok: false, reason: `Minimum bill of ${money(reward.min_bill)} required` };
    }

    const cap = (amount: number, base: number): Quote => {
        const capped = reward.max_discount !== null && reward.max_discount > 0 ? Math.min(amount, reward.max_discount) : amount;
        const final = round2(Math.min(capped, base, subtotal));
        return final > 0 ? { ok: true, amount: final } : { ok: false, reason: "Nothing to discount on this bill" };
    };

    const type = reward.applies_to === "bill" ? null : reward.applies_to;
    const ids = reward.item_ids ?? [];
    const matched = type ? lines[type].filter((l) => !ids.length || (!!l.itemId && ids.includes(l.itemId))) : [];
    if (type && !matched.length) {
        const wanted = ids.length && reward.item_name ? (ids.length > 1 ? `one of: ${reward.item_name}` : reward.item_name) : ANY[type];
        return { ok: false, reason: `Add ${wanted} to the bill to use this reward` };
    }

    if (reward.kind === "free_item") {
        // One unit of the chosen item, never "anything": a free item without a chosen item is not usable.
        if (!type || !ids.length) return { ok: false, reason: "Nothing to discount on this bill" };
        const line = matched[0];
        return cap(line.amount / (line.qty || 1), line.amount);
    }

    const base = type ? sum(matched) : subtotal;
    return cap(reward.kind === "percent" ? (base * reward.value) / 100 : reward.value, base);
}

/**
 * Picks a slice by its chance. Sold-out slices are left out, which shares their chance among the rest in proportion.
 * `roll` (0..1) exists for tests; real spins use the crypto generator.
 */
export function pickReward<T extends { probability: number; stock: number | null; won_count: number }>(rewards: T[], roll?: number): T | null {
    const open = rewards.filter((r) => r.probability > 0 && (r.stock === null || r.won_count < r.stock));
    const total = open.reduce((s, r) => s + r.probability, 0);
    if (!open.length || total <= 0) return null;
    let point = (roll ?? randomInt(0, 1_000_000) / 1_000_000) * total;
    for (const r of open) {
        point -= r.probability;
        if (point < 0) return r;
    }
    return open[open.length - 1];
}

/** "YYYY-MM-DD" plus a number of days. */
export function addDays(date: string, days: number): string {
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
}
