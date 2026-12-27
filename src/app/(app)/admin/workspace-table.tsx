"use client";

import { useRouter } from "next/navigation";
import { Chip } from "@/app/_ui/chip";
import { DataTable } from "@/app/_ui/data-table";
import { Menu } from "@/app/_ui/menu";
import { Sign } from "@/app/_ui/symbol";
import { accountQuery } from "./konten/query";
import { ADMIN_ACCOUNTS_PATH, ADMIN_STORAGE_PATH } from "@/lib/auth/routes";
import { limitAnchor } from "./speicher/limit-choice";

export type WorkspaceRow = {
  id: string;
  name: string;
  owners: string;
  members: number;
  size: string;
  /** Null unless it is deleted: the day it is gone for good. */
  deletedUntil: string | null;
};

const membersOf = ({ members }: WorkspaceRow) =>
  `${members} ${members === 1 ? "Mitglied" : "Mitglieder"}`;

export function WorkspaceTable({ workspaces }: { workspaces: WorkspaceRow[] }) {
  const router = useRouter();
  return (
    <DataTable<WorkspaceRow>
      label="Workspaces"
      head={{ title: "Workspace" }}
      rows={workspaces}
      name={(workspace) => workspace.name}
      icon={(workspace) => <Sign kind="workspace" id={workspace.id} />}
      detail={({ deletedUntil, owners }) =>
        deletedUntil
          ? `Gelöscht, endgültig am ${deletedUntil}. Owner: ${owners}`
          : `Owner: ${owners}`
      }
      subline={(workspace) =>
        workspace.deletedUntil
          ? ""
          : `${membersOf(workspace)}, ${workspace.size}`
      }
      columns={[
        {
          key: "members",
          title: "Mitglieder",
          render: (workspace) =>
            !workspace.deletedUntil && (
              <span className="tabular-nums">{workspace.members}</span>
            ),
        },
        {
          key: "size",
          title: "Speicher",
          render: (workspace) => (
            <span className="whitespace-nowrap tabular-nums">
              {workspace.size}
            </span>
          ),
        },
        {
          key: "state",
          title: "Zustand",
          keep: true,
          render: ({ deletedUntil }) =>
            deletedUntil ? <Chip>Gelöscht</Chip> : "Aktiv",
        },
      ]}
      menu={(workspace) =>
        !workspace.deletedUntil && (
          <span className="noscript:hidden">
            <Menu
              look="quiet"
              label={`Aktionen für ${workspace.name}`}
              items={[
                {
                  id: "limit",
                  label: "Speichergrenze ändern",
                  icon: "hardDrive",
                },
                { id: "accounts", label: "Konten zeigen", icon: "users" },
              ]}
              onSelect={(item) =>
                router.push(
                  item === "limit"
                    ? `${ADMIN_STORAGE_PATH}#${limitAnchor(workspace.id)}`
                    : ADMIN_ACCOUNTS_PATH +
                        accountQuery({ text: workspace.name, status: null }),
                )
              }
            />
          </span>
        )
      }
    />
  );
}
