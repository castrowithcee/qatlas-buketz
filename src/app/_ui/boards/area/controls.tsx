"use client";

import { useRouter } from "next/navigation";
import { placeBoardsPath } from "@/lib/auth/routes";
import { Segmented } from "../../choice";
import { Icon } from "../../icons";
import { Menu } from "../../menu";
import { boardsQuery, type BoardsAddress } from "./address";

const VIEWS = [
  { id: "tiles", name: "Kacheln", icon: "grid" },
  { id: "table", name: "Tabelle", icon: "table" },
] as const;

const SORTS = [
  { id: "changed", label: "Zuletzt bearbeitet" },
  { id: "name", label: "Name" },
] as const;

/** Writes a choice into the address. Another choice starts again at the first part. */
function useChoose(workspaceId: string, address: BoardsAddress) {
  const router = useRouter();
  return (change: Partial<BoardsAddress>) =>
    router.replace(
      placeBoardsPath(workspaceId, null) +
        boardsQuery({ ...address, ...change, parts: 1, start: 0 }),
      { scroll: false },
    );
}

export function ViewSwitch({
  workspaceId,
  address,
}: {
  workspaceId: string;
  address: BoardsAddress;
}) {
  const choose = useChoose(workspaceId, address);
  return (
    <Segmented
      label="Darstellung"
      name="darstellung"
      compact
      value={address.view}
      onChange={(view) => choose({ view })}
      options={VIEWS.map(({ id, name, icon }) => ({
        id,
        label: (
          <span className="flex items-center gap-1.5">
            <Icon name={icon} className="size-4" />
            {name}
          </span>
        ),
      }))}
    />
  );
}

export function SortMenu({
  workspaceId,
  address,
}: {
  workspaceId: string;
  address: BoardsAddress;
}) {
  const choose = useChoose(workspaceId, address);
  return (
    <Menu
      label="Sortieren nach"
      look="quiet"
      value={address.sort}
      items={SORTS.map((sort) => ({ ...sort }))}
      onSelect={(id) => choose({ sort: id === "name" ? "name" : "changed" })}
    >
      <span className="sr-only">Sortieren nach: </span>
      {SORTS.find(({ id }) => id === address.sort)!.label}
    </Menu>
  );
}
