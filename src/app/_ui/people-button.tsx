"use client";

import { useId, useRef, useState } from "react";
import { Button, type ButtonLook } from "./button";
import type { IconName } from "./icons";
import { PeoplePopover } from "./people-popover";
import type { PeopleChoice } from "./people-search";

/**
 * Opens a list to choose a person from, and tells at once who was. For adding somebody; where a form waits for more, it is
 * a `Select` with `people`.
 */
export function PeopleButton({
  children: label,
  list = label,
  iconOnly = false,
  people,
  chosen = [],
  look,
  icon = "plus",
  isBusy = false,
  onPick,
}: {
  children: string;
  /** Name of the list, where it is another one than that of the button. */
  list?: string;
  /** The text is only its accessible name. */
  iconOnly?: boolean;
  people: PeopleChoice;
  /** Ids of those that are there already. */
  chosen?: readonly string[];
  look?: ButtonLook;
  icon?: IconName;
  isBusy?: boolean;
  /** An id, or what else `people` lets choose. */
  onPick: (id: string) => void;
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const [isOpen, setOpen] = useState(false);
  /** A press on the button of an open list closes it before the click comes, which must not open it again. */
  const wasOpen = useRef(false);

  function close() {
    const { activeElement } = document;
    if (
      !activeElement ||
      activeElement === document.body ||
      document.getElementById(id)?.contains(activeElement)
    ) {
      button.current!.focus();
    }
    setOpen(false);
  }

  return (
    <>
      <Button
        ref={button}
        look={look}
        icon={icon}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={isOpen ? id : undefined}
        aria-busy={isBusy}
        label={iconOnly ? label : undefined}
        className="self-start noscript:hidden"
        onPointerDown={() => {
          wasOpen.current = isOpen;
        }}
        onClick={() => {
          setOpen(!wasOpen.current && !isBusy);
          wasOpen.current = false;
        }}
      >
        {!iconOnly && label}
      </Button>
      {isOpen && (
        <PeoplePopover
          id={id}
          label={list}
          people={people}
          chosen={chosen}
          anchor={() => button.current!.getBoundingClientRect()}
          onPick={onPick}
          onClose={close}
        />
      )}
    </>
  );
}
