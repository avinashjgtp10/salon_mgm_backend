import pool from "../../config/database";
import logger from "../../config/logger";
import { getSalonTimezone } from "../../config/salonTimezone";
import { getIO, salonRoom, salonStaffRoom } from "../../config/socket";
import { AppError } from "../../middleware/error.middleware";
import { appointmentsRepository } from "../appointments/appointments.repository";
import { salesRepository } from "../sales/sales.repository";
import { refundsRepository } from "./refunds.repository";
import { spinRedemption } from "../spin-wheel/spin-wheel.redemption";
import { priceSelection, round2, summarize } from "./refunds.calc";
import { computeState } from "./refunds.state";
import { returnableStock, returnToStock } from "./refunds.stock";
import { creditEwallet } from "./refunds.wallet";
import { assertCommissionColumn, syncRefundCommission } from "./refunds.commission";
import { CreateRefundBody } from "./refunds.types";
import { assertTabbyRefundAllowed, markTabbyPending, runTabbyRefund, tabbyLegAmount, tabbyRefundableLocal, type TabbyRefundOutcome } from "./refunds.tabby";

// These move balances rather than money, or aren't a way of paying money back.
const BLOCKED_METHODS = new Set(["membership", "package", "split"]);
const EWALLET_METHODS = new Set(["ewallet", "e-wallet"]);

async function loadBill(salonId: string, appointmentId: string) {
    const appointment: any = await appointmentsRepository.findById(appointmentId);
    if (!appointment || appointment.salon_id !== salonId) {
        throw new AppError(404, "Appointment not found", "NOT_FOUND");
    }
    const sale: any = await salesRepository.findByAppointmentId(appointmentId);
    return { appointment, sale };
}

