"use client";

import type { Editor } from "@tiptap/core";
import {
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import type { FormulaError, FormulaPlace } from "@/lib/formulas";
import { Button } from "../button";
import { Icon } from "../icons";
import { Announce } from "./announce";
import { CHIP_ICONS } from "./chip";
import { createFormulaEditor } from "./create-editor";
import { replaceRange } from "./insert";
import { formulaState, setErrors, setPlace } from "./state";

type Message = Pick<FormulaError, "message"> & Partial<FormulaError>;
const TOO_LONG: Message = {
  message:
    "Eine Formel hat höchstens 10.000 Zeichen. Diese Änderung wurde nicht übernommen.",
};
const NONE: FormulaError[] = [];

/** Where a formula is written, with its fields as chips, its first error below and what mends it. */
export function FormulaInput({
  label,
  placeholder = "Zum Beispiel {Preis} * {Bestand}",
  stored,
  place: { schema, tableId },
  errors = NONE,
  isChoosing = false,
  onReady,
  onChange,
}: {
  label: string;
  placeholder?: string;
  /** The formula to begin with, with the ids of its fields. Later ones are not looked at. */
  stored: string | null;
  /** Can change at any time. */
  place: FormulaPlace;
  /** Those that the check does not know, about the text that was last given to `onChange`. */
  errors?: FormulaError[];
  /** There is a list to choose from, so that what is typed is not mended yet. */
  isChoosing?: boolean;
  /** The cursor is where the text ends. */
  onReady?: (editor: Editor) => void;
  /** After every change of the text or the fields. `formulaState` and `storedFormula` tell what it says. */
  onChange?: (editor: Editor) => void;
}) {
  const id = useId();
  const field = useRef<HTMLDivElement>(null);
  const icons = useRef<HTMLSpanElement>(null);
  const editor = useRef<Editor>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const place = useMemo(() => ({ schema, tableId }), [schema, tableId]);

  const create = useEffectEvent(() =>
    createFormulaEditor({
      element: field.current!,
      stored: stored ?? "",
      place,
      label,
      placeholder,
      describedBy: id,
      iconOf: (name) =>
        icons
          .current!.querySelector(`[data-icon="${name}"]`)
          ?.firstChild!.cloneNode(true) ?? null,
      onRefused: () => setMessage(TOO_LONG),
    }),
  );
  const read = useEffectEvent((changed: Editor) => {
    const { errors, analysis } = formulaState(changed.state);
    const isEmpty = analysis.written.text.trim() === "";
    setMessage((isEmpty ? undefined : errors[0]) ?? null);
  });
  const change = useEffectEvent((changed: Editor) => onChange?.(changed));
  const ready = useEffectEvent((created: Editor) => {
    onReady?.(created);
    onChange?.(created);
  });

  useEffect(() => {
    const created = create();
    let last = formulaState(created.state);
    created.on("transaction", () => {
      const next = formulaState(created.state);
      if (next === last) return;
      const isChanged = next.analysis !== last.analysis;
      last = next;
      read(created);
      if (isChanged) change(created);
    });
    created.commands.setTextSelection(created.state.doc.content.size);
    editor.current = created;
    ready(created);
    return () => created.destroy();
  }, []);
  useEffect(() => {
    setPlace(editor.current!.view, place);
  }, [place]);
  // Also reads the message of the formula that it begins with.
  useEffect(() => {
    setErrors(editor.current!.view, errors);
  }, [errors]);

  const { suggestion, start, end } = message ?? {};
  const replacement = suggestion?.replacement;
  const text =
    message &&
    (suggestion && replacement === undefined
      ? `${message.message}. ${suggestion.text}`
      : message.message);
  return (
    <div className="min-w-0">
      <span ref={icons} hidden>
        {CHIP_ICONS.map((name) => (
          <span key={name} data-icon={name}>
            <Icon name={name} className="" />
          </span>
        ))}
      </span>
      <div
        ref={field}
        className="border-control bg-bg in-data-pointer:has-[:focus]:border-muted not-in-data-pointer:has-[:focus-visible]:outline-accent rounded-box border has-[:focus-visible]:-outline-offset-1 not-in-data-pointer:has-[:focus-visible]:outline-2 forced-colors:has-[:focus-visible]:outline-2"
      />
      <div className="mt-2 flex min-h-6 flex-wrap items-center gap-x-3 gap-y-1 text-[0.8125rem]">
        <p
          id={id}
          className="text-negative flex min-w-0 items-start gap-1.5 wrap-anywhere empty:hidden"
        >
          {message && (
            <>
              <Icon name="warning" className="mt-0.5 size-4" />
              <span>{text}</span>
            </>
          )}
        </p>
        {suggestion && replacement !== undefined && !isChoosing && (
          <Button
            // Keeps the keyboard of a phone.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() =>
              replaceRange(
                editor.current!.view,
                { start: start!, end: end! },
                replacement,
              )
            }
          >
            {suggestion.text}
          </Button>
        )}
      </div>
      <Announce text={text ?? ""} />
    </div>
  );
}
