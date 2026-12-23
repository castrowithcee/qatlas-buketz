"use client";

import { isMacOS, type Editor } from "@tiptap/core";
import { TextSelection, type EditorState } from "@tiptap/pm/state";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { Button } from "../button";
import { controlClass } from "../choice";
import type { IconName } from "../icons";
import { Menu } from "../menu";
import { placeBox } from "../place-box";
import { colorEntries } from "./block-menu";
import { applyChange, type Change } from "./change";
import { EntryLabel } from "./entry-label";
import {
  alignIn,
  alignText,
  canHaveMarks,
  colorIn,
  linkIn,
  markIn,
  setLink,
  setTextColor,
  toAddress,
  toggleMark,
  type MarkName,
} from "./marks";
import { openTool, setTool } from "./tool-state";
import { useEditorValue } from "./use-editor";

const MARKS: [name: MarkName, label: string, icon: IconName, key: string][] = [
  ["bold", "Fett", "bold", "B"],
  ["italic", "Kursiv", "italic", "I"],
  ["underline", "Unterstrichen", "underline", "U"],
  ["strike", "Durchgestrichen", "strike", "Shift+S"],
  ["code", "Code", "code", "E"],
];
const ALIGNMENTS = [
  { id: "left", label: "Linksbündig", icon: "alignLeft" as const },
  { id: "center", label: "Zentriert", icon: "alignCenter" as const },
  { id: "right", label: "Rechtsbündig", icon: "alignRight" as const },
];

/** The look of the selected text, or of what is written next. */
const formatOf = (state: EditorState) => ({
  marks: MARKS.flatMap(([name]) => (markIn(state, name) ? [name] : [])),
  hasLink: linkIn(state) !== null,
  text: colorIn(state, "text"),
  background: colorIn(state, "background"),
  align: alignIn(state) ?? "left",
});

/** All buttons that change how the selected text looks. */
export function FormatControls({ editor }: { editor: Editor }) {
  const format = JSON.parse(
    useEditorValue(editor, (state) => JSON.stringify(formatOf(state))),
  ) as ReturnType<typeof formatOf>;
  const { view } = editor;
  const mod = isMacOS() ? "Meta" : "Control";

  const colorMenu = (
    part: "text" | "background",
    label: string,
    icon: IconName,
  ) => {
    const entries = colorEntries(part, format[part], (value) =>
      setTextColor(part, value),
    );
    return (
      <Menu
        label={label}
        icon={icon}
        look="quiet"
        items={entries.map((entry) => ({
          id: entry.id,
          label: <EntryLabel entry={entry} />,
        }))}
        value={entries.find(({ checked }) => checked)?.id ?? ""}
        onSelect={(id) =>
          applyAndReturn(entries.find((it) => it.id === id)!.change!)
        }
      />
    );
  };
  function applyAndReturn(change: Change) {
    applyChange(view, change);
    view.focus();
  }

  return (
    <>
      {MARKS.map(([name, label, icon, key]) => (
        <Button
          key={name}
          look="quiet"
          icon={icon}
          label={label}
          aria-pressed={format.marks.includes(name)}
          aria-keyshortcuts={`${mod}+${key}`}
          className="aria-pressed:bg-active aria-pressed:outline-control -outline-offset-1 aria-pressed:outline"
          onClick={() => applyChange(view, toggleMark(name))}
        />
      ))}
      <Button
        look="quiet"
        icon="link"
        label="Link"
        aria-pressed={format.hasLink}
        aria-keyshortcuts={`${mod}+K`}
        className="aria-pressed:bg-active aria-pressed:outline-control -outline-offset-1 aria-pressed:outline"
        onClick={() => setTool(view, "link")}
      />
      {colorMenu("text", "Textfarbe", "color")}
      {colorMenu("background", "Hintergrund", "highlight")}
      <Menu
        label="Ausrichtung"
        look="quiet"
        icon={
          ALIGNMENTS.find(({ id }) => id === format.align)?.icon ?? "alignLeft"
        }
        items={ALIGNMENTS}
        value={String(format.align)}
        onSelect={(id) =>
          applyAndReturn(
            alignText(id === "left" ? null : (id as "center" | "right")),
          )
        }
      />
    </>
  );
}

