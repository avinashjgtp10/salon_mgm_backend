// The salon's default WhatsApp message for sending a coupon code (event `coupon_code`): approved by Meta once, then used
// by Offers > Coupons for campaigns and for sending a single coupon. Campaigns only send from the Marketing template list
// (wa_templates), so the approved message is copied there: one copy per salon.
import pool from "../../config/database";
import { AppError } from "../../middleware/error.middleware";
import { templatesRepository } from "../marketing/whatsapp/templates/templates.repository";
import { salonEventMessage } from "../whatsapp-automation/salon-event-message";
import { EVENT_VARIABLE_NAMES, toMetaNumberedBody } from "../whatsapp-automation/wa-automation-defaults";
import { waPurchaseTemplatesService } from "../whatsapp-automation/wa-purchase-templates.service";
import { whatsappAutomationRepository } from "../whatsapp-automation/whatsapp-automation.repository";

const EVENT = "coupon_code";
/** The names this event's approved templates are given (see submitForApproval): coupon_code_<salon>_<time>. */
const COPY_NAME = "^coupon_code_[0-9a-f]{8}_[0-9]+$";

const bad = (message: string) => new AppError(400, message, "VALIDATION_ERROR");

const status = (salonId: string) => salonEventMessage(salonId, EVENT);

/**
 * The wording with Meta's {{1}}, {{2}}… A campaign sends one value per placeholder it finds, so a number the salon wrote
 * twice is left as a placeholder only the first time.
 */
function campaignBody(namedBody: string): string {
    const seen = new Set<string>();
    return toMetaNumberedBody(namedBody, EVENT).replace(/\{\{(\d+)\}\}/g, (token, n: string) => {
        if (seen.has(n)) return `[${EVENT_VARIABLE_NAMES[EVENT][Number(n) - 1]}]`;
        seen.add(n);
        return token;
    });
}

export const couponMessage = {
    status,

    async submit(salonId: string) {
        if (!(await status(salonId)).connected) throw bad("Connect your WhatsApp in Marketing first");
        await waPurchaseTemplatesService.submitForApproval(salonId, EVENT);
        return status(salonId);
    },

    async sync(salonId: string) {
        await waPurchaseTemplatesService.syncStatus(salonId, EVENT);
        return status(salonId);
    },

    /** The Marketing template a campaign sends the default message with. */
    async campaignTemplate(salonId: string): Promise<{ template_id: string }> {
        const message = await status(salonId);
        if (!message.connected) throw bad("Connect your WhatsApp in Marketing first");
        if (message.status !== "APPROVED") throw bad("The Coupon Code message is not approved by Meta yet");
        if (!message.enabled) throw bad("Switch on the Coupon Code message in Message Settings");

        const live = (await whatsappAutomationRepository.findOrSeedSalonPurchaseTemplate(salonId, EVENT)) as any;
        const body = campaignBody(live.body_text);
        // New wording gets a new name at Meta; the same row is brought up to date, so the list never collects old copies.
        const { rows } = await pool.query(
            `UPDATE wa_templates SET name = $2, body_text = $3, language = $4, meta_template_id = $5, status = 'APPROVED'
              WHERE id = (SELECT id FROM wa_templates WHERE salon_id = $1 AND name ~ $6 ORDER BY created_at DESC LIMIT 1)
              RETURNING id`,
            [salonId, live.template_name, body, live.language, live.meta_template_id ?? null, COPY_NAME],
        );
        if (rows[0]) return { template_id: rows[0].id };

        const created = await templatesRepository.create(salonId, {
            name: live.template_name,
            category: live.category,
            language: live.language,
            header_type: "none",
            body_text: body,
            buttons: [],
            meta_template_id: live.meta_template_id ?? null,
            status: "APPROVED",
        } as any);
        return { template_id: created.id as string };
    },
};
