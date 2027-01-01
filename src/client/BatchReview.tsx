import { hasVerificationProblem } from "../shared/submissions";
import { useCallback, useEffect, useRef, useState } from "react";
import { LoaderCircle, RefreshCw, Upload, X } from "lucide-react";
import {
  canConfirmBatch,
  type BatchSelection,
  type SubmissionBatch,
} from "../shared/batches";
import { formatDuration } from "../shared/worklogs";
import { orderDates, shortDate, type DateSortOrder } from "./period";
import { demoSubmissionLabel, submissionLabel } from "./submission-labels";
import { useWorklogData } from "./WorklogDataProvider";
import { BatchProgress } from "./BatchProgress";
import { formatReceiptDate } from "./ReceiptBadge";
import type { WorklogDataAccess } from "./data-access";

export async function reconcileBatchResult(data: WorklogDataAccess, batchId: string, recordId: string) {
  try {
    const result = await data.actOnSubmission(recordId, "reconcile");
    if (result.id !== recordId || !submissionLabel[result.state]) throw new Error("Resposta de confer\u00eancia inv\u00e1lida.");
  } catch (error) {
    return { kind: "action-error" as const, error };
  }
  try {
    const batch = await data.readBatch(batchId);
    if (batch.id !== batchId) throw new Error("Lote incorreto.");
    return { kind: "success" as const, batch };
  } catch {
    return { kind: "read-error" as const };
  }
}

export function focusReconciledStatus(batch: SubmissionBatch, recordId: string, statuses: ReadonlyMap<string, { focus(): void }>) {
  const stillAvailable = batch.state === "interrupted" && batch.items.some((item) =>
    item.record?.id === recordId && !item.error && !item.record.deletion &&
    (item.record.state === "uncertain" || item.record.state === "sending"),
  );
  if (stillAvailable) return false;
  statuses.get(recordId)?.focus();
  return true;
}

