// Spin the Wheel: shared types and the pure rules (which slice wins, what a won reward takes off a bill).
import { randomInt } from "crypto";

export type RewardKind = "percent" | "flat" | "free_service" | "product_discount" | "no_prize";

export const REWARD_KINDS: RewardKind[] = ["percent", "flat", "free_service", "product_discount", "no_prize"];

export const MIN_SLICES = 2;
export const MAX_SLICES = 10;

export type RewardRules = {
    kind: RewardKind;
    value: number;
    value_type: "percent" | "flat" | null;
    service_id: string | null;
    product_id: string | null;
    item_name: string | null;
    min_bill: number;
    max_discount: number | null;
    eligible_service_ids: string[];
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

/** What a reward takes off this bill (a pre-tax amount, like a coupon), or why it can't be used on it. */
export function quoteReward(reward: RewardRules, bill: Bill, money: (v: number) => string): Quote {
    if (reward.kind === "no_prize") return { ok: false, reason: "This spin did not win a reward" };

    // Services already covered by a bought package cost nothing here, so a reward can't discount them.
    const services = bill.services.filter((l) => !l.isPackageService && l.amount > 0);
    const subtotal = sum(services) + sum(bill.products) + sum(bill.packages) + sum(bill.memberships);
    if (subtotal <= 0) return { ok: false, reason: "Add items to the bill to use this reward" };
    if (reward.min_bill > 0 && subtotal < reward.min_bill) {
        return { ok: false, reason: `Minimum bill of ${money(reward.min_bill)} required` };
    }

    const eligible = reward.eligible_service_ids ?? [];
    const cap = (amount: number, base: number): Quote => {
        const capped = reward.max_discount !== null && reward.max_discount > 0 ? Math.min(amount, reward.max_discount) : amount;
        const final = round2(Math.min(capped, base, subtotal));
        return final > 0 ? { ok: true, amount: final } : { ok: false, reason: "Nothing to discount on this bill" };
    };

    if (reward.kind === "free_service") {
        const line = services.find((l) => l.itemId === reward.service_id);
        if (!line) return { ok: false, reason: `Add ${reward.item_name ?? "the free service"} to the bill to use this reward` };
        const unit = line.amount / (line.qty || 1);
        return cap(unit, line.amount);
    }

    if (reward.kind === "product_discount") {
        const products = bill.products.filter((l) => l.amount > 0 && (!reward.product_id || l.itemId === reward.product_id));
        if (!products.length) return { ok: false, reason: `Add ${reward.item_name ?? "a product"} to the bill to use this reward` };
        const base = sum(products);
        return cap(reward.value_type === "flat" ? reward.value : (base * reward.value) / 100, base);
    }

    let base = subtotal;
    if (eligible.length) {
        base = sum(services.filter((l) => !!l.itemId && eligible.includes(l.itemId)));
        if (base <= 0) return { ok: false, reason: "No service on this bill is eligible for this reward" };
    }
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
