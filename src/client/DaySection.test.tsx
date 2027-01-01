import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DaySection } from "./DaySection";
import { WorklogDataProvider } from "./WorklogDataProvider";
import { createDemoDataAccess } from "./demo-data-access";
import { toEditor } from "./editor";
import type { SubmissionRecord } from "../shared/submissions";

async function fixture() {
  const data = createDemoDataAccess({ today: "2026-10-26", simulation: { wait: async () => {} } });
  const day = (await data.readDays("2026-10-21", "2026-10-21"))[0];
  const receipts: Record<string, SubmissionRecord> = {};
  for (const entry of day.entries) {
    const review = await data.prepareSubmission({ date: day.date, entryId: entry.id, revision: day.revision });
    receipts[`${day.date}:${entry.id}`] = await data.actOnSubmission(review.id, "confirm");
  }
  const props: Parameters<typeof DaySection>[0] = {
    day: toEditor(day), activities: (await data.readActivities()).activities,
    dirty: false, disabled: false, today: "2026-10-26", submissions: receipts,
    selectedEntryIds: [], copied: null, hasTemplate: false,
    onChange() {}, onCopy() {}, onSelect() {}, onSelectDay() {}, onSendDay() {},
    onResult() {}, onCollapsedChange() {}, onUseTemplate() {}, onHide() {},
  };
  const render = (changes: Partial<typeof props> = {}) => renderToStaticMarkup(
    <WorklogDataProvider value={data}><DaySection {...props} {...changes} /></WorklogDataProvider>,
  );
  return { props, render };
}

