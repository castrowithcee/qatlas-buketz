"use client";

import {
  useEffect,
  useLayoutEffect,
  useRef,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { isUnreadable } from "@/app/_ui/carrier";
import { readFieldValue } from "@/app/_ui/field-value";
import { SaveBar, SaveMark } from "@/app/_ui/save-state";
import { useSave } from "@/app/_ui/use-save";
import { saveEntryValueAction } from "../../../entry-actions";
import { valueTexts, type Texts } from "./entry-text";
import { inputName, inputsKey, useSource } from "./source";
import type { EntryField } from "./types";
import { INPUT, submitOnEnter, ValueInput } from "./value-input";

/** One value as the person saw it when they opened it. */
export type OpenCell = {
  entry: { id: string; name: string; version: number };
  field: EntryField;
  texts: string[];
  /** The element that shows the value, as in `data-cell`. */
  at: string;
};

/** `within`: the group of the row, as an entry can stand in several. */
export const cellId = (entryId: string, fieldId: string, within = "") =>
  `${entryId}:${fieldId}${within && ` ${within}`}`;

/**
 * The input of one value: over it on wide screens, at the bottom edge on a phone. A popover, so
 * that nothing around it clips it. A choice made with the pointer is saved at once, everything else
 * with Enter and on leaving. Escape and "Abbrechen" drop what was entered.
 */
export function CellEditor({
  cell,
  anchor,
  onUnread,
  onClose,
}: {
  cell: OpenCell;
  /** The element that shows the value, as long as there is one. */
  anchor: () => HTMLElement | null | undefined;
  /** It was left with something that the browser cannot read, which nobody has any more. */
  onUnread: () => void;
  /** `done`: the focus belongs back to the value. */
  onClose: (done: boolean) => void;
}) {
  const { place, people, put } = useSource();
  const { entry, field } = cell;
  const { id } = field;
  const box = useRef<HTMLDivElement>(null);
  const byKey = useRef(false);
  const tabbing = useRef(false);
  const save = useSave<Texts>({
    key: inputsKey(place) + inputName(entry.id, id),
    value: { [id]: cell.texts },
    version: entry.version,
    pinned: true,
    async send(value, base) {
      const form = new FormData();
      for (const [name, text] of Object.entries({
        ...place,
        entryId: entry.id,
        fieldId: id,
        value: JSON.stringify(value),
        base: JSON.stringify(base),
      })) {
        form.set(name, text);
      }
      const answer = await saveEntryValueAction(null, form);
      // Its other values can follow from this one.
      if (answer.entry) put(answer.entry);
      return answer;
    },
  });
  const conflict = save.current !== undefined;
  const isOneChoice = ["single_select", "checkbox", "person"].includes(
    field.type,
  );

  function moveBox() {
    const rect = anchor()?.getBoundingClientRect();
    const element = box.current!;
    // A value that is not shown any more leaves its input where it was.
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
  useLayoutEffect(moveBox);
  useEffect(() => {
    const follow = () => moveBox();
    window.addEventListener("scroll", follow, true);
    window.addEventListener("resize", follow);
    return () => {
      window.removeEventListener("scroll", follow, true);
      window.removeEventListener("resize", follow);
    };
  });

  const wasSending = useRef(false);
  const { sending, state } = save;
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
    save.discard();
    onClose(true);
  }

  /** What is missing and what stands against another value waits for the person. */
  function saveOnLeave() {
    if (sending || conflict) return;
    const form = box.current!.querySelector("form")!;
    const input = form.querySelector<HTMLInputElement>(INPUT);
    if (isUnreadable(input)) {
      // It counts as empty, and must not empty the value.
      save.discard();
      onUnread();
    } else if (save.unsent && form.checkValidity()) save.save();
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    tabbing.current = event.key === "Tab";
    if (event.key !== "Escape") return submitOnEnter(event);
    // The input method takes back what it composes, and a surrounding sheet stays open.
    event.stopPropagation();
    if (event.nativeEvent.isComposing) return;
    event.preventDefault();
    // Two values that stand against each other wait for a decision.
    if (conflict) onClose(true);
    else cancel();
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (save.unsent) save.save();
    else onClose(true);
  }

  const shown = (values?: Texts) =>
    values &&
    (valueTexts(
      field,
      readFieldValue(field.type, values[id] ?? []),
      people,
    ).join(", ") ||
      "Leer");
  return (
    <div
      ref={box}
      popover="auto"
      role="dialog"
      aria-label={`${field.name} von „${entry.name}“`}
      onKeyDown={onKeyDown}
      onFocus={() => {
        tabbing.current = false;
      }}
      onBlur={({ relatedTarget }) => {
        if (tabbing.current && !box.current!.contains(relatedTarget)) {
          saveOnLeave();
          onClose(true);
        }
      }}
      // At once: a click on another value takes this input away before the later event.
      onBeforeToggle={({ newState }) => {
        if (newState === "closed") saveOnLeave();
      }}
      onToggle={({ newState }) => {
        if (newState === "closed") onClose(false);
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
        <p className="text-muted line-clamp-2 text-sm wrap-anywhere">
          {entry.name}
        </p>
        <ValueInput
          field={field}
          texts={save.value[id] ?? []}
          people={people}
          rows={field.type === "long_text" ? 8 : undefined}
          onChange={(texts) => {
            save.edit({ [id]: texts });
            // The arrows of a select pass every option on the way.
            if (isOneChoice && !byKey.current) save.save();
          }}
        />
        <div className="min-h-5">
          <SaveMark state={sending ? "saving" : state} />
        </div>
        <SaveBar
          save={save}
          editor
          onDiscard={cancel}
          current={shown(save.current)}
          own={shown(save.value)}
        />
      </form>
    </div>
  );
}
