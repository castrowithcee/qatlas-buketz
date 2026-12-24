"use client";

import { useRouter } from "next/navigation";
import { Icon } from "@/app/_ui/icons";
import { Menu, type MenuItem } from "@/app/_ui/menu";
import { useMedia } from "@/app/_ui/use-media";
import { baseFieldsPath, baseTablePath } from "@/lib/auth/routes";

const CREATE = "create";
const FIELDS = "fields";
/** The same as `max-md`. */
const PHONE = "(width < 48rem)";

export function TableSwitcher({
  workspaceId,
  baseId,
  tables,
  current,
  view = "entries",
  onCreate,
  phoneActions,
}: {
  workspaceId: string;
  baseId: string;
  tables: { id: string; name: string }[];
  current: string;
  view?: "entries" | "fields";
  /** Only for who may create a table. */
  onCreate?: () => void;
  /** What a phone has no room for beside it: the way to the fields and what acts on the table. */
  phoneActions?: { items: MenuItem[]; onSelect: (id: string) => void };
}) {
  const router = useRouter();
  const isPhone = useMedia(PHONE);
  const beside = isPhone ? phoneActions : undefined;
  const name = tables.find(({ id }) => id === current)?.name;
  const menu = (
    <Menu
      label="Tabelle wechseln"
      className={phoneActions && "max-md:max-w-36 max-md:px-2!"}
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
        ...(beside
          ? [
              {
                id: FIELDS,
                label: "Felder",
                icon: "columns" as const,
                separated: true,
              },
              ...beside.items.map((item) => ({
                ...item,
                separated: item.danger,
              })),
            ]
          : []),
      ]}
      onSelect={(id) => {
        if (id === CREATE) return onCreate?.();
        if (beside && id === FIELDS) {
          return router.push(baseFieldsPath(workspaceId, baseId, current));
        }
        if (beside?.items.some((item) => item.id === id)) {
          return beside.onSelect(id);
        }
        const path = view === "fields" ? baseFieldsPath : baseTablePath;
        router.push(path(workspaceId, baseId, id));
      }}
    >
      <span className="min-w-0 truncate">{name}</span>
      <Icon name="chevron" className="size-3" />
    </Menu>
  );
  // A menu works with a script only. It is there from the start, because what stands beside it would
  // move under the mouse otherwise.
  return (
    <>
      <span className="contents noscript:hidden">{menu}</span>
      <noscript>
        <span className="min-h-target">{name}</span>
      </noscript>
    </>
  );
}
