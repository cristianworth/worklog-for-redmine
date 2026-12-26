import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BatchReview, focusReconciledStatus, reconcileBatchResult } from "./BatchReview";
import type { WorklogDataAccess } from "./data-access";
import { WorklogDataProvider } from "./WorklogDataProvider";
import { createDemoDataAccess } from "./demo-data-access";
import { toEditor, type EditorState } from "./editor";
import { pendingEntries } from "./submission-selection";
import type { DateSortOrder } from "./period";
import type { SubmissionBatch } from "../shared/batches";

async function canonicalFixture() {
  const data = createDemoDataAccess({
    today: "2026-11-05",
    simulation: { wait: async () => {} },
  });
  const dates = ["2026-10-26", "2026-10-28", "2026-10-30"];
  const saved = await data.saveDays(
    dates.map((date) => {
      const dayNumber = date.slice(8, 10);
      return {
        date,
        revision: 0,
        entries: [
          {
            id: `${dayNumber}-L1`,
            issue: "9001",
            minutes: 90,
            activity: "Desenvolvimento",
            comment: `${dayNumber}/10 linha 1`,
          },
          {
            id: `${dayNumber}-L2`,
            issue: "9004",
            minutes: 60,
            activity: "Revisão",
            comment: `${dayNumber}/10 linha 2`,
          },
        ],
      };
    }),
  );
  const editor: EditorState = {
    days: Object.fromEntries(saved.map((day) => [day.date, toEditor(day)])),
    dirtyDates: [],
  };
  const renderBatch = (batch: SubmissionBatch, dateOrder: DateSortOrder) =>
    renderToStaticMarkup(
      <WorklogDataProvider value={data}>
        <BatchReview
          initial={batch}
          dateOrder={dateOrder}
          onClose={() => {}}
          onBatch={() => {}}
        />
      </WorklogDataProvider>,
    );
  const dayHeadings = (html: string) =>
    [...html.matchAll(/aria-label="Revisão de ([^"]+)"/g)].map((m) => m[1]);
  const commentsInHtml = (html: string) =>
    [...html.matchAll(/<p>(\d{2}\/10 linha [12])<\/p>/g)].map((m) => m[1]);
  return { data, dates, saved, editor, renderBatch, dayHeadings, commentsInHtml };
}

