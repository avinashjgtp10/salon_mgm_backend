import pool from "../../config/database";
import logger from "../../config/logger";
import { getSalonTimezone } from "../../config/salonTimezone";
import { getIO, salonRoom, salonStaffRoom } from "../../config/socket";
import { AppError } from "../../middleware/error.middleware";
import { appointmentsRepository } from "../appointments/appointments.repository";
import { salesRepository } from "../sales/sales.repository";
import { refundsRepository } from "./refunds.repository";
import { buildRefundLines, priceSelection, round2, summarize } from "./refunds.calc";
import { CreateRefundBody, RefundLine, RefundSummary } from "./refunds.types";

// These move balances rather than money, or aren't a way of paying money back.
// eWallet credit arrives in stage 1B.
const BLOCKED_METHODS = new Set(["ewallet", "e-wallet", "membership", "package", "split"]);

async function loadBill(salonId: string, appointmentId: string) {
    const appointment: any = await appointmentsRepository.findById(appointmentId);
    if (!appointment || appointment.salon_id !== salonId) {
        throw new AppError(404, "Appointment not found", "NOT_FOUND");
    }
    const sale: any = await salesRepository.findByAppointmentId(appointmentId);
    return { appointment, sale };
}

async function computeState(
    appointment: any,
    sale: any,
    db?: Parameters<typeof refundsRepository.refundedTotal>[1],
): Promise<{ lines: RefundLine[]; summary: RefundSummary }> {
    const [payments, refunded, priorRefunds, saleItems] = await Promise.all([
        refundsRepository.paymentTotals(appointment.id, db),
        refundsRepository.refundedTotal(appointment.id, db),
        refundsRepository.refundedLines(appointment.id, db),
        salesRepository.findItemsBySaleId(sale.id),
    ]);

    // A fully paid bill can never have received more than it was invoiced for
    // (1 allows for round-off). Guards against an overpayment typed at checkout.
    const invoiced = Number(sale.total_amount) || 0;
    const received = payments.due <= 0 && invoiced > 0 ? Math.min(payments.received, invoiced + 1) : payments.received;
    const summary = summarize(received, payments.due, refunded);

    const lines = buildRefundLines({
        saleItems: saleItems as any[],
        coveredServices: (appointment.services ?? []).filter((s: any) => s.is_package_service),
        taxBreakdown: payments.taxBreakdown,
        billed: summary.billed,
        priorRefunds,
    });

    return { lines, summary };
}

export const refundsService = {
    async report(salonId: string, startDate: string, endDate: string) {
        return refundsRepository.report(salonId, startDate, endDate, await getSalonTimezone(salonId));
    },

    async getForAppointment(salonId: string, appointmentId: string) {
        const { appointment, sale } = await loadBill(salonId, appointmentId);
        const history = await refundsRepository.listByAppointment(appointmentId);
        if (!sale || !["paid", "partial"].includes(appointment.status)) {
            return { lines: [], summary: summarize(0, 0, 0), history };
        }
        return { ...(await computeState(appointment, sale)), history };
    },

    async create(salonId: string, appointmentId: string, userId: string, body: CreateRefundBody) {
        const { appointment, sale } = await loadBill(salonId, appointmentId);
        if (!["paid", "partial"].includes(appointment.status)) {
            throw new AppError(400, "Only a paid or partly paid bill can be refunded", "BILL_NOT_REFUNDABLE");
        }
        if (!sale) throw new AppError(400, "This bill has no invoice, so it can't be refunded", "BILL_NOT_REFUNDABLE");

        const blocked = body.payment_methods.find((p) => BLOCKED_METHODS.has(p.method.trim().toLowerCase()));
        if (blocked) throw new AppError(400, `A refund can't be paid by '${blocked.method}'`, "VALIDATION_ERROR");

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

            const { lines, summary } = await computeState(appointment, sale, client);
            if (summary.refundable <= 0) throw new AppError(400, "There is nothing left to refund on this bill", "NOTHING_TO_REFUND");

            const picks = body.items.map((pick) => {
                const line = lines.find((l) => l.line_key === pick.line_key);
                if (!line) throw new AppError(409, "The bill has changed. Close the refund screen and open it again.", "BILL_CHANGED");
                if (!line.refundable) throw new AppError(400, `'${line.name}' can't be refunded`, "VALIDATION_ERROR");
                if (pick.quantity > line.available_quantity) {
                    throw new AppError(400, `Only ${line.available_quantity} of '${line.name}' can still be refunded`, "VALIDATION_ERROR");
                }
                return { line, quantity: pick.quantity };
            });

            const priced = priceSelection(picks, summary.refundable);
            if (priced.total <= 0) throw new AppError(400, "The selected items have nothing to refund", "NOTHING_TO_REFUND");

            const paidBack = round2(body.payment_methods.reduce((s, p) => s + p.amount, 0));
            if (Math.abs(paidBack - priced.total) > 0.005) {
                throw new AppError(409, `The refund amount is ${priced.total.toFixed(2)}, but the payment methods add up to ${paidBack.toFixed(2)}`, "AMOUNT_MISMATCH");
            }

            const refundId = await refundsRepository.insert({
                salon_id: salonId,
                appointment_id: appointmentId,
                sale_id: sale.id,
                client_id: appointment.client_id ?? null,
                amount: priced.total,
                tax_amount: priced.tax,
                reason: body.reason,
                payment_methods: body.payment_methods,
                request_id: body.request_id,
                created_by: userId,
            }, client);

            for (const item of priced.items) {
                await refundsRepository.insertItem(refundId, {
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

            await client.query("COMMIT");
            logger.info("refundsService.create success", { refundId, appointmentId, amount: priced.total });
        } catch (err) {
            await client.query("ROLLBACK").catch(() => {});
            throw err;
        } finally {
            client.release();
        }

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

        return this.getForAppointment(salonId, appointmentId);
    },
};
