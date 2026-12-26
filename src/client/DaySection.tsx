import {
  isSubmissionLocked,
  canDeleteSubmission,
  isAppropriated,
  appropriationSummary,
  type ProviderId,
  type SubmissionRecord,
} from "../shared/submissions";
import { ActivitySelect } from "./ActivitySelect";
import { ReceiptBadge } from "./ReceiptBadge";
import type { Activity } from "../shared/activities";
import { useEffect, useRef, useState } from "react";
import {
  Check,
  Copy,
  Plus,
  Trash2,
  Upload,
  FilePlus2,
  ChevronDown,
  ChevronRight,
} from "lucide-react";
import { DurationField } from "./DurationField";
import { IssueLookup } from "./IssueLookup";
import { dayLabel, shortDate } from "./period";
import { daySummary, missingEntryFields, type RequiredEntryField, type EditorDay, type EditorEntry } from "./editor";

interface Props {
  simulated?: boolean;
  hiddenDay?: boolean;
  day: EditorDay;
  activities: Activity[];
  dirty: boolean;
  disabled: boolean;
  today: string;
  submissions: Record<string, SubmissionRecord>;
  selectedEntryIds: string[];
  onSelectDay(): void;
  onSendDay(): void;
  onSelect(entryId: string): void;
  onResult(entryId: string): void;
  onRemoveAppropriated?(entryId: string): void;
  activeProvider?: ProviderId;
  copied: string | null;
  onChange(entries: EditorEntry[]): void;
  onCopy(id: string, issue: string): void;
  collapsed?: boolean;
  onCollapsedChange(collapsed: boolean): void;
  hasTemplate: boolean;
  onUseTemplate(): void;
  onHide(): void;
}

