"use client";

import { usePathname } from "next/navigation";
import { DataTable } from "@/app/_ui/data-table";
import { lastChangeDay, ShortLastChange } from "@/app/_ui/last-change";
import type { NavPlace, NavWorkspace } from "@/app/_ui/nav-entries";
import { PublicMark, usePublicMarks } from "@/app/_ui/public-mark";
import { useRowActions } from "@/app/_ui/sidebar-actions";
import { Sign } from "@/app/_ui/symbol";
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
  const marks = usePublicMarks();
  return (
    <div data-wide className="flex min-w-0 flex-col gap-2">
      {rows.messages}
      <DataTable
        label="Teamspaces"
        rows={teamspaces}
        name={({ name }) => name}
        renderName={({ id }, usual) =>
          rows.field("teamspace", id) ??
          (marks.teamspaces.includes(id) ? (
            <span className="flex min-w-0 items-center gap-1.5">
              {usual}
              <PublicMark />
            </span>
          ) : (
            usual
          ))
        }
        href={({ id }) => teamspacePath(workspace.id, id)}
        icon={({ id }) => <Sign kind="teamspace" id={id} />}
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
