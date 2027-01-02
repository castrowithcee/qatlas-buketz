import Link from "next/link";
import type { ReactNode, ThHTMLAttributes } from "react";
import { GroupTitle } from "./group-title";
import { RowSwipe } from "./swipe-row";
import { TableFrame, type FrameColumn } from "./table-frame";

export type Column<Row> = {
  key: string;
  title: string;
  /** What the column is about, behind a sign at its heading. */
  hint?: string;
  render: (row: Row) => ReactNode;
  /** Stays visible on a phone. */
  keep?: boolean;
  /** See FrameColumn. */
  width?: number;
};

export type RowGroup<Row> = {
  key: string;
  /** Heading over the rows. */
  title?: string;
  /** With a heading, how many there are, as many as rows without it. Null: nobody knows. */
  count?: number | null;
  rows: Row[];
  /** Below the rows, such as the way to further ones. */
  footer?: ReactNode;
};

/** A cell beside the name. On a phone it only shows with `keep`. */
const CELL = "border-rule border-t px-2.5 max-md:border-0 max-md:p-0";
export const valueCell = `${CELL} h-11 overflow-hidden max-md:hidden`;
/** One row; `group/row` for what shows while the pointer is over it. */
export const rowLook =
  "group group/row text-muted hover:bg-raise max-md:border-rule max-md:relative max-md:flex max-md:min-h-15 max-md:items-center max-md:gap-2 max-md:border-t max-md:hover:bg-transparent @max-[16rem]:flex-wrap";
/** The link or text with the name in it, around a RowName. */
export const nameLook = "text-fg flex min-h-11 items-center gap-2.5 font-[550]";

// The line and the hover begin with the content, the background covers what scrolls below the margin.
export const GUTTER =
  "md:border-t-0 md:pl-8 md:before:border-rule md:before:absolute md:before:inset-y-0 md:before:right-0 md:before:left-6 md:before:-z-1 md:before:border-t md:group-hover/row:before:bg-raise";

/**
 * The first cell of a row, which stays in place while the others scroll, unless large text leaves
 * them no room. With `gutter` it begins in the margin of the page, for what shows there.
 */
export function NameCell({
  gutter = false,
  children,
  ...cell
}: {
  gutter?: boolean;
  children: ReactNode;
} & ThHTMLAttributes<HTMLTableCellElement>) {
  return (
    <th
      {...cell}
      role="rowheader"
      scope="row"
      className={`${CELL} md:bg-bg pl-2 text-left font-normal max-md:min-w-0 max-md:flex-1 md:relative md:z-2 @max-[16rem]:basis-full! md:@min-[36rem]:sticky md:@min-[36rem]:left-0 ${gutter ? GUTTER : "md:group-hover/row:bg-raise"}`}
    >
      {children}
    </th>
  );
}

export function RowName({
  sign,
  detail,
  below,
  oneLine = false,
  children,
}: {
  /** Name and what is below it are cut off, for rows that all have the same height. */
  oneLine?: boolean;
  /** Decorative, before the name. */
  sign?: ReactNode;
  /** A second line below the name, at every width. */
  detail?: ReactNode;
  /** Shown below the name on a phone only. */
  below?: ReactNode;
  children: ReactNode;
}) {
  const long = oneLine ? "truncate" : "break-words";
  return (
    <>
      {sign && (
        <span aria-hidden="true" className="flex shrink-0">
          {sign}
        </span>
      )}
      <span className="min-w-0">
        <span className={`block ${long}`}>{children}</span>
        {detail && (
          <span className="text-muted block text-[0.8125rem] font-normal wrap-anywhere">
            {detail}
          </span>
        )}
        {below && (
          <span
            className={`text-muted block text-[0.8125rem] font-normal ${long} md:hidden`}
          >
            {below}
          </span>
        )}
      </span>
    </>
  );
}

/** The last cell of a row. It stays at the edge while the others scroll. */
export function MenuCell({ children }: { children?: ReactNode }) {
  return (
    <td
      role="cell"
      className={`${CELL} group-hover/row:bg-raise focus-within:bg-raise pointer-coarse:bg-bg w-10 px-1 max-md:relative max-md:z-1 max-md:bg-transparent! md:sticky md:right-0 md:z-2`}
    >
      {/* Opacity, never display: the menu stays reachable by keyboard. */}
      <div className="flex justify-end pointer-fine:opacity-0 pointer-fine:group-hover/row:opacity-100 pointer-fine:focus-within:opacity-100">
        {children}
      </div>
    </td>
  );
}

