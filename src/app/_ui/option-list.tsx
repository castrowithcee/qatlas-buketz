"use client";

import { useLayoutEffect, useRef, type FocusEvent } from "react";
import {
  Autocomplete,
  Header,
  I18nProvider,
  Input,
  ListBox,
  ListBoxItem,
  ListBoxSection,
  ListLayout,
  TextField,
  Virtualizer,
} from "react-aria-components";
import { Icon } from "./icons";
import { menuHeading, menuItem } from "./menu";
import { OptionLook, SEARCH_CLASS, type Lookup, type Option } from "./option";
import { LookupMessage } from "./people-search";

/** From here on only what is seen is drawn. */
const LONG_FROM = 50;
const LAYOUT = { estimatedRowSize: 44, estimatedHeadingSize: 28 };

export const isLong = (options: readonly Option[]) =>
  options.length >= LONG_FROM;

/**
 * The options of a list with the search above them. Only `OptionPopover` uses it, which loads it when a list opens,
 * because React Aria comes with it.
 */
export function OptionList({
  label,
  options,
  shown,
  chosen,
  multiple,
  query,
  lookup,
  onQuery,
  onPick,
}: {
  label: string;
  options: readonly Option[];
  /** Those that fit the search. */
  shown: readonly Option[];
  chosen: readonly string[];
  multiple: boolean;
  /** Null: no search. */
  query: string | null;
  /** The entries come from elsewhere. */
  lookup?: Lookup;
  onQuery: (query: string) => void;
  onPick: (id: string) => void;
}) {
  const runs: Option[][] = [];
  for (const option of shown) {
    const run = runs.at(-1);
    if (run && run[0]!.group === option.group) run.push(option);
    else runs.push([option]);
  }
  const item = (option: Option) => (
    <ListBoxItem
      key={option.id}
      id={keyOf(option.id)}
      textValue={option.name}
      isDisabled={option.disabled}
      onPress={() => onPick(option.id)}
      className={`${menuItem} data-focused:bg-hover cursor-pointer -outline-offset-2 data-disabled:cursor-default data-disabled:opacity-60 forced-colors:data-focused:outline-2`}
    >
      {({ isSelected }) => (
        <>
          <OptionLook option={option} />
          {isSelected && <Icon name="check" className="ml-auto size-4" />}
        </>
      )}
    </ListBoxItem>
  );
  const list = (
    <ListBox
      aria-label={label}
      autoFocus="first"
      onFocus={focusOption}
      // What Escape and a pick do is up to the popover.
      escapeKeyBehavior="none"
      selectionMode={multiple ? "multiple" : "single"}
      selectedKeys={chosen.map(keyOf)}
      renderEmptyState={() =>
        lookup ? null : (
          <span className="text-muted min-h-target flex items-center px-[0.5625rem] text-sm">
            {options.length === 0 ? "Keine Einträge" : "Nichts gefunden"}
          </span>
        )
      }
      className={`min-h-0 overflow-y-auto overscroll-contain outline-none ${lookup ? "" : "flex-1"}`}
    >
      {runs.flatMap((run, at) =>
        run[0]!.group === undefined
          ? run.map(item)
          : [
              <ListBoxSection key={`group-${at}`} id={`group-${at}`}>
                <Header className={menuHeading}>{run[0]!.group}</Header>
                {run.map(item)}
              </ListBoxSection>,
            ],
      )}
    </ListBox>
  );
  // One that grows while it is scrolled must not be drawn anew in another way.
  const body = lookup ? (
    <div
      aria-busy={lookup.isPending}
      className="flex min-h-0 flex-1 flex-col transition-opacity aria-busy:opacity-60 aria-busy:delay-300"
    >
      {list}
      <LookupMessage message={lookup.message} />
    </div>
  ) : isLong(options) ? (
    <Virtualizer layout={ListLayout} layoutOptions={LAYOUT}>
      {list}
    </Virtualizer>
  ) : (
    list
  );
  return (
    <I18nProvider locale="de">
      {query === null ? (
        body
      ) : (
        <Autocomplete inputValue={query} onInputChange={onQuery}>
          <Search label={label} />
          {body}
        </Autocomplete>
      )}
    </I18nProvider>
  );
}

/**
 * Opened anew with a key, the list itself keeps the focus instead of its entry, and Enter would do nothing. React Aria
 * has marked the entry by the next frame.
 */
function focusOption({ target }: FocusEvent) {
  if (target.getAttribute("role") !== "listbox") return;
  requestAnimationFrame(() => {
    if (document.activeElement !== target) return;
    target.querySelector<HTMLElement>("[role=option][data-focused]")?.focus();
  });
}

function Search({ label }: { label: string }) {
  const input = useRef<HTMLInputElement>(null);
  // It follows the field that stood here while the list was loading, with what was typed into it.
  useLayoutEffect(() => {
    const { length } = input.current!.value;
    input.current!.setSelectionRange(length, length);
  }, []);
  return (
    <TextField aria-label={`${label} durchsuchen`}>
      <Input
        ref={input}
        type="search"
        placeholder="Suchen"
        className={SEARCH_CLASS}
      />
    </TextField>
  );
}

/** The key of a choice of nothing would be empty. */
const keyOf = (id: string) => `option-${id}`;
