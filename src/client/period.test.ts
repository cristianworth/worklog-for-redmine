import { describe, expect, it } from "vitest";
import {
  dateOrderStorageKey,
  dateRange,
  workdayRange,
  newestFirst,
  orderDates,
  parseStoredDateOrder,
  restoreDateOrder,
  endDate,
  localDate,
  restorePeriod,
  restoreHiddenDates,
  changeEndMode,
  normalizePeriod,
  planShowPending,
} from "./period";

describe("calendar period", () => {
  it("orders workdays descending or ascending without mutating the input array", () => {
    const canonical = ["2026-10-28", "2026-10-26", "2026-10-30"];
    const snapshot = [...canonical];
    expect(orderDates(canonical, "desc")).toEqual([
      "2026-10-30",
      "2026-10-28",
      "2026-10-26",
    ]);
    expect(orderDates(canonical, "asc")).toEqual([
      "2026-10-26",
      "2026-10-28",
      "2026-10-30",
    ]);
    expect(canonical).toEqual(snapshot);
  });
  it("restores only valid date sort orders and falls back safely to desc", () => {
    expect(dateOrderStorageKey).toBe("worklog.dateOrder");
    expect(restoreDateOrder("desc")).toBe("desc");
    expect(restoreDateOrder("asc")).toBe("asc");
    for (const invalid of [null, undefined, "", "oldest", "newest", 42, {}, []]) {
      expect(restoreDateOrder(invalid)).toBe("desc");
    }
    expect(parseStoredDateOrder(JSON.stringify("asc"))).toBe("asc");
    expect(parseStoredDateOrder(JSON.stringify("desc"))).toBe("desc");
    expect(parseStoredDateOrder("asc")).toBe("asc");
    expect(parseStoredDateOrder("desc")).toBe("desc");
    for (const raw of [null, "", "oldest", "42", "{invalid-json", "null"]) {
      expect(parseStoredDateOrder(raw)).toBe("desc");
    }
  });
  it("restores distinct valid hidden dates without hiding other Fridays", () => {
    const hidden = restoreHiddenDates(["2026-11-20", "2026-11-20", "2026-02-30", 7]);
    expect(hidden).toEqual(["2026-11-20"]);
    expect(workdayRange("2026-11-13", "2026-11-20").filter((date) => !hidden.includes(date))).toContain("2026-11-13");
    expect(restoreHiddenDates(null)).toEqual([]);
  });
  it("displays weekdays across month boundaries and omits weekend-only periods", () => {
    expect(workdayRange("2026-10-23", "2026-10-26")).toEqual(["2026-10-23", "2026-10-26"]);
    expect(workdayRange("2026-10-24", "2026-10-25")).toEqual([]);
    expect(workdayRange("2026-10-30", "2026-11-03")).toEqual(["2026-10-30", "2026-11-02", "2026-11-03"]);
    expect(workdayRange("2026-10-26", "2026-10-26")).toEqual(["2026-10-26"]);
    expect(() => workdayRange("2026-10-26", "2026-10-23")).toThrow();
  });
  it("shows the most recent workday first without changing the original range", () => {
    const dates = workdayRange("2026-10-30", "2026-11-03");
    expect(newestFirst(dates)).toEqual(["2026-11-03", "2026-11-02", "2026-10-30"]);
    expect(dates).toEqual(["2026-10-30", "2026-11-02", "2026-11-03"]);
    expect(newestFirst(workdayRange("2026-10-24", "2026-10-25"))).toEqual([]);
  });
  it("includes both Wednesdays and the weekend without a fixed workweek", () => {
    expect(dateRange("2026-10-14", "2026-10-21")).toEqual([
      "2026-10-14",
      "2026-10-15",
      "2026-10-16",
      "2026-10-17",
      "2026-10-18",
      "2026-10-19",
      "2026-10-20",
      "2026-10-21",
    ]);
    expect(dateRange("2026-10-21", "2026-10-21")).toEqual(["2026-10-21"]);
    expect(dateRange("2024-02-28", "2024-03-01")).toEqual([
      "2024-02-28",
      "2024-02-29",
      "2024-03-01",
    ]);
    expect(() => dateRange("2026-10-22", "2026-10-21")).toThrow();
  });
  it("keeps the chosen start and follows today after reopening", () => {
    const stored = { from: "2026-10-14", to: "2026-10-21", endMode: "today" };
    const now = new Date(2026, 9, 22, 0, 5);
    const restored = restorePeriod(stored, now);
    expect(restored.from).toBe("2026-10-14");
    expect(restored.endMode).toBe("today");
    expect(localDate(now)).toBe("2026-10-22");
    expect(endDate(restored, localDate(now))).toBe("2026-10-22");
    expect(endDate({ ...restored, endMode: "fixed" }, localDate(now))).toBe(
      "2026-10-22",
    );
  });
  it("recovers from malformed or impossible saved preferences", () => {
    const now = new Date(2026, 9, 22, 12);
    expect(
      restorePeriod({ from: "oops", to: "2026-10-22", endMode: "fixed" }, now),
    ).toEqual({ from: "2026-10-16", to: "2026-10-22", endMode: "today" });
  });
});

