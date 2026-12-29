"use client";

import type { ComponentProps } from "react";
import type { Option } from "./option";
import { OptionPopover } from "./option-popover";
import { usePeopleSearch, type PeopleChoice } from "./people-search";

/**
 * An `OptionPopover` to choose people from, who are searched on the server. For a trigger of its own; as a field of a
 * form it is a `Select` with `people`.
 */
export function PeoplePopover({
  people,
  fixed,
  onPick,
  ...list
}: Omit<ComponentProps<typeof OptionPopover>, "options" | "lookup"> & {
  people: PeopleChoice;
  /** Always there, such as one for nobody. */
  fixed?: readonly Option[];
}) {
  const { options, lookup, note } = usePeopleSearch(people, {
    fixed,
    chosen: list.chosen,
    typed: list.typed,
  });
  return (
    <OptionPopover
      {...list}
      options={options}
      lookup={lookup}
      onPick={(id) => {
        note(id);
        onPick(id);
      }}
    />
  );
}
