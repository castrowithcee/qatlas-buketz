"use client";

import { usePathname } from "next/navigation";
import { DataTable } from "@/app/_ui/data-table";
import { Icon } from "@/app/_ui/icons";
import { lastChangeDay, ShortLastChange } from "@/app/_ui/last-change";
import type { NavPlace, NavWorkspace } from "@/app/_ui/nav-entries";
import { useRowActions } from "@/app/_ui/sidebar-actions";
import { teamspacePath } from "@/lib/auth/routes";
import type { TeamspaceUse } from "@/lib/pages";

export type TeamspaceRow = NavPlace & {
  description: string;
  archived: boolean;
  /** Without pages there is none. */
  use: Pick<TeamspaceUse, "pages" | "lastChange"> | null;
};

const pagesText = (count: number) =>
  `${count.toLocaleString("de-DE")} ${count === 1 ? "Seite" : "Seiten"}`;

export function TeamspaceTable({
  workspace,
  teamspaces,
}: {
  workspace: NavWorkspace;
  teamspaces: TeamspaceRow[];
}) {
  const rows = useRowActions(workspace, usePathname());
  return (
    <div data-wide className="flex min-w-0 flex-col gap-2">
      {rows.messages}
      <DataTable
        label="Teamspaces"
        rows={teamspaces}
        name={({ name }) => name}
        renderName={({ id }, usual) => rows.field("teamspace", id) ?? usual}
        href={({ id }) => teamspacePath(workspace.id, id)}
        icon={() => <Icon name="knowledge" className="text-muted size-4" />}
        subline={({ use }) =>
          use
            ? `${pagesText(use.pages)}, ${lastChangeDay(use.lastChange)}`
            : "Noch keine Seiten"
        }
        columns={[
          {
            key: "description",
            title: "Beschreibung",
            render: ({ description }) => (
              <span className="line-clamp-2 max-w-96 wrap-anywhere">
                {description}
              </span>
            ),
          },
          {
            key: "pages",
            title: "Seiten",
            render: ({ use }) => (
              <span className="tabular-nums">
                {(use?.pages ?? 0).toLocaleString("de-DE")}
              </span>
            ),
          },
          {
            key: "changed",
            title: "Zuletzt bearbeitet",
            render: ({ use }) => use && <ShortLastChange {...use.lastChange} />,
          },
        ]}
        menu={(teamspace) => rows.teamspaceMenu(teamspace, teamspace.archived)}
      />
    </div>
  );
}
