import type { NumberFormat } from "./fields";
import type { BaseInterval } from "./rules";

/** Values of entries as German text. Without database access, so client components can use it too. */

const plain = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 10 });
const amounts = new Map<string, Intl.NumberFormat>();

export function numberText(value: number, format: NumberFormat | null): string {
  if (format?.kind === "percent") return `${plain.format(value)}\u00a0%`;
  if (format?.kind !== "currency") return plain.format(value);
  const { currency } = format;
  const amount =
    amounts.get(currency) ??
    new Intl.NumberFormat("de-DE", { style: "currency", currency });
  amounts.set(currency, amount);
  return amount.format(value);
}

/** Of YYYY-MM-DD. */
export const dayText = (day: string) => day.split("-").reverse().join(".");

const monthName = new Intl.DateTimeFormat("de-DE", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
/** Of what a group of days is told as. */
export function periodText(value: string, interval: BaseInterval): string {
  if (interval === "week") {
    const [year, week] = value.split("-W");
    return `KW ${Number(week)}, ${year}`;
  }
  return interval === "month"
    ? monthName.format(new Date(`${value}-01`))
    : dayText(value);
}
