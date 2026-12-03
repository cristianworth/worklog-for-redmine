import { resolveActivity, type Activity } from "./activities";
import { formatDuration, type DraftDay } from "./worklogs";

// Stable column contract; see docs/csv-export.md. Changing names, order or
// meaning is a breaking change for consumers.
export const worklogExportColumns = [
  "date",
  "issue",
  "duration_minutes",
  "duration",
  "activity",
  "activity_id",
  "comment",
] as const;

export const worklogExportMimeType = "text/csv;charset=utf-8";

// RFC 4180 style: a field is quoted only when it contains a comma, a double quote
// or a line break; quotes inside are doubled. Other characters, including
// Unicode, are kept as is.
function field(value: string): string {
  return /[,"\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

export function worklogExportFileName(from: string, to: string): string {
  return `worklog-${from}_${to}.csv`;
}

// Builds UTF-8 text (no BOM) from persisted days only: one row per saved entry,
// ordered by date ascending and then by saved row order, one header row always.
// Records end with CRLF, including the last one.
export function buildWorklogCsv(
  days: readonly DraftDay[],
  activities: readonly Activity[],
): string {
  const rows: string[][] = [[...worklogExportColumns]];
  for (const day of [...days].sort((a, b) => a.date.localeCompare(b.date))) {
    for (const entry of day.entries) {
      const activity = resolveActivity([...activities], entry.activity);
      rows.push([
        day.date,
        entry.issue,
        entry.minutes === null ? "" : String(entry.minutes),
        entry.minutes === null ? "" : formatDuration(entry.minutes),
        entry.activity,
        activity ? String(activity.activityId) : "",
        entry.comment,
      ]);
    }
  }
  return rows.map((row) => row.map(field).join(",") + "\r\n").join("");
}
