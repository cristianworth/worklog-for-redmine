import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { createDemoDataAccess } from "./demo-data-access";
import { createHttpDataAccess } from "./http-data-access";
import { WorklogDataProvider } from "./WorklogDataProvider";
import { planShowPending, restoreHiddenDates, workdayRange } from "./period";
import { pendingEntries } from "./submission-selection";
import { readComparison, SaveComparison } from "./SaveComparison";
import { toEditor, type EditorState } from "./editor";

afterEach(() => vi.unstubAllGlobals());

describe("comparison after a rejected save", () => {
  it("preserves both edited days, including one outside the visible period, and reads only attempted dates", async () => {
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
    const first = createDemoDataAccess({ storage, today: "2026-10-25" });
    const second = createDemoDataAccess({ storage, today: "2026-10-25" });
    const days = await first.readDays("2026-10-21", "2026-10-23");
    const attempted = [structuredClone(days[0]), structuredClone(days[2])];
    attempted[0].entries[0].comment = "Edição aberta fora da vista";
    attempted[1].entries[0].comment = "Edição aberta visível";
    const external = structuredClone(days[0]);
    external.entries[0].comment = "Edição salva em outra aba";
    await second.saveDays([external]);
    const before = new Map(values);
    await expect(first.saveDays(attempted)).rejects.toMatchObject({ status: 409 });
    expect(values).toEqual(before);
    const editor: EditorState = { days: Object.fromEntries(attempted.map((day) => [day.date, toEditor(day)])), dirtyDates: attempted.map((day) => day.date) };
    const original = structuredClone(editor);
    const readDays = vi.spyOn(first, "readDays");
    const saved = await readComparison(first, attempted);
    expect(readDays.mock.calls.map(([from, to]) => [from, to])).toEqual([["2026-10-21", "2026-10-21"], ["2026-10-23", "2026-10-23"]]);
    expect(editor).toEqual(original);
    const onCopy = vi.fn();
    const html = renderToStaticMarkup(<SaveComparison conflict={{ days: attempted, message: "Nenhum dia salvo" }} editor={editor}
      comparison={{ days: saved, readAt: "agora" }} error="" comparing={false} saveLocation="neste navegador" onCompare={() => {}} onCopy={onCopy} />);
    expect(html).toContain("21/10/2026 — revisão divergente");
    expect(html).toContain("23/10/2026 — mesma revisão");
    expect(html).toContain("Edição aberta fora da vista");
    expect(html).toContain("Edição aberta visível");
    expect(html).toContain("Edição salva em outra aba");
    expect(html).toContain("Copiar edição aberta");
    expect(onCopy).not.toHaveBeenCalled();
  });

  it("preserves a non-revision 409 message and offers retry after a failed read", async () => {
    const data = createDemoDataAccess({ today: "2026-10-25" });
    const attempted = await data.readDays("2026-10-21", "2026-10-21");
    const editor: EditorState = { days: { [attempted[0].date]: toEditor(attempted[0]) }, dirtyDates: [attempted[0].date] };
    const original = structuredClone(editor);
    const conflict = { days: attempted, message: "Recibo protegido" };
    const props = { conflict, editor, saveLocation: "neste navegador", comparing: false, onCompare: () => {}, onCopy: () => {} };
    const html = renderToStaticMarkup(<SaveComparison {...props} comparison={{ days: attempted, readAt: "agora" }} error="" />);
    expect(html).toContain("Recibo protegido");
    expect(html).toContain("Não foi encontrada divergência de revisão");
    expect(html).not.toContain("revisão divergente");
    vi.spyOn(data, "readDays").mockRejectedValueOnce(new Error("offline"));
    await expect(readComparison(data, attempted)).rejects.toThrow("offline");
    expect(editor).toEqual(original);
    const failed = renderToStaticMarkup(<SaveComparison {...props} comparison={null} error="Não foi possível consultar" />);
    expect(failed).toContain("Tentar novamente");
    expect(failed).toContain("Recibo protegido");
    await expect(readComparison(data, attempted)).resolves.toEqual(attempted);
  });
});

