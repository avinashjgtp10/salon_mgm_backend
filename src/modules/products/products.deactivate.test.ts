// A consumable used by a service can't be deactivated. Uses fakes for the repository: it checks the rule, not the SQL.
const repo = {
    findById: jest.fn(), countAssignedServices: jest.fn(), findByBarcode: jest.fn(async () => null),
    findByNameBrandCategory: jest.fn(async () => null), update: jest.fn(async (_id: string, patch: any) => ({ id: "p1", ...patch })),
};
jest.mock("./products.repository", () => ({ productsRepository: repo, productPhotosRepository: {}, brandsRepository: {} }));
jest.mock("../../config/database", () => ({ __esModule: true, default: { query: jest.fn() } }));

import { productsService } from "./products.service";

const run = (patch: object) => productsService.update({ productId: "p1", requesterUserId: "u1", salonId: "s1", patch } as any);

beforeEach(() => {
    jest.clearAllMocks();
    repo.findById.mockResolvedValue({ id: "p1", name: "Gel", is_active: true, barcode: null, brand_id: null, category_id: null });
});

describe("deactivating a product", () => {
    it("is refused while a service uses it, and nothing is saved", async () => {
        repo.countAssignedServices.mockResolvedValue(2);
        await expect(run({ is_active: false })).rejects.toMatchObject({ statusCode: 409, code: "PRODUCT_ASSIGNED_TO_SERVICE" });
        expect(repo.update).not.toHaveBeenCalled();
    });

    it("works when no service uses it", async () => {
        repo.countAssignedServices.mockResolvedValue(0);
        await run({ is_active: false });
        expect(repo.update).toHaveBeenCalled();
    });

    it("does not check anything for other edits, or when switching on", async () => {
        await run({ name: "Gel 2" });
        await run({ is_active: true });
        expect(repo.countAssignedServices).not.toHaveBeenCalled();
    });
});
