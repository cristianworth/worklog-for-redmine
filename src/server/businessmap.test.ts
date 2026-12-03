import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  BUSINESSMAP_MAX_COMMENT_LENGTH,
  businessmapTimestamp,
  createBusinessmapClient,
  matchesBusinessmapTimeEntry,
  readBusinessmapConfig,
  validateBusinessmapSnapshot,
} from "./businessmap";
import type { SubmissionSnapshot } from "../shared/submissions";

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
  issueId: 2111,
  projectId: 37,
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
          data: { card_id: 2111, title: "Card sintético", board_id: 37, section: 3 },
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ data: { name: "Quadro Orçamento" } }))
      .mockResolvedValueOnce(
        jsonResponse({
          data: { card_id: 2112, title: "Card arquivado", board_id: 38, is_archived: 1, section: 5 },
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ error: "forbidden" }, 403));

    const client = createBusinessmapClient(config, request);
    expect(await client.issue("2111")).toEqual({
      id: 2111,
      subject: "Card sintético",
      status: { id: 3, name: "Em andamento" },
      project: { id: 37, name: "Quadro Orçamento" },
    });
    expect(await client.issue("2112")).toEqual({
      id: 2112,
      subject: "Card arquivado",
      status: { id: 5, name: "Arquivado" },
      project: { id: 38, name: "Quadro #38" },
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
    expect(await client.availableActivities(37)).toEqual([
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
          pagination: { all_pages: 2, current_page: 1, results_per_page: 200 },
          data: [
            {
              logged_time_id: 500,
              card_id: 2111,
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
          pagination: { all_pages: 2, current_page: 2, results_per_page: 200 },
          data: [
            {
              logged_time_id: 501,
              card_id: 2111,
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
      card_id: 2111,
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
          card_id: 2111,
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
            card_id: 2111,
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
            card_id: 2111,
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
    });
    expect(await client.inspectTimeEntry(90, snapshot)).toEqual({
      result: "missing",
      createdAt: null,
    });
    expect(await client.deleteTimeEntry(90)).toBe("rejected");
  });
});
