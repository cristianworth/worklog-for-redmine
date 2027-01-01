import { afterEach, describe, expect, it, vi } from "vitest";
import { createBusinessmapClient } from "./businessmap";
import { createSubmissionService } from "./submissions";
import { openDraftStore } from "./storage";
import { isAppropriated } from "../shared/submissions";

const config = {
  baseUrl: "https://example.businessmap.test/api/v2/",
  apiKey: "synthetic-bm-key",
};
const date = "2026-11-18";
const entry = {
  id: "synthetic-entry-bm-1",
  issue: "9001",
  minutes: 100,
  activity: "Atividade Sintética",
  comment: "Atividade fictícia; segundo trecho sintético; ",
};
const remoteEntry = {
  logged_time_id: 7001,
  card_id: 9001,
  user_id: 77,
  category_id: 7,
  date,
  time: 6000,
  comment: "Atividade fictícia; segundo trecho sintético;",
  logged_at: "2026-11-18T18:53:09+00:00",
};
const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

let store: ReturnType<typeof openDraftStore> | undefined;
afterEach(() => {
  vi.restoreAllMocks();
  store?.close();
  store = undefined;
});

function setup(remote: typeof remoteEntry) {
  store = openDraftStore(":memory:");
  store.saveActivities(
    {
      revision: 0,
      activities: [{ activityId: 7, name: "Atividade Sintética" }],
    },
    "businessmap",
  );
  const request = vi
    .fn<typeof fetch>()
    .mockImplementation(async (input, options) => {
      if (options?.method && options.method !== "GET")
        throw new Error("Reconciliation must stay read-only.");
      const url = new URL(String(input));
      if (url.pathname.endsWith("/me"))
        return jsonResponse({ data: { user_id: 77 } });
      if (url.pathname.endsWith("/cards/9001"))
        return jsonResponse({
          data: {
            card_id: 9001,
            title: "Card sintético",
            board_id: 77,
            section: 3,
          },
        });
      if (url.pathname.endsWith("/boards/77"))
        return jsonResponse({ data: { name: "Quadro Sintético" } });
      if (url.pathname.endsWith("/loggedTimeCategories"))
        return jsonResponse({
          data: [
            { category_id: 7, label: "Atividade Sintética", is_enabled: 1 },
          ],
        });
      if (url.pathname.endsWith("/loggedTime/7001"))
        return jsonResponse({ data: { ...remote } });
      if (url.pathname.endsWith("/loggedTime"))
        return jsonResponse({
          pagination: { all_pages: 1, current_page: 1, results_per_page: 200 },
          data: [{ ...remote }],
        });
      throw new Error(`Unexpected synthetic Businessmap request: ${url.pathname}`);
    });
  const day = store.save({ date, revision: 0, entries: [entry] });
  const client = createBusinessmapClient(config, request);
  return {
    store,
    client,
    day,
    request,
    service: createSubmissionService(store, client),
  };
}

describe("Businessmap canonical reconciliation", () => {
  it("clears a stale yellow divergence when only the trailing comment whitespace differs", async () => {
    const remote = { ...remoteEntry };
    const t = setup(remote);
    const prepared = await t.service.prepare(date, entry.id, t.day.revision);
    expect(prepared).toMatchObject({ state: "existing", remoteId: 7001 });

    // Reproduce the persisted yellow state left by the old raw-comment comparison.
    t.store.recordVerification(prepared.id, {
      result: "different",
      createdAt: null,
    });
    expect(isAppropriated(t.store.submission(prepared.id) ?? undefined)).toBe(
      false,
    );

    const checked = await t.service.verify(prepared.id);
    expect(checked).toMatchObject({
      state: "existing",
      remoteId: 7001,
      verification: "matched",
      verificationMismatches: null,
    });
    expect(checked.message).toContain("Businessmap");
    expect(checked.message).not.toContain("Redmine");
    expect(isAppropriated(checked)).toBe(true);
    expect(t.request.mock.calls.every(([, options]) => options?.method === "GET"))
      .toBe(true);
  });

  it("surfaces the exact divergent fields when duration and comment genuinely differ", async () => {
    const remote = { ...remoteEntry };
    const t = setup(remote);
    const prepared = await t.service.prepare(date, entry.id, t.day.revision);
    expect(prepared).toMatchObject({ state: "existing", remoteId: 7001 });

    remote.time = 5400;
    remote.comment = "Outro assunto sintético";
    const checked = await t.service.verify(prepared.id);
    expect(checked).toMatchObject({
      state: "existing",
      remoteId: 7001,
      verification: "different",
      verificationMismatches: ["duração", "observação"],
    });
    expect(checked.message).toContain("duração, observação");
    expect(isAppropriated(checked)).toBe(false);
  });
});