export function BatchReview({
  entries,
  batchId,
  initial,
  dateOrder = "desc",
  onClose,
  onBatch,
  providerLabel = "Redmine",
}: {
  entries?: BatchSelection[];
  batchId?: string;
  initial?: SubmissionBatch;
  dateOrder?: DateSortOrder;
  onClose(): void;
  onBatch(batch: SubmissionBatch): void;
  providerLabel?: string;
}) {
  const data = useWorklogData();
  const dialog = useRef<HTMLDialogElement>(null);
  const preparation = useRef<Promise<SubmissionBatch> | null>(null);
  const statusRefs = useRef(new Map<string, HTMLSpanElement>());
  const focusAfterRefresh = useRef<string | null>(null);
  const operationLock = useRef(false);
  const [batch, setBatch] = useState<SubmissionBatch | null>(initial ?? null);
  const [operation, setOperation] = useState<"preparing" | "confirming" | "refreshing" | `reconciling:${string}` | null>(
    initial ? null : "preparing",
  );
  const busy = operation !== null;
  const [confirmBlocked, setConfirmBlocked] = useState(false);
  const [error, setError] = useState("");
  const [lineError, setLineError] = useState<{ id: string; message: string } | null>(null);
  const pendingCount = batch?.items.filter((item) => item.record?.state === "prepared").length ?? 0;
  const accept = useCallback(
    (next: SubmissionBatch) => {
      setBatch(next);
      onBatch(next);
    },
    [onBatch],
  );
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  useEffect(() => {
    if (initial) return;
    let alive = true;
    // StrictMode remounts effects; share preparation so it cannot replace its own row reviews.
    preparation.current ??= batchId
      ? data.readBatch(batchId)
      : data.prepareBatch(entries ?? []);
    preparation.current
      .then((next) => {
        if (alive) accept(next);
      })
      .catch((err) => {
        if (alive)
          setError(
            err instanceof Error ? err.message : "Falha ao preparar lote.",
          );
      })
      .finally(() => {
        if (alive) setOperation(null);
      });
    return () => {
      alive = false;
    };
  }, [data, entries, batchId, initial, accept]);
  useEffect(() => {
    const id = focusAfterRefresh.current;
    if (id && batch && focusReconciledStatus(batch, id, statusRefs.current)) {
      focusAfterRefresh.current = null;
    }
  }, [batch]);
  const currentId = batch?.id;
  const refresh = useCallback(async () => {
    if (!currentId || busy || operationLock.current) return;
    setOperation("refreshing");
    try {
      const next = await data.readBatch(currentId);
      accept(next);
      setLineError(null);
      setError("");
    } finally {
      setOperation(null);
    }
  }, [data, currentId, accept, busy]);
  useEffect(() => {
    if (!currentId || batch?.state !== "running") return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await data.readBatch(currentId);
        if (!stopped) {
          accept(next);
          setError("");
        }
      } catch {
        if (!stopped)
          setError(
            "A atualização não chegou. O envio não será repetido; use Atualizar resultados.",
          );
      }
      if (!stopped) timer = setTimeout(poll, 1200);
    };
    timer = setTimeout(poll, 700);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [data, currentId, batch?.state, accept]);
  async function confirm() {
    if (!batch || busy || confirmBlocked || !canConfirmBatch(batch)) return;
    setOperation("confirming");
    setConfirmBlocked(true);
    setError("");
    try {
      accept(await data.confirmBatch(batch.id));
    } catch (err) {
      // A lost local response may hide an already running worker. Read before exposing confirmation again.
      setBatch((current) =>
        current ? { ...current, state: "running" } : current,
      );
      const reason =
        err instanceof Error ? err.message : "A confirmação não chegou.";
      try {
        accept(await data.readBatch(batch.id));
      } catch {
        /* Polling remains read-only. */
      }
      setError(
        `${reason} Confira os resultados. Se o lote não iniciou, feche e prepare uma nova revisão.`,
      );
    } finally {
      setOperation(null);
    }
  }
  async function reconcile(recordId: string) {
    if (!batch || busy || operationLock.current) return;
    operationLock.current = true;
    setOperation(`reconciling:${recordId}`);
    setLineError(null);
    setError("");
    try {
      const result = await reconcileBatchResult(data, batch.id, recordId);
      if (result.kind === "action-error") {
        setLineError({ id: recordId, message: `N\u00e3o foi poss\u00edvel conferir o resultado. ${result.error instanceof Error ? result.error.message : "Tente novamente."}` });
        return;
      }
      focusAfterRefresh.current = recordId;
      if (result.kind === "read-error") {
        setLineError({ id: recordId, message: "A confer\u00eancia terminou, mas os resultados n\u00e3o foram atualizados. Use Atualizar resultados; nenhum envio ser\u00e1 repetido." });
      } else {
        accept(result.batch);
      }
    } finally {
      operationLock.current = false;
      setOperation(null);
    }
  }
  const dates = orderDates(
    [...new Set(batch?.items.map((item) => item.selection.date) ?? [])],
    dateOrder,
  );
  const running = operation === "confirming" || batch?.state === "running";
  return (
    <dialog
      ref={dialog}
      className="submission-dialog batch-dialog"
      aria-labelledby="batch-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <div className="submission-heading">
        <div>
          <p className="review-context">{data.mode === "demo" ? "Simulação por dia ou período" : "Envio por dia ou período"}</p>
          <h2 id="batch-title">
            {running
              ? data.mode === "demo" ? "Acompanhe a simulação" : "Acompanhe o envio"
              : !batch || batch.state === "prepared"
              ? data.mode === "demo" ? "Revise antes de simular" : "Revise o lote antes de enviar"
              : data.mode === "demo" ? "Resultados simulados" : "Resultados do lote"}
          </h2>
        </div>
        <button
          className="icon-button"
          aria-label="Fechar lote"
          disabled={busy}
          onClick={onClose}
        >
          <X size={20} />
        </button>
      </div>
      {!batch && busy && (
        <p className="notice" role="status">
          <LoaderCircle className="spin" size={17} /> Preparando as linhas
          selecionadas…
        </p>
      )}
      {batch && (
        <>
          <BatchProgress batch={batch} confirming={operation === "confirming"} simulated={data.mode === "demo"} />
          <p className="batch-summary" role="status">
            {batch.items.length} {batch.items.length === 1 ? "linha" : "linhas"} · {dates.length}{" "}
            {dates.length === 1 ? "dia" : "dias"}. {operation === "confirming" ? "Solicitando o início da execução. Aguarde a confirmação." : batch.message}
          </p>
          <p className="settings-note">
            {data.mode === "demo" ? <>
              Toda a seleção será validada antes de criar recibos fictícios. Um impedimento bloqueia o lote inteiro;
              uma falha posterior preserva os resultados anteriores. O status dos cards não muda.
              Fechar a revisão mantém a simulação nesta página; recarregar pode interrompê-la sem retomada automática.
            </> : <>
            Todas as tarefas selecionadas serão validadas antes do primeiro envio.
            Um impedimento bloqueia o lote inteiro. Depois de iniciar as criações,
            uma falha interrompe as próximas linhas e preserva as anteriores.
            Status dos cards: <strong>Manter</strong>. Fechar esta janela após
            confirmar não cancela a execução.
            </>}
          </p>
          {dates.map((date) => (
            <section
              className="batch-day"
              key={date}
              aria-label={`Revisão de ${shortDate(date)}`}
            >
              <h3>{shortDate(date)}</h3>
              {batch.items
                .filter((item) => item.selection.date === date)
                .map((item, index) => {
                  const record = item.record,
                    s = record?.snapshot;
                  const label =
                    record?.state === "prepared" && batch.state !== "prepared"
                      ? batch.state === "running"
                        ? "Aguardando envio"
                        : "Não enviado"
                      : record
                        ? hasVerificationProblem(record)
                          ? record.verification === "different" && record.remoteId
                            ? "Apropriada com divergência"
                            : "Apropriação a conferir"
                          : record.deletion && record.state !== "deleted" ? "Exclusão a conferir"
                            : (data.mode === "demo" ? demoSubmissionLabel : submissionLabel)[record.state]
                        : "Impedimento";
                  return (
                    <article
                      className="batch-line"
                      key={item.selection.entryId}
                    >
                      <div className="batch-line-heading">
                        <strong>
                          {s
                            ? `#${s.issueId} · ${s.subject}`
                            : `Linha ${index + 1}`}
                        </strong>
                        <span
                          tabIndex={-1}
                          ref={(element) => { if (record) { if (element) statusRefs.current.set(record.id, element); else statusRefs.current.delete(record.id); } }}
                          className={`result-${record && hasVerificationProblem(record) ? "uncertain" : (record?.state ?? "rejected")}`}
                        >
                          {label}
                          {record?.remoteId ? ` · #${record.remoteId}` : ""}
                        </span>
                      </div>
                      {s && (
                        <>
                          <small>
                            {s.projectName} · {formatDuration(s.minutes)} ·{" "}
                            {s.activityName} (código {s.activityId})
                          </small>
                          <p>{s.comment}</p>
                          {!s.activityVerified &&
                            record?.state === "prepared" &&
                            batch.state === "prepared" && (
                              <small className="result-uncertain">
                                A API não fornece o catálogo remoto; confira
                                o código. O {providerLabel} validará a atividade na
                                criação.
                              </small>
                            )}
                          {record &&
                            (!["prepared", "confirmed", "existing"].includes(
                              record.state,
                            ) || hasVerificationProblem(record)) && (
                              <p className="settings-note">
                                {record.message}{record.state !== "deleted" && (batch.state !== "interrupted" || item.error || record.deletion || !["uncertain", "sending"].includes(record.state)) && " Use Ver resultado na linha para conferir sem reenviar."}
                              </p>
                            )}
                          {record?.deletion && <details><summary>Histórico da exclusão{record.simulated ? " simulada" : ""}</summary>
                            <ul>{record.deletion.events.map((event, index) => <li key={index}>{formatReceiptDate(event.at)} · {event.message}</li>)}</ul>
                          </details>}
                        </>
                      )}
                      {record && batch.state === "interrupted" && !item.error && !record.deletion && (record.state === "uncertain" || record.state === "sending") && (
                        <button className="button secondary" disabled={busy} aria-label={`Conferir resultado${data.mode === "demo" ? " simulado" : ""} de ${shortDate(date)}, ${s ? `tarefa ${s.issueId}, ` : ""}linha ${index + 1}`} onClick={() => void reconcile(record.id)}>
                          {operation === `reconciling:${record.id}` ? "Conferindo resultado…" : `Conferir resultado${data.mode === "demo" ? " simulado" : ""}`}
                        </button>
                      )}
                      {record?.state === "prepared" && batch.state === "interrupted" && <p className="settings-note">Para enviar esta linha, faça uma nova seleção e revisão.</p>}
                      {record && lineError?.id === record.id && <p className="field-error" role="alert">{lineError.message}</p>}
                      {item.error && (
                        <p className="field-error" role="alert">
                          {item.error}
                        </p>
                      )}
                    </article>
                  );
                })}
            </section>
          ))}
        </>
      )}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      <div className="submission-actions">
        <button className="button quiet" disabled={busy} onClick={onClose}>
          {batch?.state === "prepared" ? "Voltar sem enviar" : "Fechar"}
        </button>
        {batch && (
          <button
            className="button secondary"
            disabled={busy}
            onClick={() => {
              void refresh().catch(() =>
                setError(
                  "Não foi possível atualizar os resultados. Nenhum envio foi repetido.",
                ),
              );
            }}
          >
            {operation === "refreshing" ? <LoaderCircle className="spin" size={16} aria-hidden="true" /> : <RefreshCw size={16} aria-hidden="true" />}
            {operation === "refreshing" ? "Atualizando resultados…" : "Atualizar resultados"}
          </button>
        )}
        {batch && canConfirmBatch(batch) && !confirmBlocked && (
          <button className="button primary" disabled={busy} onClick={confirm}>
            <Upload size={16} /> {data.mode === "demo" ? "Confirmar simulação de" : "Confirmar envio de"}{" "}
            {pendingCount} {pendingCount === 1 ? "linha" : "linhas"}
          </button>
        )}
      </div>
    </dialog>
  );
}
