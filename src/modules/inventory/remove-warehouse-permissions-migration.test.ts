import fs from "fs";
import path from "path";

const sql = fs.readFileSync(path.join(__dirname, "../../../Migration/remove_unused_warehouse_permission_keys.sql"), "utf8")
    .split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

const REMOVED = ["view_order", "add_product", "download_product_inventory_pdf", "download_product_inventory_excel",
    "download_product_inventory_csv", "delete_stock_ledger"];
// Still checked by a live route or screen: removing any of these would lock someone out or break a flow.
const STILL_IN_USE = ["edit_stock_ledger", "view_stock_ledger", "stock_ledger_adjustment", "view_inventory", "manage_inventory",
    "stock_adjustment", "view_product_inventory", "adjust_product_stock", "view_product_stock_history", "edit_product",
    "delete_product", "view_orders", "receive_order"];

describe("remove_unused_warehouse_permission_keys.sql", () => {
    it("removes each unused key from the catalog and from every grant", () => {
        for (const k of REMOVED) expect(sql).toContain(`'${k}'`);
        for (const table of ["role_permissions", "staff_permission_overrides", "permissions"]) {
            expect(sql).toMatch(new RegExp(`DELETE FROM ${table}`));
        }
    });

    it("leaves every key a live route still checks", () => {
        for (const k of STILL_IN_USE) expect(sql).not.toContain(`'${k}'`);
    });

    it("runs in one transaction", () => {
        expect(sql).toMatch(/^\s*BEGIN;/m);
        expect(sql).toMatch(/^\s*COMMIT;/m);
    });

    it("the DELETE /stock-ledger/:id route and its permission are gone from the code", () => {
        const routes = fs.readFileSync(path.join(__dirname, "inventory.routes.ts"), "utf8");
        expect(routes).not.toContain("delete_stock_ledger");
        expect(routes).not.toMatch(/router\.delete\(\s*"\/stock-ledger/);
    });
});
