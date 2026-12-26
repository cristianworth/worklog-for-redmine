import { isProviderId } from "../shared/submissions";
import { validateDayTemplate } from "../shared/day-template";
import { createIssueLookup } from "./issue-lookup";
import { createBatchService } from "./batches";
import { createSubmissionService, SubmissionError } from "./submissions";
import { validateActivityCatalog } from "../shared/activities";
import express from "express";
import { createDeletionService } from "./deletions";
import { timingSafeEqual } from "node:crypto";
import {
  isWorkDate,
  validateDay,
  validateDays,
  validatePeriod,
} from "../shared/worklogs";
import { ConflictError, type openDraftStore } from "./storage";

import { createRedmineClient } from "./redmine";
import {
  ProviderError,
  toPublicProviderMetadata,
  type ProviderRegistry,
  type TimeTrackingProvider,
} from "./provider";

function isProviderRegistry(
  input: TimeTrackingProvider | ProviderRegistry,
): input is ProviderRegistry {
  return "active" in input && typeof input.active === "function";
}

function toProviderRegistry(
  input: TimeTrackingProvider | ProviderRegistry,
): ProviderRegistry {
  if (isProviderRegistry(input)) return input;
  return {
    active: () => input,
    availableProviders: () => [toPublicProviderMetadata(input)],
    switchTo: (id) => {
      if (id === input.id) return input;
      throw new ProviderError(
        "configuration",
        `Provedor ${id} não está disponível neste ambiente.`,
        409,
      );
    },
  };
}

