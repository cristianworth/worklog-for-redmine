import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import { isAppropriated } from "../shared/submissions";
import { createApp, handleErrors } from "./app";
import { createBusinessmapClient } from "./businessmap";
import {
  createProviderFromEnv,
  createProviderRegistryFromEnv,
} from "./provider-factory";
import { createRedmineClient } from "./redmine";
import { openDraftStore } from "./storage";

const dirs: string[] = [];
const servers: Server[] = [];

function tempStore() {
  const dir = mkdtempSync(join(tmpdir(), "worklog-provider-"));
  dirs.push(dir);
  const store = openDraftStore(join(dir, "worklog.sqlite"));
  return { dir, store };
}

async function listen(app: ReturnType<typeof createApp>) {
  app.use(handleErrors);
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  servers.push(server);
  const address = server.address() as { port: number };
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  while (servers.length) {
    const s = servers.pop()!;
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("multi-provider selection, isolation and route boundaries", () => {
  it("defaults to Redmine, selects Businessmap via WORKLOG_PROVIDER and degrades gracefully on invalid config", async () => {
    expect(createProviderFromEnv({}).id).toBe("redmine");
    expect(
      createProviderFromEnv({
        WORKLOG_PROVIDER: "businessmap",
        BUSINESSMAP_URL: "https://example.businessmap.test",
        BUSINESSMAP_API_KEY: "synthetic-key",
      }).id,
    ).toBe("businessmap");

    const onError = vi.fn();
    const invalid = createProviderFromEnv(
      { WORKLOG_PROVIDER: "unknown-tracker" },
      undefined,
      onError,
    );
    expect(onError).toHaveBeenCalledTimes(1);
    expect(invalid.status().configured).toBe(false);
    await expect(invalid.check()).rejects.toThrow(/WORKLOG_PROVIDER/);
  });

  it("isolates activity catalogs per provider in SQLite without disturbing legacy Redmine data", () => {
    const { store } = tempStore();
    try {
      const redmineSaved = store.saveActivities(
        { revision: 0, activities: [{ activityId: 9, name: "Desenvolvimento Redmine" }] },
        "redmine",
      );
      const bmSaved = store.saveActivities(
        { revision: 0, activities: [{ activityId: 2, name: "Desenvolvimento" }] },
        "businessmap",
      );
      expect(store.readActivities("redmine")).toEqual(redmineSaved);
      expect(store.readActivities("businessmap")).toEqual(bmSaved);
      expect(store.readActivities()).toEqual(redmineSaved);
    } finally {
      store.close();
    }
  });

  it("exposes /api/provider/* and blocks /api/redmine/* with 409 when Businessmap is active", async () => {
    const { store } = tempStore();
    const request = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/me"))
        return Response.json({ data: { user_id: 42 } });
      if (url.endsWith("/cards/2111"))
        return Response.json({
          data: { card_id: 2111, title: "Card sintético", board_id: 37, section: 3 },
        });
      if (url.endsWith("/boards/37"))
        return Response.json({ data: { name: "Quadro sintético" } });
      return Response.json({ error: "unexpected" }, { status: 404 });
    });
    const bm = createBusinessmapClient(
      { baseUrl: "https://example.businessmap.test/api/v2/", apiKey: "synthetic-key" },
      request,
    );
    const base = await listen(createApp(store, bm));
    try {
      const status = await (await fetch(`${base}/api/provider/status`)).json();
      expect(status).toEqual({
        configured: true,
        hasApiKey: true,
        certificateException: false,
        provider: "businessmap",
        providerLabel: "Businessmap",
        capabilities: { remoteDeletion: false },
        availableProviders: [
          {
            id: "businessmap",
            label: "Businessmap",
            configured: true,
            hasApiKey: true,
            certificateException: false,
            capabilities: { remoteDeletion: false },
          },
        ],
      });
      const check = await fetch(`${base}/api/provider/check`, { method: "POST" });
      expect(check.status).toBe(200);
      expect(await check.json()).toEqual({ authenticated: true });
      const card = await (await fetch(`${base}/api/provider/issues/2111`)).json();
      expect(card).toEqual({
        id: 2111,
        subject: "Card sintético",
        status: { id: 3, name: "Em andamento" },
        project: { id: 37, name: "Quadro sintético" },
      });

      const legacyStatus = await fetch(`${base}/api/redmine/status`);
      expect(legacyStatus.status).toBe(409);
      const legacyCheck = await fetch(`${base}/api/redmine/check`, { method: "POST" });
      expect(legacyCheck.status).toBe(409);
      const legacyIssue = await fetch(`${base}/api/redmine/issues/2111`);
      expect(legacyIssue.status).toBe(409);
    } finally {
      store.close();
    }
  });

  it("submits end-to-end via Businessmap, preserves legacy Redmine receipts and blocks remote deletion on BM", async () => {
    const { store } = tempStore();
    try {
      // 1. Create a confirmed Redmine receipt on 2026-10-19.
      store.saveActivities(
        { revision: 0, activities: [{ activityId: 9, name: "Dev" }] },
        "redmine",
      );
      const legacyDay = store.save({
        date: "2026-10-19",
        revision: 0,
        entries: [
          {
            id: "legacy-row",
            issue: "1001",
            minutes: 60,
            activity: "Dev",
            comment: "Histórico Redmine",
          },
        ],
      });
      const redmineFetch = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = String(input);
        if (url.includes("users/current.json"))
          return Response.json({ user: { id: 7 } });
        if (url.includes("issues/1001.json"))
          return Response.json({
            issue: {
              id: 1001,
              subject: "Tarefa antiga",
              status: { id: 1, name: "Aberta" },
              project: { id: 10, name: "Projeto antigo" },
            },
          });
        if (url.includes("projects/10.json"))
          return Response.json({
            project: { id: 10, time_entry_activities: [{ id: 9, name: "Dev", active: true }] },
          });
        if (url.includes("time_entries.json?") && init?.method !== "POST")
          return Response.json({ time_entries: [], total_count: 0 });
        if (url.endsWith("time_entries.json") && init?.method === "POST")
          return Response.json(
            {
              time_entry: {
                id: 5001,
                issue: { id: 1001 },
                project: { id: 10 },
                user: { id: 7 },
                activity: { id: 9 },
                spent_on: "2026-10-19",
                hours: 1,
                comments: "Histórico Redmine",
                created_on: "2026-10-19T12:00:00Z",
              },
            },
            { status: 201 },
          );
        return Response.json({}, { status: 404 });
      });
      const redmineBase = await listen(
        createApp(
          store,
          createRedmineClient(
            { baseUrl: "https://redmine.example.test/", apiKey: "redmine-key" },
            redmineFetch,
          ),
        ),
      );
      const redminePrep = await (
        await fetch(`${redmineBase}/api/submissions/prepare`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            date: "2026-10-19",
            entryId: "legacy-row",
            revision: legacyDay.revision,
          }),
        })
      ).json();
      const redmineConfirm = await (
        await fetch(`${redmineBase}/api/submissions/${redminePrep.id}/confirm`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ confirmed: true }),
        })
      ).json();
      expect(redmineConfirm.state).toBe("confirmed");

      // 2. Switch to Businessmap on the exact same SQLite database.
      const bmFetch = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = String(input);
        if (url.endsWith("/me"))
          return Response.json({ data: { user_id: 7 } });
        if (url.endsWith("/cards/2111"))
          return Response.json({
            data: { card_id: 2111, title: "Card BM", board_id: 37, section: 3 },
          });
        if (url.endsWith("/boards/37"))
          return Response.json({ data: { name: "Board 37" } });
        if (url.includes("/loggedTimeCategories"))
          return Response.json({
            data: [{ category_id: 2, label: "Desenvolvimento", is_enabled: 1 }],
          });
        if (url.includes("/loggedTime?") && init?.method !== "POST")
          return Response.json({
            data: [],
            pagination: { all_pages: 0, current_page: 1, results_per_page: 200 },
          });
        if (url.endsWith("/loggedTime/8001"))
          return Response.json({
            data: {
              logged_time_id: 8001,
              card_id: 2111,
              user_id: 7,
              category_id: 2,
              date: "2026-11-23",
              time: 3600,
              comment: "Trabalho no BM",
              logged_at: "2026-11-23 15:00:00",
            },
          });
        if (url.endsWith("/loggedTime") && init?.method === "POST")
          return Response.json({
            data: {
              logged_time_id: 8001,
              card_id: 2111,
              user_id: 7,
              category_id: 2,
              date: "2026-11-23",
              time: 3600,
              comment: "Trabalho no BM",
              logged_at: "2026-11-23 15:00:00",
            },
          });
        return Response.json({}, { status: 404 });
      });
      const bmBase = await listen(
        createApp(
          store,
          createBusinessmapClient(
            { baseUrl: "https://bm.example.test/api/v2/", apiKey: "bm-key" },
            bmFetch,
          ),
        ),
      );

      // Businessmap catalog starts empty and isolated from Redmine.
      expect(await (await fetch(`${bmBase}/api/activities`)).json()).toEqual({
        revision: 0,
        activities: [],
      });
      await fetch(`${bmBase}/api/activities`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          revision: 0,
          activities: [{ activityId: 2, name: "Desenvolvimento" }],
        }),
      });
      expect(store.readActivities("redmine").activities).toEqual([
        { activityId: 9, name: "Dev" },
      ]);

      // Legacy Redmine receipt stays protected and cannot be verified or deleted under Businessmap.
      const legacyVerify = await fetch(
        `${bmBase}/api/submissions/${redmineConfirm.id}/verify`,
        { method: "POST" },
      );
      expect(legacyVerify.status).toBe(409);

      // Prepare & confirm a Businessmap row.
      const bmDay = store.save({
        date: "2026-11-23",
        revision: 0,
        entries: [
          {
            id: "bm-row",
            issue: "2111",
            minutes: 60,
            activity: "Desenvolvimento",
            comment: "Trabalho no BM",
          },
        ],
      });
      const bmPrep = await (
        await fetch(`${bmBase}/api/submissions/prepare`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            date: "2026-11-23",
            entryId: "bm-row",
            revision: bmDay.revision,
          }),
        })
      ).json();
      expect(bmPrep.state).toBe("prepared");
      expect(bmPrep.snapshot.provider).toBe("businessmap");

      const bmConfirm = await (
        await fetch(`${bmBase}/api/submissions/${bmPrep.id}/confirm`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ confirmed: true }),
        })
      ).json();
      expect(bmConfirm.state).toBe("confirmed");
      expect(bmConfirm.remoteId).toBe(8001);

      // Remote deletion is explicitly blocked on Businessmap without mutating the receipt.
      const bmDelete = await fetch(`${bmBase}/api/submissions/${bmConfirm.id}/delete`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirmed: true, revision: bmDay.revision }),
      });
      expect(bmDelete.status).toBe(400);
      expect((await bmDelete.json()).error).toMatch(/não está habilitada para Businessmap/);
      expect(store.submission(bmConfirm.id)?.deletion).toBeUndefined();

      // Cross-provider deletion attempt (BM receipt while Redmine is active) must return 409
      // WITHOUT mutating the BM receipt or breaking subsequent BM verification.
      const crossDelete = await fetch(
        `${redmineBase}/api/submissions/${bmConfirm.id}/delete`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ confirmed: true, revision: bmDay.revision }),
        },
      );
      expect(crossDelete.status).toBe(409);
      const untouched = store.submission(bmConfirm.id);
      expect(untouched?.deletion).toBeUndefined();
      expect(isAppropriated(untouched ?? undefined)).toBe(true);

      // Switching back to Businessmap: verify succeeds and records Businessmap (not Redmine) in the audit message.
      const bmVerified = await (
        await fetch(`${bmBase}/api/submissions/${bmConfirm.id}/verify`, {
          method: "POST",
        })
      ).json();
      expect(bmVerified.verification).toBe("matched");
      expect(bmVerified.message).toContain("Businessmap");
      expect(bmVerified.message).not.toContain("Redmine");
      expect(isAppropriated(bmVerified)).toBe(true);

      // Divergent verification on Businessmap also cites Businessmap, and Redmine cites Redmine.
      const bmDifferent = store.recordVerification(bmConfirm.id, {
        result: "different",
        createdAt: null,
      });
      expect(bmDifferent.message).toContain("Businessmap");
      expect(bmDifferent.message).not.toContain("Redmine");
      const redmineDifferent = store.recordVerification(redmineConfirm.id, {
        result: "different",
        createdAt: null,
      });
      expect(redmineDifferent.message).toContain("Redmine");
    } finally {
      store.close();
    }
  });

  it("blocks Businessmap submission before POST when loggedTime pagination is short or ends with an empty page", async () => {
    const scenarios = [
      {
        name: "short intermediate page",
        pages: [
          {
            pagination: { all_pages: 2, current_page: 1, results_per_page: 200 },
            data: [{ logged_time_id: 901, card_id: 2111, user_id: 7, category_id: 1, date: "2026-11-23", time: 600, comment: "other" }],
          },
          {
            pagination: { all_pages: 2, current_page: 2, results_per_page: 200 },
            data: [{ logged_time_id: 902, card_id: 2111, user_id: 7, category_id: 1, date: "2026-11-23", time: 600, comment: "other" }],
          },
        ],
      },
      {
        name: "empty final page with all_pages=2",
        pages: [
          {
            pagination: { all_pages: 2, current_page: 1, results_per_page: 1 },
            data: [{ logged_time_id: 901, card_id: 2111, user_id: 7, category_id: 1, date: "2026-11-23", time: 600, comment: "other" }],
          },
          {
            pagination: { all_pages: 2, current_page: 2, results_per_page: 1 },
            data: [],
          },
        ],
      },
    ];

    for (const scenario of scenarios) {
      const { store } = tempStore();
      let postCount = 0;
      let loggedTimeCall = 0;
      const bmFetch = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = String(input);
        if (init?.method === "POST") {
          postCount++;
          return Response.json({ data: { logged_time_id: 9999 } });
        }
        if (url.endsWith("/me")) return Response.json({ data: { user_id: 7 } });
        if (url.endsWith("/cards/2111"))
          return Response.json({ data: { card_id: 2111, title: "Card BM", board_id: 37, section: 3 } });
        if (url.endsWith("/boards/37")) return Response.json({ data: { name: "Board 37" } });
        if (url.includes("/loggedTimeCategories"))
          return Response.json({ data: [{ category_id: 2, label: "Desenvolvimento", is_enabled: 1 }] });
        if (url.includes("/loggedTime?")) {
          const page = Number(new URL(url).searchParams.get("page") ?? "1");
          loggedTimeCall++;
          return Response.json(scenario.pages[page - 1] ?? scenario.pages[0]);
        }
        return Response.json({}, { status: 404 });
      });
      try {
        store.saveActivities(
          { revision: 0, activities: [{ activityId: 2, name: "Desenvolvimento" }] },
          "businessmap",
        );
        const day = store.save({
          date: "2026-11-23",
          revision: 0,
          entries: [
            {
              id: "bm-row",
              issue: "2111",
              minutes: 60,
              activity: "Desenvolvimento",
              comment: `Cenário ${scenario.name}`,
            },
          ],
        });
        const base = await listen(
          createApp(
            store,
            createBusinessmapClient(
              { baseUrl: "https://bm.example.test/api/v2/", apiKey: "bm-key" },
              bmFetch,
            ),
          ),
        );
        const prep = await fetch(`${base}/api/submissions/prepare`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            date: "2026-11-23",
            entryId: "bm-row",
            revision: day.revision,
          }),
        });
        expect(prep.status).toBe(502);
        expect(loggedTimeCall).toBeGreaterThanOrEqual(1);
        expect(postCount).toBe(0);
      } finally {
        store.close();
      }
    }
  });

  it("shares account, card and global categories within Businessmap batch preparation and surfaces provider errors", async () => {
    const { store } = tempStore();
    try {
      store.saveActivities(
        { revision: 0, activities: [{ activityId: 2, name: "Desenvolvimento" }] },
        "businessmap",
      );
      const day = store.save({
        date: "2026-11-23",
        revision: 0,
        entries: [
          { id: "r1", issue: "2111", minutes: 60, activity: "Desenvolvimento", comment: "Linha 1" },
          { id: "r2", issue: "2111", minutes: 30, activity: "Desenvolvimento", comment: "Linha 2" },
          { id: "r3", issue: "2104", minutes: 45, activity: "Desenvolvimento", comment: "Linha 3" },
        ],
      });
      const bmFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
        const url = String(input);
        if (url.endsWith("/me")) return Response.json({ data: { user_id: 7 } });
        if (url.endsWith("/cards/2111"))
          return Response.json({ data: { card_id: 2111, title: "Card 2111", board_id: 37, section: 3 } });
        if (url.endsWith("/cards/2104"))
          return Response.json({ data: { card_id: 2104, title: "Card 2104", board_id: 38, section: 3 } });
        if (url.endsWith("/boards/37")) return Response.json({ data: { name: "Board 37" } });
        if (url.endsWith("/boards/38")) return Response.json({ data: { name: "Board 38" } });
        if (url.includes("/loggedTimeCategories"))
          return Response.json({ data: [{ category_id: 2, label: "Desenvolvimento", is_enabled: 1 }] });
        if (url.includes("/loggedTime?"))
          return Response.json({
            data: [],
            pagination: { all_pages: 0, current_page: 1, results_per_page: 200 },
          });
        return Response.json({}, { status: 404 });
      });
      const base = await listen(
        createApp(
          store,
          createBusinessmapClient(
            { baseUrl: "https://bm.example.test/api/v2/", apiKey: "bm-key" },
            bmFetch,
          ),
        ),
      );
      const res = await fetch(`${base}/api/submission-batches/prepare`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          entries: day.entries.map((entry) => ({
            date: day.date,
            entryId: entry.id,
            revision: day.revision,
          })),
        }),
      });
      expect(res.status).toBe(200);
      const batch = await res.json();
      expect(batch.items.every((item: any) => item.record?.state === "prepared")).toBe(true);
      const urls = bmFetch.mock.calls.map(([u]) => String(u));
      // Shared across all 3 rows in the batch preparation:
      expect(urls.filter((u) => u.endsWith("/me"))).toHaveLength(1);
      expect(urls.filter((u) => u.endsWith("/cards/2111"))).toHaveLength(1);
      expect(urls.filter((u) => u.includes("/loggedTimeCategories"))).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  it("executes multi-day Businessmap batches chronologically (oldest date first) while keeping review display newest first", async () => {
    const { store } = tempStore();
    try {
      store.saveActivities(
        { revision: 0, activities: [{ activityId: 2, name: "Desenvolvimento" }] },
        "businessmap",
      );
      const day23 = store.save({
        date: "2026-11-23",
        revision: 0,
        entries: [
          { id: "d23-1", issue: "2111", minutes: 60, activity: "Desenvolvimento", comment: "Dia 23 linha 1" },
          { id: "d23-2", issue: "2111", minutes: 30, activity: "Desenvolvimento", comment: "Dia 23 linha 2" },
        ],
      });
      const day24 = store.save({
        date: "2026-11-24",
        revision: 0,
        entries: [
          { id: "d24-1", issue: "2111", minutes: 50, activity: "Desenvolvimento", comment: "Dia 24 linha 1" },
        ],
      });
      const posted: { date: string; comment: string }[] = [];
      let nextId = 7000;
      const bmFetch = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = String(input);
        if (url.endsWith("/me")) return Response.json({ data: { user_id: 7 } });
        if (url.endsWith("/cards/2111"))
          return Response.json({ data: { card_id: 2111, title: "Card 2111", board_id: 37, section: 3 } });
        if (url.endsWith("/boards/37")) return Response.json({ data: { name: "Board 37" } });
        if (url.includes("/loggedTimeCategories"))
          return Response.json({ data: [{ category_id: 2, label: "Desenvolvimento", is_enabled: 1 }] });
        if (url.includes("/loggedTime?") && init?.method !== "POST")
          return Response.json({
            data: [],
            pagination: { all_pages: 0, current_page: 1, results_per_page: 200 },
          });
        if (url.endsWith("/loggedTime") && init?.method === "POST") {
          const body = JSON.parse(String(init.body));
          posted.push({ date: body.date, comment: body.comment });
          return Response.json({
            data: {
              logged_time_id: ++nextId,
              card_id: body.card_id,
              user_id: 7,
              category_id: body.category_id,
              date: body.date,
              time: body.time,
              comment: body.comment,
              logged_at: "2026-12-03 20:00:00",
            },
          });
        }
        return Response.json({}, { status: 404 });
      });
      const base = await listen(
        createApp(
          store,
          createBusinessmapClient(
            { baseUrl: "https://bm.example.test/api/v2/", apiKey: "bm-key" },
            bmFetch,
          ),
        ),
      );
      const prepared = await (
        await fetch(`${base}/api/submission-batches/prepare`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            entries: [
              { date: "2026-11-24", entryId: "d24-1", revision: day24.revision },
              { date: "2026-11-23", entryId: "d23-1", revision: day23.revision },
              { date: "2026-11-23", entryId: "d23-2", revision: day23.revision },
            ],
          }),
        })
      ).json();
      // Display order remains newest date first:
      expect(prepared.items.map((item: any) => item.selection.date)).toEqual([
        "2026-11-24",
        "2026-11-23",
        "2026-11-23",
      ]);

      await fetch(`${base}/api/submission-batches/${prepared.id}/confirm`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirmed: true }),
      });
      let finalBatch = prepared;
      for (let i = 0; i < 40; i++) {
        finalBatch = await (
          await fetch(`${base}/api/submission-batches/${prepared.id}`)
        ).json();
        if (finalBatch.state === "finished") break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(finalBatch.state).toBe("finished");
      // Execution order sent to Businessmap is ascending (oldest date first, preserving row order within each day):
      expect(posted).toEqual([
        { date: "2026-11-23", comment: "Dia 23 linha 1" },
        { date: "2026-11-23", comment: "Dia 23 linha 2" },
        { date: "2026-11-24", comment: "Dia 24 linha 1" },
      ]);
      // Stored batch display order stays newest date first:
      expect(finalBatch.items.map((item: any) => item.selection.date)).toEqual([
        "2026-11-24",
        "2026-11-23",
        "2026-11-23",
      ]);
    } finally {
      store.close();
    }
  });
});

