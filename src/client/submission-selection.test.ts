import { describe, expect, it } from "vitest";
import { createDemoDataAccess } from "./demo-data-access";
import { toEditor, type EditorState } from "./editor";
import { canSelectEntry, pendingEntries } from "./submission-selection";
import type { SubmissionRecord, SubmissionState } from "../shared/submissions";

async function fixture() {
  const data = createDemoDataAccess({ today: "2026-10-26" });
  const days = await data.readDays("2026-10-21", "2026-10-23");
  const editor: EditorState = { days: Object.fromEntries(days.map((day) => [day.date, toEditor(day)])), dirtyDates: [] };
  const first = days[0];
  const record = await data.prepareSubmission({ date: first.date, entryId: first.entries[0].id, revision: first.revision });
  return { days, editor, record };
}

describe("saved pending selection", () => {
  it("selects all pending rows of visible days, including partially appropriated days, in display order", async () => {
    const { days, editor, record } = await fixture();
    const receipts = { [`${days[0].date}:${record.snapshot.entryId}`]: { ...record, state: "confirmed" as const } };
    const dates = [days[0].date, days[1].date];
    const selected = pendingEntries(dates, editor, receipts);
    expect(selected).toEqual([
      ...days[1].entries.map((entry) => ({ date: days[1].date, entryId: entry.id })),
      ...days[0].entries.slice(1).map((entry) => ({ date: days[0].date, entryId: entry.id })),
    ]);
    expect(dates).toEqual([days[0].date, days[1].date]);
    expect(selected.some((item) => item.date === days[2].date)).toBe(false);
  });
  it("excludes every protected state but allows a rejected row to be reviewed again", async () => {
    const { days, editor, record } = await fixture();
    for (const state of ["confirmed", "existing", "sending", "uncertain", "rejected", "prepared"] satisfies SubmissionState[]) {
      const receipts: Record<string, SubmissionRecord> = { [`${days[0].date}:${record.snapshot.entryId}`]: { ...record, state } };
      expect(canSelectEntry(editor, receipts, days[0].date, record.snapshot.entryId)).toBe(["rejected", "prepared"].includes(state));
    }
  });
  it("skips dirty, unsaved, empty and missing days without changing their drafts", async () => {
    const { days, editor } = await fixture();
    editor.dirtyDates = [days[0].date];
    editor.days[days[1].date].revision = 0;
    editor.days[days[2].date].entries = [];
    const before = structuredClone(editor);
    expect(pendingEntries([...days.map((day) => day.date), "2026-10-20"], editor, {})).toEqual([]);
    expect(editor).toEqual(before);
  });
  it("keeps the complete selection above the batch limit so the interface can explain it instead of silently truncating", async () => {
    const { days, editor } = await fixture();
    const day = editor.days[days[0].date];
    day.entries = Array.from({ length: 101 }, (_, index) => ({ ...day.entries[0], id: `row-${index}` }));
    expect(pendingEntries([day.date], editor, {})).toHaveLength(101);
  });
  it("omits hidden dates from Select All without altering their drafts or receipts", async () => {
    const { days, editor, record } = await fixture();
    const hidden = [days[1].date];
    const shownDates = days.map((day) => day.date).filter((date) => !hidden.includes(date));
    const receipts = {
      [`${days[1].date}:${days[1].entries[0].id}`]: {
        ...record,
        state: "confirmed" as const,
        snapshot: { ...record.snapshot, provider: "businessmap" as const, date: days[1].date, entryId: days[1].entries[0].id },
      },
    };
    const selected = pendingEntries(shownDates, editor, receipts);
    expect(selected.some((item) => item.date === days[1].date)).toBe(false);
    expect(selected.some((item) => item.date === days[0].date)).toBe(true);
    expect(selected.some((item) => item.date === days[2].date)).toBe(true);
    expect(editor.days[days[1].date].entries).toHaveLength(days[1].entries.length);
    expect(receipts[`${days[1].date}:${days[1].entries[0].id}`].state).toBe("confirmed");
  });
  it("orders canonical 26, 28 and 30/10/2026 selections in desc or asc while preserving intra-day order and omitting hidden 28/10", () => {
    const dates = ["2026-10-26", "2026-10-28", "2026-10-30"];
    const makeDay = (date: string, prefix: string) => ({
      date,
      revision: 1,
      entries: [
        { id: `${prefix}-L1`, issue: "9001", duration: "02:00", activity: "Desenvolvimento", comment: `${prefix} linha 1` },
        { id: `${prefix}-L2`, issue: "9004", duration: "01:30", activity: "Revisão", comment: `${prefix} linha 2` },
      ],
    });
    const editor: EditorState = {
      days: {
        "2026-10-26": makeDay("2026-10-26", "26"),
        "2026-10-28": makeDay("2026-10-28", "28"),
        "2026-10-30": makeDay("2026-10-30", "30"),
      },
      dirtyDates: [],
    };
    expect(pendingEntries(dates, editor, {}, "desc")).toEqual([
      { date: "2026-10-30", entryId: "30-L1" },
      { date: "2026-10-30", entryId: "30-L2" },
      { date: "2026-10-28", entryId: "28-L1" },
      { date: "2026-10-28", entryId: "28-L2" },
      { date: "2026-10-26", entryId: "26-L1" },
      { date: "2026-10-26", entryId: "26-L2" },
    ]);
    expect(pendingEntries(dates, editor, {}, "asc")).toEqual([
      { date: "2026-10-26", entryId: "26-L1" },
      { date: "2026-10-26", entryId: "26-L2" },
      { date: "2026-10-28", entryId: "28-L1" },
      { date: "2026-10-28", entryId: "28-L2" },
      { date: "2026-10-30", entryId: "30-L1" },
      { date: "2026-10-30", entryId: "30-L2" },
    ]);
    const shownWithoutMiddle = dates.filter((date) => date !== "2026-10-28");
    expect(pendingEntries(shownWithoutMiddle, editor, {}, "desc").map((item) => item.entryId)).toEqual([
      "30-L1", "30-L2", "26-L1", "26-L2",
    ]);
    expect(pendingEntries(shownWithoutMiddle, editor, {}, "asc").map((item) => item.entryId)).toEqual([
      "26-L1", "26-L2", "30-L1", "30-L2",
    ]);
    expect(dates).toEqual(["2026-10-26", "2026-10-28", "2026-10-30"]);
  });
});