describe("default day disclosure", () => {
  it("shows a hidden day as inactive while allowing it to be restored", async () => {
    const { props, render } = await fixture();
    const html = render({ hiddenDay: true, submissions: {} });
    expect(html).toContain("is-hidden-day");
    expect(html).toContain("Dia ocultado");
    expect(html).toMatch(/<button[^>]*aria-label="Restaurar dia 21\/10\/2026"[^>]*>/);
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*aria-label="Restaurar dia/);
    expect(html).toMatch(/<input[^>]*aria-label="Selecionar linha 1[^>]*disabled=""/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-label="Enviar dia/);

    // Preserves confirmed Businessmap receipts and keeps removal disabled while hidden or when remote deletion is off.
    const bmSubmissions = Object.fromEntries(
      Object.entries(props.submissions).map(([key, receipt]) => [
        key,
        { ...receipt, snapshot: { ...receipt.snapshot, provider: "businessmap" as const } },
      ]),
    );
    const hiddenBm = render({
      hiddenDay: true,
      submissions: bmSubmissions,
      activeProvider: "businessmap",
      onRemoveAppropriated: undefined,
    });
    expect(hiddenBm).toContain("is-hidden-day");
    expect(hiddenBm).toMatch(/aria-label="Remover linha 1[^>]*disabled=""/);
    expect(hiddenBm).not.toMatch(/<button[^>]*disabled=""[^>]*aria-label="Restaurar dia/);

    // Even when restored under Redmine, cross-provider Businessmap receipt cannot be deleted.
    const restoredCrossProvider = render({
      hiddenDay: false,
      submissions: bmSubmissions,
      activeProvider: "redmine",
      onRemoveAppropriated() {},
    });
    expect(restoredCrossProvider).toMatch(/aria-label="Remover linha 1[^>]*disabled=""/);
    expect(restoredCrossProvider).toContain("Este lançamento pertence a outro provedor");
  });
  it("allows explicit removal of confirmed receipts while keeping fields locked and blocking unsafe receipts", async () => {
    const { props, render } = await fixture();
    const html = render({ onRemoveAppropriated() {} });
    expect(html).toMatch(/aria-label="Remover linha 1 em 21\/10\/2026" title="Remover linha">/);
    expect(html).toMatch(/<input(?=[^>]*aria-label="Tarefa da linha 1)(?=[^>]*disabled="")[^>]*>/);
    const dirty = render({ onRemoveAppropriated() {}, dirty: true });
    expect(dirty).toMatch(/aria-label="Remover linha 1[^>]*disabled=""/);
    for (const changes of [{ state: "uncertain" as const }, { remoteId: null }]) {
      const submissions = Object.fromEntries(Object.entries(props.submissions).map(([key, receipt]) => [key, { ...receipt, ...changes }]));
      expect(render({ submissions, onRemoveAppropriated() {} })).toMatch(/aria-label="Remover linha 1[^>]*disabled=""/);
    }
  });
  it("shows the balance in the collapsed header and identifies unavailable balances", async () => {
    const { props, render } = await fixture();
    const header = render({ collapsed: true }).split("</header>")[0];
    expect(header).toContain("Saldo do dia");
    expect(header).toContain("-06:00");
    const day = { ...props.day, entries: [{ ...props.day.entries[0], duration: "160" }] };
    const partial = render({ day }).split("</header>")[0];
    expect(partial).toContain("Total parcial");
    expect(partial).toContain("Indisponível");
  });
  it("marks untouched required blanks without showing validation errors or marking protected receipts", async () => {
    const { props, render } = await fixture();
    const day = { ...props.day, entries: [{ ...props.day.entries[0], issue: "", duration: "", activity: "", comment: "" }] };
    const html = render({ day, submissions: {} });
    expect(html.match(/data-missing-required="true"/g)).toHaveLength(4);
    expect(html).not.toContain('aria-invalid="true"');
    expect(html).not.toContain("Informe a observação.");
    expect(render({ day })).not.toContain('data-missing-required="true"');
  });
  it("keeps the send action next to pending tasks and disables it for unsaved edits", async () => {
    const { render } = await fixture();
    const html = render({ submissions: {} });
    const header = html.slice(html.indexOf("<header"), html.indexOf("</header>"));
    expect(header).not.toContain("Enviar dia");
    expect(html).toMatch(/<footer class="day-actions">[\s\S]*aria-label="Enviar dia 21\/10\/2026"/);
    expect(render()).not.toContain('class="day-actions"');
    expect(render({ submissions: {}, dirty: true })).toMatch(/<footer[\s\S]*disabled="" aria-label="Enviar dia/);
  });
  it("collapses a fully appropriated day while keeping rows mounted", async () => {
    const { render } = await fixture();
    const html = render();
    expect(html).toContain('aria-label="Expandir tarefas de 21/10/2026"');
    expect(html).toContain('id="day-content-2026-10-21" hidden=""');
    expect(html).toContain('value="9001"');
  });
  it("keeps partial, pending, uncertain and empty days expanded", async () => {
    const { props, render } = await fixture();
    const records = Object.entries(props.submissions);
    const uncertain = { ...props.submissions, [records[1][0]]: { ...records[1][1], state: "uncertain" as const } };
    for (const changes of [
      { submissions: {} },
      { submissions: Object.fromEntries(records.slice(0, 1)) },
      { submissions: uncertain },
      { day: { ...props.day, entries: [] } },
    ]) expect(render(changes)).toContain('aria-label="Recolher tarefas de 21/10/2026"');
  });
  it("honors an explicit expansion or collapse instead of applying the default again", async () => {
    const { render } = await fixture();
    expect(render({ collapsed: false })).toContain('aria-label="Recolher tarefas de 21/10/2026"');
    expect(render({ collapsed: true, submissions: {} })).toContain('aria-label="Expandir tarefas de 21/10/2026"');
  });
  it("shows an already-appropriated remoteId with diverged fields without treating the row as pending", async () => {
    const { props, render } = await fixture();
    const records = Object.entries(props.submissions);
    const diverged = {
      ...props.submissions,
      [records[0][0]]: {
        ...records[0][1],
        state: "existing" as const,
        remoteId: 9992,
        verification: "different" as const,
        verificationMismatches: ["duração", "observação"],
      },
    };
    const html = render({ submissions: diverged });
    expect(html).toContain("Apropriada com divergência");
    expect(html).toContain("#9992");
    expect(html).toContain("Divergência em: duração, observação");
    expect(html).toContain("1 apropriadas · 1 a conferir");
    expect(html).not.toContain("1 pendentes");
  });
  it("renders a reconciled remoteId #9992 with matched verification as green Apropriado", async () => {
    const { props, render } = await fixture();
    const records = Object.entries(props.submissions);
    const reconciled = {
      ...props.submissions,
      [records[0][0]]: {
        ...records[0][1],
        simulated: false,
        state: "confirmed" as const,
        remoteId: 9992,
        verification: "matched" as const,
        verificationMismatches: null,
      },
    };
    const html = render({ submissions: reconciled });
    expect(html).toContain("receipt-complete");
    expect(html).toContain("Apropriado");
    expect(html).toContain("#9992");
    expect(html).toContain("2 de 2 apropriadas");
  });
});
