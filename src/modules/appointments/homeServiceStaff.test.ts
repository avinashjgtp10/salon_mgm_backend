import { staffChanges } from "./homeServiceStaff";

const visit = (...services: { staff_id?: string; co_staff_ids?: string[] }[]) =>
    ({ staff_id: services[0]?.staff_id, services });

describe("home service staff changes", () => {
    it("finds who was replaced and who took over", () => {
        expect(staffChanges(visit({ staff_id: "a" }), visit({ staff_id: "b" }))).toEqual({ removed: ["a"], added: ["b"] });
    });

    it("notices a change on a later service", () => {
        expect(staffChanges(visit({ staff_id: "a" }, { staff_id: "b" }), visit({ staff_id: "a" }, { staff_id: "c" })))
            .toEqual({ removed: ["b"], added: ["c"] });
    });

    it("notices an extra staff member being removed from a shared service", () => {
        expect(staffChanges(visit({ staff_id: "a", co_staff_ids: ["b"] }), visit({ staff_id: "a", co_staff_ids: [] })))
            .toEqual({ removed: ["b"], added: [] });
    });

    it("does not report someone who only moved to another service", () => {
        expect(staffChanges(visit({ staff_id: "a" }, { staff_id: "b" }), visit({ staff_id: "b" }, { staff_id: "a" })))
            .toEqual({ removed: [], added: [] });
    });

    it("uses the appointment's staff member when no service names one", () => {
        expect(staffChanges({ staff_id: "a", services: [] }, { staff_id: "b", services: [] }))
            .toEqual({ removed: ["a"], added: ["b"] });
    });
});
