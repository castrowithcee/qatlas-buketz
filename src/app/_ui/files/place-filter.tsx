"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Menu } from "../menu";
import { Sign } from "../symbol";
import { PLACE_GROUPS, PLACE_PARAM, type FilePlace } from "./subject";

/** Narrows a list of the workspace down to some places, which stand in the address. */
export function PlaceFilter({
  path,
  keep,
  places,
  chosen,
}: {
  /** Of the list, without query. */
  path: string;
  /** What else stands in the address and stays with another choice. */
  keep?: Record<string, string>;
  /** Those to choose from. */
  places: FilePlace[];
  chosen: string[];
}) {
  const router = useRouter();
  // The last choice counts until the page follows: quick clicks build on each other.
  const [latest, setLatest] = useState({ from: chosen.join(), ids: chosen });
  if (latest.from !== chosen.join()) {
    setLatest({ from: chosen.join(), ids: chosen });
  }
  const { ids } = latest;
  function choose(next: string[]) {
    setLatest({ ...latest, ids: next });
    const query = new URLSearchParams(keep);
    for (const id of next) query.append(PLACE_PARAM, id);
    router.replace(query.size > 0 ? `${path}?${query}` : path, {
      scroll: false,
    });
  }
  if (places.length === 0) return null;
  return (
    <Menu
      label="Nach Ort filtern"
      look="quiet"
      icon="filter"
      compact
      searchable
      className={ids.length > 0 ? "bg-active" : ""}
      items={[
        ...PLACE_GROUPS.flatMap(([wanted, group]) =>
          places
            .filter(({ kind }) => kind === wanted)
            .map(({ id, name }) => ({
              id,
              label: name,
              sign: <Sign kind={wanted} id={id} />,
              checked: ids.includes(id),
              toggle: true,
              keep: true,
              group,
            })),
        ),
        ...(ids.length > 0
          ? [
              {
                id: "",
                label: "Filter entfernen",
                icon: "close" as const,
                separated: true,
              },
            ]
          : []),
      ]}
      onSelect={(id) =>
        choose(
          id === ""
            ? []
            : ids.includes(id)
              ? ids.filter((one) => one !== id)
              : [...ids, id],
        )
      }
    >
      <span className="sr-only">Nach </span>
      Ort
      {ids.length > 0 && (
        <span className="tabular-nums">{` (${ids.length})`}</span>
      )}
      <span className="sr-only"> filtern</span>
    </Menu>
  );
}
