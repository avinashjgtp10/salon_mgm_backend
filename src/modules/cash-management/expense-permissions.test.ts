// Expense routes must be controlled by the Expense module's own permission keys.

jest.mock("./cash-management.controller", () => ({ cashManagementController: new Proxy({}, { get: () => jest.fn() }) }));
jest.mock("../../middleware/auth.middleware", () => ({ authMiddleware: jest.fn() }));
jest.mock("../../middleware/moduleLock.middleware", () => ({ requireModule: () => jest.fn() }));
jest.mock("../../middleware/role.middleware", () => ({ roleMiddleware: () => jest.fn() }));
jest.mock("../../middleware/salon.middleware", () => ({ requireSalon: jest.fn() }));
jest.mock("../../middleware/permission.middleware", () => ({
    requirePermission: (key: string) => Object.assign(jest.fn(), { permKey: key }),
}));

import router from "./cash-management.routes";

const permissionsOf = (method: string, path: string): string[] => {
    const layer = (router as any).stack.find((l: any) => l.route?.path === path && l.route.methods[method]);
    return layer.route.stack.map((s: any) => s.handle.permKey).filter(Boolean);
};

describe("expense route permissions", () => {
    it.each([
        ["get", "/expenses", "view_expenses"],
        ["get", "/expenses/overview", "view_expenses"],
        ["post", "/expenses", "create_expenses"],
        ["put", "/expenses/:id", "edit_expenses"],
        ["delete", "/expenses/:id", "delete_expenses"],
    ])("%s %s requires only %s", (method, path, key) => {
        expect(permissionsOf(method, path)).toEqual([key]);
    });
});
