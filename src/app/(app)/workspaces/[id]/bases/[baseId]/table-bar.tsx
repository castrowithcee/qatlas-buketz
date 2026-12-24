"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { buttonClass } from "@/app/_ui/button";
import { Icon } from "@/app/_ui/icons";
import { Menu } from "@/app/_ui/menu";
import type { NavTable } from "@/app/_ui/nav-entries";
import { useScript } from "@/app/_ui/sidebar-actions";
import { tableItems, useTableActions } from "@/app/_ui/table-menu";
import { baseFieldsPath, baseTablePath } from "@/lib/auth/routes";
import { TableSwitcher } from "./table-switcher";

/** The way from the entries of a table to its fields and back. */
export function TableLink({
  workspaceId,
  baseId,
  tableId,
  to,
  className = "",
}: {
  workspaceId: string;
  baseId: string;
  tableId: string;
  to: "entries" | "fields";
  className?: string;
}) {
  const path = to === "entries" ? baseTablePath : baseFieldsPath;
  return (
    <Link
      href={path(workspaceId, baseId, tableId)}
      data-edge-back={to === "entries" || undefined}
      className={`${buttonClass("quiet")} ${className}`}
    >
      <Icon name={to === "entries" ? "back" : "columns"} />
      {to === "entries" ? "Einträge" : "Felder"}
    </Link>
  );
}

/**
 * The switcher of the tables with what acts on the chosen one. Above the entries it stands before
 * their views, where a phone has room for the switcher alone, which then offers the rest.
 */
export function TableBar({
  workspaceId,
  baseId,
  tables,
  current,
  view,
  canManage,
}: {
  workspaceId: string;
  baseId: string;
  tables: NavTable[];
  current: string;
  view: "entries" | "fields";
  canManage: boolean;
}) {
  const pathname = usePathname();
  const script = useScript();
  const actions = useTableActions({
    workspaceId,
    pathname,
    onPage: true,
    view,
  });
  const index = tables.findIndex(({ id }) => id === current);
  const table = tables[index]!;
  const rename = canManage ? actions.field(current) : undefined;
  const isAbove = view === "entries";
  const items = canManage ? tableItems(index, tables.length) : [];
  const select = (id: string) => actions.select(baseId, table, id);
  const content = (
    <>
      {rename ? (
        <span
          className={isAbove ? "min-w-0 basis-52" : "min-w-0 flex-1 basis-40"}
        >
          {rename}
        </span>
      ) : (
        <TableSwitcher
          workspaceId={workspaceId}
          baseId={baseId}
          tables={tables}
          current={current}
          view={view}
          onCreate={canManage ? () => void actions.create(baseId) : undefined}
          phoneActions={isAbove ? { items, onSelect: select } : undefined}
        />
      )}
      {canManage && script && (
        <span className={isAbove ? "max-md:hidden" : "contents"}>
          <Menu
            label={`Aktionen für Tabelle ${table.name}`}
            look="quiet"
            items={items}
            onSelect={select}
          />
        </span>
      )}
    </>
  );
  if (isAbove) {
    return (
      <>
        {content}
        <span
          aria-hidden="true"
          className="bg-line mx-1 h-5 w-px max-md:hidden"
        />
        {/* Below the whole bar. */}
        <div className="order-last basis-full empty:hidden">
          {actions.messages}
        </div>
      </>
    );
  }
  return (
    <>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {content}
        <TableLink
          workspaceId={workspaceId}
          baseId={baseId}
          tableId={current}
          to="entries"
        />
      </div>
      {actions.messages}
    </>
  );
}