describe("batch review visual date ordering", () => {
  it("projects prepared previews in desc or asc while preserving intra-day order and manual reverse selection", async () => {
    const { data, dates, saved, editor, renderBatch, dayHeadings, commentsInHtml } =
      await canonicalFixture();

    for (const order of ["desc", "asc"] as const) {
      const selected = pendingEntries(dates, editor, {}, order).map((item) => ({
        ...item,
        revision: editor.days[item.date].revision,
      }));
      const prepared = await data.prepareBatch(selected);
      const beforeItems = structuredClone(prepared.items);

      const descHtml = renderBatch(prepared, "desc");
      expect(dayHeadings(descHtml)).toEqual([
        "30/10/2026",
        "28/10/2026",
        "26/10/2026",
      ]);
      expect(commentsInHtml(descHtml)).toEqual([
        "30/10 linha 1",
        "30/10 linha 2",
        "28/10 linha 1",
        "28/10 linha 2",
        "26/10 linha 1",
        "26/10 linha 2",
      ]);

      const ascHtml = renderBatch(prepared, "asc");
      expect(dayHeadings(ascHtml)).toEqual([
        "26/10/2026",
        "28/10/2026",
        "30/10/2026",
      ]);
      expect(commentsInHtml(ascHtml)).toEqual([
        "26/10 linha 1",
        "26/10 linha 2",
        "28/10 linha 1",
        "28/10 linha 2",
        "30/10 linha 1",
        "30/10 linha 2",
      ]);
      expect(prepared.items).toEqual(beforeItems);
    }

    // Out-of-order manual selection with reversed intra-day selection on 28/10 ([28-L2, 28-L1])
    const rev = saved[0].revision;
    const manualOutOfOrder = [
      { date: "2026-10-28", entryId: "28-L2", revision: rev },
      { date: "2026-10-30", entryId: "30-L1", revision: rev },
      { date: "2026-10-28", entryId: "28-L1", revision: rev },
      { date: "2026-10-26", entryId: "26-L1", revision: rev },
    ];
    const manualBatch = await data.prepareBatch(manualOutOfOrder);
    expect(commentsInHtml(renderBatch(manualBatch, "desc"))).toEqual([
      "30/10 linha 1",
      "28/10 linha 2",
      "28/10 linha 1",
      "26/10 linha 1",
    ]);
    expect(commentsInHtml(renderBatch(manualBatch, "asc"))).toEqual([
      "26/10 linha 1",
      "28/10 linha 2",
      "28/10 linha 1",
      "30/10 linha 1",
    ]);
  });

  it("keeps active visual order during running progress and partial interruption while announcing real execution order", async () => {
    const { data, dates, editor, renderBatch, dayHeadings } =
      await canonicalFixture();
    const singlePerDay = pendingEntries(dates, editor, {}, "desc")
      .filter((item) => item.entryId.endsWith("-L1"))
      .map((item) => ({ ...item, revision: editor.days[item.date].revision }));
    const base = await data.prepareBatch(singlePerDay);

    const running: SubmissionBatch = structuredClone(base);
    running.state = "running";
    const item26 = running.items.find((i) => i.selection.date === "2026-10-26")!;
    const item28 = running.items.find((i) => i.selection.date === "2026-10-28")!;
    item26.record!.state = "confirmed";
    item28.record!.state = "sending";

    const runningDesc = renderBatch(running, "desc");
    const runningAsc = renderBatch(running, "asc");
    expect(dayHeadings(runningDesc)).toEqual([
      "30/10/2026",
      "28/10/2026",
      "26/10/2026",
    ]);
    expect(dayHeadings(runningAsc)).toEqual([
      "26/10/2026",
      "28/10/2026",
      "30/10/2026",
    ]);
    expect(runningDesc).toContain("Processando 28/10/2026 · tarefa #9001");
    expect(runningAsc).toContain("Processando 28/10/2026 · tarefa #9001");

    const interrupted: SubmissionBatch = structuredClone(running);
    interrupted.state = "interrupted";
    interrupted.items.find((i) => i.selection.date === "2026-10-28")!.record!.state =
      "rejected";
    const interruptedDesc = renderBatch(interrupted, "desc");
    const interruptedAsc = renderBatch(interrupted, "asc");
    expect(dayHeadings(interruptedDesc)).toEqual([
      "30/10/2026",
      "28/10/2026",
      "26/10/2026",
    ]);
    expect(dayHeadings(interruptedAsc)).toEqual([
      "26/10/2026",
      "28/10/2026",
      "30/10/2026",
    ]);
    expect(interruptedDesc).toContain("Não enviado");
    expect(interruptedAsc).toContain("Não enviado");
  });

  it("displays reopened historical batches under the current visual preference without mutating stored items", async () => {
    const { data, dates, editor, renderBatch, dayHeadings } =
      await canonicalFixture();
    const selected = pendingEntries(dates, editor, {}, "desc").map((item) => ({
      ...item,
      revision: editor.days[item.date].revision,
    }));
    const prepared = await data.prepareBatch(selected);
    await data.confirmBatch(prepared.id);
    let finished = await data.readBatch(prepared.id);
    while (finished.state === "running") {
      finished = await data.readBatch(prepared.id);
    }
    const storedOrder = finished.items.map((item) => item.selection);

    // Reopen historical desc-stored batch while active preference is asc
    expect(dayHeadings(renderBatch(finished, "asc"))).toEqual([
      "26/10/2026",
      "28/10/2026",
      "30/10/2026",
    ]);
    // Reopen an asc-ordered historical batch while active preference is desc
    const legacyAsc: SubmissionBatch = {
      ...structuredClone(finished),
      items: finished.items.toReversed(),
    };
    expect(dayHeadings(renderBatch(legacyAsc, "desc"))).toEqual([
      "30/10/2026",
      "28/10/2026",
      "26/10/2026",
    ]);
    // Stored batch items remain untouched
    expect((await data.readBatch(prepared.id)).items.map((i) => i.selection)).toEqual(
      storedOrder,
    );
  });
});