/** A row across all columns, for a caller that adds one of its own in a `RowSection`. */
export function WideRow({
  columns,
  heading = false,
  gutter = false,
  children,
}: {
  /** All of the table, with the name and the menu. */
  columns: number;
  heading?: boolean;
  gutter?: boolean;
  children: ReactNode;
}) {
  // In view however far the table is scrolled.
  const room = `max-w-[min(28rem,100cqw)] md:sticky ${gutter ? "md:left-6" : "md:left-0"}`;
  return (
    <tr
      role="row"
      className={`max-md:flex ${heading ? "" : "max-md:border-rule max-md:border-t"}`}
    >
      {heading ? (
        <th
          role="rowheader"
          scope="rowgroup"
          colSpan={columns}
          className={`text-fg pt-2.5 text-left font-semibold ${gutter ? "md:pl-6" : ""}`}
        >
          <div className={`flex min-h-9 items-center gap-2 ${room}`}>
            {children}
          </div>
        </th>
      ) : (
        <td
          role="cell"
          colSpan={columns}
          className={`${CELL} py-1.5 max-md:min-w-0 max-md:flex-1 max-md:py-1.5 ${gutter ? `relative z-0 ${GUTTER} md:pl-6` : ""}`}
        >
          <div className={room}>{children}</div>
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
  head = { title: "Name" },
  columns,
  name,
  renderName = (_row, usual) => usual,
  href,
  icon,
  detail,
  subline,
  menu,
  rowData,
}: {
  label: string;
  /** Either the rows or, with headings, their groups. */
  rows?: Row[];
  groups?: RowGroup<Row>[];
  /** Before the first group, such as a `RowSection` with the field for a new entry. */
  first?: ReactNode;
  /** The heading over the names. */
  head?: Omit<FrameColumn, "id"> & { id?: string };
  /** Beside the name. */
  columns: Column<Row>[];
  name: (row: Row) => string;
  /** What stands in the cell of the name, such as a field while renaming. */
  renderName?: (row: Row, usual: ReactNode) => ReactNode;
  /** Undefined for a row that leads nowhere. */
  href?: (row: Row) => string | undefined;
  /** Decorative sign before the name. */
  icon?: (row: Row) => ReactNode;
  /** See RowName. */
  detail?: (row: Row) => ReactNode;
  /** Shown below the name on a phone only. */
  subline?: (row: Row) => string;
  menu?: (row: Row) => ReactNode;
  /** Attributes of the row, such as those of `DragArea`. */
  rowData?: (row: Row) => Record<`data-${string}`, string | undefined>;
}) {
  const width = 1 + columns.length + (menu ? 1 : 0);
  return (
    <div className="@container relative overflow-x-auto md:scroll-pl-56">
      <TableFrame
        label={label}
        name={{ id: "name", ...head }}
        columns={columns.map(({ key, title, hint, width }) => ({
          id: key,
          title,
          hint,
          width,
        }))}
        menu={menu !== undefined}
      >
        {first}
        {groups.map((group) => (
          <RowSection key={group.key}>
            {group.title && (
              <WideRow heading columns={width}>
                <GroupTitle
                  name={group.title}
                  count={
                    group.count === null
                      ? undefined
                      : (group.count ?? group.rows.length)
                  }
                />
              </WideRow>
            )}
            {group.rows.map((row) => {
              const content = (
                <RowName
                  sign={icon?.(row)}
                  detail={detail?.(row)}
                  below={subline?.(row)}
                >
                  {name(row)}
                </RowName>
              );
              const to = href?.(row);
              const usual = to ? (
                <Link prefetch={false} href={to} className={nameLook}>
                  {content}
                </Link>
              ) : (
                <span className={nameLook}>{content}</span>
              );
              return (
                <tr
                  key={row.id}
                  {...rowData?.(row)}
                  role="row"
                  className={rowLook}
                >
                  <NameCell>{renderName(row, usual)}</NameCell>
                  {columns.map((column) => (
                    <td
                      key={column.key}
                      role="cell"
                      className={
                        column.keep
                          ? `${CELL} h-11 max-md:h-auto max-md:max-w-2/5 md:overflow-hidden`
                          : column.width === undefined
                            ? `${CELL} h-11 max-md:hidden`
                            : valueCell
                      }
                    >
                      {column.render(row)}
                    </td>
                  ))}
                  {menu && (
                    <MenuCell>
                      <RowSwipe>{menu(row)}</RowSwipe>
                    </MenuCell>
                  )}
                </tr>
              );
            })}
            {group.footer && <WideRow columns={width}>{group.footer}</WideRow>}
          </RowSection>
        ))}
      </TableFrame>
    </div>
  );
}
