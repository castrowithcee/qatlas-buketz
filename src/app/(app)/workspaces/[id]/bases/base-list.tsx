"use client";

import { usePathname } from "next/navigation";
import { DataTable } from "@/app/_ui/data-table";
import type { NavWorkspace } from "@/app/_ui/nav-entries";
import { PersonalChip } from "@/app/_ui/personal-head";
import type { PersonalOwner } from "@/app/_ui/personal-text";
import { useRowActions } from "@/app/_ui/sidebar-actions";
import { Sign } from "@/app/_ui/symbol";
import { basePath } from "@/lib/auth/routes";
import type { WorkspaceBase } from "@/lib/bases";
import { BASE_COLUMNS, baseSubline } from "./base-facts";

export type ListedBase = WorkspaceBase & {
  /** Whose it is, of one in a personal area alone. */
  personal?: PersonalOwner;
};

export function BaseList({
  workspace,
  bases,
}: {
  workspace: NavWorkspace;
  bases: ListedBase[];
}) {
  const rows = useRowActions(workspace, usePathname());
  return (
    <div data-wide className="flex min-w-0 flex-col gap-2">
      {rows.messages}
      <DataTable
        label="Bases"
        rows={bases}
        name={({ name }) => name}
        renderName={({ id, personal }, usual) => {
          const name = rows.field("base", id) ?? usual;
          return personal ? (
            <span className="flex flex-wrap items-center gap-x-2">
              <span className="min-w-0">{name}</span>
              <PersonalChip {...personal} />
            </span>
          ) : (
            name
          );
        }}
        href={({ id }) => basePath(workspace.id, id)}
        icon={({ id }) => <Sign kind="base" id={id} />}
        subline={baseSubline}
        columns={BASE_COLUMNS}
        menu={(base) => rows.baseMenu(base, base.archived)}
      />
    </div>
  );
}
