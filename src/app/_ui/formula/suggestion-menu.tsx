"use client";

import type { Editor } from "@tiptap/core";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { placeBox } from "../place-box";
import { Announce } from "./announce";
import { ChoiceOption } from "./choice-option";
import type { Analysis } from "./analysis";
import { isUndo, formulaState } from "./state";
import { insertChoice, suggestionsAt, type Choice } from "./suggest";

type Shown = NonNullable<ReturnType<typeof suggestionsAt>> & {
  /** Where the cursor is and in what, to tell whether it still fits. */
  at: number;
  analysis: Analysis;
  active: number;
};

/** What fits to what is being typed, next to the cursor. The focus stays in the text. */
export function SuggestionMenu({
  editor,
  fieldId,
  isNarrow,
  onActive,
}: {
  editor: Editor;
  /** The field that the formula belongs to. It cannot use itself. */
  fieldId: string | null;
  /** As wide as the field. */
  isNarrow: boolean;
  /** The one that would be taken, null without a list. */
  onActive: (choice: Choice | null) => void;
}) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const isTyping = useRef(false);
  const optionId = (index: number) => `${id}-${index}`;

  const close = () => {
    isTyping.current = false;
    setShown(null);
  };
  const find = (state: EditorState): Shown | null => {
    const at = state.selection.head;
    const { analysis } = formulaState(state);
    if (
      shown?.at === at &&
      shown.analysis.written.text === analysis.written.text &&
      shown.analysis.place === analysis.place
    ) {
      return shown;
    }
    const found = suggestionsAt(state, fieldId);
    return found && { ...found, at, analysis, active: 0 };
  };
  const follow = useEffectEvent((tr: Transaction) => {
    if (tr.docChanged) {
      // Other fields change the text as well, while somebody writes.
      if (tr.getMeta("addToHistory") !== false) {
        isTyping.current = !tr.getMeta("step") && !isUndo(tr);
      }
    } else if (tr.selectionSet) isTyping.current = false;
    // Also within a composition, because keyboards of Android write every word as one.
    setShown(isTyping.current ? find(editor.state) : null);
  });
  const choose = (choice: Choice) => {
    insertChoice(editor.view, choice, shown!.replace);
    close();
  };
  const press = useEffectEvent((event: KeyboardEvent) => {
    if (!shown || event.isComposing) return;
    const { key, shiftKey, ctrlKey, metaKey, altKey } = event;
    if (shiftKey || ctrlKey || metaKey || altKey) return;
    const { length } = shown.choices;
    if (key === "ArrowDown" || key === "ArrowUp") {
      const step = key === "ArrowDown" ? 1 : length - 1;
      setShown({ ...shown, active: (shown.active + step) % length });
    } else if (key === "Enter" || key === "Tab") {
      choose(shown.choices[shown.active]!);
    } else if (key === "Escape") close();
    else return;
    event.preventDefault();
    // Escape closes the list alone, not the sheet around it.
    event.stopPropagation();
  });

  const leave = useEffectEvent(() => close());

  useEffect(() => {
    const listen = ({ transaction }: { transaction: Transaction }) =>
      follow(transaction);
    const blur = () => leave();
    editor.on("transaction", listen);
    editor.on("blur", blur);
    // Around the text, to be in front of its own keys.
    const around = editor.view.dom.parentElement!;
    const key = (event: KeyboardEvent) => press(event);
    around.addEventListener("keydown", key, true);
    return () => {
      editor.off("transaction", listen);
      editor.off("blur", blur);
      around.removeEventListener("keydown", key, true);
    };
  }, [editor]);

  const start = shown && shown.at - shown.replace;
  const count = shown?.choices.length;
  useLayoutEffect(() => {
    if (start === null) return;
    const place = () => {
      if (start > editor.state.doc.content.size) return;
      const { left, top, bottom } = editor.view.coordsAtPos(start);
      const field = editor.view.dom.parentElement!.getBoundingClientRect();
      box.current!.style.width = isNarrow ? `${field.width}px` : "";
      placeBox(box.current!, {
        left: isNarrow ? field.left : left,
        top,
        bottom,
      });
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
  }, [editor, start, count, isNarrow]);

  const active = shown?.active ?? null;
  useEffect(() => {
    if (active === null) return;
    const { dom } = editor.view;
    const attributes = {
      "aria-autocomplete": "list",
      "aria-haspopup": "listbox",
      "aria-controls": id,
      "aria-activedescendant": `${id}-${active}`,
    };
    for (const [name, value] of Object.entries(attributes)) {
      dom.setAttribute(name, value);
    }
    box.current!.children[active]?.scrollIntoView({ block: "nearest" });
    return () => {
      for (const name of Object.keys(attributes)) dom.removeAttribute(name);
    };
  }, [editor, id, active]);

  const activeChoice = shown?.choices[shown.active] ?? null;
  const tell = useEffectEvent(() => onActive(activeChoice));
  useEffect(() => tell(), [activeChoice?.key]);

  const number = count === 1 ? "1 Vorschlag" : `${count} Vorschläge`;
  return (
    <>
      {shown && (
        <div
          ref={box}
          id={id}
          role="listbox"
          aria-label="Vorschläge"
          // Keeps the focus, and with it the cursor and the keyboard of a phone.
          onMouseDown={(event) => event.preventDefault()}
          className="border-control bg-surface text-fg rounded-box fixed z-30 max-h-[min(50dvh,17.5rem)] w-72 max-w-[calc(100vw-1rem)] overflow-y-auto overscroll-contain border p-1 shadow-lg"
        >
          {shown.choices.map((choice, index) => (
            <ChoiceOption
              key={choice.key}
              id={optionId(index)}
              choice={choice}
              isActive={index === shown.active}
              onClick={() => choose(choice)}
            />
          ))}
        </div>
      )}
      <Announce text={shown ? `${number}, Pfeiltasten zum Wählen` : ""} />
    </>
  );
}
