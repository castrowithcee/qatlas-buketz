"use client";

import { usePathname } from "next/navigation";
import { DataTable } from "@/app/_ui/data-table";
import { Icon } from "@/app/_ui/icons";
import type { NavWorkspace } from "@/app/_ui/nav-entries";
import { useRowActions } from "@/app/_ui/sidebar-actions";
import { basePath } from "@/lib/auth/routes";
import type { WorkspaceBase } from "@/lib/bases";

const counted = (count: number, one: string, many: string) =>
  `${count.toLocaleString("de-DE")} ${count === 1 ? one : many}`;

export function BaseList({
  workspace,
  bases,
}: {
  workspace: NavWorkspace;
  bases: WorkspaceBase[];
}) {
  const rows = useRowActions(workspace, usePathname());
  return (
    <div data-wide className="flex min-w-0 flex-col gap-2">
      {rows.messages}
      <DataTable
        label="Bases"
        rows={bases}
        name={({ name }) => name}
        renderName={({ id }, usual) => rows.field("base", id) ?? usual}
        href={({ id }) => basePath(workspace.id, id)}
        icon={() => <Icon name="database" className="text-muted size-4" />}
        subline={({ tables, entryCount }) =>
          `${counted(tables.length, "Tabelle", "Tabellen")}, ${counted(entryCount ?? 0, "Eintrag", "Einträge")}`
        }
        columns={[
          {
            key: "tables",
            title: "Tabellen",
            render: ({ tables }) => (
              <span className="line-clamp-2 wrap-anywhere">
                {tables.map(({ name }) => name).join(", ")}
              </span>
            ),
          },
          {
            key: "entries",
            title: "Einträge",
            render: ({ entryCount }) => (
              <span className="tabular-nums">
                {(entryCount ?? 0).toLocaleString("de-DE")}
              </span>
            ),
          },
        ]}
        menu={(base) => rows.baseMenu(base, base.archived)}
      />
    </div>
  );
}
