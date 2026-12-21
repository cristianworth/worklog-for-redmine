import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../client/App";
import { DataAccessError } from "../client/data-access";
import { createDemoDataAccess } from "../client/demo-data-access";
import { createHttpDataAccess } from "../client/http-data-access";
import {
  executeProviderSwitch,
  providerSwitchBlockReason,
} from "../client/provider-switch";
import { RedmineSettings } from "../client/RedmineSettings";
import { WorklogDataProvider } from "../client/WorklogDataProvider";
import { createApp, handleErrors } from "../server/app";
import { createProviderRegistryFromEnv } from "../server/provider-factory";
import { openDraftStore } from "../server/storage";

const DUAL_ENV: NodeJS.ProcessEnv = {
  REDMINE_URL: "https://private-redmine.invalid/",
  REDMINE_API_KEY: "secret-redmine-token-123",
  REDMINE_ALLOW_INVALID_CERTIFICATE: "true",
  BUSINESSMAP_URL: "https://private-bm.invalid/api/v2/",
  BUSINESSMAP_API_KEY: "secret-bm-token-456",
};

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  while (cleanups.length) {
    await cleanups.pop()!();
  }
});

function createBoundHttpDataAccess(baseUrl: string) {
  const boundFetch: typeof fetch = (input, init) => {
    const url =
      typeof input === "string" && input.startsWith("/")
        ? `${baseUrl}${input}`
        : input;
    return fetch(url, init);
  };
  return createHttpDataAccess(boundFetch);
}

