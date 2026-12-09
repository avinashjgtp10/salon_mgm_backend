import { buildDescription, parseDownload } from "./activity-logs.rules";

const text = (method: string, url: string) => {
  const p = parseDownload(method, url);
  return p ? buildDescription(p, null) : null;
};

describe("parseDownload", () => {
  it("recognises server-built exports, with the file type from the path or the query", () => {
    expect(text("GET", "/api/v1/products/export/pdf")).toBe("Downloaded product file (PDF)");
    expect(text("GET", "/api/v1/clients/export?format=excel")).toBe("Downloaded client file (Excel)");
    expect(text("GET", "/api/v1/services/download/csv")).toBe("Downloaded service file (CSV)");
    expect(text("GET", "/api/v1/staff/commissions/export?month=2026-12")).toBe("Downloaded staff member file");
  });
  it("ignores ordinary reads, writes and untracked modules", () => {
    expect(parseDownload("GET", "/api/v1/clients")).toBeNull();
    expect(parseDownload("POST", "/api/v1/clients/export")).toBeNull();
    expect(parseDownload("GET", "/api/v1/reports/export")).toBeNull();
  });
});