export const refundsService = {
    async report(salonId: string, startDate: string, endDate: string) {
        return refundsRepository.report(salonId, startDate, endDate, await getSalonTimezone(salonId));
    },

    async getForAppointment(salonId: string, appointmentId: string) {
        const { appointment, sale } = await loadBill(salonId, appointmentId);
        const history = await refundsRepository.listByAppointment(appointmentId);
        if (!sale || !["paid", "partial"].includes(appointment.status)) {
            return { lines: [], summary: summarize(0, 0, 0), history, can_refund_to_ewallet: false, tabby_refundable: 0 };
        }
        // What can still go back through Tabby (0 unless the bill was paid with it).
        const tabbyRefundable = await tabbyRefundableLocal(salonId, appointmentId);
        const { lines, summary } = await computeState(appointment, sale);
        const stock = lines.some((l) => l.item_type === "product") ? await returnableStock(salonId, sale.id) : null;
        return {
            lines: lines.map((l) => ({ ...l, restockable: l.item_type === "product" && !!l.item_id && !!stock?.has(l.item_id) })),
            summary,
            history,
            can_refund_to_ewallet: !!appointment.client_id,
            tabby_refundable: tabbyRefundable,
        };
    },

    async create(salonId: string, appointmentId: string, userId: string, body: CreateRefundBody) {
        const { appointment, sale } = await loadBill(salonId, appointmentId);
        if (!["paid", "partial"].includes(appointment.status)) {
            throw new AppError(400, "Only a paid or partly paid bill can be refunded", "BILL_NOT_REFUNDABLE");
        }
        if (!sale) throw new AppError(400, "This bill has no invoice, so it can't be refunded", "BILL_NOT_REFUNDABLE");

        const blocked = body.payment_methods.find((p) => BLOCKED_METHODS.has(p.method.trim().toLowerCase()));
        if (blocked) throw new AppError(400, `A refund can't be paid by '${blocked.method}'`, "VALIDATION_ERROR");

        // Saved under one name, however it was typed.
        const methods = body.payment_methods.map((p) => {
            const name = p.method.trim().toLowerCase();
            if (EWALLET_METHODS.has(name)) return { ...p, method: "eWallet" };
            return name === "tabby" ? { ...p, method: "Tabby" } : p;
        });
        // A Tabby leg is checked against Tabby's own numbers before anything is saved.
        const toTabby = tabbyLegAmount(methods);
        if (toTabby > 0) await assertTabbyRefundAllowed(salonId, appointmentId, methods);
        const toEwallet = round2(methods.filter((p) => p.method === "eWallet").reduce((s, p) => s + p.amount, 0));
        if (toEwallet > 0 && !appointment.client_id) {
            throw new AppError(400, "A walk-in bill has no eWallet. Choose another way to return the money.", "VALIDATION_ERROR");
        }

        let refundId = "";
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            // One refund at a time per bill, so two people can't both pass the limit check.
            await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`refund:${appointmentId}`]);

            const repeat = await refundsRepository.findByRequestId(salonId, body.request_id, client);
            if (repeat) {
                if (repeat.appointment_id !== appointmentId) {
                    throw new AppError(409, "This refund request was already used", "DUPLICATE_REQUEST");
                }
                await client.query("ROLLBACK");
                return this.getForAppointment(salonId, appointmentId);
            }

            await assertCommissionColumn(client);
            const { lines, summary } = await computeState(appointment, sale, client);
            if (summary.refundable <= 0) throw new AppError(400, "There is nothing left to refund on this bill", "NOTHING_TO_REFUND");

            const picks = body.items.map((pick) => {
                const line = lines.find((l) => l.line_key === pick.line_key);
                if (!line) throw new AppError(409, "The bill has changed. Close the refund screen and open it again.", "BILL_CHANGED");
                if (!line.refundable) throw new AppError(400, `'${line.name}' can't be refunded`, "VALIDATION_ERROR");
                if (pick.quantity > line.available_quantity) {
                    throw new AppError(400, `Only ${line.available_quantity} of '${line.name}' can still be refunded`, "VALIDATION_ERROR");
                }
                return { line, quantity: pick.quantity, restock: pick.restock === true };
            });

            const priced = priceSelection(picks, summary.refundable);
            if (priced.total <= 0) throw new AppError(400, "The selected items have nothing to refund", "NOTHING_TO_REFUND");

            const paidBack = round2(body.payment_methods.reduce((s, p) => s + p.amount, 0));
            if (Math.abs(paidBack - priced.total) > 0.005) {
                throw new AppError(409, `The refund amount is ${priced.total.toFixed(2)}, but the payment methods add up to ${paidBack.toFixed(2)}`, "AMOUNT_MISMATCH");
            }

            refundId = await refundsRepository.insert({
                salon_id: salonId,
                appointment_id: appointmentId,
                sale_id: sale.id,
                client_id: appointment.client_id ?? null,
                amount: priced.total,
                tax_amount: priced.tax,
                reason: body.reason,
                payment_methods: methods,
                request_id: body.request_id,
                created_by: userId,
            }, client);
            if (toTabby > 0) await markTabbyPending(client, refundId);

            for (const [index, item] of priced.items.entries()) {
                // priced.items is in the same order as picks.
                const restock = picks[index].restock;
                if (restock) {
                    if (item.line.item_type !== "product" || !item.line.item_id) {
                        throw new AppError(400, `'${item.line.name}' can't be returned to stock`, "VALIDATION_ERROR");
                    }
                    await returnToStock(client, {
                        salonId, saleId: sale.id, refundId, reference: sale.invoice_number ? String(sale.invoice_number) : null,
                        productId: item.line.item_id, name: item.line.name, quantity: item.quantity, userId,
                    });
                }
                await refundsRepository.insertItem(refundId, {
                    restocked: restock,
                    line_key: item.line.line_key,
                    item_type: item.line.item_type,
                    item_id: item.line.item_id,
                    name: item.line.name,
                    staff_id: item.line.staff_id,
                    quantity: item.quantity,
                    amount: item.amount,
                    tax_amount: item.tax,
                }, client);
            }

            if (toEwallet > 0) {
                await creditEwallet(client, {
                    salonId, clientId: appointment.client_id, amount: toEwallet, refundId,
                    note: `Refund: ${body.reason}`, userId,
                });
            }
            await syncRefundCommission(client, appointment, sale);

            await client.query("COMMIT");
            logger.info("refundsService.create success", { refundId, appointmentId, amount: priced.total });
        } catch (err) {
            await client.query("ROLLBACK").catch(() => {});
            throw err;
        } finally {
            client.release();
        }

        // The refund is saved. Only now is Tabby asked to send the money back, with one fixed reference,
        // so a repeat can never refund twice. If Tabby can't answer, the scheduler repeats the same call.
        let tabbyRefund: TabbyRefundOutcome | null = null;
        if (toTabby > 0) tabbyRefund = await runTabbyRefund(refundId);

        // Open calendars already reload on this event, so the refunded colour shows without a manual refresh.
        try {
            getIO().to([salonRoom(salonId), salonStaffRoom(salonId)]).emit("payment_updated", {
                appointment_id: appointmentId,
                salon_id: salonId,
                scheduled_at: appointment.scheduled_at,
            });
        } catch {
            // socket not ready: the colour appears on the next calendar load
        }

        const state = await this.getForAppointment(salonId, appointmentId);
        // A Spin the Wheel reward goes back to the client only when the whole bill has been refunded.
        if (state.summary.refundable <= 0) await spinRedemption.releaseForBill(appointmentId);
        return tabbyRefund ? { ...state, tabby_refund: tabbyRefund } : state;
    },
};
