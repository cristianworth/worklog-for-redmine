import { describe, expect, it, vi } from "vitest";
import { createDemoDataAccess } from "../client/demo-data-access";
import {
  buildWorklogCsv,
  worklogExportColumns,
  worklogExportFileName,
  worklogExportMimeType,
} from "./worklog-export";
import type { DraftDay } from "./worklogs";

// Independent reader for the documented contract (RFC 4180 style): comma-separated,
// CRLF records, fields quoted only when needed, doubled quotes inside quoted fields.
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let value = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { value += '"'; i++; }
      else if (c === '"') quoted = false;
      else value += c;
    } else if (c === '"' && value === "") quoted = true;
    else if (c === ",") { row.push(value); value = ""; }
    else if (c === "\r" && text[i + 1] === "\n") { row.push(value); rows.push(row); row = []; value = ""; i++; }
    else if (c === "\r" || c === "\n") throw new Error("Bare line break outside quotes");
    else value += c;
  }
  if (quoted || value !== "" || row.length) throw new Error("Unterminated record");
  return rows;
}

const catalog = [
  { activityId: 11, name: "Análise" },
  { activityId: 12, name: "Revisão técnica" },
];
const day = (date: string, entries: DraftDay["entries"]): DraftDay => ({ date, revision: 1, entries });
const header = worklogExportColumns.join(",");

describe("worklog CSV export", () => {
  it("writes only a stable header for an empty period", () => {
    expect(buildWorklogCsv([], catalog)).toBe(`${header}\r\n`);
    expect(buildWorklogCsv([day("2026-11-02", [])], catalog)).toBe(`${header}\r\n`);
    expect(parseCsv(buildWorklogCsv([], catalog))).toEqual([[...worklogExportColumns]]);
  });

  it("round-trips commas, quotes, CR/LF and Unicode", () => {
    const comment = 'Col, vírgula, "aspas"\nlinha 2\r\nlinha 3\rfim — ação 日本語 😀\ttab';
    const days = [
      day("2026-11-03", [
        { id: "b", issue: "9002", minutes: null, activity: "desconhecida", comment: "" },
      ]),
      day("2026-11-02", [
        { id: "a", issue: "9001", minutes: 95, activity: "revisão TÉCNICA", comment },
        { id: "c", issue: "9001", minutes: 0, activity: "Análise", comment: '"' },
        { id: "d", issue: "9001", minutes: 5, activity: "Análise, completa", comment: "simples" },
      ]),
    ];
    const text = buildWorklogCsv(days, catalog);
    const rows = parseCsv(text);
    expect(rows).toEqual([
      [...worklogExportColumns],
      ["2026-11-02", "9001", "95", "01:35", "revisão TÉCNICA", "12", comment],
      ["2026-11-02", "9001", "0", "00:00", "Análise", "11", '"'],
      ["2026-11-02", "9001", "5", "00:05", "Análise, completa", "", "simples"],
      ["2026-11-03", "9002", "", "", "desconhecida", "", ""],
    ]);
    expect(rows.every((row) => row.length === worklogExportColumns.length)).toBe(true);
    // Raw contract: quoting only where needed, doubled quotes, CRLF records, no BOM.
    expect(text).toContain('2026-11-02,9001,0,00:00,Análise,11,""""\r\n');
    expect(text).toContain('"Análise, completa"');
    expect(text).toContain("2026-11-02,9001,5,00:05,");
    expect(text.endsWith("\r\n")).toBe(true);
    expect(text.startsWith("\uFEFF")).toBe(false);
  });

  it("names the file and type after the format", () => {
    expect(worklogExportFileName("2026-11-02", "2026-11-06")).toBe("worklog-2026-11-02_2026-11-06.csv");
    expect(worklogExportMimeType).toBe("text/csv;charset=utf-8");
  });

  it("exports persisted rows of the selected period only, leaving state untouched", async () => {
    const http = vi.fn(() => { throw new Error("HTTP is forbidden"); });
    vi.stubGlobal("fetch", http);
    const data = createDemoDataAccess({ today: "2026-11-13" });
    await data.saveActivities({ revision: (await data.readActivities()).revision, activities: catalog });
    await data.saveDays([
      day("2027-01-04", [{ id: "p1", issue: "9001", minutes: 60, activity: "Análise", comment: "Primeiro período" }]),
      { ...day("2027-01-12", [{ id: "p2", issue: "9002", minutes: 30, activity: "Análise", comment: "Segundo período" }]) },
    ].map((entry) => ({ ...entry, revision: 0 })));
    // A pending edit exists only in the editor, so it is never saved or returned.
    const first = await data.readDays("2027-01-04", "2027-01-08");
    const second = await data.readDays("2027-01-11", "2027-01-15");
    const before = JSON.stringify(await data.readDays("2027-01-01", "2027-01-31"));
    const firstRows = parseCsv(buildWorklogCsv(first, catalog));
    const secondRows = parseCsv(buildWorklogCsv(second, catalog));
    expect(firstRows.slice(1).map((row) => row[6])).toEqual(["Primeiro período"]);
    expect(secondRows.slice(1).map((row) => row[6])).toEqual(["Segundo período"]);
    expect(JSON.stringify(await data.readDays("2027-01-01", "2027-01-31"))).toBe(before);
    expect(await data.listSubmissions("2027-01-01", "2027-01-31")).toEqual([]);
    expect(http).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