describe("batch reconciliation availability", () => {
  it("offers the simulated read-only action only for eligible interrupted receipts", async () => {
    const { data, dates, editor, renderBatch } = await canonicalFixture();
    const selected = pendingEntries(dates, editor, {}, "desc").map((item) => ({ ...item, revision: editor.days[item.date].revision }));
    const batch = await data.prepareBatch(selected);
    batch.state = "interrupted";
    batch.items[0].record!.state = "uncertain";
    batch.items[1].record!.state = "sending";
    batch.items[1].error = "superseded";
    batch.items[2].record!.state = "uncertain";
    batch.items[2].record!.deletion = { state: "uncertain", startedAt: "2026-10-26T00:00:00Z", updatedAt: "2026-10-26T00:00:00Z", events: [] };
    const html = renderBatch(batch, "desc");
    expect(html.match(/aria-label="Conferir resultado simulado/g)).toHaveLength(1);
    expect(html).toContain("N\u00e3o enviado");
    batch.state = "running";
    expect(renderBatch(batch, "desc")).not.toContain('aria-label="Conferir resultado simulado');
  });
});


describe("batch reconciliation controller", () => {
  async function setup() {
    const fixture = await canonicalFixture();
    const selected = pendingEntries(fixture.dates, fixture.editor, {}, "desc")
      .map((item) => ({ ...item, revision: fixture.editor.days[item.date].revision }));
    const batch = await fixture.data.prepareBatch(selected);
    batch.state = "interrupted";
    batch.items[0].record!.state = "uncertain";
    const confirmed = structuredClone(batch);
    confirmed.items[0].record!.state = "confirmed";
    const data: WorklogDataAccess = {
      ...fixture.data,
      prepareBatch: vi.fn(), confirmBatch: vi.fn(), prepareSubmission: vi.fn(),
      deleteSubmission: vi.fn(), saveDays: vi.fn(),
      actOnSubmission: vi.fn().mockResolvedValue(confirmed.items[0].record),
      readBatch: vi.fn().mockResolvedValue(confirmed),
    };
    return { ...fixture, data, batch, confirmed, id: batch.items[0].record!.id };
  }

  it("reads one reconciled receipt and the batch without creating or submitting anything", async () => {
    const { data, batch, confirmed, id, renderBatch } = await setup();
    const result = await reconcileBatchResult(data, batch.id, id);
    expect(result).toEqual({ kind: "success", batch: confirmed });
    expect(data.actOnSubmission).toHaveBeenCalledExactlyOnceWith(id, "reconcile");
    expect(data.readBatch).toHaveBeenCalledExactlyOnceWith(batch.id);
    for (const method of [data.prepareBatch, data.confirmBatch, data.prepareSubmission, data.deleteSubmission, data.saveDays]) {
      expect(method).not.toHaveBeenCalled();
    }
    expect(batch.items[0].record!.state).toBe("uncertain");
    expect(confirmed.items[0].record!.state).toBe("confirmed");
    expect(confirmed.items[1].record!.state).toBe("prepared");
    expect(renderBatch(confirmed, "desc")).toContain("N\u00e3o enviado");
  });

  it("distinguishes action failure from read failure and permits a later read", async () => {
    const { data, batch, confirmed, id } = await setup();
    vi.mocked(data.actOnSubmission).mockRejectedValueOnce(new Error("action failed"));
    expect(await reconcileBatchResult(data, batch.id, id)).toMatchObject({ kind: "action-error" });
    expect(data.readBatch).not.toHaveBeenCalled();
    vi.mocked(data.readBatch).mockRejectedValueOnce(new Error("read failed"));
    expect(await reconcileBatchResult(data, batch.id, id)).toEqual({ kind: "read-error" });
    expect(await data.readBatch(batch.id)).toEqual(confirmed);
    expect(data.actOnSubmission).toHaveBeenCalledTimes(2);
    expect(data.readBatch).toHaveBeenCalledTimes(2);
    expect(data.confirmBatch).not.toHaveBeenCalled();
  });

  it("moves focus to the same line status after its action disappears", async () => {
    const { batch, confirmed, id, renderBatch } = await setup();
    const focus = vi.fn();
    const statuses = new Map([[id, { focus }]]);
    expect(focusReconciledStatus(batch, id, statuses)).toBe(false);
    expect(focus).not.toHaveBeenCalled();
    const html = renderBatch(confirmed, "desc");
    expect(html).toContain('tabindex="-1"');
    expect(html).not.toContain('aria-label="Conferir resultado simulado');
    expect(focusReconciledStatus(confirmed, id, statuses)).toBe(true);
    expect(focus).toHaveBeenCalledOnce();
  });
});
