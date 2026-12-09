import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";
import { AppError } from "../../middleware/error.middleware";
import logger from "../../config/logger";
import { commissionCalculationService } from "../commission/commissionCalculation.service";
import { tipCalculationService } from "../tips/tipCalculation.service";
import { salesRepository } from "./sales.repository";
import { assertBillNotRefunded } from "../refunds/refunds.lock";
import { assertNotGiftCardBill } from "../gift-cards/gift-cards.bill";
import { Sale, SaleItem, CreateSaleBody, UpdateSaleBody, CheckoutSaleBody } from "./sales.types";
import { paymentsRepository } from "../payments/payments.repository";
import { appointmentsRepository } from "../appointments/appointments.repository";
import { staffRepository } from "../staff/staff.repository";
import { servicesRepository } from "../services/services.repository";
import { notificationsService } from "../notifications/notifications.service";
import { membershipsRepository } from "../memberships/memberships.repository";
import { clientMembershipsService } from "../client-memberships/client-memberships.service";
import { sendPurchaseReceipt } from "./receipt-send.helper";
import { clientPackagesService } from "../client-packages/client-packages.service";
import { stockLedgerService } from "../inventory/stock-ledger.service";
import { formatSalonMoney } from "../../config/currency";
import { salonTranslator } from "../../config/i18n";