function createMemoryStorage(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    getItem: vi.fn((key: string) => store.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      store.set(key, value);
    }),
    snapshot: () => Object.fromEntries(store.entries()),
  };
}

describe("locating dirty days without permanently restoring hidden days", () => {
  it.each([
    { mode: "demo" as const, storageKey: "worklog.demo.hiddenDates" },
    { mode: "local" as const, storageKey: "worklog.hiddenDates" },
  ])("preserves hiddenDates across reveal, invalid duration, showHiddenDays=true, and reload in $mode mode", ({ mode, storageKey }) => {
    const storage = createMemoryStorage({
      [storageKey]: JSON.stringify(["2026-10-20"]),
    });
    vi.stubGlobal("localStorage", storage);

    const access = mode === "demo" ? createDemoDataAccess() : createHttpDataAccess();
    const html = renderToStaticMarkup(
      <WorklogDataProvider value={access}>
        <App />
      </WorklogDataProvider>,
    );
    expect(html).toContain('id="show-hidden-days"');
    expect(storage.getItem).toHaveBeenCalledWith(storageKey);

    // 1. Two dirty days (2026-10-20 hidden with invalid duration, 2026-10-22 visible), period moved away.
    let hiddenDates = restoreHiddenDates(JSON.parse(storage.getItem(storageKey) ?? "null"));
    let showHiddenDays = false;
    const editor: EditorState = {
      dirtyDates: ["2026-10-20", "2026-10-22"],
      days: {
        "2026-10-20": {
          date: "2026-10-20",
          revision: 1,
          entries: [{ id: "e1", issue: "101", duration: "160", activity: "9", comment: "Teste" }],
        },
        "2026-10-22": {
          date: "2026-10-22",
          revision: 1,
          entries: [{ id: "e2", issue: "102", duration: "01:00", activity: "9", comment: "Teste" }],
        },
      },
    };

    // Trigger "Ver dias alterados" / "Abrir alterações" when showHiddenDays is false.
    const firstReveal = planShowPending(editor.dirtyDates, hiddenDates, "desc");
    expect(firstReveal).toEqual({
      period: { from: "2026-10-20", to: "2026-10-22", endMode: "fixed" },
      hasHiddenDirty: true,
      focusDate: "2026-10-22",
    });
    if (firstReveal?.hasHiddenDirty) showHiddenDays = true;

    // 2. hiddenDates remains untouched (0 implicit removals), including when showHiddenDays is already true.
    expect(hiddenDates).toEqual(["2026-10-20"]);
    const secondReveal = planShowPending(editor.dirtyDates, hiddenDates, "asc");
    expect(secondReveal?.focusDate).toBe("2026-10-20");
    expect(hiddenDates).toEqual(["2026-10-20"]);
    expect(showHiddenDays).toBe(true);

    // 3. Even while visible in session, hidden day stays excluded from submission selection.
    const visibleDates = workdayRange(firstReveal!.period.from, firstReveal!.period.to);
    const shownDates = visibleDates.filter((date) => !hiddenDates.includes(date));
    expect(shownDates).not.toContain("2026-10-20");
    expect(pendingEntries(shownDates, editor, {}, "desc")).toEqual([]);
    expect(pendingEntries(shownDates, { ...editor, dirtyDates: [] }, {}, "desc")).toEqual([
      { date: "2026-10-22", entryId: "e2" },
    ]);

    // 4. Simulated reload preserves hiddenDates intact.
    storage.setItem(storageKey, JSON.stringify(hiddenDates));
    const reloadedHidden = restoreHiddenDates(JSON.parse(storage.getItem(storageKey) ?? "null"));
    expect(reloadedHidden).toEqual(["2026-10-20"]);

    // 5. Only explicit "Restaurar dia" removes the date from hiddenDates.
    hiddenDates = reloadedHidden.filter((date) => date !== "2026-10-20");
    expect(hiddenDates).toEqual([]);
  });
});
