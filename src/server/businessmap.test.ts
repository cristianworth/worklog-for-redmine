import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import https from "node:https";
import { afterEach, describe, expect, it, vi } from "vitest";
import { certificateExceptionRequest } from "./redmine-transport";
import {
  BUSINESSMAP_MAX_COMMENT_LENGTH,
  businessmapTimestamp,
  createBusinessmapClient,
  matchesBusinessmapTimeEntry,
  readBusinessmapConfig,
  validateBusinessmapSnapshot,
} from "./businessmap";
import type { SubmissionSnapshot } from "../shared/submissions";

afterEach(() => vi.restoreAllMocks());

const config = {
  baseUrl: "https://example.businessmap.test/api/v2/",
  apiKey: "synthetic-bm-key",
};

const sampleSnapshot = (
  overrides: Partial<SubmissionSnapshot> = {},
): SubmissionSnapshot => ({
  provider: "businessmap",
  date: "2026-11-23",
  entryId: "row-1",
  dayRevision: 1,
  catalogRevision: 1,
  issueId: 9001,
  projectId: 77,
  userId: 42,
  scope: createHash("sha256")
    .update(JSON.stringify(["businessmap", config.baseUrl, 42]))
    .digest("hex"),
  activityId: 2,
  activityName: "Desenvolvimento",
  activityVerified: true,
  minutes: 90,
  comment: "Implementação sintética de teste",
  subject: "Card sintético",
  projectName: "Quadro sintético",
  statusName: "Em andamento",
  ...overrides,
});

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

describe("Businessmap configuration", () => {
  it("returns null when unconfigured and normalizes HTTPS base URL to /api/v2/", () => {
    expect(readBusinessmapConfig({})).toBeNull();
    expect(
      readBusinessmapConfig({
        BUSINESSMAP_URL: "https://example.businessmap.test",
        BUSINESSMAP_API_KEY: "synthetic-key",
      }),
    ).toEqual({
      baseUrl: "https://example.businessmap.test/api/v2/",
      apiKey: "synthetic-key",
    });
    expect(
      readBusinessmapConfig({
        BUSINESSMAP_URL: "https://example.businessmap.test/api/v2/",
        BUSINESSMAP_API_KEY: "synthetic-key",
      }),
    ).toEqual({
      baseUrl: "https://example.businessmap.test/api/v2/",
      apiKey: "synthetic-key",
    });
  });

  it("rejects non-HTTPS, credentials in URL, invalid key and invalid TLS flag", () => {
    expect(() =>
      readBusinessmapConfig({
        BUSINESSMAP_URL: "http://example.businessmap.test",
        BUSINESSMAP_API_KEY: "synthetic-key",
      }),
    ).toThrow(/HTTPS/);
    expect(() =>
      readBusinessmapConfig({
        BUSINESSMAP_URL: "https://user:pass@example.businessmap.test",
        BUSINESSMAP_API_KEY: "synthetic-key",
      }),
    ).toThrow(/HTTPS/);
    expect(() =>
      readBusinessmapConfig({
        BUSINESSMAP_URL: "https://example.businessmap.test",
        BUSINESSMAP_API_KEY: "invalid key with space",
      }),
    ).toThrow(/chave de API/i);
    expect(() =>
      readBusinessmapConfig({
        BUSINESSMAP_URL: "https://example.businessmap.test",
        BUSINESSMAP_API_KEY: "synthetic-key",
        BUSINESSMAP_ALLOW_INVALID_CERTIFICATE: "yes",
      }),
    ).toThrow(/true ou false/);
  });
});

