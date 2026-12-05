import { shiftProblem } from "./blocked_times.shift";

const shift = (start_time: string | null, end_time: string | null, is_available = true) => ({ is_available, start_time, end_time });
const day = [shift("10:00", "19:00")];

describe("blocked time against the scheduled shift", () => {
  it("allows a block inside the shift, up to both edges", () => {
    expect(shiftProblem(day, "10:00", "19:00")).toBeNull();
    expect(shiftProblem(day, "13:00", "14:00")).toBeNull();
  });

  it("refuses a block starting before or ending after the shift", () => {
    expect(shiftProblem(day, "09:45", "11:00")).toContain("10:00 AM – 7:00 PM");
    expect(shiftProblem(day, "18:00", "19:15")).not.toBeNull();
  });

  it("refuses any block on a day off", () => {
    expect(shiftProblem([shift(null, null, false), shift("10:00", "19:00")], "11:00", "12:00")).toContain("day off");
  });

  it("uses the date's own shift before the weekly one", () => {
    expect(shiftProblem([shift("12:00", "15:00"), shift("10:00", "19:00")], "10:00", "11:00")).not.toBeNull();
  });

  it("keeps the shift when an unavailable row has hours", () => {
    expect(shiftProblem([shift("11:00", "12:00", false), shift("10:00", "19:00")], "13:00", "14:00")).toBeNull();
  });

  it("refuses nothing when no shift is set", () => {
    expect(shiftProblem([], "06:00", "07:00")).toBeNull();
  });

  it("handles a shift that ends past midnight", () => {
    const night = [shift("18:00", "02:00")];
    expect(shiftProblem(night, "20:00", "23:00")).toBeNull();
    expect(shiftProblem(night, "00:30", "01:30")).toBeNull();
    expect(shiftProblem(night, "12:00", "13:00")).not.toBeNull();
  });
});
