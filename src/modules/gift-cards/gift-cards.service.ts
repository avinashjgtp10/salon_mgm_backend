// Gift cards: sold at the counter on their own bill, sent to the recipient on WhatsApp, and redeemed once into that
// person's e-wallet. The bill puts the money in revenue on the sale day; a later bill paid from the wallet doesn't count
// that part as money received again.
import pool from "../../config/database";
import logger from "../../config/logger";
import { formatSalonMoney } from "../../config/currency";
import { isValidNationalNumberForDial, nationalNumberErrorForDial, normalizeNationalNumberForDial } from "../../config/phoneRules";
import { getSalonTimezone, salonWallClockNow } from "../../config/salonTimezone";
import { AppError } from "../../middleware/error.middleware";
import { clientsRepository } from "../clients/clients.repository";
import { generateUniqueReferralCode } from "../clients/clients.service";
import { ewalletRepository } from "../ewallet/ewallet.repository";
import { paymentMethodsService } from "../payment-methods/payment-methods.service";
import { salesRepository } from "../sales/sales.repository";
import type { CreateSaleBody } from "../sales/sales.types";
import { salonsRepository } from "../salons/salons.repository";
import { salonEventMessage } from "../whatsapp-automation/salon-event-message";
import { waPurchaseTemplatesService } from "../whatsapp-automation/wa-purchase-templates.service";
import { whatsappAutomationService } from "../whatsapp-automation/whatsapp-automation.service";
import { canCancel, GIFT_CODE_RE, giftCardState, isRecipient, makeGiftCode } from "./gift-cards.rules";
import { giftCardsRepository as repo, type GiftCardRow } from "./gift-cards.repository";

const EVENT = "gift_card_code";
const MAX_AMOUNT = 1_000_000;

const bad = (message: string, code = "VALIDATION_ERROR") => new AppError(400, message, code);
const text = (v: unknown, max: number): string | null => {
    const s = String(v ?? "").trim();
    return s ? s.slice(0, max) : null;
};
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const salonToday = async (salonId: string): Promise<string> =>
    salonWallClockNow(await getSalonTimezone(salonId)).toISOString().slice(0, 10);

// Until the migration is run, say so plainly instead of failing with a database error.
async function needTable<T>(work: () => Promise<T>): Promise<T> {
    try {
        return await work();
    } catch (err: any) {
        if (err?.code === "42P01" || err?.code === "42703") throw new AppError(503, "Gift cards are not set up on this server yet", "GIFT_CARDS_NOT_READY");
        throw err;
    }
}

const present = (c: GiftCardRow, today: string) => ({ ...c, state: giftCardState(c, today), can_cancel: canCancel(c, today) });

async function getCard(id: string, salonId: string): Promise<GiftCardRow> {
    const card = await repo.findById(id, salonId);
    if (!card) throw new AppError(404, "Gift card not found", "NOT_FOUND");
    return card;
}

/** The sale's bill. No tax on it: that is charged on the bill where the card's value is spent. */
async function createBill(card: GiftCardRow, userId: string): Promise<void> {
    let saleId: string | null = null;
    try {
        const sale = await salesRepository.create({
            salon_id: card.salon_id,
            client_id: card.buyer_client_id ?? undefined,
            status: "completed",
            payment_method: card.payment_method as CreateSaleBody["payment_method"],
            notes: `Gift card ${card.code}${!card.buyer_client_id && card.buyer_name ? `, bought by ${card.buyer_name}` : ""}`,
            items: [{ item_type: "gift_card", name: `Gift Card for ${card.recipient_name}`, quantity: 1, unit_price: String(card.amount) }],
        }, userId);
        saleId = sale.id;
        await repo.linkSale(card.id, card.salon_id, sale.id);
    } catch (err) {
        // No bill, no sale: nothing half-made is left behind.
        if (saleId) await salesRepository.deleteById(saleId, userId).catch(() => undefined);
        await repo.remove(card.id, card.salon_id);
        throw err;
    }
}

