"use client";

import { useRouter } from "next/navigation";
import { useScript } from "@/app/_ui/sidebar-actions";
import { Icon } from "@/app/_ui/icons";
import { Menu } from "@/app/_ui/menu";
import { baseFieldsPath, baseTablePath } from "@/lib/auth/routes";

const CREATE = "create";

export function TableSwitcher({
  workspaceId,
  baseId,
  tables,
  current,
  view = "entries",
  onCreate,
}: {
  workspaceId: string;
  baseId: string;
  tables: { id: string; name: string }[];
  current: string;
  view?: "entries" | "fields";
  /** Only for who may create a table. */
  onCreate?: () => void;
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
        ...(onCreate
          ? [
              {
                id: CREATE,
                label: "Tabelle anlegen",
                icon: "plus" as const,
                separated: true,
              },
            ]
          : []),
      ]}
      onSelect={(id) => {
        if (id === CREATE) return onCreate?.();
        const path = view === "fields" ? baseFieldsPath : baseTablePath;
        router.push(path(workspaceId, baseId, id));
      }}
    >
      <span className="min-w-0 truncate">{name}</span>
      <Icon name="chevron" className="size-3" />
    </Menu>
  );
}
