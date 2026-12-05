import { buildDescription, labelFrom, parseActivity, toIPv4 } from "./activity-logs.rules";

describe("toIPv4", () => {
  it.each([
    ["::1", "127.0.0.1"],
    ["::ffff:192.168.1.20", "192.168.1.20"],
    ["203.0.113.7", "203.0.113.7"],
    ["2001:db8::5", "2001:db8::5"],
    [null, null],
  ])("%s -> %s", (input, expected) => {
    expect(toIPv4(input)).toBe(expected);
  });
});

const ID = "3f2b8c1a-1111-4222-8333-abcdefabcdef";

describe("parseActivity", () => {
  it.each([
    ["POST", "/api/v1/clients", "add", "client"],
    ["PATCH", `/api/v1/clients/${ID}`, "edit", "client"],
    ["PUT", `/api/v1/cash-management/expenses/${ID}`, "edit", "cash record expense"],
    ["PATCH", `/api/v1/staff/${ID}/role`, "update", "staff member role"],
    ["POST", `/api/v1/appointments/${ID}/cancel`, "update", "appointment"],
    ["DELETE", `/api/v1/services/${ID}`, "delete", "service"],
    ["POST", "/api/v1/appointments/bulk-delete", "delete", "appointment"],
    ["POST", `/api/v1/clients/${ID}/notes`, "add", "client note"],
  ])("%s %s -> %s %s", (method, url, action, noun) => {
    expect(parseActivity(method, url)).toMatchObject({ action, noun });
  });

  it.each([
    ["GET", "/api/v1/clients"],
    ["POST", "/api/v1/products/search"],
    ["POST", "/api/v1/coupons/validate"],
    ["POST", "/api/v1/auth/login"],
    ["POST", "/api/v1/notifications/read-all"],
    ["POST", "/api/v1/cash-management/send-summary-email"],
  ])("ignores %s %s", (method, url) => {
    expect(parseActivity(method, url)).toBeNull();
  });

  it("ignores the query string and keeps the record id", () => {
    expect(parseActivity("DELETE", `/api/v1/clients/${ID}?force=true`)).toMatchObject({ entityId: ID, isRecordUrl: true });
  });
});

describe("description and label", () => {
  it("builds a readable sentence", () => {
    expect(buildDescription(parseActivity("DELETE", `/api/v1/clients/${ID}`)!, "Priya Shah")).toBe('Deleted client "Priya Shah"');
    expect(buildDescription(parseActivity("POST", `/api/v1/appointments/${ID}/cancel`)!, null)).toBe("Updated appointment (cancel)");
  });

  it("reads only name-like fields", () => {
    expect(labelFrom({ first_name: "Priya", last_name: "Shah", password: "x" })).toBe("Priya Shah");
    expect(labelFrom({ password: "x", phone: "999" })).toBeNull();
  });
});
