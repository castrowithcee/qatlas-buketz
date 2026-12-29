"use client";

import { isMacOS, type Editor } from "@tiptap/core";
import { TextSelection, type EditorState } from "@tiptap/pm/state";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { Button } from "../button";
import { controlClass } from "../choice";
import type { IconName } from "../icons";
import { Menu } from "../menu";
import { placeBox } from "../place-box";
import { colorEntries } from "./block-menu";
import { applyChange, type Change } from "./change";
import { ConvertMenu } from "./convert-menu";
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
import { useToolbar } from "./toolbar";
import { isWithinTable } from "./turn-into";
import { leaveTool, useEditorValue } from "./use-editor";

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
export function FormatControls({
  editor,
  onChosen,
}: {
  editor: Editor;
  /** Something was chosen in one of the menus. */
  onChosen?: () => void;
}) {
  const format = JSON.parse(
    useEditorValue(editor, (state) => JSON.stringify(formatOf(state))),
  ) as ReturnType<typeof formatOf>;
  const { view } = editor;
  const mod = isMacOS() ? "Meta" : "Control";

  const colors = (["text", "background"] as const).flatMap((part) =>
    colorEntries(part, format[part], (value) => setTextColor(part, value)).map(
      (entry) => ({
        ...entry,
        group: part === "text" ? "Textfarbe" : "Hintergrund",
      }),
    ),
  );
  function choose(change: Change) {
    applyChange(view, change);
    onChosen?.();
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
      <Menu
        label="Farbe"
        icon="color"
        look="quiet"
        items={colors.map((entry) => ({
          id: entry.id,
          group: entry.group,
          checked: entry.checked,
          label: <EntryLabel entry={entry} />,
          text: entry.label,
          tile: entry.color !== undefined,
        }))}
        onSelect={(id) => choose(colors.find((it) => it.id === id)!.change!)}
      />
      <Menu
        label="Ausrichtung"
        look="quiet"
        icon={
          ALIGNMENTS.find(({ id }) => id === format.align)?.icon ?? "alignLeft"
        }
        items={ALIGNMENTS}
        value={String(format.align)}
        onSelect={(id) =>
          choose(alignText(id === "left" ? null : (id as "center" | "right")))
        }
      />
    </>
  );
}

/** Whether Enter was pressed in an input, which then does nothing to a form around it. */
export function isEnter(event: KeyboardEvent): boolean {
  const { key, nativeEvent, target } = event;
  if (key !== "Enter" || nativeEvent.isComposing) return false;
  if (!(target instanceof HTMLInputElement)) return false;
  event.preventDefault();
  event.stopPropagation();
  return true;
}

/** Asks for the address of a link. Without a selection the address itself is written. */
export function LinkForm({ editor }: { editor: Editor }) {
  const [before] = useState(() => linkIn(editor.state));
  const [address, setAddress] = useState(before ?? "");
  const [isWrong, setWrong] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current!.focus(), []);

  const finish = (change?: Change) => leaveTool(editor, change);
  function submit() {
    if (!address.trim()) return finish(before ? setLink(null) : undefined);
    const href = toAddress(address);
    if (href) finish(setLink(href));
    else setWrong(true);
  }

  return (
    // No form: the editor may stand in one, and Chromium keeps the submit of a form within another from React.
    <div
      onKeyDown={(event) => {
        if (isEnter(event)) return submit();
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
          data-autofocus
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
      <Button look="primary" onClick={submit}>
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
    </div>
  );
}

/** Selected text that has something to offer. Code has no marks, but can become something else. */
export const hasSelection = (state: EditorState) =>
  state.selection instanceof TextSelection &&
  !state.selection.empty &&
  (canHaveMarks(state) || !isWithinTable(state));

/** What the selected text can become and look like. */
export function SelectionControls({
  editor,
  onNotice,
}: {
  editor: Editor;
  onNotice: (message: string) => void;
}) {
  const offers = useEditorValue(
    editor,
    (state) => `${!isWithinTable(state)} ${canHaveMarks(state)}`,
  );
  const [canTurn, canMark] = offers.split(" ").map((it) => it === "true");
  const goOn = () => editor.view.focus();
  return (
    <>
      {canTurn && (
        <ConvertMenu editor={editor} onChosen={goOn} onNotice={onNotice} />
      )}
      {canTurn && canMark && (
        <div
          role="separator"
          aria-orientation="vertical"
          className="border-line mx-1 self-stretch border-l"
        />
      )}
      {canMark && <FormatControls editor={editor} onChosen={goOn} />}
    </>
  );
}

/**
 * Beside selected text. It comes right after the text, so that Tab leads into it, and Alt+F10 does from lists and
 * tables, where Tab means something else.
 */
export function FormatBar({
  editor,
  onNotice,
}: {
  editor: Editor;
  onNotice: (message: string) => void;
}) {
  const { box, hasFocus, handlers } = useToolbar(editor);
  const [isPressed, setPressed] = useState(false);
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
      // Who goes on in the text wants no link any more.
      if (openTool(editor.state) === "link") setTool(editor.view, null);
    };
    dom.addEventListener("pointerdown", press);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    dom.addEventListener("focus", focus);
    return () => {
      dom.removeEventListener("pointerdown", press);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
      dom.removeEventListener("focus", focus);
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
  }, [editor, box, isShown, isLinking, range]);

  if (!isShown) return null;

  return (
    <div
      ref={box}
      role={isLinking ? "group" : "toolbar"}
      aria-label={isLinking ? "Link" : "Text formatieren"}
      {...handlers}
      className="border-control bg-surface text-fg rounded-box fixed z-30 flex max-w-[min(36rem,calc(100vw-1rem))] flex-wrap overflow-y-auto border p-1 shadow-lg"
    >
      {isLinking ? (
        <LinkForm editor={editor} />
      ) : (
        <SelectionControls editor={editor} onNotice={onNotice} />
      )}
    </div>
  );
}
