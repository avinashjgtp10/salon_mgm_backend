// The pure rules of a gift card: its code, its state, who may use it and when a sale can be cancelled.
import { randomInt } from "crypto";
import { clientPhoneKey } from "../clients/clients.phone";

// No 0/O/1/I: the code is read out and typed at the counter.
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export const GIFT_CODE_RE = /^GIFT[A-HJ-NP-Z2-9]{8}$/;

export function makeGiftCode(): string {
    let code = "GIFT";
    for (let i = 0; i < 8; i++) code += CODE_CHARS[randomInt(CODE_CHARS.length)];
    return code;
}

export type GiftCardState = "active" | "redeemed" | "expired" | "cancelled";

/** A card stays usable through the whole of its expiry day. Dates are "YYYY-MM-DD" in the salon's timezone. */
export function giftCardState(card: { status: string; expires_at: string | null }, today: string): GiftCardState {
    if (card.status === "redeemed" || card.status === "cancelled") return card.status;
    return card.expires_at && card.expires_at < today ? "expired" : "active";
}

const digits = (v: unknown) => String(v ?? "").replace(/\D/g, "");

/** Is this client the person the card was bought for? Same number, and the same country code when the client has one. */
export function isRecipient(
    card: { recipient_phone: string; recipient_dial_code: string },
    client: { phone_number?: string | null; phone_country_code?: string | null },
): boolean {
    const key = clientPhoneKey(client.phone_number);
    if (!key || key !== clientPhoneKey(card.recipient_phone)) return false;
    const dial = digits(client.phone_country_code);
    return !dial || dial === digits(card.recipient_dial_code);
}

/** Only an unused card, and only on the day it was sold, so a closed cash counter from an earlier day never changes. */
export function canCancel(card: { status: string; sold_day: string }, today: string): boolean {
    return card.status === "active" && card.sold_day === today;
}
