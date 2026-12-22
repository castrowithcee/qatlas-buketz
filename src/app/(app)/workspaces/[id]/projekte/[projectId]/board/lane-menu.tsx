"use client";

import { Menu } from "@/app/_ui/menu";
import { laneId } from "./lanes";

/** Brings a column into view, the way without swiping. */
export function LaneMenu({
  lanes,
}: {
  lanes: { key: string; name: string }[];
}) {
  return (
    <Menu
      label="Zur Spalte"
      items={lanes.map(({ key, name }) => ({ id: key, label: name }))}
      onSelect={(key) => {
        const lane = document.getElementById(laneId(key));
        lane?.scrollIntoView({ inline: "start", block: "nearest" });
        lane?.focus({ preventScroll: true });
      }}
    >
      Zur Spalte
    </Menu>
  );
}
