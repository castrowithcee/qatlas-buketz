import Link from "next/link";
import type { ReactNode } from "react";

export type Column<Row> = {
  key: string;
  title: string;
  render: (row: Row) => ReactNode;
  /** Stays visible on a phone. */
  keep?: boolean;
};

const CELL = "border-rule border-t px-2.5 max-md:border-0 max-md:p-0";

/**
 * Flat table with the name first. On a phone each row is one line with name, subline, the columns
 * that stay and the row menu. The roles keep the table semantics, which a changed display drops.
 */
export function DataTable<Row extends { id: string }>({
  label,
  rows,
  columns,
  name,
  renderName = (_row, usual) => usual,
  href,
  icon,
  subline,
  menu,
}: {
  label: string;
  rows: Row[];
  /** Beside the name. */
  columns: Column<Row>[];
  name: (row: Row) => string;
  /** What stands in the cell of the name, such as a field while renaming. */
  renderName?: (row: Row, usual: ReactNode) => ReactNode;
  href?: (row: Row) => string;
  /** Decorative sign before the name. */
  icon?: (row: Row) => ReactNode;
  /** Shown below the name on a phone only. */
  subline?: (row: Row) => string;
  menu?: (row: Row) => ReactNode;
}) {
  const hidden = (column: Column<Row>) => (column.keep ? "" : "max-md:hidden");
  return (
    // Positioned, so that hidden text scrolls in here instead of widening the page.
    <div className="@container relative overflow-x-auto">
      <table
        role="table"
        aria-label={label}
        className="w-full border-collapse text-sm max-md:block"
      >
        <thead role="rowgroup" className="max-md:sr-only">
          <tr role="row" className="text-faint h-8 text-left text-xs">
            <th role="columnheader" scope="col" className="px-2 font-normal">
              Name
            </th>
            {columns.map((column) => (
              <th
                key={column.key}
                role="columnheader"
                scope="col"
                className={`px-2.5 font-normal whitespace-nowrap ${hidden(column)}`}
              >
                {column.title}
              </th>
            ))}
            {menu && (
              <th role="columnheader" scope="col" className="w-10">
                <span className="sr-only">Aktionen</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody role="rowgroup" className="max-md:block">
          {rows.map((row) => {
            const sign = icon?.(row);
            const below = subline?.(row);
            const content = (
              <>
                {sign && (
                  <span aria-hidden="true" className="flex shrink-0">
                    {sign}
                  </span>
                )}
                <span className="min-w-0">
                  <span className="block break-words">{name(row)}</span>
                  {below && (
                    <span className="text-muted block truncate text-[0.8125rem] font-normal md:hidden">
                      {below}
                    </span>
                  )}
                </span>
              </>
            );
            const look =
              "text-fg flex min-h-11 items-center gap-2.5 font-[550]";
            const usual = href ? (
              <Link href={href(row)} className={look}>
                {content}
              </Link>
            ) : (
              <span className={look}>{content}</span>
            );
            return (
              <tr
                key={row.id}
                role="row"
                className="group group/row text-muted hover:bg-raise max-md:border-rule max-md:flex max-md:min-h-15 max-md:items-center max-md:gap-2 max-md:border-t max-md:hover:bg-transparent @max-[16rem]:flex-wrap"
              >
                <th
                  role="rowheader"
                  scope="row"
                  className={`${CELL} pl-2 text-left font-normal max-md:min-w-0 max-md:flex-1 @max-[16rem]:basis-full!`}
                >
                  {renderName(row, usual)}
                </th>
                {columns.map((column) => (
                  <td
                    key={column.key}
                    role="cell"
                    className={`${CELL} h-11 max-md:h-auto ${hidden(column)}`}
                  >
                    {column.render(row)}
                  </td>
                ))}
                {menu && (
                  <td role="cell" className={`${CELL} w-10 px-1`}>
                    {/* Opacity, never display: the menu stays reachable by keyboard. */}
                    <div className="flex justify-end pointer-fine:opacity-0 pointer-fine:group-hover/row:opacity-100 pointer-fine:focus-within:opacity-100">
                      {menu(row)}
                    </div>
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
