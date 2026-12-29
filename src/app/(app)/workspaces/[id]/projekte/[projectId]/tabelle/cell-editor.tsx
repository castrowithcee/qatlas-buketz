"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useLayoutEffect, useRef } from "react";
import { isUnreadable } from "@/app/_ui/carrier";
import { OptionPopover } from "@/app/_ui/option-popover";
import type { Fill } from "../aufgaben/actions";
import { ControlInput, TimeZones } from "../aufgaben/control-input";
import { isChoice, useInPlace } from "../aufgaben/detail/use-in-place";
import { useTaskValue } from "../aufgaben/detail/use-task-value";
import {
  choiceOptions,
  chosenAfter,
  chosenIds,
  NEW_AGENT,
  TOKENS_PATH,
} from "../aufgaben/detail/value-form";
import type { StatusEntry } from "../aufgaben/detail/value-text";
import { timeZones } from "../aufgaben/time-zones";
import type { OpenCell } from "./table-editor";

/** Where the focus goes once the cell is closed; null: it is already elsewhere. */
export type Leave = "cell" | "next" | "previous" | null;

type Props = {
  cell: OpenCell;
  /** The cell, as long as the table shows it. */
  anchor: () => HTMLElement | null | undefined;
  onClose: (leave: Leave) => void;
};

const nameOf = ({ title, control }: OpenCell) =>
  `${control.label} von „${title}“`;

/**
 * The input of one cell in its place: a list for a choice, an input for everything else. A popover
 * beside the table and not in it, so that the table does not clip it, and it outlives the row.
 */
export function CellEditor({
  statuses,
  onIncomplete,
  ...props
}: Props & {
  statuses: StatusEntry[];
  onIncomplete: (fill: Fill) => void;
}) {
  return isChoice(props.cell.control) ? (
    <CellList {...props} statuses={statuses} onIncomplete={onIncomplete} />
  ) : (
    <CellInput {...props} />
  );
}

function CellList({
  cell,
  anchor,
  statuses,
  onIncomplete,
  onClose,
}: Props & {
  statuses: StatusEntry[];
  onIncomplete: (fill: Fill) => void;
}) {
  const { task, control } = cell;
  const router = useRouter();
  const value = useTaskValue(task, control, true, onIncomplete);
  const chosen = value.value[control.name] ?? [];
  const listId = useId();
  const place = useRef({ left: 8, right: 8, top: 8, bottom: 8 });
  return (
    <OptionPopover
      id={listId}
      label={nameOf(cell)}
      options={choiceOptions(control, statuses, chosen)}
      chosen={chosenIds(control, chosen)}
      multiple={control.kind === "choices"}
      // A task that left the table leaves its list where it was.
      anchor={() =>
        (place.current = anchor()?.getBoundingClientRect() ?? place.current)
      }
      // With the focus in the list it was closed by a key or a pick, else by going elsewhere.
      onClose={() => {
        const list = document.getElementById(listId);
        onClose(list?.contains(document.activeElement) ? "cell" : null);
      }}
      onPick={(id) => {
        if (id === NEW_AGENT) return router.push(TOKENS_PATH);
        value.edit({ [control.name]: chosenAfter(control, chosen, id) });
        value.save();
      }}
    />
  );
}

function CellInput({ cell, anchor, onClose }: Props) {
  const { task, control } = cell;
  const box = useRef<HTMLDivElement>(null);
  /** Set while the last key was Tab, which then took the focus out of the input. */
  const tab = useRef<Leave>(null);
  const isTyped = useRef(false);
  const input = useInPlace(task, control, undefined, (byKey) =>
    onClose(byKey ? "cell" : tab.current),
  );

  function place() {
    const rect = anchor()?.getBoundingClientRect();
    const element = box.current!;
    // A task that left the table leaves its input where it was.
    if (!rect) return;
    const within = (at: number, size: number, room: number) =>
      `${Math.max(8, Math.min(at, room - size - 8))}px`;
    element.style.setProperty("--cell-width", `${rect.width}px`);
    element.style.setProperty(
      "--cell-left",
      within(rect.left, element.offsetWidth, innerWidth),
    );
    element.style.setProperty(
      "--cell-top",
      within(rect.top, element.offsetHeight, innerHeight),
    );
  }
  useLayoutEffect(() => {
    box.current!.showPopover();
    const field = box.current!.querySelector<
      HTMLInputElement | HTMLTextAreaElement
    >("input, textarea")!;
    field.focus();
    if (field instanceof HTMLInputElement) field.select();
    else field.setSelectionRange(field.value.length, field.value.length);
  }, []);
  useLayoutEffect(place);
  useEffect(() => {
    const follow = () => place();
    window.addEventListener("scroll", follow, true);
    window.addEventListener("resize", follow);
    return () => {
      window.removeEventListener("scroll", follow, true);
      window.removeEventListener("resize", follow);
    };
  });

  return (
    <div
      ref={box}
      popover="manual"
      className={`border-control bg-surface text-fg rounded-control fixed inset-auto top-(--cell-top) left-(--cell-left) m-0 w-(--cell-width) max-w-[calc(100vw-1rem)] overflow-visible border p-1 shadow-lg ${control.kind === "text" || control.kind === "moment" ? "min-w-72" : "min-w-40"}`}
    >
      <form
        aria-label={nameOf(cell)}
        // What is wrong stays readable below the input instead of in a passing bubble.
        noValidate
        onSubmit={input.form.onSubmit}
        onBlur={input.form.onBlur}
        onPointerDownCapture={() => {
          isTyped.current = false;
          tab.current = null;
        }}
        // Before a calendar keeps the keys that are typed in it for itself.
        onKeyDownCapture={({ key, shiftKey }) => {
          isTyped.current = true;
          tab.current = key !== "Tab" ? null : shiftKey ? "previous" : "next";
        }}
        // Tab can also stay within, between the parts of a date.
        onKeyUp={() => (tab.current = null)}
        onKeyDown={(event) => {
          const { key, shiftKey, target } = event;
          // A touch keyboard has no other way to start a new line.
          const isLine =
            target instanceof HTMLTextAreaElement &&
            (shiftKey || window.matchMedia("(pointer: coarse)").matches);
          if (key === "Enter" && !event.nativeEvent.isComposing && !isLine) {
            event.preventDefault();
            event.currentTarget.requestSubmit();
          } else input.form.onKeyDown(event);
        }}
        className="flex flex-col gap-1"
      >
        {control.kind === "moment" && <TimeZones names={timeZones()} />}
        <ControlInput
          control={control}
          values={input.value}
          hideLabel
          onChange={(name, texts) =>
            input.enter(
              name,
              texts,
              // What is typed waits until it is left, and what cannot be read must not empty the value.
              (name.endsWith(".date") || control.kind === "day") &&
                !isTyped.current &&
                ![...box.current!.querySelectorAll("input")].some(isUnreadable),
            )
          }
        />
        {control.kind === "text" && (
          <p className="text-muted px-1 text-xs pointer-coarse:hidden">
            Umschalt und Eingabe beginnen eine neue Zeile.
          </p>
        )}
        {input.bar}
        <span className="absolute top-2 -right-6">{input.mark}</span>
      </form>
    </div>
  );
}
