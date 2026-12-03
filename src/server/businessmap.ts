import { createHash } from "node:crypto";
import {
  receiptTimestamp,
  type SubmissionSnapshot,
} from "../shared/submissions";
import { certificateExceptionRequest } from "./redmine-transport";
import {
  ProviderError,
  type ProviderIssue,
  type TimeEntryCreationResult,
  type TimeEntryDeletionResult,
  type TimeEntryInspection,
  type TimeTrackingProvider,
} from "./provider";

export const BUSINESSMAP_MAX_COMMENT_LENGTH = 1000;
export const BUSINESSMAP_MAX_SECONDS = 6000000;

export class BusinessmapError extends ProviderError {}

export interface BusinessmapConfig {
  baseUrl: string;
  apiKey: string;
  allowInvalidCertificate?: boolean;
}

export function readBusinessmapConfig(
  env: NodeJS.ProcessEnv,
): BusinessmapConfig | null {
  const rawUrl = env.BUSINESSMAP_URL?.trim() ?? "";
  const apiKey = env.BUSINESSMAP_API_KEY?.trim() ?? "";
  if (!rawUrl && !apiKey) return null;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new BusinessmapError(
      "configuration",
      "Configure BUSINESSMAP_URL com o endereço HTTPS do Businessmap.",
      503,
    );
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new BusinessmapError(
      "configuration",
      "Use um endereço HTTPS sem credenciais, parâmetros ou fragmento em BUSINESSMAP_URL.",
      503,
    );
  }
  if (apiKey && (!/^[\x21-\x7e]+$/.test(apiKey) || apiKey.length > 512)) {
    throw new BusinessmapError(
      "configuration",
      "A chave de API configurada para o Businessmap é inválida.",
      503,
    );
  }
  const exception =
    env.BUSINESSMAP_ALLOW_INVALID_CERTIFICATE?.trim() ?? "false";
  if (!["true", "false"].includes(exception)) {
    throw new BusinessmapError(
      "configuration",
      "BUSINESSMAP_ALLOW_INVALID_CERTIFICATE deve ser true ou false.",
      503,
    );
  }
  const normalized = url.href.replace(/\/+$/, "");
  const apiBase = normalized.endsWith("/api/v2")
    ? `${normalized}/`
    : `${normalized}/api/v2/`;
  return {
    baseUrl: apiBase,
    apiKey,
    ...(exception === "true" ? { allowInvalidCertificate: true } : {}),
  };
}

export function businessmapNetworkError(error: unknown): BusinessmapError {
  const value = error as {
    name?: string;
    code?: string;
    cause?: { code?: string };
  };
  const code = value?.cause?.code ?? value?.code;
  if (code === "CERT_HAS_EXPIRED")
    return new BusinessmapError(
      "certificate_expired",
      "O certificado do Businessmap está vencido. É necessário um certificado válido para conectar.",
    );
  if (code === "ERR_TLS_CERT_ALTNAME_INVALID")
    return new BusinessmapError(
      "certificate_hostname",
      "O certificado não corresponde ao endereço configurado. Confira BUSINESSMAP_URL.",
    );
  if (
    [
      "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
      "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
      "SELF_SIGNED_CERT_IN_CHAIN",
      "DEPTH_ZERO_SELF_SIGNED_CERT",
    ].includes(code ?? "")
  )
    return new BusinessmapError(
      "certificate_trust",
      "O certificado não é confiável neste computador. Confira a cadeia de certificados com a equipe responsável.",
    );
  if (code === "ENOTFOUND" || code === "EAI_AGAIN")
    return new BusinessmapError(
      "dns",
      "Não foi possível localizar o Businessmap. Confira o endereço e a conexão de rede.",
    );
  if (value?.name === "TimeoutError" || value?.name === "AbortError")
    return new BusinessmapError(
      "timeout",
      "O Businessmap demorou para responder. Tente novamente.",
    );
  return new BusinessmapError(
    "network",
    "Não foi possível conectar ao Businessmap. Confira a rede e a VPN.",
  );
}

function positiveId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function businessmapTimestamp(value: unknown): string | null {
  const direct = receiptTimestamp(value);
  if (direct) return direct;
  if (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)
  ) {
    return receiptTimestamp(`${value.replace(" ", "T")}Z`);
  }
  return null;
}