describe("predictable end-mode transitions", () => {
  it("normalizes an old hidden end date without changing the chosen start", () => {
    const restored = restorePeriod(
      { from: "2026-10-14", to: "2000-01-06", endMode: "today" },
      new Date(2026, 9, 22),
    );
    expect(restored).toEqual({
      from: "2026-10-14",
      to: "2026-10-22",
      endMode: "today",
    });
    expect(changeEndMode(restored, "fixed", "2026-10-22").to).toBe(
      "2026-10-22",
    );
  });
  it("freezes the visible current date when switching off today after midnight", () => {
    const old = {
      from: "2026-10-14",
      to: "2026-10-22",
      endMode: "today" as const,
    };
    expect(changeEndMode(old, "fixed", "2026-10-23")).toEqual({
      from: old.from,
      to: "2026-10-23",
      endMode: "fixed",
    });
  });
  it("preserves a fixed historical period explicitly selected by the user", () => {
    const fixed = {
      from: "2000-01-05",
      to: "2000-01-06",
      endMode: "fixed" as const,
    };
    expect(restorePeriod(fixed, new Date(2026, 9, 22))).toEqual(fixed);
    expect(normalizePeriod(fixed, "2026-10-22")).toEqual(fixed);
    expect(changeEndMode(fixed, "today", "2026-10-22").to).toBe("2026-10-22");
  });
  it.each([
    { from: "", to: "2026-10-22", endMode: "fixed" },
    { from: "2026-10-21", to: "", endMode: "fixed" },
    { from: "2026-10-23", to: "2026-10-22", endMode: "fixed" },
    { from: "2026-02-30", to: "2026-10-22", endMode: "today" },
  ])("rejects an unfinished or invalid automatic-query period %j", (period) => {
    expect(() =>
      normalizePeriod(
        period as Parameters<typeof normalizePeriod>[0],
        "2026-10-22",
      ),
    ).toThrow();
  });
  it("plans dirty-day reveal without mutating hiddenDates and targets a visible heading", () => {
    const hidden = ["2026-10-20"];
    const snapshot = [...hidden];
    const descPlan = planShowPending(["2026-10-22", "2026-10-20"], hidden, "desc");
    expect(descPlan).toEqual({
      period: { from: "2026-10-20", to: "2026-10-22", endMode: "fixed" },
      hasHiddenDirty: true,
      focusDate: "2026-10-22",
    });
    expect(hidden).toEqual(snapshot);

    const ascPlan = planShowPending(["2026-10-22", "2026-10-20"], hidden, "asc");
    expect(ascPlan?.focusDate).toBe("2026-10-20");
    expect(hidden).toEqual(snapshot);

    expect(planShowPending(["2026-10-22"], hidden, "desc")).toEqual({
      period: { from: "2026-10-22", to: "2026-10-22", endMode: "fixed" },
      hasHiddenDirty: false,
      focusDate: "2026-10-22",
    });
    expect(planShowPending([], hidden, "desc")).toBeNull();
  });
});
