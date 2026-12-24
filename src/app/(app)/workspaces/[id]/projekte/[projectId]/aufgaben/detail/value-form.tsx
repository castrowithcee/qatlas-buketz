"use client";

import { useId, useRef } from "react";
import { flushSync } from "react-dom";
import { FieldDescription } from "@/app/_ui/field-description";
import { NoScriptSubmit } from "@/app/_ui/form";
import { MenuPopover, type MenuItem } from "@/app/_ui/menu";
import { propertyButton, propertyName, propertyRow } from "@/app/_ui/property";
import { ControlInput } from "../control-input";
import { useFillSheet } from "../fill-sheet";
import { labelOf, type Control } from "../values";
import type { EditedTask } from "./edited-task";
import { isChoice, useInPlace } from "./use-in-place";
import { ChoiceText, ValueText, type StatusEntry } from "./value-text";

/**
 * One value of a task as a line that opens: a menu for a choice, an input for everything else. The
 * native inputs are always there, because without JavaScript nothing could open them.
 */
export function ValueForm({
  task,
  control,
  statuses,
  collapsed,
  late,
}: {
  task: EditedTask;
  control: Control;
  statuses: StatusEntry[];
  /** Hidden, but still there without JavaScript, which could not add it. */
  collapsed: boolean;
  late?: string;
}) {
  const fill = useFillSheet();
  const place = useInPlace(task, control, fill.open);
  const { trigger, editing } = place;
  const input = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const choice = isChoice(control);
  const name = labelOf(control);

  function openInput() {
    // At once, because phones open the keyboard only while the tap is handled.
    flushSync(place.open);
    const field = input.current!.querySelector<
      HTMLInputElement | HTMLTextAreaElement
    >("input, textarea")!;
    field.focus();
    if (field instanceof HTMLInputElement) field.select();
    else field.setSelectionRange(field.value.length, field.value.length);
  }

  return (
    <>
      <form
        {...place.form}
        data-control={control.name}
        className={`min-w-0 flex-col gap-1 ${collapsed ? "hidden noscript:flex" : "flex"}`}
      >
        {place.hidden}
        <div className="flex min-w-0 items-start gap-1">
          <button
            type="button"
            ref={trigger}
            title={`${control.label} ändern`}
            {...(choice
              ? {
                  popoverTarget: menuId,
                  "aria-haspopup": "menu",
                  "aria-expanded": place.isOpen,
                  // Only while the menu has nothing that could take the focus.
                  onKeyDown(event) {
                    if (
                      event.key !== "Escape" ||
                      !menu.current!.matches(":popover-open")
                    ) {
                      return;
                    }
                    event.preventDefault();
                    event.stopPropagation();
                    menu.current!.hidePopover();
                  },
                }
              : { onClick: openInput })}
            className={`${propertyRow} ${propertyButton} noscript:hidden ${editing ? "hidden" : "grid"}`}
          >
            {/* The space keeps the two apart in the name of the button. */}
            <span className={propertyName}>{name} </span>
            <span className="min-w-0 wrap-anywhere whitespace-pre-wrap">
              <ValueText
                control={control}
                values={place.value}
                statuses={statuses}
                late={late}
              />
            </span>
          </button>
          <div
            ref={input}
            className={`${propertyRow} flex-1 ${editing ? "grid" : "hidden noscript:grid"}`}
          >
            <span
              aria-hidden="true"
              className={`${propertyName} pt-2 pointer-coarse:pt-3`}
            >
              {name}
            </span>
            <ControlInput
              control={control}
              values={place.value}
              hideLabel
              onChange={place.enter}
            />
          </div>
          {control.description && (
            <FieldDescription name={control.label} text={control.description} />
          )}
          <span className="min-h-target flex min-w-4 shrink-0 items-center">
            {place.mark}
          </span>
        </div>
        {place.bar}
        <NoScriptSubmit />
      </form>
      {choice && (
        <MenuPopover
          ref={menu}
          id={menuId}
          label={control.label}
          searchable
          items={menuItems(control, place.value[control.name] ?? [], statuses)}
          anchor={() =>
            trigger.current!.lastElementChild!.getBoundingClientRect()
          }
          onClose={() => trigger.current!.focus()}
          onToggle={(isOpen) => (isOpen ? place.open() : place.release())}
          onSelect={({ id }) =>
            place.choose({
              [control.name]: chosenAfter(
                control,
                place.value[control.name] ?? [],
                id,
              ),
            })
          }
        />
      )}
      {fill.sheet}
    </>
  );
}

/** The choices of a control as the items of a menu. */
export function menuItems(
  control: Control,
  chosen: string[],
  statuses: StatusEntry[],
): MenuItem[] {
  const { choices = [], kind, required } = control;
  if (choices.length === 0) {
    return [{ id: "", label: "Nichts zur Auswahl", disabled: true }];
  }
  const several = kind === "choices";
  const items: MenuItem[] = choices.map((choice) => ({
    id: choice.id,
    label: <ChoiceText control={control} choice={choice} statuses={statuses} />,
    text: choice.name,
    checked: chosen.includes(choice.id),
    toggle: several,
    keep: several,
  }));
  const empty = { id: "", label: "Leer", checked: chosen.length === 0 };
  return several || required ? items : [empty, ...items];
}

/** What is chosen once the item was, in the order of the choices. */
export function chosenAfter(
  { choices = [], kind }: Control,
  chosen: string[],
  id: string,
): string[] {
  if (kind === "choice") return id === "" ? [] : [id];
  return choices
    .map((choice) => choice.id)
    .filter((one) => (one === id) !== chosen.includes(one));
}
