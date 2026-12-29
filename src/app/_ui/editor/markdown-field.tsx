"use client";

import type { Editor as TextEditor } from "@tiptap/core";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Button } from "../button";
import { controlClass, quietTextClass } from "../choice";
import { useLazyComponent } from "../use-lazy-component";
import { keepFilesOut } from "./files/keep-out";
import type { PreviewSource } from "./links/previews";
import { MentionTextarea, type SearchPeople } from "./mention-field";
import type { MentionStyle } from "./mention-menu";
import type { FindTargets } from "./reference";
import type { LoadTitles } from "./titles";

const loadEditor = () =>
  import("./markdown-editor").then((it) => it.MarkdownEditor);

/**
 * An input for Markdown that is written in the editor, or as it is on request. Until the editor is loaded, and without
 * JavaScript, it is a plain text field of the same name. A text that nobody changes keeps every character.
 */
export function MarkdownField({
  name,
  label,
  value: given,
  defaultValue = "",
  onChange,
  maxLength,
  rows = 4,
  required,
  disabled = false,
  readOnly = false,
  active = true,
  compact,
  pinned = false,
  plain = false,
  head,
  until,
  placeholder,
  mentions,
  mentionStyle = "object",
  loadTitles,
  findTargets,
  previews,
}: {
  name: string;
  label: string;
  /** With it the field is controlled: give back what `onChange` got, anything else replaces the text. */
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  maxLength: number;
  rows?: number;
  required?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  /** Without it the editor is neither loaded nor shown, for an input that is closed. */
  active?: boolean;
  /** The editor is only as high as its text. */
  compact?: boolean;
  /** At the bottom edge: the name only for screen readers, one line that grows, and lists above it. */
  pinned?: boolean;
  /** The editor without a frame, for a text that is part of a page. */
  plain?: boolean;
  /** Above the text in place of the label, which is then for screen readers alone. */
  head?: ReactNode;
  /** Shown in place of the text field as long as the editor is loaded. */
  until?: ReactNode;
  placeholder?: string;
  /** With it "@" offers people to mention. */
  mentions?: SearchPeople;
  /** Only a comment has links. */
  mentionStyle?: MentionStyle;
  loadTitles: LoadTitles;
  /** With it the editor offers references, for a text of something that exists. */
  findTargets?: FindTargets;
  previews?: PreviewSource;
}) {
  const id = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  const [typed, setTyped] = useState(defaultValue);
  const value = given ?? typed;
  const change = (next: string) => {
    setTyped(next);
    onChange?.(next);
  };
  /** What the editor holds. A new round begins it anew, when the value was replaced from outside. */
  const [held, setHeld] = useState({ text: value, round: 0 });
  /** Whether the editor can take the place of the text field. */
  const [isReady, setReady] = useState(false);
  if (held.text !== value) {
    setHeld({ text: value, round: held.round + 1 });
    setReady(false);
  }

  const [isRaw, setRaw] = useState(false);
  const [cannotShow, setCannotShow] = useState<number>();
  const [notice, setNotice] = useState("");

  /** Whether the text field was written in since the editor is wanted. */
  const isTyped = useRef(false);
  useEffect(() => {
    if (!active) isTyped.current = false;
  }, [active]);
  const load = useState(() => async () => {
    const editor = await loadEditor();
    // Who is writing already is not interrupted.
    if (isTyped.current && document.activeElement === input.current) {
      setRaw(true);
    }
    return editor;
  })[0];
  const { Component: Editor, hasFailed } = useLazyComponent(active, load);
  const isMounted =
    active && Boolean(Editor) && !isRaw && cannotShow !== held.round;
  if (!isMounted && isReady) setReady(false);
  const isShown = isMounted && isReady;
  const isWaiting =
    until !== undefined &&
    active &&
    !isShown &&
    !isRaw &&
    !hasFailed &&
    cannotShow !== held.round;

  // A cursor in the text field goes on in the editor, before the field is hidden and a phone closes its keyboard.
  function takeOver({ state, view, commands }: TextEditor) {
    if (document.activeElement === input.current) {
      commands.setTextSelection(state.doc.content.size);
      view.focus();
    }
    setReady(true);
  }

  // What was typed before the script was there.
  useEffect(() => {
    const early = input.current!.value;
    if (given === undefined && early !== defaultValue) setTyped(early);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const other = isRaw ? "Mit Editor schreiben" : "Als Markdown schreiben";
  const toggle = Editor && active && cannotShow !== held.round && (
    <Button
      look="quiet"
      icon={pinned ? "code" : undefined}
      label={pinned ? other : undefined}
      onClick={() => {
        // The text field shows from here on, or the editor takes the focus from it.
        if (!isRaw) flushSync(() => setRaw(true));
        input.current!.focus();
        if (isRaw) setRaw(false);
      }}
    >
      {pinned ? undefined : other}
    </Button>
  );
  return (
    <div
      className="relative flex min-w-0 flex-col gap-1 text-sm"
      {...keepFilesOut}
    >
      <div
        className={
          pinned
            ? "sr-only"
            : `flex flex-wrap items-center justify-between gap-2 ${head ? "min-h-11" : ""}`
        }
      >
        {head}
        <label htmlFor={id} className={head ? "sr-only" : "break-words"}>
          {label}
        </label>
        {!pinned && toggle}
      </div>
      <div className={pinned ? "flex items-end gap-1" : "contents"}>
        <div
          className={
            pinned ? "flex min-w-0 flex-1 flex-col-reverse gap-1" : "contents"
          }
        >
          <MentionTextarea
            ref={input}
            id={id}
            name={name}
            rows={rows}
            maxLength={maxLength}
            // A hidden one could not say what it misses.
            required={required && !isShown && !isWaiting}
            disabled={disabled}
            readOnly={readOnly}
            hidden={isShown || isWaiting}
            value={value}
            search={mentions}
            mentionStyle={mentionStyle}
            onText={(next) => {
              isTyped.current = true;
              change(next);
            }}
            isGrowing={pinned}
            placeholder={placeholder}
            className={`${plain ? quietTextClass : controlClass} ${pinned ? "field-sizing-content max-h-40 resize-none overflow-y-auto py-[0.4375rem]! placeholder:whitespace-nowrap pointer-coarse:py-[0.6875rem]! noscript:resize-y" : ""}`}
          />
          {isWaiting && until}
          {Editor && isMounted && (
            // Over the text field until it is ready. There, unlike hidden, it can take the focus.
            <div
              aria-hidden={isShown ? undefined : true}
              className={
                isShown
                  ? undefined
                  : "pointer-events-none absolute w-full opacity-0"
              }
            >
              <Editor
                key={held.round}
                label={label}
                source={value}
                maxLength={maxLength}
                isWritable={!disabled && !readOnly}
                loadTitles={loadTitles}
                findTargets={findTargets}
                previews={previews}
                mentions={mentions}
                mentionStyle={mentionStyle}
                compact={compact}
                pinned={pinned}
                plain={plain}
                hint={placeholder}
                onReady={takeOver}
                onChange={(next: string) => {
                  setNotice("");
                  setHeld((it) => ({ ...it, text: next }));
                  change(next);
                }}
                onNotice={setNotice}
                onCannotShow={() => setCannotShow(held.round)}
              />
            </div>
          )}
        </div>
        {pinned && toggle}
      </div>
      {cannotShow === held.round && (
        <p>Dieser Text lässt sich nur als Markdown ändern.</p>
      )}
      <p role="status" className={notice ? "" : "sr-only"}>
        {notice}
      </p>
    </div>
  );
}