describe("dynamic provider resolution, SQLite fallback and safe metadata", () => {
  it("uses SQLite preference when present and falls back to WORKLOG_PROVIDER or redmine", () => {
    const dir = mkdtempSync(join(tmpdir(), "worklog-registry-"));
    dirs.push(dir);
    const dbFile = join(dir, "worklog.sqlite");

    const env = {
      WORKLOG_PROVIDER: "businessmap",
      REDMINE_URL: "https://redmine.secret.test",
      REDMINE_API_KEY: "redmine-secret-key",
      BUSINESSMAP_URL: "https://bm.secret.test",
      BUSINESSMAP_API_KEY: "bm-secret-key",
    };

    const first = openDraftStore(dbFile);
    try {
      expect(first.readProviderPreference()).toBeNull();
      const fromEnv = createProviderRegistryFromEnv(env, {
        preferredProvider: first.readProviderPreference(),
      });
      expect(fromEnv.active().id).toBe("businessmap");

      const defaultFallback = createProviderRegistryFromEnv(
        { REDMINE_URL: env.REDMINE_URL, REDMINE_API_KEY: env.REDMINE_API_KEY },
        { preferredProvider: first.readProviderPreference() },
      );
      expect(defaultFallback.active().id).toBe("redmine");

      first.saveProviderPreference("redmine");
    } finally {
      first.close();
    }

    const reopened = openDraftStore(dbFile);
    try {
      const fromSqlite = createProviderRegistryFromEnv(env, {
        preferredProvider: reopened.readProviderPreference(),
      });
      expect(fromSqlite.active().id).toBe("redmine");
    } finally {
      reopened.close();
    }
  });

  it("exposes only non-sensitive public metadata in GET /api/provider/status", async () => {
    const { store } = tempStore();
    try {
      const registry = createProviderRegistryFromEnv(
        {
          REDMINE_URL: "https://private-redmine.internal/path",
          REDMINE_API_KEY: "super-secret-redmine-key",
          REDMINE_ALLOW_INVALID_CERTIFICATE: "true",
          BUSINESSMAP_URL: "https://private-bm.internal/path",
          BUSINESSMAP_API_KEY: "super-secret-bm-key",
        },
        { preferredProvider: "businessmap" },
      );
      const base = await listen(createApp(store, registry));
      const res = await fetch(`${base}/api/provider/status`);
      expect(res.status).toBe(200);
      const raw = await res.text();
      expect(raw).not.toContain("private-redmine.internal");
      expect(raw).not.toContain("private-bm.internal");
      expect(raw).not.toContain("super-secret-redmine-key");
      expect(raw).not.toContain("super-secret-bm-key");

      const body = JSON.parse(raw);
      expect(body).toEqual({
        configured: true,
        hasApiKey: true,
        certificateException: false,
        provider: "businessmap",
        providerLabel: "Businessmap",
        capabilities: { remoteDeletion: false },
        availableProviders: [
          {
            id: "redmine",
            label: "Redmine",
            configured: true,
            hasApiKey: true,
            certificateException: true,
            capabilities: { remoteDeletion: true },
          },
          {
            id: "businessmap",
            label: "Businessmap",
            configured: true,
            hasApiKey: true,
            certificateException: false,
            capabilities: { remoteDeletion: false },
          },
        ],
      });
    } finally {
      store.close();
    }
  });

  it("degrades safely with createMisconfiguredProvider on missing or partial .env without leaking secrets", async () => {
    const { store } = tempStore();
    try {
      // 1. Completely missing .env
      const emptyRegistry = createProviderRegistryFromEnv({});
      const emptyBase = await listen(createApp(store, emptyRegistry));
      const emptyStatus = await (
        await fetch(`${emptyBase}/api/provider/status`)
      ).json();
      expect(emptyStatus).toEqual({
        configured: false,
        hasApiKey: false,
        certificateException: false,
        provider: "redmine",
        providerLabel: "Redmine",
        capabilities: { remoteDeletion: true },
        availableProviders: [
          {
            id: "redmine",
            label: "Redmine",
            configured: false,
            hasApiKey: false,
            certificateException: false,
            capabilities: { remoteDeletion: true },
          },
          {
            id: "businessmap",
            label: "Businessmap",
            configured: false,
            hasApiKey: false,
            certificateException: false,
            capabilities: { remoteDeletion: false },
          },
        ],
      });

      // Local drafts remain accessible when .env is missing.
      const daysRes = await fetch(
        `${emptyBase}/api/days?from=2026-10-19&to=2026-10-23`,
      );
      expect(daysRes.status).toBe(200);

      // 2. Partial/invalid .env with secrets and certificate exception
      const onError = vi.fn();
      const partialRegistry = createProviderRegistryFromEnv(
        {
          WORKLOG_PROVIDER: "redmine",
          REDMINE_API_KEY: "secret-api-token-123",
          REDMINE_ALLOW_INVALID_CERTIFICATE: "true",
          BUSINESSMAP_URL: "http://insecure.internal.test/private",
          BUSINESSMAP_API_KEY: "bm-secret-token-456",
        },
        { onConfigError: onError },
      );
      expect(onError).toHaveBeenCalledTimes(2);
      const partialBase = await listen(createApp(store, partialRegistry));
      const statusRes = await fetch(`${partialBase}/api/provider/status`);
      expect(statusRes.status).toBe(200);
      const statusRaw = await statusRes.text();
      expect(statusRaw).not.toContain("secret-api-token-123");
      expect(statusRaw).not.toContain("bm-secret-token-456");
      expect(statusRaw).not.toContain("insecure.internal.test");
      expect(JSON.parse(statusRaw)).toEqual({
        configured: false,
        hasApiKey: false,
        certificateException: false,
        provider: "redmine",
        providerLabel: "Redmine",
        capabilities: { remoteDeletion: true },
        availableProviders: [
          {
            id: "redmine",
            label: "Redmine",
            configured: false,
            hasApiKey: false,
            certificateException: false,
            capabilities: { remoteDeletion: true },
          },
          {
            id: "businessmap",
            label: "Businessmap",
            configured: false,
            hasApiKey: false,
            certificateException: false,
            capabilities: { remoteDeletion: false },
          },
        ],
      });

      const checkRes = await fetch(`${partialBase}/api/provider/check`, {
        method: "POST",
      });
      expect(checkRes.status).toBe(503);
      const checkRaw = await checkRes.text();
      expect(checkRaw).not.toContain("secret-api-token-123");
      expect(checkRaw).not.toContain("bm-secret-token-456");
      expect(checkRaw).not.toContain("insecure.internal.test");
      expect(JSON.parse(checkRaw).code).toBe("configuration");

      // 3. Invalid WORKLOG_PROVIDER without SQLite preference
      const invalidFallbackOnError = vi.fn();
      const invalidFallbackRegistry = createProviderRegistryFromEnv(
        { WORKLOG_PROVIDER: "unknown-provider" },
        { onConfigError: invalidFallbackOnError },
      );
      expect(invalidFallbackOnError).toHaveBeenCalledTimes(1);
      expect(invalidFallbackRegistry.active().status().configured).toBe(false);
      await expect(invalidFallbackRegistry.active().check()).rejects.toThrow(
        /WORKLOG_PROVIDER/,
      );
    } finally {
      store.close();
    }
  });
});
