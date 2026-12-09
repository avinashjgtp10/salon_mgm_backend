// Client History > Coupons. A code is "the client's" when it was sent to their number in a WhatsApp campaign, used on one
// of their bills, won on Spin the Wheel, or is a gift card sent to their number or redeemed by them. Read-only.
import pool from "../../config/database";

export type ClientCouponStatus = "used" | "pending" | "expired" | "cancelled";
export type ClientCoupon = {
    code: string;
    type: "coupon" | "spin" | "gift_card";
    discount_type: string | null; // 'percentage' | 'flat'
    discount_value: number | null;
    label: string | null; // a spin prize that isn't a plain discount
    issued_on: string | null;
    expires_on: string | null;
    redeemed_on: string | null;
    status: ClientCouponStatus;
};

// A missing table or column means that feature isn't set up on this database: it has no coupons to list.
const rowsOrNone = (sql: string, params: unknown[]) =>
    pool.query(sql, params).then((r) => r.rows).catch((err: any) => {
        if (err?.code === "42P01" || err?.code === "42703") return [];
        throw err;
    });

export async function getClientCoupons(salonId: string, clientId: string, phone: string | null): Promise<ClientCoupon[]> {
    const digits = (phone ?? "").replace(/\D/g, "");
    const [sent, won, billed, gifts] = await Promise.all([
        // Campaign numbers carry the country code, saved client numbers often don't: match on the ending.
        digits.length < 8 ? [] : rowsOrNone(
            `SELECT UPPER(cc.variables->>'coupon_code') AS code, MIN(COALESCE(cc.sent_at, cc.created_at)) AS issued_on
               FROM wa_campaign_contacts cc
               JOIN wa_campaigns c ON c.id = cc.campaign_id
              WHERE c.salon_id = $1 AND cc.sent_at IS NOT NULL
                AND cc.variables->>'coupon_code' IS NOT NULL
                AND regexp_replace(cc.phone, '[^0-9]', '', 'g') LIKE '%' || $2
              GROUP BY 1`,
            [salonId, digits],
        ),
        rowsOrNone(
            `SELECT UPPER(code) AS code, kind, label, value, value_type, status, created_at AS issued_on,
                    to_char(expires_at, 'YYYY-MM-DD') AS expires_on, redeemed_at AS redeemed_on,
                    expires_at < CURRENT_DATE AS is_expired
               FROM spin_entries
              WHERE salon_id = $1 AND client_id = $2 AND code IS NOT NULL`,
            [salonId, clientId],
        ),
        rowsOrNone(
            `SELECT UPPER(coupon_code) AS code, MAX(created_at) AS redeemed_on
               FROM sales
              WHERE salon_id = $1 AND client_id = $2 AND COALESCE(coupon_code, '') <> ''
                AND status NOT IN ('cancelled', 'voided', 'refunded', 'draft')
              GROUP BY 1`,
            [salonId, clientId],
        ),
        rowsOrNone(
            `SELECT UPPER(code) AS code, amount, status, sold_at AS issued_on, redeemed_at AS redeemed_on,
                    to_char(expires_at, 'YYYY-MM-DD') AS expires_on, expires_at < CURRENT_DATE AS is_expired
               FROM gift_cards
              WHERE salon_id = $1
                AND (redeemed_client_id = $2
                     OR (length($3) >= 8 AND regexp_replace(recipient_dial_code || recipient_phone, '[^0-9]', '', 'g') LIKE '%' || $3))`,
            [salonId, clientId, digits],
        ),
    ]);

    const spinCodes = new Set(won.map((w) => w.code));
    const usedOn = new Map(billed.map((b) => [b.code, b.redeemed_on]));
    const sentOn = new Map(sent.map((s) => [s.code, s.issued_on]));
    const codes = [...new Set([...sentOn.keys(), ...usedOn.keys()])].filter((c) => !spinCodes.has(c));

    const coupons = codes.length ? await rowsOrNone(
        `SELECT UPPER(code) AS code, type, value, is_active, to_char(expires_at, 'YYYY-MM-DD') AS expires_on,
                expires_at < CURRENT_DATE AS is_expired, max_uses IS NOT NULL AND used_count >= max_uses AS used_up
           FROM coupons
          WHERE (salon_id = $1 OR salon_id IS NULL) AND UPPER(code) = ANY($2::text[])
          ORDER BY salon_id NULLS FIRST`,
        [salonId, codes],
    ) : [];
    const byCode = new Map(coupons.map((c) => [c.code, c])); // the salon's own row comes last, so it wins

    const list: ClientCoupon[] = codes.map((code) => {
        const c = byCode.get(code);
        const redeemed = usedOn.get(code) ?? null;
        // Not on this client's bills: a deleted, switched-off or used-up code can no longer be redeemed.
        const status: ClientCouponStatus = redeemed ? "used"
            : !c || !c.is_active ? "cancelled"
            : c.is_expired ? "expired"
            : c.used_up ? "cancelled"
            : "pending";
        return {
            code,
            type: "coupon",
            discount_type: c?.type ?? null,
            discount_value: c ? Number(c.value) : null,
            label: null,
            issued_on: sentOn.get(code) ?? null,
            expires_on: c?.expires_on ?? null,
            redeemed_on: redeemed,
            status,
        };
    });

    for (const w of won) {
        // "percent" / "flat" prizes say it in kind, a product discount in value_type; a free service only has its label.
        const type = w.kind === "product_discount" ? w.value_type : w.kind;
        const isDiscount = type === "percent" || type === "flat";
        list.push({
            code: w.code,
            type: "spin",
            discount_type: !isDiscount ? null : type === "percent" ? "percentage" : "flat",
            discount_value: isDiscount ? Number(w.value) : null,
            label: isDiscount ? null : w.label,
            issued_on: w.issued_on,
            expires_on: w.expires_on,
            redeemed_on: w.redeemed_on,
            status: w.status === "redeemed" ? "used" : w.is_expired ? "expired" : "pending",
        });
    }

    for (const g of gifts) {
        list.push({
            code: g.code,
            type: "gift_card",
            discount_type: "flat",
            discount_value: Number(g.amount),
            label: null,
            issued_on: g.issued_on,
            expires_on: g.expires_on,
            redeemed_on: g.redeemed_on,
            status: g.status === "redeemed" ? "used" : g.status === "cancelled" ? "cancelled" : g.is_expired ? "expired" : "pending",
        });
    }

    const time = (v: unknown) => (v ? new Date(v as string).getTime() : 0);
    return list.sort((a, b) => time(b.issued_on ?? b.redeemed_on) - time(a.issued_on ?? a.redeemed_on));
}
