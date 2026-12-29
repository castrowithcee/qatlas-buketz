"use client";

import { useState, type ComponentProps, type ReactNode } from "react";
import { Button } from "../button";
import { Icon } from "../icons";
import { Menu, type MenuItem } from "../menu";
import { peopleItems, usePeopleSearch } from "../people-search";
import { pickedName } from "../picked-people";
import { Sign, SymbolTile } from "../symbol";
import {
  inTrash,
  isFiltered,
  PERIOD,
  type SearchGroup,
  type SearchState,
} from "./address";

const TRIGGER = "shrink-0 text-[0.8125rem] font-normal!";
const SET = "border-accent! bg-accent-soft! text-accent! font-[550]!";

const itemsOf = (group: SearchGroup, chosen: string[]): MenuItem[] => [
  ...(group.none
    ? [{ id: "", label: group.none, checked: chosen.length === 0, keep: true }]
    : []),
  ...group.options.map(({ id, name, detail, kind, group: heading }) => ({
    id,
    label: detail ? (
      <>
        {name} <span className="text-muted">({detail})</span>
      </>
    ) : (
      name
    ),
    text: `${name} ${detail ?? ""}`,
    sign:
      kind === "workspace" ? (
        <SymbolTile kind={kind} id={id} name={name} size="mark" />
      ) : (
        kind && <Sign kind={kind} id={id} />
      ),
    checked: chosen.includes(id),
    toggle: !group.none,
    keep: true,
    group: heading,
  })),
];

type FilterProps = {
  group: SearchGroup;
  title: string;
  /** Ids of its options. */
  chosen: string[];
  onChoose: (id: string) => void;
};

function FilterMenu({
  group,
  title,
  names,
  ...menu
}: Pick<FilterProps, "group" | "title"> & {
  /** Of what is chosen. */
  names: string;
} & Pick<
    ComponentProps<typeof Menu>,
    "items" | "onSelect" | "searchable" | "lookup" | "onToggle"
  >) {
  return (
    <Menu
      {...menu}
      label={title}
      icon={group.icon}
      className={`${TRIGGER} ${names ? SET : ""}`}
    >
      {names ? (
        <>
          <span className="sr-only">{title}: </span>
          <span className="max-w-56 truncate">{names}</span>
        </>
      ) : (
        title
      )}
      <Icon name="chevron" className="size-3" />
    </Menu>
  );
}

const ListFilter = ({ chosen, onChoose, ...filter }: FilterProps) => (
  <FilterMenu
    {...filter}
    names={filter.group.options
      .filter(({ id }) => chosen.includes(id))
      .map(({ name }) => name)
      .join(", ")}
    items={itemsOf(filter.group, chosen)}
    onSelect={onChoose}
    searchable
  />
);

function PeopleFilter({ chosen, onChoose, ...filter }: FilterProps) {
  const { options, people } = filter.group;
  const [isOpen, setOpen] = useState(false);
  const found = usePeopleSearch(
    isOpen ? { ...people!, known: options } : null,
    { chosen },
  );
  return (
    <FilterMenu
      {...filter}
      // The server names a new one a moment later.
      names={chosen
        .map(
          (id) =>
            options.find((option) => option.id === id)?.name ?? pickedName(id),
        )
        .join(", ")}
      items={peopleItems(found, chosen, { toggle: true, keep: true })}
      lookup={found.lookup}
      onToggle={setOpen}
      onSelect={(id) => {
        found.note(id);
        onChoose(id);
      }}
    />
  );
}

/** One menu per filter. Each choice takes effect at once. */
export function SearchFilters({
  groups,
  state,
  onChange,
  children,
}: {
  groups: SearchGroup[];
  state: SearchState;
  onChange: (next: Partial<SearchState>) => void;
  /** At the end of the row. */
  children: ReactNode;
}) {
  function choose(group: SearchGroup, id: string) {
    const before = state.filters[group.id] ?? [];
    const values = group.none
      ? [id].filter(Boolean)
      : before.includes(id)
        ? before.filter((one) => one !== id)
        : [...before, id];
    const filters = { ...state.filters, [group.id]: values };
    if (values.length === 0) delete filters[group.id];
    onChange({ filters });
  }
  return (
    <div
      role="group"
      aria-label="Filter"
      className="flex min-w-0 [scrollbar-width:none] items-center gap-1.5 max-md:-mx-4 max-md:overflow-x-auto max-md:px-4 max-md:py-1 md:flex-wrap"
    >
      {groups.map((group) => {
        const Filter = group.people ? PeopleFilter : ListFilter;
        return (
          <Filter
            key={group.id}
            group={group}
            title={
              group.id === PERIOD && inTrash(state) ? "Gelöscht" : group.name
            }
            chosen={state.filters[group.id] ?? []}
            onChoose={(id) => choose(group, id)}
          />
        );
      })}
      <Button
        aria-pressed={state.titleOnly}
        className={`${TRIGGER} ${state.titleOnly ? SET : ""}`}
        onClick={() => onChange({ titleOnly: !state.titleOnly })}
      >
        Nur im Titel
      </Button>
      {isFiltered(state) && (
        <Button
          look="quiet"
          className={TRIGGER}
          onClick={() => onChange({ filters: {}, titleOnly: false })}
        >
          Zurücksetzen
        </Button>
      )}
      <div className="shrink-0 md:ml-auto">{children}</div>
    </div>
  );
}