describe("Businessmap contract and validation", () => {
  it("reports provider metadata, never leaks API key and disables remote deletion", () => {
    const client = createBusinessmapClient(config, vi.fn());
    expect(client.id).toBe("businessmap");
    expect(client.label).toBe("Businessmap");
    expect(client.capabilities).toEqual({ remoteDeletion: false });
    expect(client.status()).toEqual({
      configured: true,
      hasApiKey: true,
      certificateException: false,
    });
    expect(JSON.stringify(client.status())).not.toContain("synthetic-bm-key");
  });

  it("verifies account via /me and computes a namespaced scope distinct from Redmine", async () => {
    const request = vi.fn<typeof fetch>().mockImplementation(async () =>
      jsonResponse({ data: { user_id: 42, username: "synthetic" } }),
    );
    const client = createBusinessmapClient(config, request);
    expect(await client.check()).toEqual({ authenticated: true });
    const account = await client.account();
    expect(account.id).toBe(42);
    const redmineLikeScope = createHash("sha256")
      .update(JSON.stringify([config.baseUrl, 42]))
      .digest("hex");
    expect(account.scope).not.toBe(redmineLikeScope);
    expect(account.scope).toBe(sampleSnapshot().scope);
    const [url, init] = request.mock.calls[0];
    expect(String(url)).toBe("https://example.businessmap.test/api/v2/me");
    expect(init?.headers).toMatchObject({ apikey: "synthetic-bm-key" });
    expect(init?.redirect).toBe("manual");
  });

  it("looks up card details and board name, falling back cleanly when board read is forbidden", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          data: { card_id: 9001, title: "Card sintético", board_id: 77, section: 3 },
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ data: { name: "Quadro Sintético" } }))
      .mockResolvedValueOnce(
        jsonResponse({
          data: { card_id: 9002, title: "Card arquivado", board_id: 78, is_archived: 1, section: 5 },
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ error: "forbidden" }, 403));

    const client = createBusinessmapClient(config, request);
    expect(await client.issue("9001")).toEqual({
      id: 9001,
      subject: "Card sintético",
      status: { id: 3, name: "Em andamento" },
      project: { id: 77, name: "Quadro Sintético" },
    });
    expect(await client.issue("9002")).toEqual({
      id: 9002,
      subject: "Card arquivado",
      status: { id: 5, name: "Arquivado" },
      project: { id: 78, name: "Quadro #78" },
    });
  });

  it("loads enabled logged time categories and filters disabled ones", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        data: [
          { category_id: 1, label: "Produto", is_enabled: 1 },
          { category_id: 2, label: "Desenvolvimento", is_enabled: 1 },
          { category_id: 9, label: "Legado", is_enabled: 0 },
        ],
      }),
    );
    const client = createBusinessmapClient(config, request);
    expect(await client.availableActivities(77)).toEqual([
      { id: 1, name: "Produto" },
      { id: 2, name: "Desenvolvimento" },
    ]);
  });

  it("validates positive duration and 1000-char comment limit without silent truncation or rounding", () => {
    expect(validateBusinessmapSnapshot(sampleSnapshot({ minutes: 0 }))).toMatch(
      /maior que zero/,
    );
    expect(
      validateBusinessmapSnapshot(
        sampleSnapshot({ comment: "a".repeat(BUSINESSMAP_MAX_COMMENT_LENGTH + 1) }),
      ),
    ).toMatch(/1000 caracteres/);
    expect(
      validateBusinessmapSnapshot(
        sampleSnapshot({ comment: "a".repeat(BUSINESSMAP_MAX_COMMENT_LENGTH), minutes: 1 }),
      ),
    ).toBeNull();
  });

  it("paginates existing loggedTime strictly and matches exact seconds, card, user, category and comment", async () => {
    const snapshot = sampleSnapshot();
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          pagination: { all_pages: 2, current_page: 1, results_per_page: 1 },
          data: [
            {
              logged_time_id: 500,
              card_id: 9001,
              user_id: 42,
              category_id: 2,
              date: "2026-11-23",
              time: 3600,
              comment: snapshot.comment,
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          pagination: { all_pages: 2, current_page: 2, results_per_page: 1 },
          data: [
            {
              logged_time_id: 501,
              card_id: 9001,
              user_id: 42,
              category_id: 2,
              date: "2026-11-23",
              time: 5400,
              comment: snapshot.comment,
            },
          ],
        }),
      );

    const client = createBusinessmapClient(config, request);
    expect(await client.existingTimeEntries(snapshot)).toEqual([501]);
    expect(String(request.mock.calls[0][0])).toContain("from_date=2026-11-23");
    expect(String(request.mock.calls[0][0])).toContain("to_date=2026-11-23");
    expect(String(request.mock.calls[1][0])).toContain("page=2");
  });

  it("handles empty pagination (all_pages: 0) and rejects repeated, divergent or missing pagination metadata", async () => {
    const snapshot = sampleSnapshot();

    const emptyRequest = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        pagination: { all_pages: 0, current_page: 1, results_per_page: 200 },
        data: [],
      }),
    );
    expect(
      await createBusinessmapClient(config, emptyRequest).existingTimeEntries(snapshot),
    ).toEqual([]);

    // Repeated current_page: 1 on page 2 must fail instead of returning empty!
    const repeatedPageRequest = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          pagination: { all_pages: 2, current_page: 1, results_per_page: 1 },
          data: [{ logged_time_id: 500, card_id: 9001, user_id: 42, category_id: 1, date: "2026-11-23", time: 600, comment: "other" }],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          pagination: { all_pages: 2, current_page: 1, results_per_page: 1 },
          data: [{ logged_time_id: 500, card_id: 9001, user_id: 42, category_id: 1, date: "2026-11-23", time: 600, comment: "other" }],
        }),
      );
    await expect(
      createBusinessmapClient(config, repeatedPageRequest).existingTimeEntries(snapshot),
    ).rejects.toThrow(/paginação/i);

    // Changing all_pages mid-scan must fail.
    const shiftingTotalRequest = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          pagination: { all_pages: 2, current_page: 1, results_per_page: 1 },
          data: [{ logged_time_id: 500, card_id: 9001, user_id: 42, category_id: 1, date: "2026-11-23", time: 600, comment: "other" }],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          pagination: { all_pages: 3, current_page: 2, results_per_page: 1 },
          data: [{ logged_time_id: 501, card_id: 9001, user_id: 42, category_id: 1, date: "2026-11-23", time: 600, comment: "other" }],
        }),
      );
    await expect(
      createBusinessmapClient(config, shiftingTotalRequest).existingTimeEntries(snapshot),
    ).rejects.toThrow(/mudou durante a conferência/i);

    // Missing pagination metadata must never pass as a complete check.
    const missingPaginationRequest = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ data: [] }));
    await expect(
      createBusinessmapClient(config, missingPaginationRequest).existingTimeEntries(snapshot),
    ).rejects.toThrow(/paginação/i);

    // Incoherent all_pages: 0 with non-empty data must fail.
    const incoherentZeroRequest = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        pagination: { all_pages: 0, current_page: 1, results_per_page: 200 },
        data: [{ logged_time_id: 500 }],
      }),
    );
    await expect(
      createBusinessmapClient(config, incoherentZeroRequest).existingTimeEntries(snapshot),
    ).rejects.toThrow(/incoerente/i);

    // Short intermediate page (fewer rows than results_per_page when more pages remain) must fail.
    const shortIntermediateRequest = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          pagination: { all_pages: 2, current_page: 1, results_per_page: 200 },
          data: [{ logged_time_id: 500, card_id: 9001, user_id: 42, category_id: 1, date: "2026-11-23", time: 600, comment: "other" }],
        }),
      );
    await expect(
      createBusinessmapClient(config, shortIntermediateRequest).existingTimeEntries(snapshot),
    ).rejects.toThrow(/incompleta/i);

    // Empty final page when all_pages >= 2 must fail.
    const emptyFinalPageRequest = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          pagination: { all_pages: 2, current_page: 1, results_per_page: 1 },
          data: [{ logged_time_id: 500, card_id: 9001, user_id: 42, category_id: 1, date: "2026-11-23", time: 600, comment: "other" }],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          pagination: { all_pages: 2, current_page: 2, results_per_page: 1 },
          data: [],
        }),
      );
    await expect(
      createBusinessmapClient(config, emptyFinalPageRequest).existingTimeEntries(snapshot),
    ).rejects.toThrow(/incoerente/i);

    // Empty single page declaring all_pages: 1 must also fail (empty result uses all_pages: 0).
    const emptySinglePageRequest = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        pagination: { all_pages: 1, current_page: 1, results_per_page: 200 },
        data: [],
      }),
    );
    await expect(
      createBusinessmapClient(config, emptySinglePageRequest).existingTimeEntries(snapshot),
    ).rejects.toThrow(/incoerente/i);
  });

  it("allows POST loggedTime under scoped TLS exception while blocking other paths, DELETE and other origins", async () => {
    const snapshot = sampleSnapshot({ minutes: 60 });
    const spy = vi
      .spyOn(https, "request")
      .mockImplementation((_url: any, _opts: any, callback: any) => {
        const req = new EventEmitter() as any;
        req.end = (body?: string) => {
          const incoming = new EventEmitter() as any;
          incoming.statusCode = 200;
          incoming.rawHeaders = ["content-type", "application/json"];
          incoming.pause = () => {};
          incoming.resume = () => {
            incoming.emit(
              "data",
              Buffer.from(
                JSON.stringify({
                  data: {
                    logged_time_id: 888,
                    card_id: snapshot.issueId,
                    user_id: snapshot.userId,
                    category_id: snapshot.activityId,
                    date: snapshot.date,
                    time: 3600,
                    comment: snapshot.comment,
                    logged_at: "2026-11-23 12:00:00",
                  },
                }),
              ),
            );
            incoming.emit("end");
          };
          incoming.destroy = () => {};
          callback(incoming);
          return body;
        };
        return req;
      });

    const client = createBusinessmapClient({
      ...config,
      allowInvalidCertificate: true,
    });
    const created = await client.createTimeEntry(snapshot);
    expect(created.state).toBe("confirmed");
    expect(created.remoteId).toBe(888);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][1]).toMatchObject({
      method: "POST",
      agent: false,
      rejectUnauthorized: false,
    });

    const scopedTransport = certificateExceptionRequest(config.baseUrl, {
      createPath: "loggedTime",
      allowDelete: false,
      label: "Businessmap",
    });
    await expect(
      scopedTransport("https://example.businessmap.test/api/v2/cards", {
        method: "POST",
        body: "{}",
      }),
    ).rejects.toThrow(/Businessmap/);
    await expect(
      scopedTransport("https://example.businessmap.test/api/v2/loggedTime/888", {
        method: "DELETE",
      }),
    ).rejects.toThrow(/Businessmap/);
    await expect(
      scopedTransport("https://other.example.test/api/v2/loggedTime", {
        method: "POST",
        body: "{}",
      }),
    ).rejects.toThrow(/Businessmap/);
  });

  it("sends minutes converted to seconds and confirms on HTTP 200 with matching payload", async () => {
    const snapshot = sampleSnapshot({ minutes: 75 });
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        data: {
          logged_time_id: 777,
          card_id: snapshot.issueId,
          user_id: snapshot.userId,
          category_id: snapshot.activityId,
          date: snapshot.date,
          time: 4500,
          comment: snapshot.comment,
          logged_at: "2026-11-23 18:30:00",
        },
      }),
    );
    const client = createBusinessmapClient(config, request);
    const result = await client.createTimeEntry(snapshot);
    expect(result).toEqual({
      state: "confirmed",
      remoteId: 777,
      remoteCreatedAt: "2026-11-23T18:30:00.000Z",
      message: "Horas confirmadas no Businessmap. O status do card foi mantido.",
    });
    const [url, init] = request.mock.calls[0];
    expect(String(url)).toBe("https://example.businessmap.test/api/v2/loggedTime");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      card_id: 9001,
      date: "2026-11-23",
      time: 4500,
      category_id: 2,
      comment: snapshot.comment,
    });
  });

  it("rejects HTTP 429 rate limits and validation errors without retrying", async () => {
    const snapshot = sampleSnapshot();
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({ error: { message: "rate limit" } }, 429),
    );
    const client = createBusinessmapClient(config, request);
    const rateLimited = await client.createTimeEntry(snapshot);
    expect(rateLimited.state).toBe("rejected");
    expect(rateLimited.message).toMatch(/429|Limite de requisições/);
    expect(request).toHaveBeenCalledTimes(1);

    const longCommentResult = await client.createTimeEntry(
      sampleSnapshot({ comment: "x".repeat(1001) }),
    );
    expect(longCommentResult.state).toBe("rejected");
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("marks ambiguous network timeout or 500 after POST as uncertain without retrying", async () => {
    const snapshot = sampleSnapshot();
    const timeoutRequest = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new DOMException("timeout", "TimeoutError"));
    const client = createBusinessmapClient(config, timeoutRequest);
    const result = await client.createTimeEntry(snapshot);
    expect(result.state).toBe("uncertain");
    expect(result.remoteId).toBeNull();
    expect(timeoutRequest).toHaveBeenCalledTimes(1);

    const serverErrorRequest = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ error: "unavailable" }, 503));
    const client503 = createBusinessmapClient(config, serverErrorRequest);
    expect((await client503.createTimeEntry(snapshot)).state).toBe("uncertain");
    expect(serverErrorRequest).toHaveBeenCalledTimes(1);
  });

  it("inspects existing entries as matched, different or missing and normalizes timestamps", async () => {
    const snapshot = sampleSnapshot();
    expect(businessmapTimestamp("2026-11-23 14:05:09")).toBe(
      "2026-11-23T14:05:09.000Z",
    );
    expect(
      matchesBusinessmapTimeEntry(
        {
          logged_time_id: 90,
          card_id: 9001,
          user_id: 42,
          category_id: 2,
          date: "2026-11-23",
          time: 5400,
          comment: snapshot.comment,
        },
        snapshot,
      ),
    ).toBe(true);

    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          data: {
            logged_time_id: 90,
            card_id: 9001,
            user_id: 42,
            category_id: 2,
            date: "2026-11-23",
            time: 5400,
            comment: snapshot.comment,
            logged_at: "2026-11-23 14:05:09",
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          data: {
            logged_time_id: 90,
            card_id: 9001,
            user_id: 42,
            category_id: 1,
            date: "2026-11-23",
            time: 5400,
            comment: snapshot.comment,
          },
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ error: "not found" }, 404));

    const client = createBusinessmapClient(config, request);
    expect(await client.inspectTimeEntry(90, snapshot)).toEqual({
      result: "matched",
      createdAt: "2026-11-23T14:05:09.000Z",
    });
    expect(await client.inspectTimeEntry(90, snapshot)).toEqual({
      result: "different",
      createdAt: null,
      mismatches: ["atividade"],
    });
    expect(await client.inspectTimeEntry(90, snapshot)).toEqual({
      result: "missing",
      createdAt: null,
    });
    expect(await client.deleteTimeEntry(90)).toBe("rejected");
  });

  it("matches a Businessmap entry through canonical comment normalization and reports exact diverging fields", async () => {
    const snapshot = sampleSnapshot({
      issueId: 9001,
      userId: 77,
      date: "2026-11-18",
      activityId: 7,
      activityName: "Atividade Sintética",
      minutes: 100,
      comment: "Tarefa fictícia; segundo trecho sintético; ",
    });
    const remoteEntry = {
      logged_time_id: 7001,
      card_id: 9001,
      user_id: 77,
      date: "2026-11-18",
      time: 6000,
      category_id: 7,
      comment: "Tarefa fictícia; segundo trecho sintético;",
      logged_at: "2026-11-18T18:53:09+00:00",
    };
    expect(matchesBusinessmapTimeEntry(remoteEntry, snapshot)).toBe(true);

    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ data: remoteEntry }))
      .mockResolvedValueOnce(
        jsonResponse({
          data: {
            ...remoteEntry,
            time: 5400,
            comment: "Outro assunto sintético",
          },
        }),
      );
    const client = createBusinessmapClient(config, request);
    expect(await client.inspectTimeEntry(7001, snapshot)).toEqual({
      result: "matched",
      createdAt: "2026-11-18T18:53:09.000Z",
    });
    expect(await client.inspectTimeEntry(7001, snapshot)).toEqual({
      result: "different",
      createdAt: "2026-11-18T18:53:09.000Z",
      mismatches: ["duração", "observação"],
    });
  });

  it("caches board names, paces before requests when per-minute quota is exhausted, and retries GET once on 429 without ever retrying POST", async () => {
    const waits: number[] = [];
    const wait = vi.fn(async (ms: number) => {
      waits.push(ms);
    });
    const snapshot = sampleSnapshot({ minutes: 60 });
    const request = vi
      .fn<typeof fetch>()
      // Card 9001 -> board 77 (caches board name)
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: { card_id: 9001, title: "Card A", board_id: 77, section: 3 },
          }),
          {
            status: 200,
            headers: {
              "content-type": "application/json",
              "x-ratelimit-perminute-remaining": "10",
            },
          },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { name: "Quadro Sintético" } }), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "x-ratelimit-perminute-remaining": "9",
          },
        }),
      )
      // Card 9002 on same board 77 -> should reuse cached board name (no second /boards/77 call!)
      // and reports remaining=1 to trigger pacing before next request.
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: { card_id: 9002, title: "Card B", board_id: 77, section: 3 },
          }),
          {
            status: 200,
            headers: {
              "content-type": "application/json",
              "x-ratelimit-perminute-remaining": "1",
            },
          },
        ),
      )
      // Next GET (/me) returns 429 with retry_after=12 -> waits 13s and retries GET once.
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ error: { details: { retry_after: 12 } } }),
          { status: 429, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { user_id: 42 } }), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "x-ratelimit-perminute-remaining": "28",
          },
        }),
      )
      // POST returning 429 must NEVER retry.
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: "limit" } }), {
          status: 429,
          headers: { "content-type": "application/json" },
        }),
      );

    const client = createBusinessmapClient(config, request, {
      wait,
      now: () => 1_000_000,
    });
    expect((await client.issue("9001")).project.name).toBe("Quadro Sintético");
    expect((await client.issue("9002")).project.name).toBe("Quadro Sintético");
    // Only 1 /boards/77 call for 2 cards on board 77!
    expect(
      request.mock.calls.filter(([u]) => String(u).includes("/boards/77")),
    ).toHaveLength(1);

    expect(await client.check()).toEqual({ authenticated: true });
    // First wait from per-minute remaining <= 1 (61s), second wait from GET 429 retry_after (13s).
    expect(waits).toEqual([61000, 13000]);

    const postResult = await client.createTimeEntry(snapshot);
    expect(postResult.state).toBe("rejected");
    expect(request.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  });

  it("caches account and global categories for 30s (while check stays live) and waits only the remaining window time", async () => {
    let clock = 1_000_000;
    const waits: number[] = [];
    const wait = vi.fn(async (ms: number) => {
      waits.push(ms);
      clock += ms;
    });
    const request = vi
      .fn<typeof fetch>()
      // t = 0s: account() -> remaining=29 starts the 1-minute window
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { user_id: 42 } }), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "x-ratelimit-perminute-remaining": "29",
          },
        }),
      )
      // t = 10s: availableActivities() -> cached for 30s
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [{ category_id: 2, label: "Desenvolvimento", is_enabled: 1 }],
          }),
          {
            status: 200,
            headers: {
              "content-type": "application/json",
              "x-ratelimit-perminute-remaining": "28",
            },
          },
        ),
      )
      // t = 35s: check() ALWAYS calls /me live, and returns remaining=1 -> only 26s left in window!
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { user_id: 42 } }), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "x-ratelimit-perminute-remaining": "1",
          },
        }),
      )
      // After 26s wait (t = 61s): account() cache expired, fetches fresh /me
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { user_id: 42 } }), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "x-ratelimit-perminute-remaining": "29",
          },
        }),
      );

    const client = createBusinessmapClient(config, request, {
      wait,
      now: () => clock,
    });
    expect((await client.account()).id).toBe(42);
    clock += 10_000;
    // Cached account within 30s (no second /me call)
    expect((await client.account()).id).toBe(42);
    expect(await client.availableActivities(77)).toEqual([
      { id: 2, name: "Desenvolvimento" },
    ]);
    // Cached categories within 30s (no second /loggedTimeCategories call)
    expect(await client.availableActivities(78)).toEqual([
      { id: 2, name: "Desenvolvimento" },
    ]);
    expect(request).toHaveBeenCalledTimes(2);

    // Advance to t = 35s: check() still calls /me live (not cached), receives remaining=1
    clock = 1_035_000;
    expect(await client.check()).toEqual({ authenticated: true });
    expect(request).toHaveBeenCalledTimes(3);

    // Next call waits ONLY 26s (1_061_000 - 1_035_000), not 61s!
    expect((await client.account()).id).toBe(42);
    expect(waits).toEqual([26_000]);
    expect(request).toHaveBeenCalledTimes(4);
  });
});
