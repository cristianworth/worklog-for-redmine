import { copyFileSync, existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConflictError, openDraftStore } from "./storage";
import { createRedmineClient } from "./redmine";
import { createBusinessmapClient } from "./businessmap";
import { createSubmissionService } from "./submissions";
import { createBatchService } from "./batches";
import { createApp, handleErrors } from "./app";
import { validateBatchSelection } from "../shared/batches";
import { parseDuration } from "../shared/worklogs";

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
let store: ReturnType<typeof openDraftStore>;
let cleanupStore = () => {};
let folder: string | undefined;
let server: Server | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  if (server)
    await new Promise<void>((resolve) => server!.close(() => resolve()));
  server = undefined;
  cleanupStore();
  cleanupStore = () => {};
  if (folder) rmSync(folder, { recursive: true, force: true });
  folder = undefined;
});
function setup(filename = ":memory:", dates = ["2026-10-12"]) {
  store = openDraftStore(filename);
  cleanupStore = () => store.close();
  store.saveActivities({
    revision: 0,
    activities: [{ activityId: 101, name: "Review" }],
  });
  const days = dates.map((date) =>
    store.save({
      date,
      revision: 0,
      entries: [1, 2, 3].map((i) => ({
        id: `row-${i}`,
        issue: "1001",
        minutes: 30 + i,
        comment: `Synthetic work ${i}`,
        activity: "Review",
      })),
    }),
  );
  const selections = days.flatMap((day) =>
    day.entries.map((entry) => ({
      date: day.date,
      entryId: entry.id,
      revision: day.revision,
    })),
  );
  const rows: any[] = [];
  const invalidIssues = new Map<string, number>();
  let posts = 0,
    failAt = 0,
    failure = 422;
  let wait: Promise<void> | null = null;
  const request = vi
    .fn<typeof fetch>()
    .mockImplementation(async (input, options) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("users/current.json"))
        return json({ user: { id: 7 } });
      const issueId = url.pathname.match(/issues\/(\d+)\.json$/)?.[1];
      if (issueId && invalidIssues.has(issueId)) return json({}, invalidIssues.get(issueId));
      if (issueId)
        return json({
          issue: {
            id: Number(issueId),
            subject: "Synthetic task",
            status: { id: 2, name: "In progress" },
            project: { id: 10, name: "Example" },
          },
        });
      if (url.pathname.endsWith("projects/10.json"))
        return json({
          project: {
            id: 10,
            time_entry_activities: [{ id: 101, name: "Review" }],
          },
        });
      if (url.pathname.endsWith("time_entries.json")) {
        if (options?.method === "POST") {
          posts++;
          if (wait) await wait;
          const p = JSON.parse(String(options.body)).time_entry;
          if (posts === failAt && failure === 422) return json({}, 422);
          const row = {
            id: 900 + rows.length,
            issue: { id: p.issue_id },
            project: { id: 10 },
            user: { id: 7 },
            activity: { id: p.activity_id },
            spent_on: p.spent_on,
            hours: parseDuration(p.hours)! / 60,
            comments: p.comments,
          };
          rows.push(row);
          return posts === failAt
            ? json({}, failure)
            : json({ time_entry: row }, 201);
        }
        const filtered = rows.filter(
          (row) => row.spent_on === url.searchParams.get("from"),
        );
        return json({ time_entries: filtered, total_count: filtered.length });
      }
      const id = Number(url.pathname.match(/time_entries\/(\d+)\.json$/)?.[1]);
      if (id) return json({ time_entry: rows.find((row) => row.id === id) });
      throw new Error("Unexpected synthetic endpoint");
    });
  const client = createRedmineClient(
    { baseUrl: "https://example.invalid/", apiKey: "synthetic" },
    request,
  );
  const individual = createSubmissionService(store, client);
  return {
    days,
    invalidIssues,
    selections,
    rows,
    request,
    client,
    individual,
    service: createBatchService(store, individual),
    posts: () => posts,
    fail: (n: number, status = 422) => {
      failAt = n;
      failure = status;
    },
    hold: (promise: Promise<void>) => {
      wait = promise;
    },
  };
}
describe("batch submission", () => {
  it("identifies an invalid task during preparation and blocks the entire day", async () => {
    const t = setup();
    t.invalidIssues.set("1001", 404);
    const batch = await t.service.prepare(t.selections);
    expect(batch.items.every((item) => item.error?.includes("tarefa #1001"))).toBe(true);
    expect(batch.items[0].error).toContain("12/10/2026 · linha 1");
    expect(batch.message).toContain("Nenhuma hora");
    expect(() => t.service.start(batch.id)).toThrow();
    expect(t.posts()).toBe(0);
  });
  it.each([404, 403, 500])("sends nothing if the last task becomes inaccessible after review (%i)", async (status) => {
    const t = setup();
    const day = store.save({ ...t.days[0], entries: t.days[0].entries.map((entry, i) => ({ ...entry, issue: String(1001 + i) })) });
    const selections = t.selections.map((item) => ({ ...item, revision: day.revision }));
    const review = await t.service.prepare(selections);
    t.invalidIssues.set("1003", status);
    const result = await t.service.start(review.id);
    expect(t.posts()).toBe(0);
    expect(result.state).toBe("interrupted");
    expect(result.items[2].error).toContain("12/10/2026 · linha 3 · tarefa #1003");
    expect(result.items.every((item) => item.record?.state === "prepared")).toBe(true);
    expect(result.message).toContain("Nenhuma hora deste lote foi enviada");
    expect(() => t.service.start(review.id)).toThrow();
  });
  it("blocks both dates when a task in the second day becomes invalid", async () => {
    const t = setup(":memory:", ["2026-10-13", "2026-10-14"]);
    const day = store.save({ ...t.days[1], entries: t.days[1].entries.map((entry) => ({ ...entry, issue: "1002" })) });
    const selections = t.selections.map((item) => item.date === day.date ? { ...item, revision: day.revision } : item);
    const review = await t.service.prepare(selections);
    t.invalidIssues.set("1002", 404);
    const result = await t.service.start(review.id);
    expect(t.posts()).toBe(0);
    expect(result.items.slice(3).every((item) => item.error === null)).toBe(true);
    expect(result.items[0].error).toContain("14/10/2026");
    expect(result.state).toBe("interrupted");
  });
  it("checks every task before the first POST and shares repeated context only within preflight", async () => {
    const t = setup();
    const day = store.save({ ...t.days[0], entries: t.days[0].entries.map((entry, i) => ({ ...entry, issue: i === 2 ? "1002" : "1001" })) });
    const review = await t.service.prepare(t.selections.map((item) => ({ ...item, revision: day.revision })));
    t.request.mockClear();
    await t.service.start(review.id);
    const calls = t.request.mock.calls;
    const firstPost = calls.findIndex(([, options]) => options?.method === "POST");
    const before = calls.slice(0, firstPost).map(([url]) => new URL(String(url)).pathname);
    expect(before).toContain("/issues/1002.json");
    // One shared preflight + the individual guard immediately preceding the first write.
    expect(before.filter((path) => path === "/issues/1001.json")).toHaveLength(2);
    expect(before.filter((path) => path === "/users/current.json")).toHaveLength(2);
    expect(t.posts()).toBe(3);
  });
  it("detects an edit made while remote preflight is pending before any POST", async () => {
    const t = setup();
    const review = await t.service.prepare(t.selections);
    const original = t.client.issue;
    let edited = false;
    vi.spyOn(t.client, "issue").mockImplementation(async (id) => {
      const result = await original(id);
      if (!edited) {
        edited = true;
        store.save({ ...t.days[0], entries: t.days[0].entries.map((entry) => ({ ...entry, comment: "Edited during validation" })) });
      }
      return result;
    });
    const result = await t.service.start(review.id);
    expect(result.state).toBe("interrupted");
    expect(t.posts()).toBe(0);
    expect(result.items.some((item) => item.error?.includes("mudou"))).toBe(true);
  });

  it("keeps submitted results in history even after many canceled preparations", async () => {
    const t = setup();
    const sent = await t.service.start(
      (await t.service.prepare(t.selections)).id,
    );
    for (let i = 0; i < 25; i++) await t.service.prepare(t.selections);
    expect(
      t.service.list("2026-10-12", "2026-10-12").map((batch) => batch.id),
    ).toEqual([sent.id]);
    expect(t.posts()).toBe(3);
  });

  it("reviews a whole day without creating anything, then confirms each line once", async () => {
    const t = setup(),
      batch = await t.service.prepare(t.selections);
    expect(t.posts()).toBe(0);
    expect(batch.items).toHaveLength(3);
    const result = await t.service.start(batch.id);
    expect(result.state).toBe("finished");
    expect(result.items.map((i) => i.record?.state)).toEqual([
      "confirmed",
      "confirmed",
      "confirmed",
    ]);
    expect(t.posts()).toBe(3);
    expect(() => t.service.start(batch.id)).toThrow();
    expect(t.posts()).toBe(3);
    expect(
      t.request.mock.calls
        .filter(([, options]) => options?.method === "POST")
        .every(([, options]) => !String(options?.body).includes("status_id")),
    ).toBe(true);
  });
  it("reviews newest first and submits selected dates chronologically oldest first while preserving selection within each day", async () => {
    const t = setup(":memory:", ["2026-10-13", "2026-10-14"]);
    const selections = [t.selections[1], t.selections[5], t.selections[0], t.selections[3]];
    const original = structuredClone(selections);
    const review = await t.service.prepare(selections);
    expect(review.items.map((item) => item.selection)).toEqual([
      t.selections[5], t.selections[3], t.selections[1], t.selections[0],
    ]);
    expect(selections).toEqual(original);
    expect(t.posts()).toBe(0);
    const result = await t.service.start(review.id);
    expect(result.state).toBe("finished");
    expect(t.posts()).toBe(4);
    expect(t.rows.map((r) => r.spent_on)).toEqual([
      "2026-10-13",
      "2026-10-13",
      "2026-10-14",
      "2026-10-14",
    ]);
    expect(t.rows.map((row) => row.comments)).toEqual([
      "Synthetic work 2", "Synthetic work 1", "Synthetic work 3", "Synthetic work 1",
    ]);
    expect(t.service.get(review.id).items.map((item) => item.selection)).toEqual(review.items.map((item) => item.selection));
  });
  it("executes canonical 26, 28 and 30/10/2026 batches chronologically 26->28->30 for both Redmine and Businessmap whether selected in desc or asc", async () => {
    const canonicalDates = ["2026-10-26", "2026-10-28", "2026-10-30"];
    for (const direction of ["desc", "asc"] as const) {
      // 1) Simulated Redmine
      const redmineStore = openDraftStore(":memory:");
      try {
        redmineStore.saveActivities({
          revision: 0,
          activities: [{ activityId: 101, name: "Review" }],
        });
        const savedDays = canonicalDates.map((date) => {
          const dayNum = date.slice(8, 10);
          return redmineStore.save({
            date,
            revision: 0,
            entries: [
              { id: `${dayNum}-L1`, issue: "1001", minutes: 60, comment: `${dayNum}-L1`, activity: "Review" },
              { id: `${dayNum}-L2`, issue: "1001", minutes: 30, comment: `${dayNum}-L2`, activity: "Review" },
            ],
          });
        });
        const orderedDates = direction === "desc" ? [...canonicalDates].reverse() : [...canonicalDates];
        const selections = orderedDates.flatMap((date) => {
          const day = savedDays.find((d) => d.date === date)!;
          return day.entries.map((entry) => ({ date, entryId: entry.id, revision: day.revision }));
        });
        const redmineCreated: { spent_on: string; comments: string }[] = [];
        const redmineClient = createRedmineClient(
          { baseUrl: "https://redmine.example.test/", apiKey: "synthetic-key" },
          async (input, options) => {
            const url = new URL(String(input));
            if (url.pathname.endsWith("users/current.json")) return json({ user: { id: 7 } });
            if (url.pathname.endsWith("issues/1001.json"))
              return json({ issue: { id: 1001, subject: "Task", status: { id: 2, name: "Open" }, project: { id: 10, name: "Proj" } } });
            if (url.pathname.endsWith("projects/10.json"))
              return json({ project: { id: 10, time_entry_activities: [{ id: 101, name: "Review" }] } });
            if (url.pathname.endsWith("time_entries.json") && (!options?.method || options.method === "GET"))
              return json({ time_entries: [], total_count: 0, offset: 0, limit: 100 });
            if (url.pathname.endsWith("time_entries.json") && options?.method === "POST") {
              const entry = JSON.parse(String(options.body)).time_entry;
              redmineCreated.push({ spent_on: entry.spent_on, comments: entry.comments });
              return json({
                time_entry: {
                  id: 500 + redmineCreated.length,
                  issue: { id: 1001 },
                  project: { id: 10 },
                  user: { id: 7 },
                  activity: { id: 101 },
                  hours: parseDuration(entry.hours)! / 60,
                  comments: entry.comments,
                  spent_on: entry.spent_on,
                  created_on: "2026-10-30T12:00:00Z",
                },
              }, 201);
            }
            return json({}, 404);
          },
        );
        const redmineBatches = createBatchService(redmineStore, createSubmissionService(redmineStore, redmineClient));
        const prepared = await redmineBatches.prepare(selections);
        const finished = await redmineBatches.start(prepared.id);
        expect(finished.state).toBe("finished");
        expect(redmineCreated).toEqual([
          { spent_on: "2026-10-26", comments: "26-L1" },
          { spent_on: "2026-10-26", comments: "26-L2" },
          { spent_on: "2026-10-28", comments: "28-L1" },
          { spent_on: "2026-10-28", comments: "28-L2" },
          { spent_on: "2026-10-30", comments: "30-L1" },
          { spent_on: "2026-10-30", comments: "30-L2" },
        ]);
      } finally {
        redmineStore.close();
      }

      // 2) Simulated Businessmap
      const bmStore = openDraftStore(":memory:");
      try {
        bmStore.saveActivities(
          {
            revision: 0,
            activities: [{ activityId: 2, name: "Desenvolvimento" }],
          },
          "businessmap",
        );
        const savedDays = canonicalDates.map((date) => {
          const dayNum = date.slice(8, 10);
          return bmStore.save({
            date,
            revision: 0,
            entries: [
              { id: `${dayNum}-L1`, issue: "2111", minutes: 60, comment: `${dayNum}-L1`, activity: "Desenvolvimento" },
              { id: `${dayNum}-L2`, issue: "2111", minutes: 30, comment: `${dayNum}-L2`, activity: "Desenvolvimento" },
            ],
          });
        });
        const orderedDates = direction === "desc" ? [...canonicalDates].reverse() : [...canonicalDates];
        const selections = orderedDates.flatMap((date) => {
          const day = savedDays.find((d) => d.date === date)!;
          return day.entries.map((entry) => ({ date, entryId: entry.id, revision: day.revision }));
        });
        const bmCreated: { date: string; comment: string; time: number }[] = [];
        const bmClient = createBusinessmapClient(
          { baseUrl: "https://example.businessmap.test/api/v2/", apiKey: "synthetic-bm-key" },
          async (input, options) => {
            const url = new URL(String(input));
            if (url.pathname.endsWith("/me")) return json({ data: { user_id: 42 } });
            if (url.pathname.endsWith("/cards/2111"))
              return json({ data: { card_id: 2111, title: "Card 2111", board_id: 37, section: 3 } });
            if (url.pathname.endsWith("/boards/37"))
              return json({ data: { board_id: 37, name: "Board 37" } });
            if (url.pathname.endsWith("/loggedTimeCategories"))
              return json({ data: [{ category_id: 2, label: "Desenvolvimento", is_enabled: 1 }] });
            if (url.pathname.endsWith("/loggedTime") && (!options?.method || options.method === "GET"))
              return json({ pagination: { all_pages: 0, current_page: 1, results_per_page: 200 }, data: [] });
            if (url.pathname.endsWith("/loggedTime") && options?.method === "POST") {
              const payload = JSON.parse(String(options.body));
              bmCreated.push({ date: payload.date, comment: payload.comment, time: payload.time });
              return json({
                data: {
                  logged_time_id: 800 + bmCreated.length,
                  card_id: payload.card_id,
                  user_id: 42,
                  category_id: payload.category_id,
                  date: payload.date,
                  time: payload.time,
                  comment: payload.comment,
                  logged_at: "2026-10-30 12:00:00",
                },
              });
            }
            return json({}, 404);
          },
          { wait: async () => {} },
        );
        const bmBatches = createBatchService(bmStore, createSubmissionService(bmStore, bmClient));
        const prepared = await bmBatches.prepare(selections);
        const finished = await bmBatches.start(prepared.id);
        expect(finished.state).toBe("finished");
        expect(bmCreated).toEqual([
          { date: "2026-10-26", comment: "26-L1", time: 3600 },
          { date: "2026-10-26", comment: "26-L2", time: 1800 },
          { date: "2026-10-28", comment: "28-L1", time: 3600 },
          { date: "2026-10-28", comment: "28-L2", time: 1800 },
          { date: "2026-10-30", comment: "30-L1", time: 3600 },
          { date: "2026-10-30", comment: "30-L2", time: 1800 },
        ]);
      } finally {
        bmStore.close();
      }
    }
  });
  it("preserves the stored order when reading a historical batch", async () => {
    const t = setup(":memory:", ["2026-10-13", "2026-10-14"]);
    const review = await t.service.prepare(t.selections);
    const historical = { ...review, state: "finished" as const, items: review.items.toReversed() };
    store.saveBatch(historical);
    expect(t.service.get(review.id).items.map((item) => item.selection)).toEqual(historical.items.map((item) => item.selection));
    expect(t.service.list("2026-10-13", "2026-10-14")[0].items.map((item) => item.selection)).toEqual(historical.items.map((item) => item.selection));
  });
  it("does not start any row if one selected draft cannot be reviewed", async () => {
    const t = setup();
    store.save({
      ...t.days[0],
      entries: t.days[0].entries.map((e, i) =>
        i === 1 ? { ...e, activity: "Missing" } : e,
      ),
    });
    const batch = await t.service.prepare(
      t.selections.map((s) => ({ ...s, revision: 2 })),
    );
    expect(batch.items[1].error).toBeTruthy();
    expect(() => t.service.start(batch.id)).toThrow();
    expect(t.posts()).toBe(0);
  });
  it("preflights all local revisions before posting the first row", async () => {
    const t = setup(":memory:", ["2026-10-13", "2026-10-14"]),
      batch = await t.service.prepare(t.selections);
    store.save({
      ...t.days[1],
      entries: t.days[1].entries.map((e) => ({
        ...e,
        comment: "Changed after review",
      })),
    });
    expect(() => t.service.start(batch.id)).toThrow(/mudou/);
    expect(t.posts()).toBe(0);
  });
  it("rejects a batch whose individual review was replaced in another tab", async () => {
    const t = setup(),
      batch = await t.service.prepare(t.selections);
    await t.individual.prepare(
      t.selections[1].date,
      t.selections[1].entryId,
      1,
    );
    expect(() => t.service.start(batch.id)).toThrow(/mudou/);
    expect(t.posts()).toBe(0);
  });
  it("stops on rejection, preserves prior success and requires a new selection for unsent rows", async () => {
    const t = setup();
    t.fail(2);
    const result = await t.service.start(
      (await t.service.prepare(t.selections)).id,
    );
    expect(result.state).toBe("interrupted");
    expect(result.items.map((i) => i.record?.state)).toEqual([
      "confirmed",
      "rejected",
      "prepared",
    ]);
    expect(t.posts()).toBe(2);
    expect(() => t.service.start(result.id)).toThrow();
    expect(t.posts()).toBe(2);
    t.fail(0);
    const next = await t.service.start(
      (await t.service.prepare(t.selections.slice(1))).id,
    );
    expect(next.state).toBe("finished");
    expect(t.posts()).toBe(4);
  });
  it("stops before newer dates after a rejection while preserving the older confirmed date", async () => {
    const t = setup(":memory:", ["2026-10-12", "2026-10-13", "2026-10-14"]);
    const selections = t.selections.filter((item) => item.entryId === "row-1");
    const review = await t.service.prepare(selections);
    t.fail(2);
    const result = await t.service.start(review.id);
    expect(result.state).toBe("interrupted");
    expect(result.items.map((item) => [item.selection.date, item.record?.state])).toEqual([
      ["2026-10-14", "prepared"], ["2026-10-13", "rejected"], ["2026-10-12", "confirmed"],
    ]);
    const attempted = t.request.mock.calls.filter(([, options]) => options?.method === "POST")
      .map(([, options]) => JSON.parse(String(options!.body)).time_entry.spent_on);
    expect(attempted).toEqual(["2026-10-12", "2026-10-13"]);
    expect(t.posts()).toBe(2);
    expect(() => t.service.start(review.id)).toThrow();
  });
  it("preserves uncertainty and reads the remote result without replaying the batch", async () => {
    const t = setup();
    t.fail(2, 500);
    const batch = await t.service.start(
      (await t.service.prepare(t.selections)).id,
    );
    expect(batch.items.map((i) => i.record?.state)).toEqual([
      "confirmed",
      "uncertain",
      "prepared",
    ]);
    const record = batch.items[1].record!;
    expect((await t.individual.reconcile(record.id)).state).toBe("confirmed");
    expect(t.service.get(batch.id).items[1].record?.state).toBe("confirmed");
    expect(t.posts()).toBe(2);
  });
  it("skips already confirmed or existing lines without a new POST", async () => {
    const t = setup();
    const one = await t.individual.prepare(
      t.selections[0].date,
      t.selections[0].entryId,
      1,
    );
    await t.individual.send(one.id);
    const result = await t.service.start(
      (await t.service.prepare(t.selections)).id,
    );
    expect(result.state).toBe("finished");
    expect(t.posts()).toBe(3);
  });
  it("does not create a duplicate when two selected drafts are equivalent", async () => {
    const t = setup();
    store.save({
      ...t.days[0],
      entries: [t.days[0].entries[0], { ...t.days[0].entries[0], id: "row-2" }],
    });
    const result = await t.service.start(
      (
        await t.service.prepare(
          t.selections.slice(0, 2).map((s) => ({ ...s, revision: 2 })),
        )
      ).id,
    );
    expect(result.state).toBe("interrupted");
    expect(t.posts()).toBe(1);
  });
  it("blocks a second confirmation while exposing progress from the first worker", async () => {
    const t = setup(),
      batch = await t.service.prepare(t.selections);
    let release!: () => void;
    t.hold(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    const completion = t.service.start(batch.id);
    expect(t.service.isRunning()).toBe(true);
    await vi.waitFor(() => expect(t.posts()).toBe(1));
    expect(t.service.get(batch.id).state).toBe("running");
    expect(t.service.get(batch.id).items[0].record?.state).toBe("sending");
    expect(() => t.service.start(batch.id)).toThrow();
    release();
    await completion;
    expect(t.service.isRunning()).toBe(false);
    expect(t.posts()).toBe(3);
  });
  it("recovers interrupted execution from the database without dispatching remaining rows", async () => {
    folder = mkdtempSync(join(tmpdir(), "worklog-batch-"));
    const filename = join(folder, "test.sqlite"),
      t = setup(filename);
    const review = await t.service.prepare(t.selections);
    store.beginBatch(review.id);
    store.beginSubmission(review.items[0].record!.id);
    store.close();
    store = openDraftStore(filename);
    const recovered = createBatchService(
      store,
      createSubmissionService(store, t.client),
    );
    expect(recovered.get(review.id).state).toBe("interrupted");
    expect(recovered.get(review.id).items.map((i) => i.record?.state)).toEqual([
      "sending",
      "prepared",
      "prepared",
    ]);
    expect(() => recovered.start(review.id)).toThrow();
    expect(t.posts()).toBe(0);
  });
  it("expires batch review before creation", async () => {
    const t = setup(),
      batch = await t.service.prepare(t.selections);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 16 * 60 * 1000);
    expect(() => t.service.start(batch.id)).toThrow(/expirou/);
    expect(t.posts()).toBe(0);
  });
  it("rejects changed activity configuration before creating any row", async () => {
    const t = setup(),
      batch = await t.service.prepare(t.selections);
    store.saveActivities({
      revision: 1,
      activities: [{ activityId: 202, name: "Review" }],
    });
    expect(() => t.service.start(batch.id)).toThrow(/mudou/);
    expect(t.posts()).toBe(0);
  });
  it("validates selection size, identities, revisions and repeated rows", () => {
    for (const value of [
      null,
      [],
      Array(101).fill({}),
      [{ date: "bad", entryId: "x", revision: 1 }],
      [{ date: "2026-10-12", entryId: "x", revision: 0 }],
    ])
      expect(() => validateBatchSelection(value)).toThrow();
    const s = { date: "2026-10-12", entryId: "x", revision: 1 };
    expect(() => validateBatchSelection([s, s])).toThrow();
  });
  it("requires explicit local API confirmation and preserves origin checks", async () => {
    const t = setup(),
      app = createApp(store, t.client);
    app.use(handleErrors);
    server = await new Promise<Server>((resolve) => {
      const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
    });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = (path: string, data: unknown, origin?: string) =>
      fetch(base + path, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(origin ? { Origin: origin } : {}),
        },
        body: JSON.stringify(data),
      });
    const review = await (
      await post("/api/submission-batches/prepare", { entries: t.selections })
    ).json();
    expect(
      (await post(`/api/submission-batches/${review.id}/confirm`, {})).status,
    ).toBe(400);
    expect(
      (
        await post(
          `/api/submission-batches/${review.id}/confirm`,
          { confirmed: true },
          "https://example.invalid",
        )
      ).status,
    ).toBe(403);
    expect(t.posts()).toBe(0);
    expect(
      (
        await post(`/api/submission-batches/${review.id}/confirm`, {
          confirmed: true,
        })
      ).status,
    ).toBe(202);
    await vi.waitFor(() => expect(t.posts()).toBe(3));
    const response = await fetch(`${base}/api/submission-batches/${review.id}`);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect((await response.json()).state).toBe("finished");
    expect(
      (
        await (
          await fetch(
            `${base}/api/submission-batches?from=2026-10-12&to=2026-10-12`,
          )
        ).json()
      ).batches,
    ).toHaveLength(1);
  });

  const requiredTables = [
    "draft_days",
    "day_template",
    "activity_catalog",
    "submission_records",
    "submission_batches",
  ] as const;

  function verifySqliteCopyReadOnly(candidatePath: string) {
    if (!existsSync(candidatePath)) {
      throw new Error(`Missing SQLite copy: ${candidatePath}`);
    }
    if (statSync(candidatePath).size <= 0) {
      throw new Error(`Empty SQLite copy: ${candidatePath}`);
    }
    const db = new DatabaseSync(candidatePath, { readOnly: true });
    try {
      const check = db.prepare("PRAGMA quick_check").get() as
        | { quick_check?: string }
        | undefined;
      if (check?.quick_check !== "ok") {
        throw new Error(`SQLite quick_check failed: ${check?.quick_check ?? "unknown"}`);
      }
      const tables = new Set(
        (
          db
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
            .all() as Array<{ name: string }>
        ).map((row) => row.name),
      );
      for (const table of requiredTables) {
        if (!tables.has(table)) {
          throw new Error(`Missing required table: ${table}`);
        }
      }
      return { quickCheck: check.quick_check, tables };
    } finally {
      db.close();
    }
  }

  it("preserves drafts, template, catalog, receipts and interrupted batch across a closed SQLite copy without remote calls", async () => {
    folder = mkdtempSync(join(tmpdir(), "worklog-copy-"));
    const sourcePath = join(folder, "source.sqlite");
    const copyPath = join(folder, "copy.sqlite");

    const t = setup(sourcePath);
    const incompleteDraft = store.save({
      date: "2026-10-13",
      revision: 0,
      entries: [
        {
          id: "draft-incomplete",
          issue: "",
          minutes: 45,
          comment: "Rascunho parcial",
          activity: "",
        },
      ],
    });
    const savedTemplate = store.saveDayTemplate({
      revision: 0,
      entries: [
        {
          id: "tpl-1",
          issue: "2001",
          minutes: 60,
          comment: "Rotina diaria",
          activity: "Review",
        },
      ],
    });
    const savedCatalog = store.readActivities();

    const review = await t.service.prepare(t.selections);
    t.fail(2, 500);
    const interrupted = await t.service.start(review.id);
    expect(interrupted.state).toBe("interrupted");
    expect(interrupted.items.map((item) => item.record?.state)).toEqual([
      "confirmed",
      "uncertain",
      "prepared",
    ]);

    // Cleanly close before copying so no pending WAL/SHM frames are lost.
    store.close();
    cleanupStore = () => {};
    const sourceSizeBeforeCopy = statSync(sourcePath).size;

    copyFileSync(sourcePath, copyPath);
    const inspection = verifySqliteCopyReadOnly(copyPath);
    expect(inspection.quickCheck).toBe("ok");
    for (const table of requiredTables) {
      expect(inspection.tables.has(table)).toBe(true);
    }

    const copiedStore = openDraftStore(copyPath);
    cleanupStore = () => copiedStore.close();

    const spyFetch = vi.fn<typeof fetch>().mockImplementation(async () => {
      throw new Error("Unexpected remote call during offline copy inspection");
    });
    const spyClient = createRedmineClient(
      { baseUrl: "https://example.invalid/", apiKey: "synthetic" },
      spyFetch,
    );
    const copiedBatches = createBatchService(
      copiedStore,
      createSubmissionService(copiedStore, spyClient),
    );

    const copiedSubmittedDay = copiedStore.read("2026-10-12");
    const copiedIncompleteDay = copiedStore.read("2026-10-13");
    expect(copiedSubmittedDay.entries).toEqual(t.days[0].entries);
    expect(copiedIncompleteDay).toEqual(incompleteDraft);
    expect(copiedStore.readDayTemplate()).toEqual(savedTemplate);
    expect(copiedStore.readActivities()).toEqual(savedCatalog);

    const copiedBatch = copiedBatches.get(review.id);
    expect(copiedBatch.state).toBe("interrupted");
    expect(copiedBatch.items.map((item) => item.record?.state)).toEqual([
      "confirmed",
      "uncertain",
      "prepared",
    ]);
    expect(
      copiedStore
        .submissions("2026-10-12", "2026-10-12")
        .map((record) => record.state)
        .sort(),
    ).toEqual(["confirmed", "prepared", "uncertain"]);

    expect(() => copiedBatches.start(review.id)).toThrow();
    expect(() =>
      copiedStore.save({
        ...copiedSubmittedDay,
        entries: copiedSubmittedDay.entries.map((entry) =>
          entry.id === "row-2"
            ? { ...entry, comment: "Tentativa de edicao apos copia" }
            : entry,
        ),
      }),
    ).toThrow(ConflictError);
    expect(spyFetch).not.toHaveBeenCalled();

    // Source database remains intact and readable after inspecting the copy.
    expect(statSync(sourcePath).size).toBe(sourceSizeBeforeCopy);
    const sourceInspection = verifySqliteCopyReadOnly(sourcePath);
    expect(sourceInspection.quickCheck).toBe("ok");
  });

  it("rejects missing or corrupted SQLite copies during read-only pre-check without creating an empty database", () => {
    folder = mkdtempSync(join(tmpdir(), "worklog-copy-invalid-"));
    const missingPath = join(folder, "missing.sqlite");
    const corruptedPath = join(folder, "corrupted.sqlite");
    const corruptedPayload = "not a sqlite database";
    writeFileSync(corruptedPath, corruptedPayload, "utf8");

    expect(() => verifySqliteCopyReadOnly(missingPath)).toThrow();
    expect(existsSync(missingPath)).toBe(false);

    expect(() => verifySqliteCopyReadOnly(corruptedPath)).toThrow();
    expect(statSync(corruptedPath).size).toBe(Buffer.byteLength(corruptedPayload, "utf8"));
  });
});