export function createApp(
  store: ReturnType<typeof openDraftStore>,
  providerOrRegistry: TimeTrackingProvider | ProviderRegistry = createRedmineClient(null),
  runtime?: { instanceId: string; version: string; shutdownToken?: string; shutdown?(): void },
) {
  const app = express();
  const registry = toProviderRegistry(providerOrRegistry);
  const issueLookup = createIssueLookup(() => registry.active());
  const submissionService = createSubmissionService(store, () => registry.active());
  const deletionService = createDeletionService(store, () => registry.active());
  const batchService = createBatchService(store, submissionService);
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    res.set({
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "frame-ancestors 'none'",
    });
    const isApi = /^\/api(?:\/|$)/i.test(req.path);
    if (isApi) res.set("Cache-Control", "no-store");
    if (isApi && req.get("sec-fetch-site")?.toLowerCase() === "cross-site") {
      res.status(403).json({ error: "Origem não permitida." });
      return;
    }
    const hostname = req.hostname;
    if (!["localhost", "127.0.0.1", "[::1]"].includes(hostname)) {
      res
        .status(403)
        .json({ error: "Acesso permitido somente por endereço local." });
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      const origin = req.get("origin");
      if (origin && origin !== `http://${req.get("host")}`) {
        res.status(403).json({ error: "Origem não permitida." });
        return;
      }
    }
    next();
  });
  app.use(express.json({ limit: "1mb" }));
  app.get("/api/health", (_req, res) => {
    res.set("Cache-Control", "no-store").json({
      application: "worklog-for-redmine", instanceId: runtime?.instanceId ?? null,
      version: runtime?.version ?? null,
    });
  });
  let activeWrites = 0;
  let activeRemoteOps = 0;
  app.use((req, res, next) => {
    if (
      !["GET", "HEAD"].includes(req.method) &&
      req.path !== "/api/launcher/shutdown" &&
      req.path !== "/api/provider"
    ) {
      activeWrites++;
      res.once("close", () => { activeWrites--; });
    }
    next();
  });
  app.post("/api/launcher/shutdown", (req, res) => {
    if (!runtime?.shutdownToken || !runtime.shutdown) { res.sendStatus(404); return; }
    const expected = Buffer.from(`Bearer ${runtime.shutdownToken}`);
    const supplied = Buffer.from(req.get("authorization") ?? "");
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      res.sendStatus(403); return;
    }
    if (activeWrites || batchService.isRunning()) {
      res.status(409).json({ error: "Há uma gravação ou envio em andamento. Aguarde e tente encerrar novamente." });
      return;
    }
    res.once("finish", runtime.shutdown);
    res.sendStatus(202);
  });
  const providerStatus = () => {
    const current = registry.active();
    return {
      ...current.status(),
      provider: current.id,
      providerLabel: current.label,
      capabilities: current.capabilities,
      availableProviders: registry.availableProviders(),
    };
  };
  app.use("/api/provider", (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  app.get("/api/provider/status", (_req, res) => res.json(providerStatus()));
  app.put("/api/provider", (req, res) => {
    const nextProviderId = req.body?.provider;
    if (!isProviderId(nextProviderId)) {
      res.status(400).json({
        error: "Informe um provedor válido (redmine ou businessmap).",
      });
      return;
    }
    if (
      activeWrites > 0 ||
      activeRemoteOps > 0 ||
      batchService.isRunning() ||
      store.hasSendingSubmission()
    ) {
      res.status(409).json({
        error:
          "Há um envio, gravação ou operação remota em andamento. Aguarde a conclusão antes de trocar o provedor.",
      });
      return;
    }
    registry.switchTo?.(nextProviderId);
    store.saveProviderPreference(nextProviderId);
    issueLookup.clear();
    res.json(providerStatus());
  });
  app.post("/api/provider/check", async (_req, res) => {
    const current = registry.active();
    activeRemoteOps++;
    try {
      res.json(await current.check());
    } finally {
      activeRemoteOps--;
    }
  });
  app.get("/api/provider/issues/:id", async (req, res) => {
    activeRemoteOps++;
    try {
      res.json(await issueLookup(req.params.id, req.query.refresh === "1"));
    } finally {
      activeRemoteOps--;
    }
  });
  app.use("/api/redmine", (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    const current = registry.active();
    if (current.id !== "redmine") {
      res.status(409).json({
        error: `O provedor ativo é ${current.label}, não Redmine. Use as rotas /api/provider.`,
      });
      return;
    }
    res.locals.provider = current;
    next();
  });
  app.get("/api/redmine/status", (_req, res) => {
    const current =
      (res.locals.provider as TimeTrackingProvider | undefined) ?? registry.active();
    res.json(current.status());
  });
  app.post("/api/redmine/check", async (_req, res) => {
    const current =
      (res.locals.provider as TimeTrackingProvider | undefined) ?? registry.active();
    activeRemoteOps++;
    try {
      res.json(await current.check());
    } finally {
      activeRemoteOps--;
    }
  });
  app.get("/api/redmine/issues/:id", async (req, res) => {
    const current =
      (res.locals.provider as TimeTrackingProvider | undefined) ?? registry.active();
    activeRemoteOps++;
    try {
      res.json(await issueLookup(req.params.id, req.query.refresh === "1", current));
    } finally {
      activeRemoteOps--;
    }
  });

  app.get("/api/submission-batches", (req, res) => {
    let period;
    try {
      period = validatePeriod(req.query.from, req.query.to);
    } catch {
      throw new SubmissionError("Período inválido.");
    }
    res
      .set("Cache-Control", "no-store")
      .json({ batches: batchService.list(period.from, period.to) });
  });
  app.get("/api/submission-batches/:id", (req, res) =>
    res.set("Cache-Control", "no-store").json(batchService.get(req.params.id)),
  );
  app.post("/api/submission-batches/prepare", async (req, res) =>
    res.json(await batchService.prepare(req.body?.entries)),
  );
  app.post("/api/submission-batches/:id/confirm", (req, res) => {
    if (req.body?.confirmed !== true)
      throw new SubmissionError("Confirme explicitamente o lote revisado.");
    // Start synchronously so a repeated confirmation cannot schedule a second worker.
    const completion = batchService.start(req.params.id);
    void completion.catch(() => {
      /* Durable row receipts remain available after a local failure. */
    });
    res.status(202).json(batchService.get(req.params.id));
  });

  app.get("/api/submissions", (req, res) => {
    let period;
    try {
      period = validatePeriod(req.query.from, req.query.to);
    } catch {
      res.status(400).json({ error: "Período inválido." });
      return;
    }
    res
      .set("Cache-Control", "no-store")
      .json({ submissions: store.submissions(period.from, period.to) });
  });
  app.post("/api/submissions/prepare", async (req, res) => {
    if (
      typeof req.body?.date !== "string" ||
      typeof req.body?.entryId !== "string" ||
      !Number.isSafeInteger(req.body?.revision)
    )
      throw new SubmissionError("Informe o dia, linha e revisão salvos.");
    res.json(
      await submissionService.prepare(
        req.body.date,
        req.body.entryId,
        req.body.revision,
      ),
    );
  });
  app.post("/api/submissions/:id/confirm", async (req, res) => {
    if (req.body?.confirmed !== true)
      throw new SubmissionError(
        "Confirme explicitamente os dados revisados para enviar.",
      );
    res.json(await submissionService.send(req.params.id));
  });
  app.post("/api/submissions/:id/verify", async (req, res) =>
    res
      .set("Cache-Control", "no-store")
      .json(await submissionService.verify(req.params.id)),
  );
  app.post("/api/submissions/:id/delete", async (req, res) => {
    const current = registry.active();
    if (req.body?.confirmed !== true || !Number.isSafeInteger(req.body?.revision) || req.body.revision < 1)
      throw new SubmissionError(`Confirme explicitamente a exclusão no ${current.label} e no Worklog, com a revisão salva do dia.`);
    res.set("Cache-Control", "no-store").json(await deletionService.remove(req.params.id, req.body.revision));
  });
  app.post("/api/submissions/:id/recover-deletion", async (req, res) =>
    res.set("Cache-Control", "no-store").json(await deletionService.recover(req.params.id)),
  );
  app.post("/api/submissions/:id/reconcile", async (req, res) =>
    res.json(await submissionService.reconcile(req.params.id)),
  );

  app.get("/api/day-template", (_req, res) =>
    res.set("Cache-Control", "no-store").json(store.readDayTemplate()),
  );
  app.put("/api/day-template", (req, res) => {
    let template;
    try {
      template = validateDayTemplate(req.body);
    } catch (error) {
      throw new SubmissionError(
        error instanceof Error ? error.message : "Modelo inválido.",
      );
    }
    res.set("Cache-Control", "no-store").json(store.saveDayTemplate(template));
  });

  app.get("/api/activities", (_req, res) => {
    res.set("Cache-Control", "no-store");
    res.json(store.readActivities(registry.active().id));
  });
  app.put("/api/activities", (req, res) => {
    const providerId = registry.active().id;
    let catalog;
    try {
      catalog = validateActivityCatalog(req.body);
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : "Catálogo inválido.",
      });
      return;
    }
    try {
      res.json(store.saveActivities(catalog, providerId));
    } catch (error) {
      if (!(error instanceof ConflictError)) throw error;
      res.status(409).json({ error: error.message });
    }
  });
  app.get("/api/days", (req, res) => {
    let period;
    try {
      period = validatePeriod(req.query.from, req.query.to);
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : "Período inválido.",
      });
      return;
    }
    res.json({ days: store.readRange(period.from, period.to) });
  });
  app.put("/api/days", (req, res) => {
    let days;
    try {
      days = validateDays(req.body?.days);
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : "Rascunhos inválidos.",
      });
      return;
    }
    try {
      res.json({ days: store.saveMany(days) });
    } catch (error) {
      if (!(error instanceof ConflictError)) throw error;
      res.status(409).json({ error: error.message });
    }
  });
  app.get("/api/days/:date", (req, res) => {
    if (!isWorkDate(req.params.date)) {
      res.status(400).json({ error: "Data inválida." });
      return;
    }
    res.json(store.read(req.params.date));
  });
  app.put("/api/days/:date", (req, res) => {
    let day;
    try {
      day = validateDay(req.body);
      if (day.date !== req.params.date)
        throw new Error("A data do rascunho não corresponde ao dia aberto.");
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : "Rascunho inválido.",
      });
      return;
    }
    try {
      res.json(store.save(day));
    } catch (error) {
      if (!(error instanceof ConflictError)) throw error;
      res.status(409).json({ error: error.message });
    }
  });
  app.use("/api", (_req, res) =>
    res.status(404).json({ error: "Recurso não encontrado." }),
  );
  return app;
}

export const handleErrors: express.ErrorRequestHandler = (
  error,
  _req,
  res,
  _next,
) => {
  if (error instanceof SubmissionError || error instanceof ConflictError) {
    res
      .status(error instanceof ConflictError ? 409 : error.status)
      .json({ error: error.message });
    return;
  }
  if (error instanceof ProviderError) {
    res.status(error.status).json({ error: error.message, code: error.code });
    return;
  }
  if (
    error?.type === "entity.parse.failed" ||
    error?.type === "entity.too.large"
  ) {
    res.status(400).json({ error: "Conteúdo inválido ou muito grande." });
    return;
  }
  console.error(
    "A operação local falhou. Verifique a disponibilidade do banco de dados.",
  );
  res.status(500).json({
    error:
      "Não foi possível acessar os dados locais. Tente novamente sem fechar a página.",
  });
};
