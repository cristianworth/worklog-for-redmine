import type { DraftDay } from "../shared/worklogs";
import { formatDuration } from "../shared/worklogs";
import type { WorklogDataAccess } from "./data-access";
import type { EditorState } from "./editor";
import { shortDate } from "./period";

export async function readComparison(data: WorklogDataAccess, attempted: DraftDay[]): Promise<DraftDay[]> {
  const results = await Promise.all(attempted.map((day) => data.readDays(day.date, day.date)));
  return results.flat();
}

export function SaveComparison({ conflict, editor, comparison, error, comparing, saveLocation, onCompare, onCopy }: {
  conflict: { days: DraftDay[]; message: string };
  editor: EditorState;
  comparison: { days: DraftDay[]; readAt: string } | null;
  error: string;
  comparing: boolean;
  saveLocation: string;
  onCompare(): void;
  onCopy(date: string): void;
}) {
  const saved = new Map(comparison?.days.map((day) => [day.date, day]) ?? []);
  const hasDivergence = conflict.days.some((day) => (saved.get(day.date)?.revision ?? 0) !== day.revision);
  return <section className="notice" aria-label="Comparação com o salvo">
    <p>{conflict.message}</p>
    <button className="button secondary" disabled={comparing} onClick={onCompare}>
      {comparing ? "Consultando…" : error ? "Tentar novamente" : "Comparar com o salvo"}
    </button>
    {error && <p role="alert">{error}</p>}
    {comparison && (!hasDivergence ?
      <p>Não foi encontrada divergência de revisão. A mensagem original de salvamento continua válida.</p> :
      <div>
        <p>Última leitura {saveLocation}, em {comparison.readAt}. Ela pode mudar; um novo salvamento continua sujeito à revisão.</p>
        {conflict.days.map((base) => {
          const open = editor.days[base.date];
          const latest = saved.get(base.date);
          const divergent = (latest?.revision ?? 0) !== base.revision;
          return <article key={base.date}>
            <h3>{shortDate(base.date)} — {divergent ? "revisão divergente" : "mesma revisão"} (aberta {base.revision}; salva {latest?.revision ?? 0})</h3>
            <h4>Edição aberta</h4>
            <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{open?.entries.map((entry) =>
              `Tarefa: ${entry.issue} | Duração: ${entry.duration} | Atividade: ${entry.activity} | Observação: ${entry.comment}`,
            ).join("\n") || "Sem linhas"}</pre>
            <button className="button secondary" onClick={() => onCopy(base.date)}>Copiar edição aberta</button>
            <h4>Última versão salva</h4>
            <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{latest?.entries.map((entry) =>
              `Tarefa: ${entry.issue} | Duração: ${entry.minutes === null ? "" : formatDuration(entry.minutes)} | Atividade: ${entry.activity} | Observação: ${entry.comment}`,
            ).join("\n") || "Sem linhas"}</pre>
          </article>;
        })}
      </div>)}
  </section>;
}
