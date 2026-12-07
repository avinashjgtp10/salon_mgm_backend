import fs from "fs";
import path from "path";

const sql = fs.readFileSync(path.join(__dirname, "../../../Migration/move_stock_permissions_to_stock_module.sql"), "utf8")
    .split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

describe("move_stock_permissions_to_stock_module.sql", () => {
    it("moves exactly the four Stock sections out of Warehouse", () => {
        expect(sql).toMatch(/SET module = 'Stock'/);
        expect(sql).toMatch(/module = 'Warehouse'/);
        for (const g of ["Product Inventory", "Consumable Inventory", "Product Audit", "Stock Ledger"]) expect(sql).toContain(`'${g}'`);
        expect(sql).not.toMatch(/'Suppliers'|'Orders'/);
    });

    it("only regroups: no keys, dependencies or grants are touched, so nobody gains or loses access", () => {
        expect(sql).not.toMatch(/\bkey\b\s*=|depends_on|DELETE|INSERT|role_permissions|staff_permissions|DROP/i);
        expect(sql.match(/\bUPDATE\b/gi)).toHaveLength(1);
    });
});