function createHarness(options?: {
  onRedmineIssue?: () => Promise<void> | void;
  onBusinessmapCard?: () => Promise<void> | void;
}) {
  const dir = mkdtempSync(join(tmpdir(), "worklog-e2e-"));
  const dbFile = join(dir, "worklog.sqlite");
  let redmineIssueCalls = 0;
  let businessmapCardCalls = 0;

  const injectedRequest = vi.fn<typeof fetch>(async (input) => {
    const url = String(input);
    if (url.includes("private-redmine.invalid")) {
      if (url.endsWith("/users/current.json")) {
        return Response.json({ user: { id: 7 } });
      }
      if (url.includes("/issues/1001.json")) {
        redmineIssueCalls++;
        await options?.onRedmineIssue?.();
        return Response.json({
          issue: {
            id: 1001,
            subject: "Tarefa Redmine 1001",
            status: { id: 1, name: "Aberta" },
            project: { id: 10, name: "Projeto Redmine" },
          },
        });
      }
      return Response.json({}, { status: 404 });
    }
    if (url.includes("private-bm.invalid")) {
      if (url.endsWith("/me")) {
        return Response.json({ data: { user_id: 42 } });
      }
      if (url.endsWith("/cards/1001")) {
        businessmapCardCalls++;
        await options?.onBusinessmapCard?.();
        return Response.json({
          data: {
            card_id: 1001,
            title: "Card Businessmap 1001",
            board_id: 37,
            section: 3,
          },
        });
      }
      if (url.endsWith("/boards/37")) {
        return Response.json({ data: { name: "Quadro Businessmap" } });
      }
      return Response.json({}, { status: 404 });
    }
    return Response.json({ error: "unexpected" }, { status: 404 });
  });

  let currentStore: ReturnType<typeof openDraftStore> | null = null;
  let currentServer: Server | null = null;

  async function stopServer() {
    if (currentServer) {
      const server = currentServer;
      currentServer = null;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    if (currentStore) {
      currentStore.close();
      currentStore = null;
    }
  }

  async function startServer() {
    await stopServer();
    const store = openDraftStore(dbFile);
    currentStore = store;
    const registry = createProviderRegistryFromEnv(DUAL_ENV, {
      preferredProvider: store.readProviderPreference(),
      injectedRequest,
    });
    const app = createApp(store, registry);
    app.use(handleErrors);
    const server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    currentServer = server;
    const address = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${address.port}`;
    return {
      baseUrl,
      store,
      registry,
      data: createBoundHttpDataAccess(baseUrl),
    };
  }

  cleanups.push(async () => {
    await stopServer();
    rmSync(dir, { recursive: true, force: true });
  });

  return {
    dbFile,
    startServer,
    stopServer,
    getCounts: () => ({ redmineIssueCalls, businessmapCardCalls }),
  };
}

describe("end-to-end runtime provider switch stack (#25 -> #27 -> #29 -> #31)", () => {
  it("exposes only public metadata on GET /api/provider/status without secrets or private URLs", async () => {
    const harness = createHarness();
    const { baseUrl, data } = await harness.startServer();

    const rawResponse = await fetch(`${baseUrl}/api/provider/status`);
    expect(rawResponse.status).toBe(200);
    expect(rawResponse.headers.get("cache-control")).toBe("no-store");
    const rawText = await rawResponse.text();

    expect(rawText).not.toContain("private-redmine.invalid");
    expect(rawText).not.toContain("private-bm.invalid");
    expect(rawText).not.toContain("secret-redmine-token-123");
    expect(rawText).not.toContain("secret-bm-token-456");
    expect(rawText).not.toContain("REDMINE_API_KEY");
    expect(rawText).not.toContain("BUSINESSMAP_API_KEY");

    const status = await data.readConnectionStatus();
    expect(JSON.parse(rawText)).toEqual(status);
    expect(status).toEqual({
      configured: true,
      hasApiKey: true,
      certificateException: true,
      provider: "redmine",
      providerLabel: "Redmine",
      capabilities: { remoteDeletion: true },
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
  });

  it("blocks provider switch with 409 Conflict during SQLite sending state and concurrent remote operations", async () => {
    let releaseLookup!: () => void;
    let markLookupStarted!: () => void;
    const lookupGate = new Promise<void>((resolve) => {
      releaseLookup = resolve;
    });
    const lookupStarted = new Promise<void>((resolve) => {
      markLookupStarted = resolve;
    });
    let holdLookup = false;

    const harness = createHarness({
      onRedmineIssue: async () => {
        if (!holdLookup) return;
        markLookupStarted();
        await lookupGate;
      },
    });
    const { store, data } = await harness.startServer();

    // 1. Concurrent remote operation (activeRemoteOps > 0)
    holdLookup = true;
    const inFlightLookup = data.readIssue("1001", false);
    await lookupStarted;
    await expect(data.switchProvider!("businessmap")).rejects.toThrowError(
      DataAccessError,
    );
    try {
      await data.switchProvider!("businessmap");
      expect.unreachable("Expected 409 Conflict during concurrent remote op");
    } catch (error) {
      expect(error).toBeInstanceOf(DataAccessError);
      expect((error as DataAccessError).status).toBe(409);
    }
    releaseLookup();
    holdLookup = false;
    await expect(inFlightLookup).resolves.toMatchObject({ id: 1001 });
    expect((await data.readConnectionStatus()).provider).toBe("redmine");

    // 2. Durable `sending` state in SQLite
    const catalog = await data.saveActivities({
      revision: 0,
      activities: [{ activityId: 9, name: "Desenvolvimento" }],
    });
    const [day] = await data.saveDays([
      {
        date: "2026-10-20",
        revision: 0,
        entries: [
          {
            id: "row-sending",
            issue: "1001",
            minutes: 60,
            activity: "Desenvolvimento",
            comment: "Envio em andamento",
          },
        ],
      },
    ]);
    const review = store.putReview(
      {
        id: "rev-e2e-sending",
        snapshot: {
          date: day.date,
          entryId: "row-sending",
          dayRevision: day.revision,
          catalogRevision: catalog.revision,
          issueId: 1001,
          projectId: 10,
          userId: 7,
          scope: "https://private-redmine.invalid/",
          activityId: 9,
          activityName: "Desenvolvimento",
          activityVerified: true,
          minutes: 60,
          comment: "Envio em andamento",
          subject: "Tarefa Redmine 1001",
          projectName: "Projeto Redmine",
          statusName: "Aberta",
        },
        state: "prepared",
        remoteId: null,
        message: "Pronto",
        preparedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      "fp-e2e-sending",
    );
    store.beginSubmission(review.id);

    try {
      await data.switchProvider!("businessmap");
      expect.unreachable("Expected 409 Conflict during sending state");
    } catch (error) {
      expect(error).toBeInstanceOf(DataAccessError);
      expect((error as DataAccessError).status).toBe(409);
    }
    expect(store.readProviderPreference()).toBeNull();
    expect((await data.readConnectionStatus()).provider).toBe("redmine");
  });

  it("switches redmine <-> businessmap with SQLite persistence, isolated activity tables, lookup cache clearing and /api/redmine/* 409 guards", async () => {
    const harness = createHarness();
    let session = await harness.startServer();

    // Save Redmine catalog and warm up Redmine issue lookup cache
    const redmineCatalog = await session.data.saveActivities({
      revision: 0,
      activities: [{ activityId: 9, name: "Desenvolvimento Redmine" }],
    });
    const firstRedmineIssue = await session.data.readIssue("1001", false);
    const cachedRedmineIssue = await session.data.readIssue("1001", false);
    expect(firstRedmineIssue.subject).toBe("Tarefa Redmine 1001");
    expect(cachedRedmineIssue).toEqual(firstRedmineIssue);
    expect(harness.getCounts().redmineIssueCalls).toBe(1);

    expect((await fetch(`${session.baseUrl}/api/redmine/status`)).status).toBe(200);

    // Switch Redmine -> Businessmap through client switch flow
    const switchedToBm = await executeProviderSwitch(
      session.data,
      "businessmap",
      {},
    );
    expect(switchedToBm.status.provider).toBe("businessmap");
    expect(switchedToBm.status.capabilities?.remoteDeletion).toBe(false);
    expect(switchedToBm.catalog).toEqual({ revision: 0, activities: [] });

    // Save Businessmap catalog and verify SQLite table separation
    const bmCatalog = await session.data.saveActivities({
      revision: 0,
      activities: [{ activityId: 2, name: "Desenvolvimento BM" }],
    });
    expect(await session.data.readActivities()).toEqual(bmCatalog);

    const db = new DatabaseSync(harness.dbFile, { readOnly: true });
    try {
      const legacyRow = db
        .prepare("SELECT revision, activities FROM activity_catalog WHERE id = 1")
        .get() as { revision: number; activities: string } | undefined;
      const bmRow = db
        .prepare(
          "SELECT revision, activities FROM provider_activity_catalogs WHERE provider = ?",
        )
        .get("businessmap") as { revision: number; activities: string } | undefined;
      const redmineInProviderTable = db
        .prepare(
          "SELECT revision FROM provider_activity_catalogs WHERE provider = ?",
        )
        .get("redmine");

      expect(legacyRow?.revision).toBe(redmineCatalog.revision);
      expect(JSON.parse(legacyRow!.activities)).toEqual(redmineCatalog.activities);
      expect(bmRow?.revision).toBe(bmCatalog.revision);
      expect(JSON.parse(bmRow!.activities)).toEqual(bmCatalog.activities);
      expect(redmineInProviderTable).toBeUndefined();
    } finally {
      db.close();
    }

    // Issue lookup cache must have been cleared on switch
    const bmCard = await session.data.readIssue("1001", false);
    expect(bmCard).toEqual({
      id: 1001,
      subject: "Card Businessmap 1001",
      status: { id: 3, name: "Em andamento" },
      project: { id: 37, name: "Quadro Businessmap" },
    });
    expect(harness.getCounts().businessmapCardCalls).toBe(1);

    // /api/redmine/* must be blocked with 409 while Businessmap is active
    expect((await fetch(`${session.baseUrl}/api/redmine/status`)).status).toBe(409);
    expect(
      (await fetch(`${session.baseUrl}/api/redmine/check`, { method: "POST" }))
        .status,
    ).toBe(409);
    expect(
      (await fetch(`${session.baseUrl}/api/redmine/issues/1001`)).status,
    ).toBe(409);

    // Restart server against the same SQLite file: preference & catalog persist
    session = await harness.startServer();
    expect((await session.data.readConnectionStatus()).provider).toBe("businessmap");
    expect(await session.data.readActivities()).toEqual(bmCatalog);
    expect((await fetch(`${session.baseUrl}/api/redmine/status`)).status).toBe(409);

    // Switch Businessmap -> Redmine
    const switchedToRedmine = await executeProviderSwitch(
      session.data,
      "redmine",
      {},
    );
    expect(switchedToRedmine.status.provider).toBe("redmine");
    expect(switchedToRedmine.status.capabilities?.remoteDeletion).toBe(true);
    expect(switchedToRedmine.catalog).toEqual(redmineCatalog);
    expect((await fetch(`${session.baseUrl}/api/redmine/status`)).status).toBe(200);

    // Cache was cleared on switch back, so Redmine issue endpoint is hit again
    const refreshedRedmineIssue = await session.data.readIssue("1001", false);
    expect(refreshedRedmineIssue.subject).toBe("Tarefa Redmine 1001");
    expect(harness.getCounts().redmineIssueCalls).toBe(2);

    // Restart again to confirm Redmine persistence
    session = await harness.startServer();
    expect((await session.data.readConnectionStatus()).provider).toBe("redmine");
    expect(await session.data.readActivities()).toEqual(redmineCatalog);
  });

  it("integrates RedmineSettings with live server status and hides the selector in static demo mode with zero HTTP calls", async () => {
    const harness = createHarness();
    const { data } = await harness.startServer();

    const initialStatus = await data.readConnectionStatus();
    const redmineHtml = renderToStaticMarkup(
      <WorklogDataProvider value={data}>
        <RedmineSettings onClose={() => {}} initialStatus={initialStatus} />
      </WorklogDataProvider>,
    );
    expect(redmineHtml).toContain("Acesso ao Redmine");
    expect(redmineHtml).toContain('role="radiogroup"');
    expect(redmineHtml).toMatch(
      /role="radio"[^>]*aria-checked="true"[^>]*>[\s\S]*?Redmine/,
    );
    expect(redmineHtml).not.toContain("private-redmine.invalid");
    expect(redmineHtml).not.toContain("secret-redmine-token-123");

    const { status: switchedStatus } = await executeProviderSwitch(
      data,
      "businessmap",
      {},
    );
    const businessmapHtml = renderToStaticMarkup(
      <WorklogDataProvider value={data}>
        <RedmineSettings onClose={() => {}} initialStatus={switchedStatus} />
      </WorklogDataProvider>,
    );
    expect(businessmapHtml).toContain("Acesso ao Businessmap");
    expect(businessmapHtml).toContain("WORKLOG_PROVIDER=businessmap");
    expect(businessmapHtml).toContain(
      "A exclusão remota de lançamentos apropriados está desabilitada para Businessmap",
    );
    expect(businessmapHtml).toMatch(
      /role="radio"[^>]*aria-checked="true"[^>]*>[\s\S]*?Businessmap/,
    );

    const blockedReason = providerSwitchBlockReason({ hasOpenReview: true });
    const blockedHtml = renderToStaticMarkup(
      <WorklogDataProvider value={data}>
        <RedmineSettings
          onClose={() => {}}
          initialStatus={switchedStatus}
          switchBlockedReason={blockedReason}
        />
      </WorklogDataProvider>,
    );
    expect(blockedHtml).toContain("Feche a revisão aberta antes de trocar de provedor.");
    expect(blockedHtml).toMatch(/role="radio"[^>]*disabled=""/);

    // Demo mode: zero HTTP calls and complete hiding of provider selector
    const httpSpy = vi.fn<typeof fetch>(() => {
      throw new Error("HTTP must not be called in demo mode");
    });
    vi.stubGlobal("fetch", httpSpy);

    const demo = createDemoDataAccess({ today: "2026-10-26" });
    const demoAppHtml = renderToStaticMarkup(
      <WorklogDataProvider value={demo}>
        <App />
      </WorklogDataProvider>,
    );
    const demoSettingsHtml = renderToStaticMarkup(
      <WorklogDataProvider value={demo}>
        <RedmineSettings onClose={() => {}} initialStatus={switchedStatus} />
      </WorklogDataProvider>,
    );

    expect(demoAppHtml).toContain("Demonstração · dados e envios simulados");
    expect(demoAppHtml).not.toContain("Worklog <small>Businessmap</small>");
    expect(demoSettingsHtml).toContain("Simulação isolada");
    expect(demoSettingsHtml).not.toContain("Provedor ativo");
    expect(demoSettingsHtml).not.toContain('role="radiogroup"');
    expect(demoSettingsHtml).not.toContain("WORKLOG_PROVIDER");
    expect(httpSpy).not.toHaveBeenCalled();
  });
});
