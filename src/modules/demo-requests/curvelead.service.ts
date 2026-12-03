import axios from "axios";
import logger from "../../config/logger";
import { DemoRequest } from "./demo-requests.types";

const DEFAULT_URL = "https://curvelead.com/api/integrations/ingest";
// Used when CURVELEAD_API_KEY is not set, so no server setup is needed.
const DEFAULT_API_KEY = "clk_6b02db6ba380999553d5d2b78a9c1f147143ea40adfdc5d2";
const TIMEOUT_MS = 8000;

export const curveleadService = {
    /**
     * Copies a landing-page demo enquiry into Curvelead as a lead. Never throws:
     * the enquiry is already saved here, so a CRM outage must not fail the form.
     * CURVELEAD_API_KEY, when set, replaces the built-in key.
     */
    async sendDemoLead(demo: DemoRequest): Promise<void> {
        const apiKey = process.env.CURVELEAD_API_KEY?.trim() || DEFAULT_API_KEY;

        const detail = [
            "Demo request",
            demo.salon_name && `Business: ${demo.salon_name}`,
            demo.city && `City: ${demo.city}`,
            demo.locations_count && `Locations: ${demo.locations_count}`,
        ].filter(Boolean).join(" | ");

        try {
            const { data } = await axios.post(
                process.env.CURVELEAD_API_URL?.trim() || DEFAULT_URL,
                {
                    name: demo.name,
                    phone: demo.phone ?? "",
                    ...(demo.email && { email: demo.email }), // optional on the form
                    source: "salonox_website",
                    source_detail: detail,
                },
                { headers: { "x-api-key": apiKey, "Content-Type": "application/json" }, timeout: TIMEOUT_MS },
            );
            logger.info("Curvelead lead created", { demoRequestId: demo.id, leadId: data?.id });
        } catch (err: any) {
            // Only these fields: the full axios error carries the API key and the lead's contact details
            logger.error("Curvelead lead failed", {
                demoRequestId: demo.id,
                status: err?.response?.status,
                reason: err?.response?.data?.message ?? err?.message,
            });
        }
    },
};
