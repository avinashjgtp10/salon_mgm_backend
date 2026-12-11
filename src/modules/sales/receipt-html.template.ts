import { Sale, SaleItem, TipBreakdownEntry } from "./sales.types";
import { formatSalonPhones } from "../salons/salon-phones";
import { DEFAULT_SALON_TIMEZONE } from "../../config/salonTimezone";
import { formatBillMoney, dateLocale } from "../../config/currency";
import { languageDateLocale, languageDir, normalizeLanguage } from "../../config/language";
import { translator } from "../../config/i18n";
import { TaxBreakdownEntry } from "../payments/payments.types";
import config from "../../config/env";
import { docTaxLabels } from "../../config/taxLabels";

// Ported from the dashboard's ViewBillModal.tsx `printReceipt()` — same visual
// invoice staff see when they print/save a bill from the Calendar, adapted
// from the frontend's Booking-shaped data to the backend's Sale/SaleItem/
// Payment records. Kept in parity deliberately: every field the calendar
// print shows (referral code/earnings, active packages/memberships,
// itemized tax, wallet/points/credit redemption lines, package-covered
// handling, round-off, per-staff tip) is rendered here too, from the same
// already-computed figures the calendar reads — this never recomputes
// pricing itself, it only renders numbers the caller already trusts.
export function buildReceiptHtml(params: {
    salon: {
        business_name: string;
        logo_url: string | null;
        email: string | null;
        phone: string | null;
        additional_phones?: string[] | null;
        website_url: string | null;
        gst_number: string | null;
        timezone?: string | null;
        currency?: string | null;
        country?: string | null;
        /** salons.language — the language the receipt is written in. */
        language?: string | null;
    };
    salonAddress: string | null;
    client: {
        name: string;
        phone: string | null;
        email: string | null;
        gst_number?: string | null;
        referral_code?: string | null;
        referral_earnings?: number | null;
    };
    activePackages?: Array<{ packageName: string; remaining: number; total: number }>;
    activeMemberships?: Array<{ membershipName: string; expiresAt: string | null }>;
    sale: Sale;
    items: SaleItem[];
    staffNames: Record<string, string>;
    appointment: {
        id: string;
        scheduledAt: string;
        durationMinutes: number;
        /** Set only for a Home Service. */
        homeServiceTravelMinutes?: number | null;
        status: string;
        notes: string | null;
    } | null;
    paidAmount: number;
    dueAmount: number;
    couponCode: string | null;
    taxBreakdown?: TaxBreakdownEntry[] | null;
    membershipWalletUsed?: number;
    membershipDiscountUsed?: number;
    ewalletUsed?: number;
    rewardPointsValue?: number;
    referralCreditUsed?: number;
    packageCoveredAmount?: number;
    /** "a4" (default) = the full A4 invoice used for WhatsApp / downloaded PDFs; "narrow" = the 80mm thermal-style receipt. */
    layout?: "narrow" | "a4";
}): string {
    const {
        salon, salonAddress, client, sale, items, staffNames, appointment, paidAmount, dueAmount, couponCode,
        activePackages = [], activeMemberships = [],
    } = params;

    const findStaffName = (id: string | null) => (id && staffNames[id]) || "";

    const lang = normalizeLanguage(salon.language);
    const tr = translator(lang);
    const dir = languageDir(lang);
    // A language other than English writes dates in that language; English keeps the currency's format.
    const dLoc = languageDateLocale(lang) ?? dateLocale(salon.currency);

    const salonName = salon.business_name || tr("receipt.salonFallback");
    const salonPhone = formatSalonPhones(salon);   // main number + additional business numbers
    const salonEmail = salon.email || "";
    const salonWebsite = salon.website_url || "";
    const gst = salon.gst_number || "";
    // Puppeteer renders this via page.setContent() (no navigation, so no base
    // URL to resolve a relative src against) — and runs on this same backend
    // process, so localhost is always reachable here regardless of whether a
    // public tunnel/LAN address is up. A legacy row still holding an old
    // absolute URL (ngrok/S3) is left as-is.
    const rawLogoUrl = salon.logo_url || "";
    const logoUrl = rawLogoUrl.startsWith("/")
        ? `http://localhost:${config.port}${rawLogoUrl}`
        : rawLogoUrl;

    // Puppeteer runs on the backend server, which isn't guaranteed to be in
    // IST (commonly UTC on cloud hosts) — unlike the Calendar print, which
    // runs in the salon owner's own (India-based) browser and gets IST for
    // free from the system clock. Every date/time below pins timeZone:
    // "Asia/Kolkata" explicitly so the WhatsApp PDF always shows the same
    // wall-clock time as the Calendar one, regardless of the server's TZ.
    const taxL = docTaxLabels(salon.country);
    const IST = salon.timezone || DEFAULT_SALON_TIMEZONE;
    const now = new Date();
    const printDate = now.toLocaleDateString(dLoc, { timeZone: IST, year: "numeric", month: "long", day: "numeric" });
    const printTime = now.toLocaleTimeString(dLoc, { timeZone: IST, hour: "2-digit", minute: "2-digit" });
    const invoiceNo = sale.invoice_number ?? tr("receipt.notBilled");

    const formatTime12 = (iso: string) =>
        new Date(iso).toLocaleTimeString(dLoc, { timeZone: IST, hour: "2-digit", minute: "2-digit", hour12: true });

    const apptDate = appointment
        ? new Date(appointment.scheduledAt).toLocaleDateString(dLoc, { timeZone: IST, year: "numeric", month: "long", day: "numeric" })
        : "—";
    const apptStartTime = appointment ? formatTime12(appointment.scheduledAt) : null;
    const apptTime = appointment
        ? `${formatTime12(appointment.scheduledAt)} – ${formatTime12(new Date(new Date(appointment.scheduledAt).getTime() + appointment.durationMinutes * 60000).toISOString())}`
        : "—";

    const staffLeaveTime = appointment?.homeServiceTravelMinutes
        ? formatTime12(new Date(new Date(appointment.scheduledAt).getTime() - appointment.homeServiceTravelMinutes * 60000).toISOString())
        : "";

    const rawPs = dueAmount > 0 ? "Partial" : "Paid";
    const PAY_COLOR: Record<string, string> = { Paid: "#15803d", Partial: "#7c3aed", Unpaid: "#b45309" };
    const PAY_BG: Record<string, string> = { Paid: "#dcfce7", Partial: "#ede9fe", Unpaid: "#fef3c7" };
    const payColor = PAY_COLOR[rawPs] ?? "#b45309";
    const payBg = PAY_BG[rawPs] ?? "#fef3c7";
    const payStatusText = tr(`receipt.status.${rawPs.toLowerCase()}`);

    const allStaffIds = Array.from(new Set(items.map((i) => i.staff_id).filter(Boolean))) as string[];
    const allStaffDisplay = allStaffIds.map((id) => findStaffName(id)).filter(Boolean).join(", ") || "—";

    // Every amount on the printed page goes through this — the previous
    // version of this file never prepended a currency symbol at all, so
    // every figure on the WhatsApp-sent PDF read as a bare number.
    const fmt = (n: number) => formatBillMoney(n, salon.currency);

    // A package-covered visit collects no new money (the package's price was
    // already booked as revenue at purchase time) — same isPackagePaid
    // detection the calendar print uses, so a session paid entirely from a
    // package's included sessions prints "Package Covered" and zeroes the
    // bill here too, instead of showing the full price as newly charged.
    const packageCoveredAmt = Number(params.packageCoveredAmount ?? 0);
    const isPackagePaid = packageCoveredAmt > 0;

    const TYPE_LABEL: Record<string, string> = {
        service: "Service",
        product: "Product",
        membership: "Membership",
        package: "Package",
        gift_card: "Gift Card",
        quick: "Quick Sale",
    };
    // TYPE_LABEL stays English (it keys BADGE below); what is printed goes through typeText.
    const TYPE_KEY: Record<string, string> = { service: "service", product: "product", membership: "membership", package: "package", gift_card: "giftCard", quick: "quick" };
    const typeText = (rawType: string, fallback: string) => (TYPE_KEY[rawType] ? tr(`receipt.type.${TYPE_KEY[rawType]}`) : fallback);
    const BADGE: Record<string, [string, string]> = {
        Service: ["#ede9fe", "#5b21b6"],
        Product: ["#dbeafe", "#1d4ed8"],
        Membership: ["#dcfce7", "#15803d"],
        "Gift Card": ["#fef3c7", "#92400e"],
        "Quick Sale": ["#f3f4f6", "#374151"],
    };

    const taxBreakdown = params.taxBreakdown ?? [];
    const taxLabel = taxBreakdown.length > 0
        ? taxBreakdown.map((t) => `${t.name} ${t.rate}%`).join(" + ")
        : tr("receipt.tax");

    // Running sum of every row's gross (tax-inclusive) amount, read back by
    // the "Items Total" footer — same reconciliation the calendar print does,
    // instead of the previous version's footer which just repeated the
    // overall subtotal/grand-total regardless of what the rows actually add
    // up to.
    let grossItemsTotal = 0;
    const allItemRows = items
        .map((item, idx) => {
            const type = TYPE_LABEL[item.item_type] ?? item.item_type;
            const [badgeBg, badgeColor] = BADGE[type] ?? ["#f3f4f6", "#374151"];
            const rowBg = idx % 2 === 0 ? "#f9fafb" : "#ffffff";
            const discount = Number(item.discount_amount) || 0;
            const rowTax = Number(item.tax_amount) || 0;
            const total = isPackagePaid ? 0 : Number(item.total_price) || 0;
            const grossAmount = total + rowTax;
            grossItemsTotal += grossAmount;
            return `
    <tr style="background:${rowBg};-webkit-print-color-adjust:exact;print-color-adjust:exact">
      <td style="padding:8px 8px;border:1px solid #e5e7eb;text-align:center;color:#6b7280;font-size:11px">${idx + 1}</td>
      <td style="padding:8px 10px;border:1px solid #e5e7eb;font-weight:600;color:#111827;font-size:12px">${item.name}</td>
      <td style="padding:8px 8px;border:1px solid #e5e7eb;text-align:center">
        <span style="display:inline-block;font-size:9px;font-weight:700;padding:2px 6px;border-radius:3px;background:${badgeBg};color:${badgeColor};letter-spacing:0.3px;text-transform:uppercase;-webkit-print-color-adjust:exact;print-color-adjust:exact">${typeText(item.item_type, type)}</span>
      </td>
      <td style="padding:8px 8px;border:1px solid #e5e7eb;text-align:center;font-size:11px;color:#374151">${findStaffName(item.staff_id) || "—"}</td>
      <td style="padding:8px 8px;border:1px solid #e5e7eb;text-align:center;font-size:11px;color:#374151">${apptStartTime || "—"}</td>
      <td style="padding:8px 8px;border:1px solid #e5e7eb;text-align:center;font-size:12px;color:#111827">${item.quantity}</td>
      <td style="padding:8px 8px;border:1px solid #e5e7eb;text-align:right;font-size:12px;color:#111827">${fmt(Number(item.unit_price))}</td>
      <td style="padding:8px 8px;border:1px solid #e5e7eb;text-align:right;font-size:12px;color:${discount > 0 ? "#dc2626" : "#9ca3af"}">${discount > 0 ? `−${fmt(discount)}` : "—"}</td>
      <td style="padding:8px 8px;border:1px solid #e5e7eb;text-align:right;font-size:11px;color:#374151">
        ${rowTax > 0 ? `${fmt(rowTax)}<div style="font-size:9px;color:#9ca3af;margin-top:1px">${taxLabel}</div>` : "—"}
      </td>
      <td style="padding:8px 10px;border:1px solid #e5e7eb;text-align:right;font-weight:700;font-size:12px;color:#111827">${fmt(grossAmount)}</td>
    </tr>`;
        })
        .join("");

    const sumRow = (label: string, value: string, bold = false, color = "#111827", borderDouble = false) =>
        `<tr>
      <td style="padding:6px 12px;font-size:12px;font-weight:${bold ? 700 : 500};color:${color};border:1px solid #e5e7eb;${borderDouble ? "border-top:2px solid #111827;" : ""}">${label}</td>
      <td style="padding:6px 12px;text-align:right;font-size:12px;font-weight:${bold ? 700 : 500};color:${color};border:1px solid #e5e7eb;${borderDouble ? "border-top:2px solid #111827;" : ""}">${value}</td>
    </tr>`;

    // ── Payment summary ───────────────────────────────────────────────────────
    const itemsCatalogTotal = items.reduce((s, i) => s + (Number(i.unit_price) || 0) * (Number(i.quantity) || 1), 0);
    const itemsNetTotal = items.reduce((s, i) => s + (Number(i.total_price) || 0), 0);
    const itemDiscountAmt = Math.max(0, itemsCatalogTotal - itemsNetTotal);

    const subtotalAmt = Number(sale.subtotal) || 0;
    const manualDisc = Number(sale.manual_discount_amount) || 0;
    const couponDisc = Number(sale.coupon_discount_amount) || 0;
    const resolvedCouponCode = couponCode || sale.coupon_code || "";
    const referralDisc = Number(sale.referral_discount_amount) || 0;
    const membershipDiscountAmt = Number(params.membershipDiscountUsed ?? 0);
    const exCharges = Number(sale.ex_charges) || 0;
    const travelCharge = Number(sale.travel_charge) || 0;
    // On a home visit the services' subtotal is the "Home Service Price"; with products or packages on the bill it stays "Subtotal".
    const subtotalKey = travelCharge > 0 && items.every((i) => String(i.item_type) === "service")
        ? "receipt.homeServicePrice" : "receipt.subtotal";
    const tipAmt = Number(sale.tip_amount) || 0;
    const tipBreakdown: TipBreakdownEntry[] = sale.tip_breakdown ?? [];
    const membershipWalletUsedAmt = Number(params.membershipWalletUsed ?? 0);
    const ewalletUsedAmt = Number(params.ewalletUsed ?? 0);
    const rewardPointsValuePaid = Number(params.rewardPointsValue ?? 0);
    const referralCreditUsedAmt = Number(params.referralCreditUsed ?? 0);

    const exclusiveTaxTotal = taxBreakdown.length > 0
        ? taxBreakdown.filter((t) => !t.inclusive && t.amount > 0).reduce((s, t) => s + t.amount, 0)
        : Number(sale.tax_amount) || 0;

    // sale.total_amount is the revenue figure (tip-exclusive — matches every
    // dashboard/report reading of this same column). The printed Grand Total
    // is what the client actually paid, so tip is added back on here only,
    // display-side.
    const grandTotal = isPackagePaid ? 0 : (Number(sale.total_amount) || 0) + tipAmt;

    // Same waterfall identity totalsUtils.ts/the calendar print uses,
    // flattened into one pass — every term here is a figure already computed
    // by the caller (never re-derived), so this is purely a display
    // reconciliation, not a re-run of pricing logic.
    const rawGrandTotal = subtotalAmt - couponDisc - membershipDiscountAmt - packageCoveredAmt + exclusiveTaxTotal
        + travelCharge - manualDisc + exCharges + tipAmt - referralDisc
        - membershipWalletUsedAmt - ewalletUsedAmt - rewardPointsValuePaid - referralCreditUsedAmt;
    const roundOff = grandTotal - rawGrandTotal;

    // A split payment stores its real per-method breakdown as JSON in
    // sales.payment_reference — {"Cash":600,"UPI":660}, written by
    // normalizePaymentMethod() in transactions/payment-method.util.ts. Keys
    // can also be "Package"/"Membership"/"eWallet" when those covered part of
    // the bill.
    const METHOD_LABELS: Record<string, string> = {
        cash: "Cash", card: "Card", upi: "UPI", wallet: "E-Wallet", ewallet: "E-Wallet",
        gift_card: "Gift Card", package: "Package", membership: "Membership",
        pos_machine: "Payment Machine",
    };
    // prettyMethod keeps English labels (split legs are told apart by them); methodText is what is printed.
    const METHOD_KEY: Record<string, string> = { Cash: "cash", Card: "card", UPI: "upi", "E-Wallet": "ewallet", "Gift Card": "giftCard", Package: "package", Membership: "membership", "Payment Machine": "posMachine" };
    const methodText = (label: string) => (METHOD_KEY[label] ? tr(`receipt.method.${METHOD_KEY[label]}`) : label);
    const prettyMethod = (raw: string) =>
        METHOD_LABELS[raw.trim().toLowerCase()]
        ?? raw.trim().replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

    // Per-payment-method breakdown, real-money legs only — mirrors the
    // frontend's paymentUtils.ts getPaymentMethodBreakdown() so the WhatsApp
    // PDF and the dashboard side panel can never show different figures for
    // the same booking. eWallet is deliberately excluded: paidAmount already
    // excludes it too (it's a pre-payment credit tracked by its own separate
    // "eWallet Used" deduction line above), so these legs always sum to
    // exactly paidAmount.
    const splitLegs: Array<{ label: string; amount: number }> = (() => {
        if ((sale.payment_method ?? "").trim().toLowerCase() === "split") {
            try {
                const parsed = JSON.parse(sale.payment_reference ?? "") as Record<string, unknown>;
                if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                    const legs = Object.entries(parsed)
                        .map(([key, value]) => ({ label: prettyMethod(key), amount: Number(value) || 0 }))
                        .filter((leg) => leg.amount > 0 && leg.label.toLowerCase() !== "e-wallet");
                    if (legs.length > 0) return legs;
                }
            } catch {
                // falls through to the single-method case below
            }
        }
        // Plain single-method payment (or a "split" record whose reference
        // didn't parse) — the one real method is only known from
        // payment_method, paired with the actual amount paid.
        const method = (sale.payment_method ?? "").trim().toLowerCase();
        if (method && !["package", "split", "ewallet", "wallet"].includes(method) && paidAmount > 0) {
            return [{ label: prettyMethod(method), amount: paidAmount }];
        }
        return [];
    })();

    const summaryRows = [
        itemDiscountAmt > 0 ? sumRow(tr("receipt.itemsTotal"), fmt(itemsCatalogTotal)) : "",
        itemDiscountAmt > 0 ? sumRow(tr("receipt.itemDiscount"), `−${fmt(itemDiscountAmt)}`, false, "#dc2626") : "",
        subtotalAmt > 0 ? sumRow(tr(subtotalKey), fmt(subtotalAmt)) : "",
        travelCharge > 0 ? sumRow(tr("receipt.homeServiceTravel"), `+${fmt(travelCharge)}`) : "",
        couponDisc > 0 ? sumRow(resolvedCouponCode ? tr("receipt.couponWith", { code: resolvedCouponCode }) : tr("receipt.coupon"), `−${fmt(couponDisc)}`, false, "#dc2626") : "",
        packageCoveredAmt > 0 ? sumRow(tr("receipt.packageCovered"), `−${fmt(packageCoveredAmt)}`, false, "#7c3aed") : "",
        membershipDiscountAmt > 0 ? sumRow(tr("receipt.membershipDiscount"), `−${fmt(membershipDiscountAmt)}`, false, "#dc2626") : "",
        // Itemized per-tax lines (CGST/SGST/etc.) + a "Total Tax" subtotal when
        // the caller provided a real breakdown; falls back to the single
        // blended "Tax" line (sale.tax_amount) when it didn't — same fallback
        // the calendar print itself uses for a bill saved before per-tax
        // breakdown existed.
        ...(taxBreakdown.length > 0
            ? [
                ...taxBreakdown
                    .filter((t) => t.amount > 0)
                    .map((t) => sumRow(`${t.name} ${t.rate}%${t.inclusive ? ` ${tr("receipt.incl")}` : ""}`, `${t.inclusive ? "" : "+"}${fmt(t.amount)}`)),
                sumRow(tr("receipt.totalTax"), fmt(taxBreakdown.reduce((s, t) => s + (t.amount > 0 ? t.amount : 0), 0))),
            ]
            : [exclusiveTaxTotal > 0 ? sumRow(tr("receipt.tax"), `+${fmt(exclusiveTaxTotal)}`) : ""]),
        exCharges > 0 ? sumRow(tr("receipt.extraCharges"), `+${fmt(exCharges)}`) : "",
        manualDisc > 0 ? sumRow(tr("receipt.billDiscount"), `−${fmt(manualDisc)}`, false, "#dc2626") : "",
        referralDisc > 0 ? sumRow(tr("receipt.referralDiscount"), `−${fmt(referralDisc)}`, false, "#dc2626") : "",
        rewardPointsValuePaid > 0 ? sumRow(tr("receipt.rewardPointsUsed"), `−${fmt(rewardPointsValuePaid)}`, false, "#7c3aed") : "",
        membershipWalletUsedAmt > 0 ? sumRow(tr("receipt.membershipWalletUsed"), `−${fmt(membershipWalletUsedAmt)}`, false, "#15803d") : "",
        ewalletUsedAmt > 0 ? sumRow(tr("receipt.ewalletUsed"), `−${fmt(ewalletUsedAmt)}`, false, "#2563eb") : "",
        referralCreditUsedAmt > 0 ? sumRow(tr("receipt.referralCreditUsed"), `−${fmt(referralCreditUsedAmt)}`, false, "#0891b2") : "",
        !isPackagePaid && Math.abs(roundOff) >= 0.005
            ? sumRow(tr("receipt.roundOff"), `${roundOff >= 0 ? "+" : "−"}${fmt(Math.abs(roundOff))}`)
            : "",
        sumRow(tr("receipt.grandTotal"), fmt(grandTotal), true, "#111827", true),
        sumRow(tr("receipt.amountToPay"), fmt(grandTotal), true, "#111827"),
        tipAmt > 0 ? sumRow(tr("receipt.staffTipIncluded"), fmt(tipAmt), false, "#6b7280") : "",
        tipAmt > 0 ? tipBreakdown.map((t) => sumRow(`&nbsp;&nbsp;&nbsp;${t.staff_name}`, fmt(Number(t.amount) || 0), false, "#9ca3af")).join("") : "",
        splitLegs.length > 0
            ? splitLegs.map((leg) => sumRow(tr("receipt.paidVia", { method: methodText(leg.label) }), fmt(leg.amount), false, "#111827")).join("")
            : "",
        paidAmount > 0
            ? sumRow(splitLegs.length > 1 ? tr("receipt.totalAmountPaid") : tr("receipt.amountPaid"), fmt(paidAmount), false, "#15803d")
            : "",
        dueAmount > 0 ? sumRow(tr("receipt.balanceDue"), fmt(dueAmount), true, "#dc2626") : "",
    ]
        .filter(Boolean)
        .join("");

    const infoCell = (label: string, value: string) =>
        `<div style="margin-bottom:10px">
      <div style="font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:0.5px;color:#6b7280;margin-bottom:2px">${label}</div>
      <div style="font-size:12px;font-weight:600;color:#111827;line-height:1.4">${value || "—"}</div>
    </div>`;

    const fmtDate = (raw: string | null) => {
        if (!raw) return "";
        const d = new Date(raw);
        return isNaN(d.getTime()) ? "" : d.toLocaleDateString(dLoc, { timeZone: IST, year: "numeric", month: "short", day: "2-digit" });
    };
    const primaryMembershipName = activeMemberships[0]?.membershipName || "";
    const clientGst = client.gst_number || "";
    const referralCode = client.referral_code || null;
    const referralEarnings = client.referral_earnings ?? null;

    // Mirrors the few rules that name a side; rows built with flex/grid/table follow dir="rtl" by themselves.
    const RTL_A4_CSS = [
        "html[dir=rtl] .inv-title-block,html[dir=rtl] .inv-footer-right{text-align:left}",
        "html[dir=rtl] .inv-meta-table td{text-align:left;padding:2px 16px 2px 0}",
        "html[dir=rtl] .inv-meta-table td:first-child{text-align:right;padding-right:0}",
        "html[dir=rtl] .inv-info-col+.inv-info-col{border-left:0;border-right:1px solid #e5e7eb}",
        "html[dir=rtl] table.inv-table thead th:nth-child(2){text-align:right}",
    ].join("\n");

    const a4Html = `<!DOCTYPE html>
<html lang="${lang}" dir="${dir}">
<head>
<meta charset="UTF-8">
<title>${tr("receipt.titleInvoice", { no: String(invoiceNo), name: salonName })}</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:'Segoe UI',Helvetica,Arial,sans-serif;font-size:12px;color:#111827;background:#fff}
  .page{width:210mm;min-height:297mm;background:#ffffff;display:flex;flex-direction:column}

  .inv-topbar{display:flex;justify-content:space-between;align-items:flex-start;padding:28px 32px 20px;border-bottom:2px solid #111827}
  .inv-logo{width:68px;height:68px;border-radius:8px;object-fit:cover;border:1px solid #e5e7eb;flex-shrink:0}
  .inv-logo-placeholder{width:68px;height:68px;border-radius:8px;background:#f3f4f6;border:1px solid #e5e7eb;display:flex;align-items:center;justify-content:center;font-size:26px;font-weight:800;color:#374151;flex-shrink:0}
  .inv-salon-block{display:flex;align-items:flex-start;gap:14px}
  .inv-salon-name{font-size:20px;font-weight:800;color:#111827;letter-spacing:-0.3px;margin-bottom:4px}
  .inv-salon-meta{font-size:10.5px;color:#6b7280;line-height:1.8;max-width:360px}
  .inv-salon-meta span{display:block;word-break:break-word}
  .inv-title-block{text-align:right;flex-shrink:0}
  .inv-title-word{font-size:26px;font-weight:800;color:#111827;text-transform:uppercase;letter-spacing:2px;line-height:1}
  .inv-meta-table{margin-top:10px;font-size:11px;color:#374151;border-collapse:collapse}
  .inv-meta-table td{padding:2px 0 2px 16px;text-align:right}
  .inv-meta-table td:first-child{color:#6b7280;font-weight:600;text-transform:uppercase;font-size:9.5px;letter-spacing:0.4px;padding-left:0;text-align:left}

  .inv-info{display:grid;grid-template-columns:1fr 1fr;border-bottom:1px solid #e5e7eb}
  .inv-info-col{padding:16px 32px}
  .inv-info-col+.inv-info-col{border-left:1px solid #e5e7eb}
  .inv-section-label{font-size:9px;font-weight:800;text-transform:uppercase;letter-spacing:1px;color:#111827;background:#f3f4f6;display:inline-block;padding:2px 8px;border-radius:3px;margin-bottom:12px}
  .inv-info-grid{display:grid;grid-template-columns:1fr;gap:0}

  .pay-badge{display:inline-block;padding:2px 10px;border-radius:20px;font-size:10px;font-weight:700;letter-spacing:0.3px;text-transform:uppercase;border:1px solid currentColor}

  .inv-table-section{padding:0 32px 20px}
  .inv-section-header{font-size:9px;font-weight:800;text-transform:uppercase;letter-spacing:1px;color:#111827;margin:18px 0 10px;padding-bottom:5px;border-bottom:2px solid #111827}
  table.inv-table{width:100%;border-collapse:collapse;font-size:11.5px}
  table.inv-table thead th{padding:8px 10px;background:#f9fafb;color:#111827;font-size:9.5px;font-weight:700;letter-spacing:0.4px;text-transform:uppercase;border:1px solid #d1d5db;white-space:nowrap}
  table.inv-table thead th:nth-child(1){text-align:center;width:36px}
  table.inv-table thead th:nth-child(2){text-align:left}
  table.inv-table thead th:nth-child(3){text-align:center}
  table.inv-table thead th:nth-child(4){text-align:center}
  table.inv-table thead th:nth-child(5){text-align:center}
  table.inv-table thead th:nth-child(6){text-align:center;width:36px}
  table.inv-table thead th:nth-child(7){text-align:right}
  table.inv-table thead th:nth-child(8){text-align:right}
  table.inv-table thead th:nth-child(9){text-align:right}
  table.inv-table tbody td{border:1px solid #e5e7eb}
  table.inv-table tfoot td{padding:8px 12px;font-size:11.5px;font-weight:700;color:#111827;border:1px solid #d1d5db;background:#f9fafb}

  .inv-bottom{display:grid;grid-template-columns:1fr auto;gap:32px;padding:0 32px 24px;align-items:start}
  .inv-notes{font-size:11px;color:#374151;line-height:1.7;border:1px solid #e5e7eb;border-radius:4px;padding:10px 14px}
  .inv-notes-title{font-size:9px;font-weight:800;text-transform:uppercase;letter-spacing:0.8px;color:#374151;margin-bottom:5px}
  .inv-summary-table{width:240px;border-collapse:collapse}
  .inv-summary-table td{padding:6px 12px;font-size:12px;border:1px solid #e5e7eb;color:#111827}

  .inv-footer{margin-top:auto;border-top:2px solid #111827;padding:16px 32px 18px;display:flex;justify-content:space-between;align-items:center;gap:16px}
  .inv-footer-left{font-size:12px;color:#111827}
  .inv-footer-left strong{font-size:13px;font-weight:800}
  .inv-footer-right{font-size:10px;color:#6b7280;text-align:right;line-height:1.8}
${dir === "rtl" ? RTL_A4_CSS : ""}
</style>
</head>
<body>
<div class="page">
  <div class="inv-topbar">
    <div class="inv-salon-block">
      ${logoUrl
        ? `<img class="inv-logo" src="${logoUrl}" alt="${salonName}">`
        : `<div class="inv-logo-placeholder">${salonName.charAt(0).toUpperCase()}</div>`}
      <div>
        <div class="inv-salon-name">${salonName}</div>
        <div class="inv-salon-meta">
          ${salonAddress ? `<span>${salonAddress}</span>` : ""}
          ${salonPhone ? `<span>${tr("receipt.phoneAbbr", { phone: salonPhone })}</span>` : ""}
          ${salonEmail ? `<span>${salonEmail}</span>` : ""}
          ${salonWebsite ? `<span>${salonWebsite}</span>` : ""}
          ${gst ? `<span>${taxL.taxIdLabel}: ${gst}</span>` : ""}
        </div>
      </div>
    </div>
    <div class="inv-title-block">
      <div class="inv-title-word">${taxL.isVat && gst ? tr("receipt.taxInvoice") : tr("receipt.invoice")}</div>
      <table class="inv-meta-table">
        <tr><td>${tr("receipt.invoiceNo")}</td><td><strong>${invoiceNo}</strong></td></tr>
        ${appointment ? `<tr><td>${tr("receipt.bookingNo")}</td><td>${appointment.id.slice(0, 8).toUpperCase()}</td></tr>` : ""}
        <tr><td>${tr("receipt.date")}</td><td>${printDate}</td></tr>
        <tr><td>${tr("receipt.time")}</td><td>${printTime}</td></tr>
      </table>
    </div>
  </div>

  <div class="inv-info">
    <div class="inv-info-col">
      <div class="inv-section-label">${tr("receipt.billTo")}</div>
      <div class="inv-info-grid">
        ${infoCell(tr("receipt.name"), client.name || tr("receipt.walkIn"))}
        ${infoCell(tr("receipt.phone"), client.phone || "—")}
        ${infoCell(tr("receipt.email"), client.email || "—")}
        ${clientGst ? infoCell(taxL.clientTaxIdLabel, clientGst) : ""}
        ${primaryMembershipName ? infoCell(tr("receipt.membership"), primaryMembershipName) : ""}
        ${referralCode ? infoCell(tr("receipt.yourReferralCode"), referralCode) : ""}
        ${referralEarnings !== null ? infoCell(tr("receipt.referralEarnings"), fmt(Number(referralEarnings))) : ""}
      </div>
    </div>
    <div class="inv-info-col">
      <div class="inv-section-label">${tr("receipt.apptDetails")}</div>
      <div class="inv-info-grid">
        ${infoCell(tr("receipt.date"), apptDate)}
        ${infoCell(tr("receipt.time"), apptTime)}
        ${staffLeaveTime ? infoCell(tr("receipt.staffLeaveBy"), staffLeaveTime) : ""}
        ${infoCell(tr("receipt.staff"), allStaffDisplay)}
        ${infoCell(tr("receipt.paymentMethod"), splitLegs.length > 0
            ? splitLegs.map((leg) => methodText(leg.label)).join(" + ").toUpperCase()
            : lang === "en"
                ? (sale.payment_method ?? "—").toUpperCase()
                : (sale.payment_method ? methodText(prettyMethod(String(sale.payment_method))) : "—"))}
        ${infoCell(tr("receipt.bookingStatus"), appointment?.status ?? "Completed")}
        ${infoCell(tr("receipt.paymentStatus"), `<span class="pay-badge" style="background:${payBg};color:${payColor}">${payStatusText}</span>`)}
      </div>
    </div>
  </div>

  <div class="inv-table-section">
    <div class="inv-section-header">${tr("receipt.servicesItems")}</div>
    <table class="inv-table">
      <thead>
        <tr>
          <th>#</th><th>${tr("receipt.col.itemName")}</th><th>${tr("receipt.col.type")}</th><th>${tr("receipt.col.staff")}</th><th>${tr("receipt.col.time")}</th><th>${tr("receipt.col.qty")}</th><th>${tr("receipt.col.rate")}</th><th>${tr("receipt.col.disc")}</th><th>${tr("receipt.col.tax")}</th><th>${tr("receipt.col.amount")}</th>
        </tr>
      </thead>
      <tbody>
        ${allItemRows || `<tr><td colspan="10" style="text-align:center;padding:20px;color:#9ca3af;border:1px solid #e5e7eb">${tr("receipt.noItems")}</td></tr>`}
      </tbody>
      <tfoot>
        <tr>
          <td colspan="9" style="text-align:right;padding:8px 12px;font-size:11px;color:#374151">${tr("receipt.itemsTotal")}</td>
          <td style="text-align:right;padding:8px 12px;font-weight:700;color:#111827">${fmt(grossItemsTotal)}</td>
        </tr>
      </tfoot>
    </table>
  </div>

  <div class="inv-bottom">
    <div>
      ${appointment?.notes ? `<div class="inv-notes"><div class="inv-notes-title">${tr("receipt.notes")}</div>${appointment.notes}</div>` : ""}
      ${activePackages.length > 0 ? `<div class="inv-notes" style="margin-top:8px"><div class="inv-notes-title">${tr("receipt.activePackages")}</div>${activePackages.map((p) => tr("receipt.sessionsLeft", { name: p.packageName, remaining: p.remaining, total: p.total })).join("<br>")}</div>` : ""}
      ${activeMemberships.length > 0 ? `<div class="inv-notes" style="margin-top:8px"><div class="inv-notes-title">${tr("receipt.activeMemberships")}</div>${activeMemberships.map((m) => `${m.membershipName}${m.expiresAt ? ` — ${tr("receipt.expires", { date: fmtDate(m.expiresAt) })}` : ""}`).join("<br>")}</div>` : ""}
    </div>
    <div>
      <div style="font-size:9px;font-weight:800;text-transform:uppercase;letter-spacing:0.8px;color:#111827;margin-bottom:8px;padding-bottom:5px;border-bottom:2px solid #111827">${tr("receipt.paymentSummary")}</div>
      <table class="inv-summary-table">
        <tbody>${summaryRows}</tbody>
      </table>
    </div>
  </div>

  <div class="inv-footer">
    <div class="inv-footer-left">
      <strong>${tr("receipt.thankYouFor", { name: salonName })}</strong><br>
      <span style="font-size:11px;color:#6b7280">${tr("receipt.lookForward")}</span>
    </div>
    <div class="inv-footer-right">
      ${tr("receipt.computerGenerated")}<br>
      ${tr("receipt.noSignature")}<br>
      <strong style="color:#374151;font-size:11px">${tr("receipt.poweredBy")}</strong>
    </div>
  </div>
</div>
</body>
</html>`;

    // The A4 invoice is the bill. The 80mm thermal-style layout is only for a caller that asks for it.
    if (params.layout !== "narrow") return a4Html;

    // ── Narrow receipt (80mm) ─────────────────────────────────────────────────
    // Same figures as the A4 invoice above (nothing is recomputed), laid out as a compact receipt: centered
    // salon header, Invoice/Date/Client/Phone/Payment Method rows, ITEM / QTY / AMOUNT with the item type and
    // its staff under each line, Subtotal and the other adjustments, a bold TOTAL between solid rules, what was
    // paid, and Thank You. The page height is measured in the browser (fit script) so the PDF is exactly as long
    // as the receipt — no blank A4 below it.
    const esc = (v: unknown) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const receiptDate = new Date(appointment ? appointment.scheduledAt : now)
        .toLocaleDateString("en-GB", { timeZone: IST, day: "2-digit", month: "2-digit", year: "numeric" })
        .replace(/\//g, "-");
    const methodLabel = splitLegs.length > 0
        ? splitLegs.map((leg) => methodText(leg.label)).join(" + ")
        : (sale.payment_method ? methodText(prettyMethod(String(sale.payment_method))) : "");
    const kvRow = (label: string, value: string) =>
        value ? `<div class="kv"><span>${esc(label)}</span><span>${esc(value)}</span></div>` : "";

    const itemRows = items.map((item) => {
        const rawType = String(item.item_type ?? "");
        const typeLabel = TYPE_LABEL[rawType] ?? rawType.replace(/_/g, " ").replace(/^w/, (c) => c.toUpperCase());
        const staff = findStaffName(item.staff_id);
        const lineAmount = isPackagePaid ? 0 : Number(item.total_price) || 0;
        return `<tr>
      <td class="nm">${esc(item.name)}<div class="mt"><span class="ty">${esc(typeText(rawType, typeLabel))}</span>${staff ? ` · <b>${esc(tr("receipt.staffName", { name: staff }))}</b>` : ""}</div></td>
      <td class="qt">${esc(item.quantity)}</td>
      <td class="am">${fmt(lineAmount)}</td>
    </tr>`;
    }).join("");

    const lines: Array<{ label: string; value: string }> = [];
    const addLine = (label: string, value: string) => lines.push({ label, value });
    if (itemDiscountAmt > 0) addLine(tr("receipt.itemDiscount"), `−${fmt(itemDiscountAmt)}`);
    if (subtotalAmt > 0) addLine(tr(subtotalKey), fmt(subtotalAmt));
    if (travelCharge > 0) addLine(tr("receipt.homeServiceTravel"), `+${fmt(travelCharge)}`);
    if (couponDisc > 0) addLine(resolvedCouponCode ? tr("receipt.couponWith", { code: resolvedCouponCode }) : tr("receipt.coupon"), `−${fmt(couponDisc)}`);
    if (packageCoveredAmt > 0) addLine(tr("receipt.packageCovered"), `−${fmt(packageCoveredAmt)}`);
    if (membershipDiscountAmt > 0) addLine(tr("receipt.membershipDiscount"), `−${fmt(membershipDiscountAmt)}`);
    if (taxBreakdown.length > 0) {
        taxBreakdown.filter((t) => t.amount > 0).forEach((t) =>
            addLine(`${t.name} ${t.rate}%${t.inclusive ? ` ${tr("receipt.incl")}` : ""}`, `${t.inclusive ? "" : "+"}${fmt(t.amount)}`));
    } else if (exclusiveTaxTotal > 0) {
        addLine(tr("receipt.tax"), `+${fmt(exclusiveTaxTotal)}`);
    }
    if (exCharges > 0) addLine(tr("receipt.extraCharges"), `+${fmt(exCharges)}`);
    if (manualDisc > 0) addLine(tr("receipt.billDiscount"), `−${fmt(manualDisc)}`);
    if (referralDisc > 0) addLine(tr("receipt.referralDiscount"), `−${fmt(referralDisc)}`);
    if (rewardPointsValuePaid > 0) addLine(tr("receipt.rewardPointsUsed"), `−${fmt(rewardPointsValuePaid)}`);
    if (membershipWalletUsedAmt > 0) addLine(tr("receipt.membershipWalletUsed"), `−${fmt(membershipWalletUsedAmt)}`);
    if (ewalletUsedAmt > 0) addLine(tr("receipt.ewalletUsed"), `−${fmt(ewalletUsedAmt)}`);
    if (referralCreditUsedAmt > 0) addLine(tr("receipt.referralCreditUsed"), `−${fmt(referralCreditUsedAmt)}`);
    if (!isPackagePaid && Math.abs(roundOff) >= 0.005) addLine(tr("receipt.roundOff"), `${roundOff >= 0 ? "+" : "−"}${fmt(Math.abs(roundOff))}`);
    if (tipAmt > 0) addLine(tr("receipt.staffTipIncl"), fmt(tipAmt));

    const paidLines: Array<{ label: string; value: string }> = [];
    if (splitLegs.length > 1) splitLegs.forEach((leg) => paidLines.push({ label: tr("receipt.paidVia", { method: methodText(leg.label) }), value: fmt(leg.amount) }));
    if (paidAmount > 0) paidLines.push({ label: splitLegs.length > 1 ? tr("receipt.totalPaid") : tr("receipt.paid"), value: fmt(paidAmount) });
    if (dueAmount > 0) paidLines.push({ label: tr("receipt.balanceDue"), value: fmt(dueAmount) });

    const metaLines = [salonAddress, salonPhone ? tr("receipt.phoneAbbr", { phone: salonPhone }) : "", gst ? `${taxL.taxIdLabel}: ${gst}` : ""]
        .filter(Boolean).map((l) => `<div>${esc(l)}</div>`).join("");
    const rows2 = (rows: Array<{ label: string; value: string }>) =>
        rows.map((r) => `<div class="kv"><span>${esc(r.label)}</span><span>${esc(r.value)}</span></div>`).join("");

    const RTL_NARROW_CSS = [
        "html[dir=rtl] .kv span:last-child{text-align:left}",
        "html[dir=rtl] table.items th{text-align:right}",
        "html[dir=rtl] table.items th.am,html[dir=rtl] table.items td.am{text-align:left}",
    ].join("\n");

    return `<!DOCTYPE html>
<html lang="${lang}" dir="${dir}">
<head>
<meta charset="UTF-8">
<title>${esc(tr("receipt.titleReceipt", { no: String(invoiceNo), name: salonName }))}</title>
<style id="page-style">@page{size:80mm 297mm;margin:4mm}</style>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:Inter,'Segoe UI',Helvetica,Arial,sans-serif;font-size:11px;color:#000;background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .page{width:72mm}
  .c{text-align:center}
  .logo{max-width:20mm;max-height:20mm;width:auto;height:auto;display:block;margin:0 auto 4px;object-fit:contain}
  .salon{font-size:19px;font-weight:800;line-height:1.2;margin-bottom:3px}
  .meta{font-size:10px;line-height:1.5}
  .rule{border:0;border-top:1px dashed #000;margin:9px 0}
  .kv{display:flex;justify-content:space-between;gap:8px;font-size:11.5px;line-height:1.75}
  .kv span:last-child{text-align:right}
  table.items{width:100%;border-collapse:collapse}
  table.items th{text-align:left;font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:.3px;padding:0 0 4px;border-bottom:1.5px solid #000}
  table.items th.qt,table.items td.qt{width:14%;text-align:center}
  table.items th.am,table.items td.am{width:30%;text-align:right;white-space:nowrap}
  table.items td{padding:7px 0 2px;vertical-align:top;font-size:12px;line-height:1.35}
  table.items td.nm{word-break:break-word}
  .mt{font-size:9.5px;color:#555;margin-top:1px}
  .mt b{color:#222}
  .total{display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:19px;font-weight:800;border-top:2px solid #000;border-bottom:2px solid #000;padding:6px 0;margin:8px 0}
  .thanks{font-size:11.5px;margin-top:2px}
${dir === "rtl" ? RTL_NARROW_CSS : ""}
</style>
</head>
<body>
<div class="page">
  <div class="c">
    ${logoUrl ? `<img class="logo" src="${esc(logoUrl)}" alt="">` : ""}
    <div class="salon">${esc(salonName)}</div>
    <div class="meta">${metaLines}</div>
  </div>
  <hr class="rule">
  ${kvRow(tr("receipt.invoice"), String(invoiceNo))}
  ${kvRow(tr("receipt.date"), receiptDate)}
  ${staffLeaveTime ? kvRow(tr("receipt.time"), apptStartTime ?? "") + kvRow(tr("receipt.staffLeaveBy"), staffLeaveTime) : ""}
  ${kvRow(tr("receipt.client"), client.name || tr("receipt.walkIn"))}
  ${kvRow(tr("receipt.phone"), client.phone || "")}
  ${kvRow(tr("receipt.paymentMethod"), methodLabel)}
  <hr class="rule">
  <table class="items">
    <thead><tr><th>${tr("receipt.col.item")}</th><th class="qt">${tr("receipt.col.qty")}</th><th class="am">${tr("receipt.col.amount")}</th></tr></thead>
    <tbody>${itemRows || `<tr><td colspan="3" class="c">${tr("receipt.noItems")}</td></tr>`}</tbody>
  </table>
  <hr class="rule">
  ${rows2(lines)}
  <div class="total"><span>${tr("receipt.total")}</span><span>${fmt(grandTotal)}</span></div>
  ${rows2(paidLines)}
  <hr class="rule">
  <div class="c thanks">${tr("receipt.thanks")}</div>
</div>
<script>(function(){
  function fit(){
    var el=document.querySelector('.page'), st=document.getElementById('page-style');
    if(!el||!st) return;
    var h=el.offsetHeight; if(!h) return;
    // CSS px are 1/96in, so this is exact; +8mm is the 4mm @page margin top and bottom, +1mm guards a hairline spill.
    var mm=Math.ceil(h*25.4/96)+9;
    st.textContent='@page{size:80mm '+mm+'mm;margin:4mm}';
  }
  fit();
  window.addEventListener('load',fit);
})();</script>
</body>
</html>`;
}
