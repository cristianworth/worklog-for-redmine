import { isWorkDate, validatePeriod } from "../shared/worklogs";

export interface PeriodPreference {
  from: string;
  to: string;
  endMode: "fixed" | "today";
}
export type DateSortOrder = "desc" | "asc";
export const periodStorageKey = "worklog.period";
export const dateOrderStorageKey = "worklog.dateOrder";

export function restoreDateOrder(value: unknown): DateSortOrder {
  return value === "asc" || value === "desc" ? value : "desc";
}

export function parseStoredDateOrder(raw: string | null): DateSortOrder {
  if (raw === "asc" || raw === "desc") return raw;
  try {
    return restoreDateOrder(JSON.parse(raw ?? "null"));
  } catch {
    return "desc";
  }
}

export function orderDates(
  dates: readonly string[],
  order: DateSortOrder,
): string[] {
  return dates.toSorted((a, b) =>
    order === "asc" ? a.localeCompare(b) : b.localeCompare(a),
  );
}

export function restoreHiddenDates(value: unknown): string[] {
  return Array.isArray(value)
    ? [...new Set(value.filter((date): date is string => typeof date === "string" && isWorkDate(date)))]
    : [];
}

export function localDate(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function dateRange(from: string, to: string): string[] {
  validatePeriod(from, to);
  const dates: string[] = [];
  const day = new Date(`${from}T12:00:00Z`);
  while (true) {
    const key = day.toISOString().slice(0, 10);
    dates.push(key);
    if (key === to) return dates;
    day.setUTCDate(day.getUTCDate() + 1);
  }
}

export function isWeekday(date: string): boolean {
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
  return weekday >= 1 && weekday <= 5;
}

export function workdayRange(from: string, to: string): string[] {
  return dateRange(from, to).filter(isWeekday);
}

export function newestFirst(dates: string[]): string[] {
  return [...dates].reverse();
}

export function endDate(period: PeriodPreference, today: string): string {
  return period.endMode === "today" ? today : period.to;
}

export function normalizePeriod(
  period: PeriodPreference,
  today: string,
): PeriodPreference {
  const to = endDate(period, today);
  validatePeriod(period.from, to);
  return { ...period, to };
}

export function changeEndMode(
  period: PeriodPreference,
  endMode: PeriodPreference["endMode"],
  today: string,
): PeriodPreference {
  return {
    ...period,
    to: endMode === "today" ? today : endDate(period, today),
    endMode,
  };
}

export function restorePeriod(
  value: unknown,
  now = new Date(),
): PeriodPreference {
  const today = localDate(now);
  if (value && typeof value === "object") {
    const period = value as Partial<PeriodPreference>;
    if (
      typeof period.from === "string" &&
      typeof period.to === "string" &&
      isWorkDate(period.to) &&
      (period.endMode === "fixed" || period.endMode === "today")
    ) {
      try {
        return normalizePeriod(period as PeriodPreference, today);
      } catch {
        /* Invalid saved preferences fall back to a recent period. */
      }
    }
  }
  const start = new Date(now);
  start.setDate(start.getDate() - 6);
  return { from: localDate(start), to: today, endMode: "today" };
}

export const shortDate = (date: string): string =>
  date.split("-").reverse().join("/");

export interface DirtyRevealPlan {
  period: PeriodPreference;
  hasHiddenDirty: boolean;
  focusDate: string | null;
}

export function planShowPending(
  dirtyDates: readonly string[],
  hiddenDates: readonly string[],
  dateOrder: DateSortOrder = "desc",
): DirtyRevealPlan | null {
  if (!dirtyDates.length) return null;
  const sorted = [...dirtyDates].sort();
  const hasHiddenDirty = sorted.some((date) => hiddenDates.includes(date));
  const ordered = orderDates(sorted, dateOrder);
  return {
    period: {
      from: sorted[0],
      to: sorted[sorted.length - 1],
      endMode: "fixed",
    },
    hasHiddenDirty,
    focusDate: ordered[0] ?? null,
  };
}
export const dayLabel = (date: string): string =>
  new Intl.DateTimeFormat("pt-BR", {
    weekday: "long",
    timeZone: "UTC",
  }).format(new Date(`${date}T12:00:00Z`));
