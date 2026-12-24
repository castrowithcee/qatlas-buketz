"use client";

import type { ReactNode } from "react";
import { Button } from "../button";
import { Icon } from "../icons";
import { Menu, type MenuItem } from "../menu";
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
        const chosen = state.filters[group.id] ?? [];
        const names = group.options
          .filter(({ id }) => chosen.includes(id))
          .map(({ name }) => name)
          .join(", ");
        const title =
          group.id === PERIOD && inTrash(state) ? "Gelöscht" : group.name;
        return (
          <Menu
            key={group.id}
            label={title}
            icon={group.icon}
            className={`${TRIGGER} ${names ? SET : ""}`}
            items={itemsOf(group, chosen)}
            onSelect={(id) => choose(group, id)}
            searchable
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
