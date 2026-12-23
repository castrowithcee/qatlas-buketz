"use client";

import {
  useEffect,
  useLayoutEffect,
  useRef,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { SaveMark } from "@/app/_ui/save-state";
import type { Fill } from "../aufgaben/actions";
import { useTaskValue } from "../aufgaben/detail/use-task-value";
import { ControlInput, TimeZones } from "../aufgaben/control-input";
import { timeZones } from "../aufgaben/time-zones";
import type { OpenCell } from "./table-editor";

const INPUT = 'input:not([type="hidden"]), select, textarea';

/**
 * The input of one cell: over the cell on wide screens, at the bottom edge on a phone. A popover, so
 * that the table around it does not clip it and a click elsewhere closes it. What was entered then
 * stays unsaved; only Escape and "Abbrechen" drop it.
 */
export function CellEditor({
  cell: { title, task, control },
  anchor,
  onClose,
  onIncomplete,
}: {
  cell: OpenCell;
  /** The cell, as long as the table shows it. */
  anchor: () => HTMLElement | null | undefined;
  /** `done`: the focus belongs back into the cell. */
  onClose: (done: boolean) => void;
  onIncomplete: (fill: Fill) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const value = useTaskValue(task, control, true, onIncomplete);
  const byKey = useRef(false);
  const tabbing = useRef(false);

  function place() {
    const rect = anchor()?.getBoundingClientRect();
    const element = box.current!;
    // A task that left the table leaves its input where it was.
    if (!rect) return;
    const within = (at: number, size: number, room: number) =>
      `${Math.max(8, Math.min(at, room - size - 8))}px`;
    element.style.setProperty(
      "--cell-left",
      within(rect.left, element.offsetWidth, innerWidth),
    );
    element.style.setProperty(
      "--cell-top",
      within(rect.top, element.offsetHeight, innerHeight),
    );
  }
  const focusInput = () =>
    box.current!.querySelector<HTMLElement>(INPUT)?.focus();

  useLayoutEffect(() => {
    box.current!.showPopover();
    focusInput();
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

  const wasSending = useRef(false);
  const { sending, state } = value;
  const conflict = value.current !== undefined;
  useEffect(() => {
    if (wasSending.current && !sending) {
      if (state === "confirmed") onClose(true);
      // Sending took the focus to the buttons; what has to be corrected is the input.
      else if (!conflict && box.current!.contains(document.activeElement)) {
        focusInput();
      }
    }
    wasSending.current = sending;
  });

  function cancel() {
    value.discard();
    onClose(true);
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    tabbing.current = event.key === "Tab";
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      // Two values that stand against each other wait for a decision.
      if (conflict) onClose(true);
      else cancel();
      return;
    }
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    const input = event.target as HTMLElement;
    // A touch keyboard has no other way to start a new line.
    const lines =
      input instanceof HTMLTextAreaElement &&
      !event.shiftKey &&
      !window.matchMedia("(pointer: coarse)").matches;
    if (!lines && !(input instanceof HTMLSelectElement)) return;
    event.preventDefault();
    input.closest("form")!.requestSubmit();
  }

  function onSubmit(event: FormEvent) {
    if (value.unsent) return value.form.onSubmit(event);
    event.preventDefault();
    onClose(true);
  }

  return (
    <div
      ref={box}
      popover="auto"
      role="dialog"
      aria-label={`${control.label} von „${title}“`}
      onKeyDown={onKeyDown}
      onFocus={() => {
        tabbing.current = false;
      }}
      // Not for a click elsewhere: what changes on closing would move its target away under it.
      onBlur={({ relatedTarget }) => {
        if (tabbing.current && !box.current!.contains(relatedTarget)) {
          onClose(true);
        }
      }}
      onToggle={(event) => {
        if (event.newState === "closed") onClose(false);
      }}
      className="border-control bg-surface text-fg md:rounded-box max-md:rounded-t-sheet fixed inset-auto m-0 max-h-[88dvh] overflow-y-auto border p-3 shadow-lg max-md:inset-x-0 max-md:bottom-0 max-md:w-full max-md:max-w-none max-md:pb-[max(0.75rem,env(safe-area-inset-bottom))] md:top-(--cell-top) md:left-(--cell-left) md:w-80 md:max-w-[calc(100vw-1rem)]"
    >
      <form
        onSubmit={onSubmit}
        onKeyDownCapture={() => {
          byKey.current = true;
        }}
        onPointerDownCapture={() => {
          byKey.current = false;
        }}
        className="flex flex-col gap-2"
      >
        <p className="text-muted line-clamp-2 text-sm break-words">{title}</p>
        {control.kind === "moment" && <TimeZones names={timeZones()} />}
        <ControlInput
          control={control}
          values={value.value}
          onChange={(name, texts) => {
            value.edit({ ...value.value, [name]: texts });
            // The arrows of a select pass every option on the way.
            if (control.kind === "choice" && !byKey.current) value.save();
          }}
        />
        {control.kind === "text" && (
          <p className="text-muted text-sm pointer-coarse:hidden">
            Umschalt und Eingabe beginnen eine neue Zeile.
          </p>
        )}
        <div className="min-h-5">
          <SaveMark state={value.state} />
        </div>
        {value.bar({ editor: true, onDiscard: cancel })}
      </form>
    </div>
  );
}