/** Asks for the address of a link. Without a selection the address itself is written. */
export function LinkForm({ editor }: { editor: Editor }) {
  const { view } = editor;
  const [before] = useState(() => linkIn(editor.state));
  const [address, setAddress] = useState(before ?? "");
  const [isWrong, setWrong] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current!.focus(), []);

  function finish(change?: Change) {
    if (change) applyChange(view, change);
    setTool(view, null);
    view.focus();
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    // The form of a surrounding page is another one.
    event.stopPropagation();
    if (!address.trim()) return finish(before ? setLink(null) : undefined);
    const href = toAddress(address);
    if (href) finish(setLink(href));
    else setWrong(true);
  }

  return (
    <form
      onSubmit={submit}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        finish();
      }}
      className="flex w-full flex-wrap items-end gap-1 p-1"
    >
      <label className="flex min-w-0 flex-1 basis-48 flex-col gap-1 text-sm">
        <span>Adresse</span>
        <input
          ref={input}
          name="address"
          inputMode="url"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          className={controlClass}
          value={address}
          aria-invalid={isWrong}
          aria-describedby={isWrong ? "link-error" : undefined}
          onChange={(event) => {
            setAddress(event.target.value);
            setWrong(false);
          }}
        />
      </label>
      <Button type="submit" look="primary">
        Übernehmen
      </Button>
      {before && (
        <Button onClick={() => finish(setLink(null))}>Link entfernen</Button>
      )}
      <Button
        look="quiet"
        icon="close"
        label="Abbrechen"
        onClick={() => finish()}
      />
      {isWrong && (
        <p
          id="link-error"
          role="alert"
          className="text-negative w-full text-sm"
        >
          Diese Adresse geht nicht. Schreibe sie zum Beispiel so:
          https://example.org
        </p>
      )}
    </form>
  );
}

const hasSelection = (state: EditorState) =>
  state.selection instanceof TextSelection &&
  !state.selection.empty &&
  canHaveMarks(state);

const EDGE_KEYS: Record<string, (at: number, count: number) => number> = {
  ArrowRight: (at, count) => (at + 1) % count,
  ArrowLeft: (at, count) => (at - 1 + count) % count,
  Home: () => 0,
  End: (_, count) => count - 1,
};

/**
 * Beside selected text. It comes right after the text, so that Tab leads into it, and Alt+F10 does from lists and
 * tables, where Tab means something else.
 */
export function FormatBar({ editor }: { editor: Editor }) {
  const box = useRef<HTMLDivElement>(null);
  const [isPressed, setPressed] = useState(false);
  const [hasFocus, setFocus] = useState(() => editor.view.hasFocus());
  const isLinking = useEditorValue(
    editor,
    (state) => openTool(state) === "link",
  );
  const range = useEditorValue(editor, (state) =>
    hasSelection(state)
      ? `${state.selection.from}-${state.selection.to}`
      : null,
  );
  const isShown = isLinking || (range !== null && hasFocus && !isPressed);

  useEffect(() => {
    const { dom } = editor.view;
    // While the mouse selects, the bar would be in its way.
    const press = () => setPressed(true);
    const release = () => setPressed(false);
    const focus = () => {
      setFocus(true);
      // Who goes on in the text wants no link any more.
      if (openTool(editor.state) === "link") setTool(editor.view, null);
    };
    const blur = ({ relatedTarget }: FocusEvent) =>
      setFocus(box.current?.contains(relatedTarget as Element | null) ?? false);
    const key = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "F10" || !event.altKey || !box.current) return;
      event.preventDefault();
      box.current.querySelector("button")?.focus();
    };
    dom.addEventListener("pointerdown", press);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    dom.addEventListener("focus", focus);
    dom.addEventListener("blur", blur);
    dom.addEventListener("keydown", key);
    return () => {
      dom.removeEventListener("pointerdown", press);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
      dom.removeEventListener("focus", focus);
      dom.removeEventListener("blur", blur);
      dom.removeEventListener("keydown", key);
    };
  }, [editor]);

  useLayoutEffect(() => {
    if (!isShown) return;
    const place = () => {
      const { from, to } = editor.state.selection;
      const start = editor.view.coordsAtPos(from);
      const end = editor.view.coordsAtPos(to, -1);
      const { left } = start.top === end.top ? start : end;
      placeBox(
        box.current!,
        { left, top: start.top, bottom: end.bottom },
        "above",
      );
    };
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    window.visualViewport?.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("resize", place);
    };
  }, [editor, isShown, isLinking, range]);

  if (!isShown) return null;

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    if (target.closest('[role="menu"], form')) return;
    if (event.key === "Escape") {
      event.preventDefault();
      editor.view.focus();
      return;
    }
    const list = [
      ...event.currentTarget.querySelectorAll<HTMLElement>("button"),
    ].filter((it) => !it.closest('[role="menu"]'));
    const at = list.indexOf(target);
    const next = EDGE_KEYS[event.key]?.(at, list.length);
    if (next === undefined) return;
    event.preventDefault();
    list[next]?.focus();
  }

  return (
    <div
      ref={box}
      role={isLinking ? "group" : "toolbar"}
      aria-label={isLinking ? "Link" : "Text formatieren"}
      onKeyDown={onKeyDown}
      onMouseDown={(event) => {
        // Otherwise a click takes the focus out of the text, and the bar with it.
        if (!(event.target as Element).closest("input")) event.preventDefault();
      }}
      onBlur={({ relatedTarget }) => {
        const isInside =
          box.current?.contains(relatedTarget) ||
          editor.view.dom.contains(relatedTarget);
        if (!isInside) setFocus(false);
      }}
      className="border-control bg-surface text-fg rounded-box fixed z-30 flex max-w-[min(30rem,calc(100vw-1rem))] flex-wrap overflow-y-auto border p-1 shadow-lg"
    >
      {isLinking ? (
        <LinkForm editor={editor} />
      ) : (
        <FormatControls editor={editor} />
      )}
    </div>
  );
}
