import { submissionFingerprint } from "./submission-identity";
import { randomUUID } from "node:crypto";
import { resolveActivity } from "../shared/activities";
import {
  submissionDraft,
  isSubmissionLocked,
  type SubmissionRecord,
  type SubmissionSnapshot,
} from "../shared/submissions";
import { isWorkDate } from "../shared/worklogs";
import { ConflictError, type openDraftStore } from "./storage";
import { ProviderError, type TimeTrackingProvider } from "./provider";
export class SubmissionError extends Error {
  constructor(
    message: string,
    public readonly status = 400,
  ) {
    super(message);
  }
}
export function createSubmissionService(
  store: ReturnType<typeof openDraftStore>,
  providerOrGet: TimeTrackingProvider | (() => TimeTrackingProvider),
) {
  const resolveProvider =
    typeof providerOrGet === "function" ? providerOrGet : () => providerOrGet;
  async function context(
    date: string,
    entryId: string,
    expectedRevision: number,
    reader: Pick<
      TimeTrackingProvider,
      "account" | "issue" | "availableActivities"
    >,
    provider: TimeTrackingProvider,
  ) {
    const providerLabel = provider.label;
    if (
      !isWorkDate(date) ||
      !entryId ||
      !Number.isSafeInteger(expectedRevision)
    )
      throw new SubmissionError("Selecione uma linha salva válida.");
    const day = store.read(date);
    if (day.revision !== expectedRevision)
      throw new ConflictError(
        "O dia mudou. Recarregue os rascunhos antes de revisar o envio.",
      );
    let entry;
    try {
      entry = submissionDraft(day, entryId);
    } catch (error) {
      throw new SubmissionError((error as Error).message);
    }
    const [account, issue] = await Promise.all([
      reader.account(),
      reader.issue(entry.issue.trim()),
    ]);
    const catalog = store.readActivities(provider.id);
    const activity = resolveActivity(catalog.activities, entry.activity);
    if (!activity)
      throw new SubmissionError(
        "Cadastre esta atividade em Configurações antes de enviar.",
      );
    const available = await reader.availableActivities(issue.project.id);
    if (available && !available.some((a) => a.id === activity.activityId))
      throw new SubmissionError(
        provider.id === "redmine"
          ? "O código da atividade não está disponível no projeto da tarefa. Confira o catálogo local."
          : `O código da atividade não está disponível no ${providerLabel}. Confira o catálogo local.`,
      );
    const snapshot: SubmissionSnapshot = {
      ...(provider.id === "redmine" ? {} : { provider: provider.id }),
      date,
      entryId,
      dayRevision: day.revision,
      catalogRevision: catalog.revision,
      issueId: issue.id,
      projectId: issue.project.id,
      userId: account.id,
      scope: account.scope,
      activityId: activity.activityId,
      activityName: entry.activity,
      activityVerified: available !== null,
      minutes: entry.minutes!,
      comment: entry.comment,
      subject: issue.subject,
      projectName: issue.project.name,
      statusName: issue.status.name,
    };
    const providerValidationError = provider.validateSnapshot?.(snapshot);
    if (providerValidationError)
      throw new SubmissionError(providerValidationError);
    return snapshot;
  }
  function createReader(
    provider: TimeTrackingProvider = resolveProvider(),
  ): Pick<
    TimeTrackingProvider,
    "account" | "issue" | "availableActivities"
  > {
    let account: ReturnType<TimeTrackingProvider["account"]> | undefined;
    const issues = new Map<string, ReturnType<TimeTrackingProvider["issue"]>>();
    const activities = new Map<
      number,
      ReturnType<TimeTrackingProvider["availableActivities"]>
    >();
    return {
      account: () => (account ??= provider.account()),
      issue: (id: string) => {
        if (!issues.has(id)) issues.set(id, provider.issue(id));
        return issues.get(id)!;
      },
      availableActivities: (id: number) => {
        const key = provider.id === "businessmap" ? 0 : id;
        if (!activities.has(key))
          activities.set(key, provider.availableActivities(id));
        return activities.get(key)!;
      },
    };
  }
  async function prepare(
    date: string,
    entryId: string,
    revision: number,
    reader?: Pick<
      TimeTrackingProvider,
      "account" | "issue" | "availableActivities"
    >,
    provider: TimeTrackingProvider = resolveProvider(),
  ): Promise<SubmissionRecord> {
    const providerLabel = provider.label;
    const previous = store.submissionForEntry(date, entryId);
    if (previous && isSubmissionLocked(previous.state)) return previous;
    const snapshot = await context(
      date,
      entryId,
      revision,
      reader ?? provider,
      provider,
    );
    const existing = await provider.existingTimeEntries(snapshot);
    const fingerprint = submissionFingerprint(snapshot);
    const now = new Date().toISOString();
    return store.putReview(
      {
        id: randomUUID(),
        snapshot,
        state: existing.length ? "existing" : "prepared",
        remoteId: existing.length === 1 ? existing[0] : null,
        message: existing.length
          ? `Já existe lançamento equivalente no ${providerLabel}. Nenhum novo envio foi feito.`
          : "Revise os dados e confirme o envio desta linha.",
        preparedAt: now,
        updatedAt: now,
      },
      fingerprint,
    );
  }
  function assertContext(record: SubmissionRecord, fresh: SubmissionSnapshot) {
    if (
      (fresh.provider ?? "redmine") !== (record.snapshot.provider ?? "redmine") ||
      [
        "scope",
        "projectId",
        "userId",
        "activityId",
        "minutes",
        "comment",
        "issueId",
        "date",
        "catalogRevision",
      ].some(
        (key) =>
          fresh[key as keyof SubmissionSnapshot] !==
          record.snapshot[key as keyof SubmissionSnapshot],
      )
    )
      throw new ConflictError(
        "O contexto remoto mudou após a revisão. Prepare uma nova revisão.",
      );
  }
  async function preflight(
    ids: string[],
    provider: TimeTrackingProvider = resolveProvider(),
  ): Promise<Map<string, string>> {
    const providerLabel = provider.label;
    // Fresh reads for this confirmation only; the editor's lookup cache cannot authorize a send.
    const reader = createReader(provider);
    const errors = new Map<string, string>();
    for (const id of ids) {
      try {
        const record = store.submission(id);
        if (!record || record.state !== "prepared")
          throw new ConflictError(
            "A revisão mudou. Confira os resultados e prepare uma nova revisão.",
          );
        const fresh = await context(
          record.snapshot.date,
          record.snapshot.entryId,
          record.snapshot.dayRevision,
          reader,
          provider,
        );
        assertContext(record, fresh);
        store.assertSnapshot(record);
      } catch (error) {
        errors.set(
          id,
          error instanceof ConflictError ||
            error instanceof SubmissionError ||
            error instanceof ProviderError
            ? error.message
            : `Não foi possível validar esta linha. Confira o acesso ao ${providerLabel} e tente uma nova revisão.`,
        );
      }
    }
    // Drafts may have changed while the remote reads were in flight.
    for (const id of ids) {
      if (errors.has(id)) continue;
      try {
        const record = store.submission(id);
        if (!record || record.state !== "prepared")
          throw new ConflictError("A revisão mudou. Prepare uma nova revisão.");
        store.assertSnapshot(record);
      } catch (error) {
        errors.set(
          id,
          error instanceof Error
            ? error.message
            : "A revisão mudou. Prepare uma nova revisão.",
        );
      }
    }
    return errors;
  }
  async function send(
    id: string,
    provider: TimeTrackingProvider = resolveProvider(),
  ): Promise<SubmissionRecord> {
    const providerLabel = provider.label;
    const record = store.beginSubmission(id);
    try {
      const fresh = await context(
        record.snapshot.date,
        record.snapshot.entryId,
        record.snapshot.dayRevision,
        provider,
        provider,
      );
      assertContext(record, fresh);
      const existing = await provider.existingTimeEntries(fresh);
      if (existing.length)
        return store.finishSubmission(id, {
          state: "existing",
          remoteId: existing.length === 1 ? existing[0] : null,
          message:
            `Já existe lançamento equivalente no ${providerLabel}. Nenhum novo envio foi feito.`,
        });
      store.assertSnapshot(record);
    } catch (error) {
      return store.finishSubmission(id, {
        state: "rejected",
        remoteId: null,
        message:
          error instanceof ConflictError || error instanceof SubmissionError
            ? error.message
            : "A conferência anterior ao envio falhou. Nenhuma criação foi solicitada; confira o acesso e prepare uma nova revisão.",
      });
    }
    const latest = store.submission(id);
    if (latest && latest.state !== "sending") return latest;
    let result;
    try {
      result = await provider.createTimeEntry(record.snapshot);
    } catch {
      result = {
        state: "uncertain" as const,
        remoteId: null,
        message:
          `Não foi possível confirmar o envio iniciado. Não reenvie; confira o resultado no ${providerLabel}.`,
      };
    }
    return store.finishSubmission(id, result);
  }
  async function reconcile(
    id: string,
    provider: TimeTrackingProvider = resolveProvider(),
  ): Promise<SubmissionRecord> {
    const providerLabel = provider.label;
    const record = store.submission(id);
    if (!record) throw new SubmissionError("Envio não encontrado.", 404);
    if (record.deletion) return record;
    if (record.state !== "uncertain" && record.state !== "sending")
      return record;
    if (
      record.state === "sending" &&
      Date.now() - Date.parse(record.updatedAt) < 60000
    )
      return record;
    const account = await provider.account();
    if (
      account.scope !== record.snapshot.scope ||
      (record.snapshot.provider ?? "redmine") !== provider.id
    )
      throw new ConflictError(
        "A conta ou o servidor mudou. Confira o envio usando a configuração original.",
      );
    const remoteId =
      record.remoteId ??
      (await (async () => {
        const ids = await provider.existingTimeEntries(record.snapshot);
        return ids.length === 1 ? ids[0] : null;
      })());
    if (remoteId) {
      const check = await provider.inspectTimeEntry(remoteId, record.snapshot);
      if (check.result === "matched")
        return store.finishSubmission(id, {
          state: "confirmed",
          remoteId,
          remoteCreatedAt: check.createdAt,
          verification: "matched",
          verificationMismatches: null,
          message:
            `Resultado conferido no ${providerLabel}. Horas confirmadas; status mantido.`,
        });
      if (check.result === "different") {
        const mismatches = check.mismatches?.length ? check.mismatches : null;
        return store.finishSubmission(id, {
          state: "existing",
          remoteId,
          remoteCreatedAt: check.createdAt,
          verification: "different",
          verificationMismatches: mismatches,
          message:
            `A tarefa já foi apropriada no ${providerLabel} (#${remoteId}), mas há divergência em: ${mismatches ? mismatches.join(", ") : "campos do lançamento"}. O reenvio continua bloqueado.`,
        });
      }
    }
    return store.finishSubmission(id, {
      state: "uncertain",
      remoteId: record.remoteId,
      message:
        `A consulta não confirmou um único lançamento correspondente. Confira manualmente no ${providerLabel}. O reenvio continua bloqueado.`,
    });
  }
  async function verify(
    id: string,
    provider: TimeTrackingProvider = resolveProvider(),
  ): Promise<SubmissionRecord> {
    const record = store.submission(id);
    if (!record) throw new SubmissionError("Envio não encontrado.", 404);
    if (record.deletion) return record;
    if (!["confirmed", "existing"].includes(record.state))
      return reconcile(id, provider);
    const account = await provider.account();
    if (
      account.scope !== record.snapshot.scope ||
      account.id !== record.snapshot.userId ||
      (record.snapshot.provider ?? "redmine") !== provider.id
    )
      throw new ConflictError(
        "A conta ou o servidor mudou. Confira usando a configuração original.",
      );
    try {
      if (!record.remoteId)
        return store.recordVerification(id, {
          result: "unavailable",
          createdAt: null,
        });
      return store.recordVerification(
        id,
        await provider.inspectTimeEntry(record.remoteId, record.snapshot),
      );
    } catch {
      return store.recordVerification(id, {
        result: "unavailable",
        createdAt: null,
      });
    }
  }
  return {
    activeProvider: resolveProvider,
    createReader,
    prepare,
    preflight,
    send,
    reconcile,
    verify,
  };
}
