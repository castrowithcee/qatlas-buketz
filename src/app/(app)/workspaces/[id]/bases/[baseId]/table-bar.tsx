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

/** The switcher of the tables with what acts on the chosen one, and the way to the other view. */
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
  return (
    <>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {rename ? (
          <span className="min-w-0 flex-1 basis-40">{rename}</span>
        ) : (
          <TableSwitcher
            workspaceId={workspaceId}
            baseId={baseId}
            tables={tables}
            current={current}
            view={view}
            onCreate={canManage ? () => void actions.create(baseId) : undefined}
          />
        )}
        {canManage && script && (
          <Menu
            label={`Aktionen für Tabelle ${table.name}`}
            look="quiet"
            items={tableItems(index, tables.length)}
            onSelect={(id) => actions.select(baseId, table, id)}
          />
        )}
        <Link
          href={(view === "fields" ? baseTablePath : baseFieldsPath)(
            workspaceId,
            baseId,
            current,
          )}
          data-edge-back={view === "fields" || undefined}
          className={buttonClass("quiet")}
        >
          <Icon name={view === "fields" ? "back" : "columns"} />
          {view === "fields" ? "Einträge" : "Felder"}
        </Link>
      </div>
      {actions.messages}
    </>
  );
}
