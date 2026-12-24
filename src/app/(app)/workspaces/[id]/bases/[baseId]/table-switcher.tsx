"use client";

import { useRouter } from "next/navigation";
import { useScript } from "@/app/_ui/sidebar-actions";
import { Icon } from "@/app/_ui/icons";
import { Menu } from "@/app/_ui/menu";
import { baseTablePath, manageBaseTablesPath } from "@/lib/auth/routes";

const MANAGE = "manage";

export function TableSwitcher({
  workspaceId,
  baseId,
  tables,
  current,
  canManage,
}: {
  workspaceId: string;
  baseId: string;
  tables: { id: string; name: string }[];
  current: string;
  canManage: boolean;
}) {
  const router = useRouter();
  const name = tables.find(({ id }) => id === current)?.name;
  // A menu works with a script only.
  if (!useScript()) return <span className="min-h-target">{name}</span>;
  return (
    <Menu
      label="Tabelle wechseln"
      items={[
        ...tables.map((table) => ({
          id: table.id,
          label: table.name,
          checked: table.id === current,
        })),
        ...(canManage
          ? [
              {
                id: MANAGE,
                label: "Tabellen anlegen und ordnen",
                icon: "settings" as const,
                separated: true,
              },
            ]
          : []),
      ]}
      onSelect={(id) =>
        router.push(
          id === MANAGE
            ? manageBaseTablesPath(workspaceId, baseId)
            : baseTablePath(workspaceId, baseId, id),
        )
      }
    >
      <span className="min-w-0 truncate">{name}</span>
      <Icon name="chevron" className="size-3" />
    </Menu>
  );
}