export function DaySection({
  simulated = false,
  hiddenDay = false,
  day,
  activities,
  dirty,
  disabled: appDisabled,
  today,
  submissions,
  selectedEntryIds,
  onSelectDay,
  onSendDay,
  onSelect,
  onResult,
  onRemoveAppropriated,
  activeProvider,
  copied,
  onChange,
  onCopy,
  hasTemplate,
  onUseTemplate,
  onHide,
  collapsed: collapsedOverride,
  onCollapsedChange,
}: Props) {
  const [lookupRequests, setLookupRequests] = useState<
    Record<string, { code: string }>
  >({});
  useEffect(() => {
    setLookupRequests({});
  }, [activeProvider]);
  const [touched, setTouched] = useState<Record<string, Partial<Record<RequiredEntryField, boolean>>>>({});
  function touch(entryId: string, field: RequiredEntryField) {
    setTouched((current) => ({ ...current, [entryId]: { ...current[entryId], [field]: true } }));
  }
  const focusId = useRef<string | null>(null);
  const section = useRef<HTMLElement>(null);
  const disabled = appDisabled || hiddenDay;
  const summary = daySummary(day);
  const description = `${shortDate(day.date)}`;
  const dayReceipts = day.entries.map(
    (entry) => submissions[`${day.date}:${entry.id}`],
  );
  const pending = day.entries.filter((entry) => {
    const record = submissions[`${day.date}:${entry.id}`];
    return !record || !isSubmissionLocked(record.state);
  });
  const appropriation = appropriationSummary(
    day.entries.map((entry) => entry.id),
    dayReceipts,
  );
  const collapsed = collapsedOverride ?? appropriation.complete;
  const statusLabel = simulated ? appropriation.label.replaceAll("apropriadas", "simuladas") : appropriation.label;
  useEffect(() => {
    if (focusId.current && !collapsed) {
      const target = [
        ...(section.current?.querySelectorAll<HTMLInputElement>(
          "input[data-entry]",
        ) ?? []),
      ].find((input) => input.dataset.entry === focusId.current);
      target?.focus();
      focusId.current = null;
    }
  }, [day.entries, collapsed]);
  function add() {
    onCollapsedChange(false);
    const id = crypto.randomUUID();
    focusId.current = id;
    onChange([
      ...day.entries,
      { id, issue: "", duration: "", activity: "", comment: "" },
    ]);
  }
  function update(id: string, field: keyof EditorEntry, value: string) {
    if (field === "issue") {
      setLookupRequests((current) => {
        const next = { ...current };
        delete next[id];
        return next;
      });
    }
    onChange(
      day.entries.map((entry) =>
        entry.id === id ? { ...entry, [field]: value } : entry,
      ),
    );
  }
  return (
    <section
      ref={section}
      className={`day-card ${day.date === today ? "is-today" : ""} ${appropriation.complete ? "is-appropriated-day" : ""} ${collapsed ? "is-collapsed" : ""} ${hiddenDay ? "is-hidden-day" : ""}`}
      data-weekday={new Date(`${day.date}T12:00:00Z`).getUTCDay()}
      aria-label={`Apontamentos de ${description}`}
    >
      <header className="day-heading" onClick={(event) => {
        if ((event.target as Element).closest("button, a, input, select, textarea")) return;
        if (window.getSelection()?.isCollapsed === false) return;
        onCollapsedChange(!collapsed);
      }}>
        <span className="day-date-stamp" aria-hidden="true">{day.date.slice(-2)}</span>
        <div className="day-name">
          <h2 id={`day-heading-${day.date}`} tabIndex={-1}>
            {dayLabel(day.date)} <span>{description}</span>
          </h2>
          <span className="day-status">
            {dirty
              ? `Alterações não salvas · ${statusLabel}`
              : statusLabel}
            {day.date === today && <span className="today-label">Hoje</span>}
            {hiddenDay && <span className="hidden-day-label">Dia ocultado</span>}
          </span>
        </div>
        <div className="day-totals">
          <div className={`day-total ${summary.invalid ? "is-partial" : ""}`}>
            <span>{summary.invalid ? "Total parcial" : "Total do dia"}</span>
            <strong>
              {summary.total}
              <small>h</small>
            </strong>
          </div>
          <div className="day-balance">
            <span>Saldo do dia</span>
            <strong>{summary.balance ?? "Indisponível"}</strong>
          </div>
        </div>
        <div className="day-heading-actions">
          <button
            className="button secondary add-line"
            onClick={add}
            disabled={disabled}
            aria-label={`Adicionar linha em ${description}`}
          >
            <Plus size={16} aria-hidden="true" />
            Adicionar linha
          </button>
          <button
            id={`hide-day-${day.date}`}
            className="button quiet hide-day"
            onClick={onHide}
            disabled={appDisabled}
            aria-label={`${hiddenDay ? "Restaurar" : "Ocultar"} dia ${description}`}
          >
            {hiddenDay ? "Restaurar dia" : "Ocultar dia"}
          </button>
          <button
            className="icon-button day-toggle"
            aria-expanded={!collapsed}
            aria-controls={`day-content-${day.date}`}
            aria-label={`${collapsed ? "Expandir" : "Recolher"} tarefas de ${description}`}
            title={
              collapsed ? "Expandir tarefas do dia" : "Recolher tarefas do dia"
            }
            onClick={() => onCollapsedChange(!collapsed)}
          >
            {collapsed ? (
              <ChevronRight size={20} aria-hidden="true" />
            ) : (
              <ChevronDown size={20} aria-hidden="true" />
            )}
          </button>
        </div>
      </header>
      <div id={`day-content-${day.date}`} hidden={collapsed}>
        {day.entries.length > 0 ? (
          <div className="table-scroll" role="region" aria-label={`Tarefas de ${description}`} tabIndex={0}>
            <table>
              <colgroup>
                <col className="number-col" />
                <col className="issue-col" />
                <col className="duration-col" />
                <col className="activity-col" />
                <col />
                <col className="action-col" />
              </colgroup>
              <thead>
                <tr>
                  <th scope="col" className="row-number">
                    <input
                      type="checkbox"
                      className="day-selector"
                      aria-label={`Selecionar pendentes do dia ${description}`}
                      disabled={disabled || dirty || !pending.length}
                      checked={
                        !!pending.length &&
                        pending.every((entry) =>
                          selectedEntryIds.includes(entry.id),
                        )
                      }
                      onChange={onSelectDay}
                    />
                  </th>
                  <th scope="col">Tarefa</th>
                  <th scope="col">Duração</th>
                  <th scope="col">Atividade</th>
                  <th scope="col">Observação</th>
                  <th scope="col">
                    <span className="sr-only">Ações</span>
                  </th>
                </tr>
              </thead>
              {day.entries.map((entry, index) => {
                const label = `da linha ${index + 1} em ${description}`;
                const key = `${day.date}:${entry.id}`;
                const receipt = submissions[key];
                const rowLocked =
                  !!receipt && isSubmissionLocked(receipt.state);
                const rowDisabled = disabled || rowLocked;
                const missing = missingEntryFields(entry);
                const fieldError = (field: RequiredEntryField) => !rowLocked && touched[entry.id]?.[field] ? missing[field] : undefined;
                const issueErrorId = `issue-error-${day.date}-${index}`;
                const commentErrorId = `comment-error-${day.date}-${index}`;
                return (
                  <tbody
                    key={entry.id}
                    className={`entry-group ${
                      isAppropriated(receipt)
                        ? "is-appropriated"
                        : rowLocked
                          ? "needs-check"
                          : receipt?.state === "rejected"
                            ? "is-rejected"
                            : ""
                    }`}
                  >
                    <tr className="entry-fields">
                      <td className="row-number" rowSpan={2}>
                        <label className="entry-selector">
                          <input
                            type="checkbox"
                            aria-label={`Selecionar linha ${index + 1} em ${description} para envio`}
                            checked={selectedEntryIds.includes(entry.id)}
                            disabled={disabled || dirty || rowLocked}
                            onChange={() => onSelect(entry.id)}
                          />
                          <span>{String(index + 1).padStart(2, "0")}</span>
                        </label>
                      </td>
                      <td>
                        <div className="issue-field">
                          <input
                            data-entry={entry.id}
                            aria-label={`Tarefa ${label}`}
                            aria-required="true"
                            data-missing-required={!rowLocked && !!missing.issue}
                            aria-invalid={!!fieldError("issue")}
                            aria-describedby={fieldError("issue") ? issueErrorId : undefined}
                            placeholder="Nº da tarefa"
                            inputMode="numeric"
                            value={entry.issue}
                            disabled={rowDisabled}
                            onBlur={() => {
                              touch(entry.id, "issue");
                              setLookupRequests((current) => ({
                                ...current,
                                [entry.id]: { code: entry.issue.trim() },
                              }));
                            }}
                            onChange={(event) =>
                              update(entry.id, "issue", event.target.value)
                            }
                          />
                          <button
                            className={`icon-button copy-button ${copied === key ? "copied" : ""}`}
                            disabled={disabled || !entry.issue}
                            aria-label={`Copiar código da tarefa ${label}`}
                            title={
                              copied === key
                                ? "Código copiado"
                                : "Copiar código da tarefa"
                            }
                            onClick={() => onCopy(key, entry.issue)}
                          >
                            {copied === key ? (
                              <Check size={15} aria-hidden="true" />
                            ) : (
                              <Copy size={15} aria-hidden="true" />
                            )}
                          </button>
                        </div>
                        {fieldError("issue") && <small id={issueErrorId} className="field-error" aria-live="polite">{fieldError("issue")}</small>}
                      </td>
                      <td>
                        <DurationField value={entry.duration} label={label}
                          disabled={rowDisabled} locked={rowLocked}
                          required error={fieldError("duration")} onBlur={() => touch(entry.id, "duration")}
                          onChange={(value) => update(entry.id, "duration", value)} />
                      </td>
                      <td>
                        <ActivitySelect
                          activities={activities}
                          value={entry.activity}
                          label={`Atividade ${label}`}
                          disabled={rowDisabled}
                          required error={fieldError("activity")} onBlur={() => touch(entry.id, "activity")}
                          reviewedId={
                            rowLocked ? receipt.snapshot.activityId : undefined
                          }
                          onChange={(value) =>
                            update(entry.id, "activity", value)
                          }
                        />
                      </td>
                      <td>
                        <textarea
                          aria-label={`Observação ${label}`}
                          aria-required="true"
                          data-missing-required={!rowLocked && !!missing.comment}
                          aria-invalid={!!fieldError("comment")}
                          aria-describedby={fieldError("comment") ? commentErrorId : undefined}
                          placeholder="O que foi feito?"
                          rows={1}
                          value={entry.comment}
                          disabled={rowDisabled}
                          onBlur={() => touch(entry.id, "comment")}
                          onChange={(event) =>
                            update(entry.id, "comment", event.target.value)
                          }
                        />
                        {fieldError("comment") && <small id={commentErrorId} className="field-error" aria-live="polite">{fieldError("comment")}</small>}
                      </td>
                      <td rowSpan={2}>
                        {(() => {
                          const providerMismatch =
                            rowLocked &&
                            !!receipt &&
                            activeProvider !== undefined &&
                            (receipt.snapshot.provider ?? "redmine") !== activeProvider;
                          return (
                            <button
                              className="icon-button remove-button"
                              aria-label={`Remover linha ${index + 1} em ${description}`}
                              title={
                                rowLocked && dirty
                                  ? "Salve as alterações deste dia antes de remover a linha apropriada"
                                  : providerMismatch
                                    ? "Este lançamento pertence a outro provedor. Troque a configuração para conferir ou excluir."
                                    : rowLocked && !onRemoveAppropriated && receipt && canDeleteSubmission(receipt)
                                      ? "A exclusão remota não está habilitada para este provedor"
                                      : "Remover linha"
                              }
                              disabled={
                                disabled ||
                                (rowLocked &&
                                  (dirty ||
                                    providerMismatch ||
                                    !onRemoveAppropriated ||
                                    !receipt ||
                                    !canDeleteSubmission(receipt)))
                              }
                              onClick={() =>
                                rowLocked
                                  ? onRemoveAppropriated?.(entry.id)
                                  : onChange(
                                      day.entries.filter(
                                        (item) => item.id !== entry.id,
                                      ),
                                    )
                              }
                            >
                              <Trash2 size={16} aria-hidden="true" />
                            </button>
                          );
                        })()}
                      </td>
                    </tr>
                    <tr className="entry-details">
                      <td colSpan={4}>
                        <div className="entry-context">
                          <div className="row-receipt">
                            <ReceiptBadge record={receipt} />
                            {receipt && receipt.state !== "prepared" && (
                              <button className="text-button" disabled={disabled} onClick={() => onResult(entry.id)}>
                                Ver resultado
                              </button>
                            )}
                          </div>
                          <IssueLookup
                            key={activeProvider ?? "redmine"}
                            automaticRequest={lookupRequests[entry.id]}
                            issue={entry.issue}
                            label={label}
                            disabled={disabled}
                          />
                        </div>
                      </td>
                    </tr>
                  </tbody>
                );
              })}
            </table>
          </div>
        ) : (
          <div className="day-empty">
            <span>Seu dia começa com o primeiro rascunho.</span>
            {hasTemplate && day.revision === 0 && !dirty && (
              <button
                className="button secondary"
                disabled={disabled}
                onClick={onUseTemplate}
                aria-label={`Criar dia ${description} com modelo`}
              >
                <FilePlus2 size={16} aria-hidden="true" />
                Criar dia com modelo
              </button>
            )}
            <button className="text-button" disabled={disabled} onClick={add}>
              <Plus size={14} aria-hidden="true" />
              Adicionar primeira linha
            </button>
          </div>
        )}
      </div>
      {pending.length > 0 && (
        <footer className="day-actions">
          <span>{dirty ? "Salve as alterações antes de enviar."
            : pending.length > 100 ? "O limite é de 100 linhas por lote. Selecione menos linhas."
              : `${pending.length} ${pending.length === 1 ? "linha pendente" : "linhas pendentes"} · revisão antes do envio`}</span>
          <button
            className="button day-send"
            onClick={() => {
              setTouched(Object.fromEntries(day.entries.map((entry) => [entry.id, { issue: true, duration: true, activity: true, comment: true }])));
              onSendDay();
            }}
            disabled={disabled || dirty || day.revision < 1 || pending.length > 100}
            aria-label={`${simulated ? "Simular dia" : "Enviar dia"} ${description}`}
            title={pending.length > 100 ? "O limite é de 100 linhas por lote. Selecione menos linhas." : "Revisar as linhas pendentes deste dia"}
          >
            <Upload size={16} aria-hidden="true" /> {simulated ? "Simular dia" : "Enviar dia"}
          </button>
        </footer>
      )}
    </section>
  );
}
