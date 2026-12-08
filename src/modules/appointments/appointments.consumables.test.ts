import { keptConsumables } from "./appointments.consumables";

const recorded: any[] = [
    { service_row_id: "row1", product_id: "p1", standard_qty: 10, actual_qty: 12, staff_id: "old", branch_id: "b1" },
    { service_row_id: "row2", product_id: "p2", standard_qty: 5, actual_qty: 5, staff_id: "old", branch_id: null },
];

describe("keptConsumables", () => {
    it("keeps the usage of rows that don't mention it, under their new staff member", () => {
        const kept = keptConsumables([{ id: "row1", staff_id: "new" } as any, { id: "row2" } as any], recorded, "b2");
        expect(kept).toEqual([
            { ...recorded[0], staff_id: "new" },
            { ...recorded[1], branch_id: "b2" },
        ]);
    });

    it("keeps nothing for a row that sends its own list, even an empty one, or that was removed", () => {
        expect(keptConsumables([{ id: "row1", consumables: [] } as any], recorded, null)).toEqual([]);
    });
});