/** From the salon's own number. Never throws: the card is sold either way, and it can be sent again from the list. */
async function sendCode(card: GiftCardRow): Promise<{ sent: boolean; reason: string | null }> {
    try {
        const message = await salonEventMessage(card.salon_id, EVENT);
        if (!message.ready) {
            const reason = !message.connected ? "WhatsApp is not connected"
                : message.status !== "APPROVED" ? "The Gift Card message is not approved yet"
                    : "The Gift Card message is switched off in Message Settings";
            return { sent: false, reason };
        }
        const salon = await salonsRepository.findById(card.salon_id);
        const outcome = await whatsappAutomationService.trigger({
            salonId: card.salon_id,
            eventType: EVENT,
            phone: card.recipient_phone,
            countryCode: card.recipient_dial_code,
            variables: {
                "1": card.recipient_name,
                "2": await formatSalonMoney(card.salon_id, card.amount),
                "3": card.buyer_name || "Someone special",
                "4": salon?.business_name ?? "our salon",
                "5": card.code,
                "6": card.expires_at ? card.expires_at.split("-").reverse().join("/") : "no expiry",
            },
            referenceId: card.id,
            referenceType: "gift_card",
            whatsappOnly: true,
        });
        return { sent: !outcome.skippedReason, reason: outcome.skippedReason ?? null };
    } catch (err: any) {
        logger.warn("[gift-cards] code not sent", { giftCardId: card.id, error: err?.message });
        return { sent: false, reason: err?.message ?? "Could not send the message" };
    }
}

/** Moves the card's value into the client's e-wallet. Both happen, or neither. */
async function redeem(card: GiftCardRow, clientId: string, userId: string | null) {
    const today = await salonToday(card.salon_id);
    const state = giftCardState(card, today);
    if (state !== "active") {
        throw bad(state === "redeemed" ? "This gift card has already been used" : state === "expired" ? "This gift card has expired" : "This gift card was cancelled", "GIFT_CARD_NOT_USABLE");
    }
    const db = await pool.connect();
    try {
        await db.query("BEGIN");
        if (!(await repo.claim(db, card.id, card.salon_id, clientId, today))) throw bad("This gift card has already been used", "GIFT_CARD_NOT_USABLE");
        const balance = await ewalletRepository.applyLedgerEntry({
            clientId,
            salonId: card.salon_id,
            type: "topup",
            delta: card.amount,
            // Not a paid top-up: the money was counted when the card was sold.
            sourceType: "gift_card",
            // A card sold on a bill is already in Total Sale, so spending it won't be counted there again.
            giftAmount: card.sale_id ? card.amount : 0,
            sourceId: card.id,
            note: `Gift card ${card.code}`,
            createdBy: userId ?? undefined,
        }, db);
        await db.query("COMMIT");
        return { amount: card.amount, balance, client_id: clientId };
    } catch (err) {
        await db.query("ROLLBACK").catch(() => undefined);
        throw err;
    } finally {
        db.release();
    }
}

async function findOrCreateRecipient(card: GiftCardRow): Promise<string> {
    const { phoneMatch } = await clientsRepository.findActiveByPhoneOrEmail(card.recipient_phone, null, card.salon_id);
    if (phoneMatch) {
        if (!isRecipient(card, phoneMatch as any)) throw bad("A client has this number under a different country code. Correct it, then redeem again.");
        if ((phoneMatch as any).is_blocked) throw bad("This client is blocked");
        return phoneMatch.id as string;
    }
    const [first, ...rest] = card.recipient_name.split(/\s+/);
    const client = await clientsRepository.create(
        { first_name: first, last_name: rest.join(" ") || null, phone_number: card.recipient_phone, phone_country_code: card.recipient_dial_code, client_source: "gift_card" } as any,
        card.salon_id,
        { code: await generateUniqueReferralCode(first, card.salon_id), rewardStatus: null },
    );
    return client.id as string;
}

