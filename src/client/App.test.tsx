import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { createDemoDataAccess } from "./demo-data-access";
import { readComparison, SaveComparison } from "./SaveComparison";
import { toEditor, type EditorState } from "./editor";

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
