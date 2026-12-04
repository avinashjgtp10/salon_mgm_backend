// A message a feature cannot work without (Spin the Wheel's reward code, a gift card's code): it goes out from the salon's
// own number, so it has to be connected, approved by Meta and switched on.
import { configRepository } from "../marketing/whatsapp/config/config.repository";
import { waPurchaseTemplatesService } from "./wa-purchase-templates.service";
import { whatsappAutomationRepository } from "./whatsapp-automation.repository";
import type { AutomationEventType } from "./whatsapp-automation.types";

/** Sends the message for approval if it hasn't gone yet, and reports where it stands. */
export async function salonEventMessage(salonId: string, eventType: AutomationEventType) {
    let submitError: string | null = null;
    try {
        await waPurchaseTemplatesService.autoSubmit(salonId, eventType as any);
    } catch (err: any) {
        submitError = err?.message ?? "Could not send the message for approval";
    }
    const [config, template, enabled] = await Promise.all([
        configRepository.findBySalonId(salonId),
        whatsappAutomationRepository.findOrSeedSalonPurchaseTemplate(salonId, eventType as any),
        whatsappAutomationRepository.isSalonAutomationEnabled(salonId, eventType as any),
    ]);
    const row = template as any;
    const connected = !!(config?.phone_number_id && config?.access_token);
    return {
        connected,
        enabled,
        status: row.status as string,
        body_text: row.body_text as string,
        rejection_reason: (row.rejection_reason ?? null) as string | null,
        submit_error: submitError,
        ready: connected && enabled && row.status === "APPROVED",
    };
}