export const salesService = {

    async init(salonId: string): Promise<{ staff: any[]; services: any[] }> {
        const [staffResult, services] = await Promise.all([
            staffRepository.list(salonId, { limit: 500, is_active: true }),
            servicesRepository.listAll({ status: "active" }, salonId),
        ]);
        return { staff: staffResult.data, services };
    },

    async create(params: { requesterUserId: string; requesterRole?: string; body: CreateSaleBody }): Promise<{ sale: Sale; items: SaleItem[] }> {
        const { requesterUserId, body } = params;
        const rawSale = await salesRepository.create(body, requesterUserId);

        // Fetch enriched sale (with client_phone, client_phone_code, salon_name)
        const sale  = (await salesRepository.findById(rawSale.id)) ?? rawSale;
        const items = await salesRepository.findItemsBySaleId(sale.id);

        // Fire notification (fire-and-forget)
        const nt = await salonTranslator(sale.salon_id);
        notificationsService.create({
            salon_id: sale.salon_id,
            type:     "payment",
            appointment_id: sale.appointment_id ?? undefined,
            title:    nt("notify.newSale.title"),
            body:     `${(sale as any).client_name ?? nt("notify.walkIn")} — ${await formatSalonMoney(sale.salon_id, sale.total_amount ?? 0)}`,
            event_key: "newPayment",
        }).catch((err: any) => {
            logger.error("New sale notification failed", {
                saleId: sale.id,
                salonId: sale.salon_id,
                message: err?.message,
                stack: err?.stack,
                error: err,
            });
        });

        return { sale, items };
    },

    async getById(id: string): Promise<{ sale: Sale; items: SaleItem[] }> {
        const sale = await salesRepository.findById(id);
        if (!sale) throw new AppError(404, "Sale not found", "NOT_FOUND");
        const items = await salesRepository.findItemsBySaleId(id);
        return { sale, items };
    },

    async list(filters: {
        salon_id?: string; client_id?: string; status?: string; staff_id?: string;
        start_date?: string; end_date?: string; page?: number; limit?: number;
    }) {
        return salesRepository.list(filters);
    },

    async listItemsByStaff(
        salonId: string,
        staffId: string,
        filters: { item_type?: string; start_date?: string; end_date?: string; page?: number; limit?: number } = {}
    ) {
        return salesRepository.listItemsByStaff(salonId, staffId, filters);
    },

    async getDailySummary(salonId: string, date?: string): Promise<{ total: string; count: string }> {
        return salesRepository.getDailySummary(salonId, date);
    },

    async delete(id: string, requesterUserId: string | null = null): Promise<Sale> {
        const existing = await salesRepository.findById(id);
        if (!existing) throw new AppError(404, "Sale not found", "NOT_FOUND");
        await assertBillNotRefunded(existing.appointment_id, "deleted");
        await assertNotGiftCardBill(id);
        const deleted = await salesRepository.deleteById(id, requesterUserId);
        if (!deleted) throw new AppError(500, "Failed to delete sale", "INTERNAL_ERROR");
        logger.info("salesService.delete success", { saleId: id });
        return deleted;
    },

    async update(params: { id: string; requesterUserId: string; requesterRole?: string; patch: UpdateSaleBody }): Promise<{ sale: Sale; items: SaleItem[] }> {
        const { id, patch } = params;
        const existing = await salesRepository.findById(id);
        if (!existing) throw new AppError(404, "Sale not found", "NOT_FOUND");
        await assertBillNotRefunded(existing.appointment_id, "edited");
        await assertNotGiftCardBill(id);
        const sale = await salesRepository.update(id, patch, params.requesterUserId);
        const updatedItems = await salesRepository.findItemsBySaleId(id);

        // Reverse pending commissions/tips when a sale is cancelled or refunded
        if (patch.status && ["cancelled", "refunded"].includes(patch.status)) {
            commissionCalculationService.reverseForSale(id).catch(() => {});
            tipCalculationService.reverseForSale(id).catch(() => {});
        }

        return { sale, items: updatedItems };
    },

    async checkout(params: { id: string; requesterUserId: string; requesterRole?: string; body: CheckoutSaleBody }): Promise<Sale> {
        const { id, body } = params;
        const existing = await salesRepository.findById(id);
        if (!existing) throw new AppError(404, "Sale not found", "NOT_FOUND");
        if (existing.status !== "draft") throw new AppError(400, "Only draft sales can be checked out", "BAD_REQUEST");

        const rawSale = await salesRepository.checkout(id, {
            payment_method:    body.payment_method,
            payment_reference: body.payment_reference,
            status:            "completed",
        }, params.requesterUserId);

        // Fetch enriched sale (with client_phone, client_phone_code, salon_name)
        const sale  = (await salesRepository.findById(rawSale.id)) ?? rawSale;
        const items = await salesRepository.findItemsBySaleId(sale.id);

        let splitDetails: Record<string, number> | undefined = undefined;
        if (body.payment_method === "split" && body.payment_reference) {
            try {
                splitDetails = JSON.parse(body.payment_reference);
            } catch (e) {}
        }

        const saleDueAmount = Math.max(0, parseFloat(sale.total_amount) - body.amount_paid);

        try {
            await paymentsRepository.create({
                salon_id:       sale.salon_id,
                client_id:      sale.client_id      || undefined,
                appointment_id: sale.appointment_id || undefined,
                gross_amount:   parseFloat(sale.subtotal) || parseFloat(sale.total_amount),
                discount_amount: parseFloat(sale.discount_amount),
                net_amount:     parseFloat(sale.total_amount),
                paid_amount:    body.amount_paid,
                due_amount:     saleDueAmount,
                payment_method: body.payment_method,
                split_details:  splitDetails,
                // Was hardcoded 'completed' regardless of amount collected — a
                // Quick Sale checkout that only took a deposit (amount_paid <
                // total) recorded a payment claiming to be fully settled with a
                // nonzero due_amount still attached, which is self-contradictory
                // and undercounts what's actually still owed everywhere that
                // reads payments.status (e.g. Pending Payments). Same rule the
                // calendar checkout flow already uses.
                status:         saleDueAmount > 0 ? "partial" : "completed",
                notes:          `Payment for Sale ID: ${sale.id}`,
            });
        } catch (error) {
            logger.error("Failed to create payment record for sale:", { saleId: sale.id, salonId: sale.salon_id, error })
        }

        // Mark the linked appointment paid/partial based on whether this checkout
        // actually covered the full bill — a deposit-only checkout (amount_paid <
        // total) must not read as fully paid everywhere else (reports, client
        // history, dashboard) that now key off appointments.status directly.
        if (sale.appointment_id) {
            try {
                const apptStatus = saleDueAmount > 0 ? "partial" : "paid";
                await appointmentsRepository.updateStatus(sale.appointment_id, apptStatus);
            } catch (error) {
                logger.error("Failed to update appointment status after checkout:", { appointmentId: sale.appointment_id, error })
            }

            // ── Package redemption: this appointment may have been booked from a
            // package sale's schedule-at-purchase flow — deduct the one session it
            // was reserved for now that it's actually complete. No-op for any
            // appointment not created that way (see redeemForAppointmentIfScheduled).
            // appointments.service.ts's own checkout() already does this for its
            // two paths; this one — checkout initiated from the Sales/Quick Sale
            // side — was missing it entirely, so a package service completed this
            // way never consumed its session. Never blocks checkout on failure.
            await clientPackagesService
                .redeemForAppointmentIfScheduled(sale.salon_id, sale.appointment_id, "Staff")
                .catch((err: any) => logger.error("[client-packages] redemption on checkout failed:", err?.message ?? err));
        }

        // ── Commission Calculation (fire-and-forget — never blocks checkout) ──
        commissionCalculationService.calculateForSale({
            salonId:         sale.salon_id,
            saleId:          sale.id,
            appointmentId:   sale.appointment_id ?? null,
            fallbackStaffId: sale.staff_id       ?? null,
            items,
            // Commission follows what was actually collected: a deposit-only checkout earns on the deposit's
            // share of the bill, not on the whole of it (a walk-in sale has no appointment to read this from).
            paidRatio: parseFloat(sale.total_amount) > 0
                ? Math.min(1, Math.max(0, 1 - saleDueAmount / parseFloat(sale.total_amount)))
                : 1,
        }).catch(() => {}); // already safe internally, double-guard here
        tipCalculationService.earnForSale(sale.id, sale.salon_id).catch(() => {});

        // ── Stock Ledger: deduct retail product lines (fire-and-forget) ──────
        stockLedgerService.deductForSale({
            salonId:       sale.salon_id,
            branchId:      null,
            saleId:        sale.id,
            invoiceNumber: sale.invoice_number,
            createdBy:     params.requesterUserId,
            items:         items.map((i) => ({ item_type: i.item_type, item_id: i.item_id, quantity: Number(i.quantity) || 0 })),
        }).catch(() => {});

        // service_purchased / product_purchased (retired): used to fire one text
        // per item type present in a Quick Sale cart — fully redundant with the
        // bill_receipt PDF+text right below, which already itemizes everything
        // in the sale regardless of type. Removed rather than left dark; see
        // whatsapp-automation.types.ts for the event-type retirement.

        // ── WhatsApp: PDF purchase receipt ──────────────────────────────────
        if (sale.client_id && (sale as any).client_phone) {
            // PDF receipt as a WhatsApp document attachment — best-effort, only
            // deliverable within 24h of the customer's last message.
            sendPurchaseReceipt({
                salonId:     sale.salon_id,
                phone:       (sale as any).client_phone,
                countryCode: (sale as any).client_phone_code ?? null,
                clientId:    sale.client_id,
                clientName:  (sale as any).client_name ?? "Valued Customer",
                sale,
                items,
                appointment: null,
                paidAmount:  body.amount_paid,
                // total_amount is revenue (tip-exclusive); the client's actual bill —
                // and what's actually owed if underpaid — includes tip on top of it.
                dueAmount:   Math.max(0, parseFloat(sale.total_amount) + (parseFloat(sale.tip_amount) || 0) - body.amount_paid),
                couponCode:  null,
            }).catch(() => {});
        }

        // ── Auto-create client_memberships for membership items in this sale ────
        // Handles the QuickSale flow where there is no appointment
        if (sale.client_id) {
            const membershipItems = items.filter(
                (i) => i.item_type === "membership" && i.item_id,
            );
            for (const item of membershipItems) {
                const membershipId = item.item_id!;
                (async () => {
                    try {
                        const mem = await membershipsRepository.findById(membershipId, sale.salon_id);
                        if (!mem) return;
                        const totalSessions = mem.sessionType === "limited" ? (mem.numberOfSessions ?? 0) : 0;
                        const pricePaid = parseFloat(item.unit_price) * (item.quantity ?? 1);
                        await clientMembershipsService.autoCreateFromPayment(
                            sale.salon_id,
                            sale.client_id!,
                            membershipId,
                            item.name,
                            totalSessions,
                            pricePaid,
                            mem.colour,
                            undefined,
                            sale.appointment_id ?? undefined,
                            item.staff_id ?? sale.staff_id ?? undefined,
                            sale.id,
                        );
                    } catch (err: any) {
                        logger.warn("[sales/checkout] membership auto-create failed:", err?.message ?? err);
                    }
                })();
            }
        }

        return sale;
    },

    async exportSales(filters: {
        salon_id?: string;
        status?: string;
        date?: string;
        format: "csv" | "excel" | "pdf";
    }): Promise<{ buffer: Buffer; contentType: string; filename: string }> {
        const sales = await salesRepository.exportList({
            salon_id: filters.salon_id,
            status:   filters.status,
            date:     filters.date,
        });

        const dateLabel = filters.date ?? "all";
        const headers = ["ID", "Status", "Client ID", "Subtotal", "Discount", "Tip", "Tax", "Total", "Payment Method", "Created At"];
        const rows = sales.map(s => [
            s.id, s.status, s.client_id ?? "Walk-in",
            s.subtotal, s.discount_amount, s.tip_amount, s.tax_amount, s.total_amount,
            s.payment_method ?? "", new Date(s.created_at).toLocaleDateString("en-GB"),
        ]);

        // ── CSV ───────────────────────────────────────────────────────────────
        if (filters.format === "csv") {
            const csvLines = [headers.join(","), ...rows.map(r => r.join(","))];
            return {
                buffer:      Buffer.from(csvLines.join("\n"), "utf-8"),
                contentType: "text/csv",
                filename:    `sales_${dateLabel}.csv`,
            };
        }

        // ── Excel ─────────────────────────────────────────────────────────────
        if (filters.format === "excel") {
            const workbook = new ExcelJS.Workbook();
            const sheet = workbook.addWorksheet("Sales");
            sheet.addRow(headers).font = { bold: true };
            rows.forEach(r => sheet.addRow(r));
            sheet.columns.forEach(col => { col.width = 18; });

            const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
            return {
                buffer,
                contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                filename:    `sales_${dateLabel}.xlsx`,
            };
        }

        // ── PDF ───────────────────────────────────────────────────────────────
        return new Promise((resolve, reject) => {
            const doc = new PDFDocument({ margin: 50, size: "A4", layout: "landscape" });
            const chunks: Buffer[] = [];

            doc.on("data", (chunk: Buffer) => chunks.push(chunk));
            doc.on("end", () => resolve({
                buffer:      Buffer.concat(chunks),
                contentType: "application/pdf",
                filename:    `sales_${dateLabel}.pdf`,
            }));
            doc.on("error", reject);

            // Title
            doc.fontSize(18).font("Helvetica-Bold")
                .text("Daily Sales Report", { align: "center" });
            doc.fontSize(11).font("Helvetica")
                .text(`Date: ${filters.date ?? "All"}`, { align: "center" });
            doc.moveDown(1.5);

            // Column widths
            const colWidths  = [60, 70, 100, 60, 60, 40, 40, 60, 90, 90];
            const startX     = 50;
            const rowHeight  = 20;
            let y = doc.y;

            const drawRow = (cells: string[], isHeader = false) => {
                let x = startX;
                if (isHeader) {
                    doc.rect(x, y, colWidths.reduce((a, b) => a + b, 0), rowHeight).fill("#333333");
                    doc.fillColor("white").font("Helvetica-Bold").fontSize(8);
                } else {
                    doc.fillColor("black").font("Helvetica").fontSize(8);
                }
                cells.forEach((cell, i) => {
                    doc.text(String(cell), x + 3, y + 5, { width: colWidths[i] - 6, ellipsis: true, lineBreak: false });
                    x += colWidths[i];
                });
                y += rowHeight;
            };

            drawRow(headers, true);

            rows.forEach((row, idx) => {
                if (idx % 2 === 0) {
                    doc.rect(startX, y, colWidths.reduce((a, b) => a + b, 0), rowHeight).fill("#f5f5f5");
                }
                drawRow(row.map(String));
            });

            if (rows.length === 0) {
                doc.fillColor("#999999").font("Helvetica").fontSize(10)
                    .text("No sales records found for this date.", startX, y + 10, { align: "center" });
            }

            doc.end();
        });
    },
};