export function matchesBusinessmapTimeEntry(
  entry: any,
  snapshot: SubmissionSnapshot,
): boolean {
  return (
    !!entry &&
    positiveId(entry.logged_time_id) &&
    entry.card_id === snapshot.issueId &&
    entry.user_id === snapshot.userId &&
    entry.date === snapshot.date &&
    Number.isSafeInteger(entry.time) &&
    entry.time === snapshot.minutes * 60 &&
    entry.category_id === snapshot.activityId &&
    typeof entry.comment === "string" &&
    entry.comment === snapshot.comment
  );
}

export function validateBusinessmapSnapshot(
  snapshot: SubmissionSnapshot,
): string | null {
  if (
    !Number.isSafeInteger(snapshot.minutes) ||
    snapshot.minutes <= 0 ||
    snapshot.minutes * 60 > BUSINESSMAP_MAX_SECONDS
  ) {
    return `O Businessmap exige duração maior que zero (até ${Math.floor(BUSINESSMAP_MAX_SECONDS / 60)} minutos).`;
  }
  if (snapshot.comment.length > BUSINESSMAP_MAX_COMMENT_LENGTH) {
    return `A observação excede o limite de ${BUSINESSMAP_MAX_COMMENT_LENGTH} caracteres do Businessmap. Reduza o texto antes de enviar.`;
  }
  return null;
}

function cardSectionName(card: any): { id: number; name: string } {
  if (card?.is_archived === 1 || card?.archived_at) {
    return { id: 5, name: "Arquivado" };
  }
  if (card?.discarded_at) {
    return { id: 6, name: "Descartado" };
  }
  const section = card?.section;
  const labels: Record<number, string> = {
    1: "Backlog",
    2: "Solicitado",
    3: "Em andamento",
    4: "Concluído",
    5: "Arquivado",
    6: "Descartado",
  };
  if (typeof section === "number" && Number.isSafeInteger(section) && section > 0) {
    return { id: section, name: labels[section] ?? `Seção ${section}` };
  }
  return { id: 1, name: "Ativo" };
}

export interface BusinessmapClientOptions {
  wait?: (ms: number) => Promise<void>;
  now?: () => number;
}

const defaultWait = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

