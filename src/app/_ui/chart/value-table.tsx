import type { ChartAmount, ChartDrawing } from "./drawing";

const NAME = "border-rule border-b py-1.5 pr-6 text-left font-normal";
const NUMBER = "border-rule border-b py-1.5 pl-4 text-right tabular-nums";

/**
 * All numbers of a chart, in full: what a screen reader reads, and plain enough to be copied into a spreadsheet, so
 * on a phone it stays a table that scrolls.
 */
export function ValueTable({
  drawing: { title, groupLabel, amountLabel, summary, parts, series, format },
}: {
  drawing: ChartDrawing;
}) {
  const text = ({ amount }: ChartAmount) =>
    amount === null ? "–" : format(amount);
  return (
    <details className="text-muted text-sm">
      <summary className="min-h-target w-fit cursor-pointer content-center">
        Werte als Tabelle
      </summary>
      <div className="overflow-x-auto">
        <table className="text-fg mt-1 border-collapse">
          <caption className="sr-only">{title}</caption>
          <thead className="text-faint">
            <tr>
              <th scope="col" className={NAME}>
                {groupLabel}
              </th>
              {series?.map(({ key, label }) => (
                <th key={key} scope="col" className={`${NUMBER} font-normal`}>
                  {label}
                </th>
              ))}
              <th scope="col" className={`${NUMBER} font-normal`}>
                {series ? "Gesamt" : amountLabel}
              </th>
              {summary !== "count" && (
                <th scope="col" className={`${NUMBER} font-normal`}>
                  Einträge
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {parts.map((part) => (
              <tr key={part.key}>
                <th scope="row" className={`${NAME} wrap-anywhere`}>
                  {part.label}
                </th>
                {part.split?.map((amount, at) => (
                  <td key={series![at]!.key} className={NUMBER}>
                    {text(amount)}
                  </td>
                ))}
                <td className={NUMBER}>{text(part)}</td>
                {summary !== "count" && (
                  <td className={NUMBER}>
                    {part.count.toLocaleString("de-DE")}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
