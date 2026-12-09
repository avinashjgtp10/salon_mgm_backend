// Online Booking > Meta Pixel: what may be saved, and what a public booking page is given.
import { validateUpsertMetaPixel } from "./marketplace.validator";
import { bookingsRepository } from "../bookings/bookings.repository";
import pool from "../../config/database";

jest.mock("../../config/database", () => ({ __esModule: true, default: { query: jest.fn() } }));

const query = (pool as unknown as { query: jest.Mock }).query;

const run = (body: unknown) => {
    const req = { body } as any;
    const next = jest.fn();
    validateUpsertMetaPixel(req, {} as any, next);
    return { body: req.body, error: next.mock.calls[0][0] };
};

const settings = { meta_pixel_id: "123456789012345", meta_pixel_enabled: true, meta_pixel_require_consent: true };

describe("validateUpsertMetaPixel", () => {
    it("accepts a numeric ID and trims it", () => {
        const { body, error } = run({ ...settings, meta_pixel_id: "  123456789012345 " });
        expect(error).toBeUndefined();
        expect(body).toEqual(settings);
    });

    it("drops anything else in the body, such as another salon's id", () => {
        expect(run({ ...settings, salon_id: "someone-else" }).body).toEqual(settings);
    });

    it("stores a blank ID as null when tracking is off", () => {
        const { body, error } = run({ ...settings, meta_pixel_id: "", meta_pixel_enabled: false });
        expect(error).toBeUndefined();
        expect(body.meta_pixel_id).toBeNull();
    });

    it.each([
        ["a pasted code snippet", "<script>fbq('init','123456789012345')</script>"],
        ["letters", "12345abcde12345"],
        ["too few digits", "12345"],
        ["too many digits", "123456789012345678901"],
        ["a number instead of text", 123456789012345],
    ])("refuses %s", (_label, id) => {
        expect(run({ ...settings, meta_pixel_id: id }).error).toMatchObject({ statusCode: 400 });
    });

    it("refuses to turn tracking on without an ID", () => {
        expect(run({ ...settings, meta_pixel_id: null }).error).toMatchObject({ statusCode: 400 });
    });

    it.each(["meta_pixel_enabled", "meta_pixel_require_consent"])("requires %s to be true or false", (key) => {
        expect(run({ ...settings, [key]: "yes" }).error).toMatchObject({ statusCode: 400 });
    });
});

describe("findMetaPixel (public booking page)", () => {
    const row = (over: Record<string, unknown> = {}) => ({ rows: [{ ...settings, ...over }] });

    it("returns the Pixel of the salon asked for", async () => {
        query.mockResolvedValueOnce(row());
        await expect(bookingsRepository.findMetaPixel("salon-a")).resolves.toEqual({ id: settings.meta_pixel_id, require_consent: true });
        expect(query.mock.calls[0][1]).toEqual(["salon-a"]);
    });

    it("asks for consent unless the salon explicitly switched that off", async () => {
        query.mockResolvedValueOnce(row({ meta_pixel_require_consent: false }));
        await expect(bookingsRepository.findMetaPixel("salon-a")).resolves.toMatchObject({ require_consent: false });
    });

    it.each([
        ["tracking is off", row({ meta_pixel_enabled: false })],
        ["the stored ID is not a number", row({ meta_pixel_id: "abc" })],
        ["there is no profile row", { rows: [] }],
    ])("returns null when %s", async (_label, result) => {
        query.mockResolvedValueOnce(result);
        await expect(bookingsRepository.findMetaPixel("salon-a")).resolves.toBeNull();
    });

    it("returns null while the migration has not been run", async () => {
        query.mockRejectedValueOnce(Object.assign(new Error("undefined column"), { code: "42703" }));
        await expect(bookingsRepository.findMetaPixel("salon-a")).resolves.toBeNull();
    });
});
