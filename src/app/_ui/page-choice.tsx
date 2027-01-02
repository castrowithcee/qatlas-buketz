"use client";

import { Fragment, useId, useRef, type ReactNode, type RefObject } from "react";
import { Chip } from "./chip";
import { Icon } from "./icons";
import type { Option } from "./option";
import { OptionPopover } from "./option-popover";
import { PropertyLine, type PropertyState } from "./page-property";
import { PeoplePopover } from "./people-popover";
import type { PeopleChoice } from "./people-search";
import { SaveBar, SaveMark } from "./save-state";
import type { Saving } from "./use-save";
import { ColorChip } from "./value-options";

/** What a property of a page is made of whose value is saved on its own. */

export type Choice = {
  id: string;
  name: string;
  color: string;
  icon?: string | null;
  active: boolean;
};

/** Those that can be chosen, or taken away, as the lists of tasks name them. */
export const namedChoices = <T extends Pick<Choice, "name" | "active">>(
  choices: readonly T[],
) =>
  choices.map((choice) => ({
    ...choice,
    name: choice.active ? choice.name : `${choice.name} (deaktiviert)`,
  }));

/** What is chosen, in the order of the choices. */
export function ChosenChips({
  choices,
  ids,
  none,
}: {
  choices: readonly Pick<Choice, "id" | "name" | "color" | "icon">[];
  ids: readonly string[];
  /** What stands there without any. */
  none: string;
}) {
  if (ids.length === 0) return <span className="text-muted">{none}</span>;
  const known = choices.filter(({ id }) => ids.includes(id));
  // Set by somebody else just now, the page brings its name in a moment.
  const unknown = ids.filter((id) => !known.some((one) => one.id === id));
  return [
    ...known.map(({ id, name, color, icon }) => ({
      id,
      mark: (
        <ColorChip color={color} icon={icon}>
          {name}
        </ColorChip>
      ),
    })),
    ...unknown.map((id) => ({ id, mark: <Chip>Unbekannt</Chip> })),
  ].map(({ id, mark }, at) => (
    <Fragment key={id}>
      {at > 0 && <span className="sr-only">, </span>}
      {mark}
    </Fragment>
  ));
}

export const PropertySaveMark = ({ save }: { save: Saving<string[]> }) => (
  <SaveMark compact="always" state={save.sending ? "saving" : save.state} />
);

/** What can be done with a value that is not saved, below its line. */
export function PropertySaveBar({
  save,
  trigger,
  show,
}: {
  save: Saving<string[]>;
  trigger: RefObject<Pick<HTMLElement, "focus"> | null>;
  show: (value: string[]) => ReactNode;
}) {
  const side = (value: string[]) => (
    <span className="flex flex-wrap gap-1">{show(value)}</span>
  );
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        save.save();
      }}
    >
      <SaveBar
        save={save}
        trigger={trigger}
        current={save.current && side(save.current)}
        own={save.current && side(save.value)}
      />
    </form>
  );
}

export const REMOVE = "Von dieser Seite entfernen";
const REMOVE_OPTION: Option = {
  id: "",
  name: REMOVE,
  sign: <Icon name="trash" className="text-muted size-4" />,
};
const NO_CHOICE = [{ id: "", name: "Nichts zur Auswahl", disabled: true }];

/** A property that is chosen from a list beside its value, and saved with every choice. */
export function ChosenProperty({
  save,
  show,
  tip,
  options = [],
  people,
  multiple = false,
  removable = false,
  isOpen,
  onOpen,
  onClose,
  ...line
}: PropertyState &
  Pick<Parameters<typeof PropertyLine>[0], "name" | "icon"> & {
    save: Saving<string[]>;
    show: (value: string[]) => ReactNode;
    /** Beside the value. */
    tip?: ReactNode;
    options?: Option[];
    /** In place of the options: people, who are searched on the server. */
    people?: PeopleChoice;
    multiple?: boolean;
    /** With an entry in the list that takes all of it away. */
    removable?: boolean;
  }) {
  const listId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  /** A press on the button of an open list closes it before the click comes, which must not open it again. */
  const wasOpen = useRef(false);

  function closeList() {
    const active = document.activeElement;
    const list = document.getElementById(listId);
    if (!active || active === document.body || list?.contains(active)) {
      trigger.current!.focus();
    }
    onClose();
  }

  const chosen = save.value;
  const removal = removable && chosen.length > 0 ? [REMOVE_OPTION] : [];
  const list = {
    ...{ id: listId, label: line.name, chosen, multiple },
    anchor: () => trigger.current!.getBoundingClientRect(),
    onClose: closeList,
    onPick(id: string) {
      if (id === "" && multiple) closeList();
      save.edit(
        id === ""
          ? []
          : !multiple
            ? [id]
            : chosen.includes(id)
              ? chosen.filter((one) => one !== id)
              : [...chosen, id].sort(),
      );
      save.save();
    },
  };

  return (
    <>
      <PropertyLine
        {...line}
        button={{
          ref: trigger,
          "aria-haspopup": "listbox",
          "aria-expanded": isOpen,
          "aria-controls": isOpen ? listId : undefined,
          onPointerDown() {
            wasOpen.current = isOpen;
          },
          onClick() {
            if (wasOpen.current) closeList();
            else onOpen();
            wasOpen.current = false;
          },
        }}
        mark={
          <>
            {tip}
            <PropertySaveMark save={save} />
          </>
        }
        below={<PropertySaveBar save={save} trigger={trigger} show={show} />}
      >
        {show(chosen)}
      </PropertyLine>
      {isOpen &&
        (people ? (
          <PeoplePopover {...list} people={people} fixed={removal} />
        ) : (
          <OptionPopover
            {...list}
            options={options.length > 0 ? [...options, ...removal] : NO_CHOICE}
          />
        ))}
    </>
  );
}
