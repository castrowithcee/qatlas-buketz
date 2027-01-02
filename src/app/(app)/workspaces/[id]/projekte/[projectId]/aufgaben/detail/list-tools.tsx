"use client";

import { Menu } from "@/app/_ui/menu";
import { onRowHover } from "@/app/_ui/row-actions";
import { editLabel, type ManagedList } from "../../../../kataloge/list-sheet";

/** The menu of the status or type at a task, for who may change the entries of its list. */
export function ListTools({
  label,
  list,
  onOpen,
}: {
  label: string;
  list: ManagedList;
  onOpen: (adding: boolean) => void;
}) {
  return (
    <span
      className={`flex shrink-0 items-center noscript:hidden ${onRowHover}`}
    >
      <Menu
        label={`Aktionen für ${label}`}
        look="quiet"
        items={[
          { id: "add", label: "Hinzufügen", icon: "plus" },
          { id: "edit", label: editLabel(list.catalog), icon: "edit" },
        ]}
        onSelect={(id) => onOpen(id === "add")}
      />
    </span>
  );
}