export const giftCardsService = {
    list: (salonId: string) => needTable(async () => {
        const today = await salonToday(salonId);
        return (await repo.list(salonId)).map((c) => present(c, today));
    }),

    sell: (salonId: string, userId: string, body: any) => needTable(async () => {
        const amount = Math.round(Number(body?.amount) * 100) / 100;
        if (!isFinite(amount) || amount <= 0 || amount > MAX_AMOUNT) throw bad("Enter the gift card amount");
        const recipientName = text(body?.recipient_name, 120);
        if (!recipientName) throw bad("Enter the recipient's name");
        const dial = `+${String(body?.recipient_dial_code ?? "").replace(/\D/g, "")}`;
        if (dial === "+") throw bad("Choose the recipient's country code");
        if (!isValidNationalNumberForDial(body?.recipient_phone, dial)) throw bad(nationalNumberErrorForDial(dial), "INVALID_PHONE");

        // Cash/Card/UPI are stored lower-case; the salon's own methods under their saved name (as e-wallet top-ups).
        const requested = String(body?.payment_method ?? "").trim().toLowerCase();
        const method = ["cash", "card", "upi"].includes(requested) ? requested : (await paymentMethodsService.nameMap(salonId)).get(requested);
        if (!method) throw bad("Select a valid payment method");
        await paymentMethodsService.assertNotInactive(salonId, method, null, { includeBuiltIns: true });

        await repo.assertReady();
        const today = await salonToday(salonId);
        const expiresAt = text(body?.expires_at, 10);
        if (expiresAt && (!/^\d{4}-\d{2}-\d{2}$/.test(expiresAt) || expiresAt < today)) throw bad("The expiry date must be today or later");

        let buyerId: string | null = null;
        if (body?.buyer_client_id) {
            const buyer = UUID_RE.test(String(body.buyer_client_id)) ? await clientsRepository.findById(String(body.buyer_client_id), salonId) : null;
            if (!buyer) throw bad("Buyer not found");
            buyerId = String(body.buyer_client_id);
        }

        let id = "";
        for (let attempt = 0; !id; attempt++) {
            try {
                id = await repo.insert({
                    salon_id: salonId,
                    code: makeGiftCode(),
                    amount,
                    buyer_client_id: buyerId,
                    buyer_name: text(body?.buyer_name, 120),
                    recipient_name: recipientName,
                    recipient_dial_code: dial,
                    recipient_phone: normalizeNationalNumberForDial(body.recipient_phone, dial),
                    payment_method: method,
                    expires_at: expiresAt,
                    created_by: userId,
                });
            } catch (err: any) {
                if (err?.code !== "23505" || attempt >= 4) throw err;
            }
        }
        await createBill(await getCard(id, salonId), userId);
        const card = await getCard(id, salonId);
        logger.info("[gift-cards] sold", { salonId, giftCardId: id, amount, saleId: card.sale_id });
        return { card: present(card, today), message: await sendCode(card) };
    }),

    send: (id: string, salonId: string) => needTable(async () => {
        const card = await getCard(id, salonId);
        if (giftCardState(card, await salonToday(salonId)) !== "active") throw bad("Only an active gift card can be sent");
        return sendCode(card);
    }),

    cancel: (id: string, salonId: string) => needTable(async () => {
        const card = await getCard(id, salonId);
        if (!canCancel(card, await salonToday(salonId))) throw bad("Only an unused gift card can be cancelled, on the day it was sold");
        if (!(await repo.cancel(id, salonId))) throw bad("This gift card has already been used", "GIFT_CARD_NOT_USABLE");
        logger.info("[gift-cards] cancelled", { salonId, giftCardId: id });
    }),

    /** From the gift card list: the value goes to the recipient, who is added as a client if new. */
    redeemToRecipient: (id: string, salonId: string, userId: string) => needTable(async () => {
        const card = await getCard(id, salonId);
        if (giftCardState(card, await salonToday(salonId)) !== "active") throw bad("Only an active gift card can be redeemed", "GIFT_CARD_NOT_USABLE");
        return redeem(card, await findOrCreateRecipient(card), userId);
    }),

    /** From checkout: the typed code, for the client on the bill. */
    redeemCode: (rawCode: unknown, rawClientId: unknown, salonId: string, userId: string) => needTable(async () => {
        const code = String(rawCode ?? "").trim().toUpperCase();
        if (!GIFT_CODE_RE.test(code)) throw new AppError(404, "Gift card not found", "GIFT_CARD_NOT_FOUND");
        const card = await repo.findByCode(code, salonId);
        if (!card) throw new AppError(404, "Gift card not found", "GIFT_CARD_NOT_FOUND");
        const clientId = String(rawClientId ?? "");
        const client = UUID_RE.test(clientId) ? await clientsRepository.findById(clientId, salonId) : null;
        if (!client) throw bad("Select the client first");
        if (!isRecipient(card, client as any)) throw bad("This gift card only works for the mobile number it was bought for", "GIFT_CARD_OTHER_NUMBER");
        return redeem(card, clientId, userId);
    }),

    message: (salonId: string) => salonEventMessage(salonId, EVENT),

    async submitMessage(salonId: string) {
        if (!(await salonEventMessage(salonId, EVENT)).connected) throw bad("Connect your WhatsApp in Marketing first");
        await waPurchaseTemplatesService.submitForApproval(salonId, EVENT as any);
        return salonEventMessage(salonId, EVENT);
    },

    async syncMessage(salonId: string) {
        await waPurchaseTemplatesService.syncStatus(salonId, EVENT as any);
        return salonEventMessage(salonId, EVENT);
    },
};
