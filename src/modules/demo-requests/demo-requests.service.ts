import { AppError } from "../../middleware/error.middleware";
import redis from "../../config/redis";
import { demoRequestsRepository } from "./demo-requests.repository";
import { curveleadService } from "./curvelead.service";
import { CreateDemoRequestBody, DemoRequestStatus } from "./demo-requests.types";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ALLOWED_STATUSES: DemoRequestStatus[] = ["new", "contacted", "converted", "closed", "lost", "unqualified"];

export const demoRequestsService = {
    async create(body: CreateDemoRequestBody) {
        const name = (body.name ?? "").trim();
        const email = (body.email ?? "").trim().toLowerCase();
        if (!name) throw new AppError(400, "Name is required", "VALIDATION_ERROR");
        if (!EMAIL_RE.test(email)) throw new AppError(400, "A valid email is required", "VALIDATION_ERROR");

        const emailVerified = await redis.get(`otp:email:verified:${email}`);
        if (emailVerified !== "1") {
            throw new AppError(
                403,
                "Email verification is required before requesting a demo",
                "EMAIL_VERIFICATION_REQUIRED",
            );
        }

        const demo = await demoRequestsRepository.create({
            name,
            email,
            phone: body.phone?.trim(),
            salonName: body.salonName?.trim(),
            city: body.city?.trim(),
            locationsCount: body.locationsCount?.trim(),
        });
        // Not awaited: the visitor shouldn't wait on the CRM (and it never throws)
        void curveleadService.sendDemoLead(demo);
        return demo;
    },

    async list(search?: string) {
        return demoRequestsRepository.list(search);
    },

    async updateStatus(id: string, status: string) {
        if (!ALLOWED_STATUSES.includes(status as DemoRequestStatus)) {
            throw new AppError(400, `status must be one of: ${ALLOWED_STATUSES.join(", ")}`, "VALIDATION_ERROR");
        }
        const updated = await demoRequestsRepository.updateStatus(id, status as DemoRequestStatus);
        if (!updated) throw new AppError(404, "Demo request not found", "NOT_FOUND");
        return updated;
    },
};
