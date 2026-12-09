import { salesRepository } from "../sales/sales.repository";
import { refundsRepository } from "./refunds.repository";
import { buildRefundLines, summarize } from "./refunds.calc";
import { RefundLine, RefundSummary } from "./refunds.types";

/** What a bill charged, what has been refunded, and what is left, line by line. */
export async function computeState(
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
    const summary = summarize(received, payments.due, refunded, payments.giftCardPaid);

    const lines = buildRefundLines({
        saleItems: saleItems as any[],
        coveredServices: (appointment.services ?? []).filter((s: any) => s.is_package_service),
        taxBreakdown: payments.taxBreakdown,
        billed: summary.billed,
        priorRefunds,
    });

    return { lines, summary };
}