function parseRateLimitHeader(headers: Headers, name: string): number | null {
  const raw = headers.get(name)?.trim();
  if (!raw || !/^-?\d+$/.test(raw)) return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function parseRetryAfterMs(response: Response, body?: any): number {
  const fromBody = Number(body?.error?.details?.retry_after);
  if (Number.isFinite(fromBody) && fromBody > 0) {
    return Math.min(Math.max(Math.ceil(fromBody) + 1, 1), 65) * 1000;
  }
  const fromHeader = Number(response.headers.get("retry-after")?.trim());
  if (Number.isFinite(fromHeader) && fromHeader > 0) {
    return Math.min(Math.max(Math.ceil(fromHeader) + 1, 1), 65) * 1000;
  }
  return 61000;
}

export function createBusinessmapClient(
  config: BusinessmapConfig | null,
  injectedRequest?: typeof fetch,
  options: BusinessmapClientOptions = {},
): TimeTrackingProvider {
  const wait = options.wait ?? defaultWait;
  const now = options.now ?? Date.now;
  const request =
    injectedRequest ??
    (config?.allowInvalidCertificate
      ? certificateExceptionRequest(config.baseUrl, {
          createPath: "loggedTime",
          allowDelete: false,
          label: "Businessmap",
        })
      : fetch);

  const boardNames = new Map<number, { name: string; expiresAt: number }>();
  let cachedAccount: { value: { id: number; scope: string }; expiresAt: number } | null = null;
  let cachedActivities: { value: { id: number; name: string }[]; expiresAt: number } | null = null;
  let perMinuteRemaining: number | null = null;
  let perHourRemaining: number | null = null;
  let minuteWindowStartAt: number | null = null;
  let minuteWindowResumeAt = 0;
  let activePace: Promise<void> | null = null;

  function recordRateLimits(headers: Headers) {
    const perMin = parseRateLimitHeader(headers, "x-ratelimit-perminute-remaining");
    const perHour = parseRateLimitHeader(headers, "x-ratelimit-perhour-remaining");
    if (perMin !== null) {
      const currentTime = now();
      if (
        minuteWindowStartAt === null ||
        (perMinuteRemaining !== null && perMin > perMinuteRemaining) ||
        currentTime - minuteWindowStartAt >= 61000
      ) {
        minuteWindowStartAt = currentTime;
      }
      perMinuteRemaining = perMin;
      if (perMin <= 1) {
        const remainingWindow = minuteWindowStartAt + 61000 - currentTime;
        const targetDelay =
          remainingWindow > 1000 ? Math.min(remainingWindow, 61000) : 5000;
        minuteWindowResumeAt = Math.max(minuteWindowResumeAt, currentTime + targetDelay);
      }
    }
    if (perHour !== null) perHourRemaining = perHour;
  }

  async function paceBeforeRequest() {
    if (perHourRemaining !== null && perHourRemaining <= 1) {
      throw new BusinessmapError(
        "rate_limited",
        "Limite por hora do Businessmap atingido. Aguarde antes de tentar novamente.",
        429,
      );
    }
    if (activePace) {
      await activePace;
      return;
    }
    if (perMinuteRemaining !== null && perMinuteRemaining <= 1) {
      const delay = minuteWindowResumeAt - now();
      if (delay > 0) {
        activePace = wait(Math.min(delay, 65000)).finally(() => {
          perMinuteRemaining = null;
          minuteWindowStartAt = null;
          activePace = null;
        });
        await activePace;
      } else {
        perMinuteRemaining = null;
        minuteWindowStartAt = null;
      }
    }
  }

  async function readJson(response: Response): Promise<any> {
    const type =
      response.headers
        .get("content-type")
        ?.split(";")[0]
        .trim()
        .toLowerCase() ?? "";
    if (type !== "application/json" && !type.endsWith("+json")) {
      await response.body?.cancel();
      throw new BusinessmapError(
        "invalid_response",
        "O Businessmap não devolveu JSON. Confira BUSINESSMAP_URL e o acesso à API v2.",
      );
    }
    const reader = response.body?.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    try {
      while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > 1024 * 1024) {
          await reader.cancel();
          throw new BusinessmapError(
            "invalid_response",
            "A resposta do Businessmap excedeu o limite esperado.",
          );
        }
        chunks.push(value);
      }
      const bytes = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return JSON.parse(new TextDecoder().decode(bytes));
    } catch (error) {
      if (error instanceof BusinessmapError) throw error;
      throw new BusinessmapError(
        "invalid_response",
        "A resposta do Businessmap não pôde ser interpretada.",
      );
    }
  }

  async function get(path: string, allowRateLimitRetry = true): Promise<any> {
    if (!config)
      throw new BusinessmapError(
        "not_configured",
        "Configure BUSINESSMAP_URL e BUSINESSMAP_API_KEY antes de acessar o Businessmap.",
        503,
      );
    if (!config.apiKey)
      throw new BusinessmapError(
        "not_configured",
        "Configure BUSINESSMAP_API_KEY antes de acessar o Businessmap.",
        503,
      );
    await paceBeforeRequest();
    let response: Response;
    try {
      response = await request(new URL(path, config.baseUrl), {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(10000),
        headers: {
          Accept: "application/json",
          apikey: config.apiKey,
        },
      });
    } catch (error) {
      throw businessmapNetworkError(error);
    }
    recordRateLimits(response.headers);
    const fail = async (error: BusinessmapError): Promise<never> => {
      await response.body?.cancel();
      throw error;
    };
    if (response.status >= 300 && response.status < 400)
      return fail(
        new BusinessmapError(
          "redirect",
          "O Businessmap redirecionou a requisição. Confira BUSINESSMAP_URL sem encaminhamentos.",
        ),
      );
    if (response.status === 401)
      return fail(
        new BusinessmapError(
          "unauthorized",
          "A chave de API do Businessmap foi recusada. Confira BUSINESSMAP_API_KEY.",
        ),
      );
    if (response.status === 403)
      return fail(
        new BusinessmapError(
          "forbidden",
          "Sem permissão para acessar este recurso no Businessmap.",
          403,
        ),
      );
    if (response.status === 404)
      return fail(
        new BusinessmapError(
          "not_found",
          "Recurso não encontrado no Businessmap.",
          404,
        ),
      );
    if (response.status === 429) {
      if (allowRateLimitRetry) {
        let errorBody: any;
        try {
          errorBody = await readJson(response);
        } catch {
          await response.body?.cancel();
        }
        await wait(parseRetryAfterMs(response, errorBody));
        perMinuteRemaining = null;
        return get(path, false);
      }
      return fail(
        new BusinessmapError(
          "rate_limited",
          "Limite de requisições do Businessmap atingido. Aguarde antes de tentar novamente.",
          429,
        ),
      );
    }
    if (!response.ok)
      return fail(
        new BusinessmapError(
          "remote_response",
          "O Businessmap não concluiu a consulta. Tente novamente mais tarde.",
        ),
      );
    return readJson(response);
  }

  async function resolveBoardName(boardId: number): Promise<string> {
    const cached = boardNames.get(boardId);
    if (cached && cached.expiresAt > now()) return cached.name;
    try {
      const data = await get(`boards/${boardId}`);
      const name = data?.data?.name;
      if (typeof name === "string" && name.trim()) {
        const trimmed = name.trim();
        boardNames.set(boardId, { name: trimmed, expiresAt: now() + 5 * 60 * 1000 });
        return trimmed;
      }
    } catch {
      /* Missing board-read permission must not block card lookup when card_id and board_id are valid. */
    }
    return `Quadro #${boardId}`;
  }

  return {
    id: "businessmap",
    label: "Businessmap",
    capabilities: { remoteDeletion: false },
    status() {
      return {
        configured: !!config,
        hasApiKey: !!config?.apiKey,
        certificateException: !!config?.allowInvalidCertificate,
      };
    },
    async check() {
      let data: any;
      try {
        data = await get("me");
      } catch (error) {
        cachedAccount = null;
        throw error;
      }
      if (!positiveId(data?.data?.user_id)) {
        cachedAccount = null;
        throw new BusinessmapError(
          "invalid_response",
          "A resposta não confirmou uma conta autenticada no Businessmap.",
        );
      }
      return { authenticated: true };
    },
    async account() {
      if (cachedAccount && cachedAccount.expiresAt > now()) {
        return cachedAccount.value;
      }
      const data = await get("me");
      if (!positiveId(data?.data?.user_id))
        throw new BusinessmapError(
          "invalid_response",
          "A API do Businessmap não confirmou a conta atual.",
        );
      const value = {
        id: data.data.user_id as number,
        scope: createHash("sha256")
          .update(JSON.stringify(["businessmap", config?.baseUrl, data.data.user_id]))
          .digest("hex"),
      };
      cachedAccount = { value, expiresAt: now() + 30 * 1000 };
      return value;
    },
    async issue(id: string): Promise<ProviderIssue> {
      if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)))
        throw new BusinessmapError(
          "invalid_issue",
          "Informe um código de tarefa inteiro e positivo.",
          400,
        );
      const data = await get(`cards/${id}`);
      const card = data?.data;
      if (
        !card ||
        card.card_id !== Number(id) ||
        typeof card.title !== "string" ||
        !positiveId(card.board_id)
      )
        throw new BusinessmapError(
          "invalid_response",
          "A resposta não contém os dados esperados do card consultado.",
        );
      const boardName = await resolveBoardName(card.board_id);
      return {
        id: card.card_id as number,
        subject: card.title as string,
        status: cardSectionName(card),
        project: {
          id: card.board_id as number,
          name: boardName,
        },
      };
    },
    async availableActivities(_projectId: number) {
      if (cachedActivities && cachedActivities.expiresAt > now()) {
        return cachedActivities.value;
      }
      const data = await get("loggedTimeCategories?is_enabled=1");
      const items = data?.data;
      if (!Array.isArray(items))
        throw new BusinessmapError(
          "invalid_response",
          "O catálogo remoto de categorias do Businessmap é inválido.",
        );
      if (
        items.some(
          (item) =>
            !item ||
            !positiveId(item.category_id) ||
            typeof item.label !== "string" ||
            !item.label.trim(),
        )
      )
        throw new BusinessmapError(
          "invalid_response",
          "O catálogo remoto de categorias do Businessmap é inválido.",
        );
      const value = items
        .filter((item) => item.is_enabled !== 0)
        .map((item) => ({
          id: item.category_id as number,
          name: item.label as string,
        }));
      cachedActivities = { value, expiresAt: now() + 30 * 1000 };
      return value;
    },
    validateSnapshot: validateBusinessmapSnapshot,
    async existingTimeEntries(snapshot: SubmissionSnapshot) {
      const ids: number[] = [];
      let expectedAllPages: number | null = null;
      for (let page = 1; page <= 50; page++) {
        const query = new URLSearchParams({
          card_ids: String(snapshot.issueId),
          user_ids: String(snapshot.userId),
          from_date: snapshot.date,
          to_date: snapshot.date,
          per_page: "200",
          page: String(page),
        });
        const payload = await get(`loggedTime?${query}`);
        const nested = payload?.data;
        const list = Array.isArray(nested)
          ? nested
          : Array.isArray(nested?.data)
            ? nested.data
            : null;
        if (!list)
          throw new BusinessmapError(
            "invalid_response",
            "Não foi possível conferir todos os lançamentos existentes no Businessmap.",
          );
        const pagination = payload?.pagination ?? nested?.pagination;
        const allPages = pagination?.all_pages;
        const currentPage = pagination?.current_page;
        const resultsPerPage = pagination?.results_per_page;
        if (
          !pagination ||
          typeof allPages !== "number" ||
          !Number.isSafeInteger(allPages) ||
          allPages < 0 ||
          typeof currentPage !== "number" ||
          !Number.isSafeInteger(currentPage) ||
          currentPage !== page ||
          typeof resultsPerPage !== "number" ||
          !Number.isSafeInteger(resultsPerPage) ||
          resultsPerPage <= 0
        )
          throw new BusinessmapError(
            "invalid_response",
            "A paginação de lançamentos do Businessmap é inválida. Nenhum envio será iniciado.",
          );
        if (expectedAllPages === null) {
          if (allPages === 0) {
            if (list.length > 0)
              throw new BusinessmapError(
                "invalid_response",
                "A paginação de lançamentos do Businessmap é incoerente. Nenhum envio será iniciado.",
              );
            return ids;
          }
          if (allPages > 50)
            throw new BusinessmapError(
              "invalid_response",
              "O volume de lançamentos excedeu a conferência automática. Nenhum envio será iniciado.",
            );
          expectedAllPages = allPages;
        } else if (allPages !== expectedAllPages) {
          throw new BusinessmapError(
            "invalid_response",
            "A paginação de lançamentos do Businessmap mudou durante a conferência. Nenhum envio será iniciado.",
          );
        }
        const totalPages = expectedAllPages;
        if (list.length === 0 || list.length > resultsPerPage)
          throw new BusinessmapError(
            "invalid_response",
            "A consulta de lançamentos do Businessmap retornou uma página incoerente. Nenhum envio será iniciado.",
          );
        if (page < totalPages && list.length < resultsPerPage)
          throw new BusinessmapError(
            "invalid_response",
            "A consulta de lançamentos do Businessmap foi incompleta. Nenhum envio será iniciado.",
          );
        for (const entry of list) {
          if (
            matchesBusinessmapTimeEntry(entry, snapshot) &&
            !ids.includes(entry.logged_time_id)
          ) {
            ids.push(entry.logged_time_id);
          }
        }
        if (page >= totalPages) return ids;
      }
      throw new BusinessmapError(
        "invalid_response",
        "O volume de lançamentos excedeu a conferência automática. Nenhum envio será iniciado.",
      );
    },
    async inspectTimeEntry(
      id: number,
      snapshot: SubmissionSnapshot,
    ): Promise<TimeEntryInspection> {
      if (!positiveId(id))
        throw new BusinessmapError(
          "invalid_response",
          "Identificador remoto inválido.",
        );
      try {
        const payload = await get(`loggedTime/${id}`);
        const entry = payload?.data;
        if (!entry || entry.logged_time_id !== id)
          throw new BusinessmapError(
            "invalid_response",
            "A resposta não confirmou o registro consultado no Businessmap.",
          );
        return {
          result: matchesBusinessmapTimeEntry(entry, snapshot)
            ? "matched"
            : "different",
          createdAt: businessmapTimestamp(entry.logged_at),
        };
      } catch (error) {
        if (error instanceof BusinessmapError && error.code === "not_found")
          return { result: "missing", createdAt: null };
        throw error;
      }
    },
    async createTimeEntry(
      snapshot: SubmissionSnapshot,
    ): Promise<TimeEntryCreationResult> {
      if (!config || !config.apiKey)
        throw new BusinessmapError(
          "not_configured",
          "Configure o acesso ao Businessmap antes de enviar.",
          503,
        );
      const validationError = validateBusinessmapSnapshot(snapshot);
      if (validationError) {
        return {
          state: "rejected",
          remoteId: null,
          message: validationError,
        };
      }
      try {
        await paceBeforeRequest();
      } catch (error) {
        if (error instanceof BusinessmapError) {
          return {
            state: "rejected",
            remoteId: null,
            message: error.message,
          };
        }
        throw error;
      }
      let remoteId: number | null = null;
      try {
        const response = await request(new URL("loggedTime", config.baseUrl), {
          method: "POST",
          redirect: "manual",
          signal: AbortSignal.timeout(15000),
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            apikey: config.apiKey,
          },
          body: JSON.stringify({
            card_id: snapshot.issueId,
            date: snapshot.date,
            time: snapshot.minutes * 60,
            category_id: snapshot.activityId,
            comment: snapshot.comment,
          }),
        });
        recordRateLimits(response.headers);
        if (response.status === 429) {
          await response.body?.cancel();
          return {
            state: "rejected",
            remoteId: null,
            message:
              "Limite de requisições do Businessmap atingido (HTTP 429). Aguarde antes de preparar um novo envio. Nenhuma criação foi confirmada.",
          };
        }
        if ([400, 401, 403, 404, 409, 422].includes(response.status)) {
          await response.body?.cancel();
          return {
            state: "rejected",
            remoteId: null,
            message: `O Businessmap recusou o envio (HTTP ${response.status}). Confira card, categoria, data, duração e permissões. Nenhuma confirmação de criação foi recebida.`,
          };
        }
        if (response.status !== 200 && response.status !== 201) {
          await response.body?.cancel();
          return {
            state: "uncertain",
            remoteId: null,
            message:
              "A resposta não confirmou a criação. Não reenvie; confira o resultado no Businessmap.",
          };
        }
        try {
          const payload = await readJson(response);
          const entry = payload?.data;
          if (positiveId(entry?.logged_time_id)) remoteId = entry.logged_time_id;
          if (remoteId && matchesBusinessmapTimeEntry(entry, snapshot))
            return {
              state: "confirmed",
              remoteCreatedAt: businessmapTimestamp(entry.logged_at),
              remoteId,
              message:
                "Horas confirmadas no Businessmap. O status do card foi mantido.",
            };
        } catch {
          /* An accepted creation with an unreadable response must never be retried automatically. */
        }
        if (remoteId) {
          const readback = await get(`loggedTime/${remoteId}`);
          const entry = readback?.data;
          if (
            entry?.logged_time_id === remoteId &&
            matchesBusinessmapTimeEntry(entry, snapshot)
          )
            return {
              state: "confirmed",
              remoteCreatedAt: businessmapTimestamp(entry.logged_at),
              remoteId,
              message:
                "Horas confirmadas no Businessmap. O status do card foi mantido.",
            };
        }
      } catch {
        /* Transport errors after dispatch are uncertain, even when a retry might succeed. */
      }
      return {
        state: "uncertain",
        remoteId,
        message:
          "O envio foi iniciado, mas não foi possível confirmar o resultado. Não reenvie; use Conferir resultado ou consulte o Businessmap.",
      };
    },
    async deleteTimeEntry(_id: number): Promise<TimeEntryDeletionResult> {
      return "rejected";
    },
  };
}
