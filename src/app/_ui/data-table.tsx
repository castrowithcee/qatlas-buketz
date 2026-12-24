import Link from "next/link";
import type { ReactNode } from "react";
import { Icon } from "./icons";

/** What the heading of a column does: sort by it, or turn the order round. */
export type ColumnSort = {
  href: string;
  /** Present while the table is sorted by the column. */
  sorted?: "ascending" | "descending";
};

export type Column<Row> = {
  key: string;
  title: string;
  render: (row: Row) => ReactNode;
  /** Stays visible on a phone. */
  keep?: boolean;
  sort?: ColumnSort;
};

export type RowGroup<Row> = {
  key: string;
  /** Heading over the rows. */
  title?: string;
  rows: Row[];
  /** Below the rows, such as the way to further ones. */
  footer?: ReactNode;
};

const CELL = "border-rule border-t px-2.5 max-md:border-0 max-md:p-0";
const ROW =
  "max-md:border-rule max-md:flex max-md:items-center max-md:gap-2 max-md:border-t";

/** The heading alone on a phone, where the columns are not shown and sorting is in the menus. */
function Heading({
  title,
  sort,
  className,
}: {
  title: string;
  sort?: ColumnSort;
  className: string;
}) {
  return (
    <th
      role="columnheader"
      scope="col"
      aria-sort={sort?.sorted}
      className={`font-normal whitespace-nowrap ${className}`}
    >
      {sort ? (
        <>
          <Link
            href={sort.href}
            replace
            scroll={false}
            className="hover:text-fg min-h-target inline-flex items-center gap-1 focus-visible:-outline-offset-2 max-md:hidden"
          >
            {title}
            {sort.sorted && (
              <Icon
                name="chevron"
                className={`size-3 ${sort.sorted === "ascending" ? "rotate-180" : ""}`}
              />
            )}
          </Link>
          <span className="md:hidden">{title}</span>
        </>
      ) : (
        title
      )}
    </th>
  );
}

/** A row across all columns, for a caller that adds one of its own in a `RowSection`. */
export function WideRow({
  columns,
  heading = false,
  children,
}: {
  /** All of the table, with the name and the menu. */
  columns: number;
  heading?: boolean;
  children: ReactNode;
}) {
  return (
    <tr role="row" className={ROW}>
      {heading ? (
        <th
          role="rowheader"
          scope="rowgroup"
          colSpan={columns}
          className={`${CELL} text-fg bg-raise h-9 text-left font-semibold break-words max-md:flex max-md:min-h-11 max-md:flex-1 max-md:items-center max-md:px-2`}
        >
          {children}
        </th>
      ) : (
        <td
          role="cell"
          colSpan={columns}
          className={`${CELL} py-2 max-md:min-w-0 max-md:flex-1 max-md:py-2`}
        >
          {children}
        </td>
      )}
    </tr>
  );
}

/** The rows of one group. */
export function RowSection({ children }: { children: ReactNode }) {
  return (
    <tbody role="rowgroup" className="max-md:block">
      {children}
    </tbody>
  );
}

/**
 * Flat table with the name first. On a phone each row is one line with name, subline, the columns
 * that stay and the row menu. The roles keep the table semantics, which a changed display drops.
 */
export function DataTable<Row extends { id: string }>({
  label,
  rows = [],
  groups = [{ key: "all", rows }],
  first,
  columns,
  name,
  nameSort,
  renderName = (_row, usual) => usual,
  href,
  icon,
  subline,
  menu,
  nameTitle = "Name",
  rowProps,
}: {
  label: string;
  /** Either the rows or, with headings, their groups. */
  rows?: Row[];
  groups?: RowGroup<Row>[];
  /** Before the first group, such as a `RowSection` with the field for a new entry. */
  first?: ReactNode;
  /** Beside the name. */
  columns: Column<Row>[];
  name: (row: Row) => string;
  nameSort?: ColumnSort;
  /** What stands in the cell of the name, such as a field while renaming. */
  renderName?: (row: Row, usual: ReactNode) => ReactNode;
  href?: (row: Row) => string;
  /** Decorative sign before the name. */
  icon?: (row: Row) => ReactNode;
  /** Shown below the name on a phone only. */
  subline?: (row: Row) => string;
  menu?: (row: Row) => ReactNode;
  /** Heading of the column of the name. */
  nameTitle?: string;
  /** Further attributes of a row, such as `data-drag-item`. */
  rowProps?: (row: Row) => Record<`data-${string}`, string>;
}) {
  const width = 1 + columns.length + (menu ? 1 : 0);
  const hidden = (column: Column<Row>) => (column.keep ? "" : "max-md:hidden");
  return (
    <div className="@container relative overflow-x-auto">
      <table
        role="table"
        aria-label={label}
        className="w-full border-collapse text-sm max-md:block"
      >
        <thead role="rowgroup" className="max-md:sr-only">
          <tr role="row" className="text-faint h-8 text-left text-xs">
            <Heading title={nameTitle} sort={nameSort} className="px-2" />
            {columns.map((column) => (
              <Heading
                key={column.key}
                title={column.title}
                sort={column.sort}
                className={`px-2.5 ${hidden(column)}`}
              />
            ))}
            {menu && (
              <th role="columnheader" scope="col" className="w-10">
                <span className="sr-only">Aktionen</span>
              </th>
            )}
          </tr>
        </thead>
        {first}
        {groups.map((group) => (
          <RowSection key={group.key}>
            {group.title && (
              <WideRow heading columns={width}>
                {group.title}
              </WideRow>
            )}
            {group.rows.map((row) => {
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
                      <span className="text-muted block text-[0.8125rem] font-normal break-words md:hidden">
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
                  {...rowProps?.(row)}
                  className={`${ROW} group group/row text-muted hover:bg-raise max-md:min-h-15 max-md:hover:bg-transparent @max-[16rem]:flex-wrap`}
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
                      className={`${CELL} h-11 max-md:h-auto ${hidden(column) || "max-md:max-w-2/5"}`}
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
            {group.footer && <WideRow columns={width}>{group.footer}</WideRow>}
          </RowSection>
        ))}
      </table>
    </div>
  );
}
