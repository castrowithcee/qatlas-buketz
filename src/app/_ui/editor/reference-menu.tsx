"use client";

import type { Editor } from "@tiptap/core";
import { ShortId } from "../short-id";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { TargetHit } from "@/lib/links/targets";
import { KIND_NAMES, RESTRICTED_NOTE } from "../link-targets";
import { placeBox } from "../place-box";
import { Named } from "../symbol";
import { insertReference, referenceQuery, type FindTargets } from "./reference";

/** The pages, tasks and projects that fit to what was typed behind "[[". The focus stays in the text. */
export function ReferenceMenu({
  editor,
  find,
}: {
  editor: Editor;
  find: FindTargets;
}) {
  const listId = `${useId()}-references`;
  const box = useRef<HTMLDivElement>(null);
  const subscribe = useCallback(
    (listener: () => void) => {
      editor.on("transaction", listener);
      return () => void editor.off("transaction", listener);
    },
    [editor],
  );
  // A value that stays the same while it says the same.
  const typed = useSyncExternalStore(subscribe, () => {
    const query = editor.isDestroyed ? null : referenceQuery(editor);
    return query && `${query.start}:${query.text}`;
  });
  const colon = typed?.indexOf(":") ?? 0;
  const start = typed === null ? null : Number(typed.slice(0, colon));
  const text = typed === null ? "" : typed.slice(colon + 1).trim();

  /** Where the "[[" stands whose list was closed with Escape. */
  const [dismissed, setDismissed] = useState<number | null>(null);
  if (dismissed !== null && start !== dismissed) setDismissed(null);
  const isOpen = start !== null && start !== dismissed;
  const wanted = isOpen && text ? text : null;

  /** Null: the search failed. */
  const [found, setFound] = useState<{
    text: string;
    hits: TargetHit[] | null;
  }>();
  const [active, setActive] = useState(0);
  const latest = useRef(find);
  useEffect(() => {
    latest.current = find;
  });
  useEffect(() => {
    if (wanted === null) return;
    // An answer to an earlier text is dropped.
    let stale = false;
    const answer = (hits: TargetHit[] | null) => {
      if (stale) return;
      setFound({ text: wanted, hits });
      setActive(0);
    };
    const timer = setTimeout(() => {
      latest.current(wanted).then(answer, () => answer(null));
    }, 150);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [wanted]);

  const answered = wanted !== null && found?.text === wanted;
  const hits = (answered && found.hits) || [];
  const activeId = hits.length > 0 ? `${listId}-${active}` : undefined;
  const said = !wanted
    ? "Tippe einen Titel, um Seiten, Aufgaben und Projekte zu finden."
    : !answered
      ? "Suche läuft."
      : found.hits === null
        ? "Die Suche ist fehlgeschlagen. Tippe weiter, um es erneut zu versuchen."
        : hits.length === 0
          ? "Nichts Passendes gefunden."
          : `${hits.length} Treffer, Pfeiltasten zum Wählen`;

  useLayoutEffect(() => {
    if (!isOpen) return;
    const place = () => {
      if (start > editor.state.doc.content.size) return;
      placeBox(box.current!, editor.view.coordsAtPos(start));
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
  }, [editor, isOpen, start, said]);

  useEffect(() => {
    if (!activeId) return;
    document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
    const { dom } = editor.view;
    const attributes = {
      "aria-autocomplete": "list",
      "aria-haspopup": "listbox",
      "aria-controls": listId,
      "aria-activedescendant": activeId,
    };
    for (const [name, value] of Object.entries(attributes)) {
      dom.setAttribute(name, value);
    }
    return () => {
      for (const name of Object.keys(attributes)) dom.removeAttribute(name);
    };
  }, [editor, listId, activeId]);

  const choose = (hit: TargetHit) => insertReference(editor, start!, hit);

  const onKey = useRef<(event: KeyboardEvent) => void>(undefined);
  // Not later than the list itself: the next key may come before other effects run.
  useLayoutEffect(() => {
    onKey.current = (event) => {
      const { key, shiftKey, ctrlKey, metaKey, altKey } = event;
      if (!isOpen || event.isComposing || ctrlKey || metaKey || altKey) return;
      const count = hits.length;
      if (key === "Escape") setDismissed(start);
      else if (count > 0 && (key === "ArrowDown" || key === "ArrowUp")) {
        const step = key === "ArrowDown" ? 1 : count - 1;
        setActive((now) => (now + step) % count);
      } else if (count > 0 && !shiftKey && (key === "Enter" || key === "Tab")) {
        choose(hits[active]!);
      } else return;
      // The editor and a sheet around it do not get the key.
      event.preventDefault();
      event.stopPropagation();
    };
  });
  useEffect(() => {
    // Around the text, to be in front of its own keys.
    const around = editor.view.dom.parentElement!;
    const listen = (event: KeyboardEvent) => onKey.current?.(event);
    around.addEventListener("keydown", listen, true);
    return () => around.removeEventListener("keydown", listen, true);
  }, [editor]);

  if (!isOpen) return null;
  return (
    <>
      <div
        ref={box}
        // The focus has to stay in the text, and with it the keyboard of a phone.
        onMouseDown={(event) => event.preventDefault()}
        className="border-control bg-surface text-fg rounded-box fixed z-30 max-h-[50dvh] w-80 max-w-[calc(100vw-1rem)] overflow-y-auto border p-1 shadow-lg"
      >
        {hits.length > 0 ? (
          <div id={listId} role="listbox" aria-label="Verweis einfügen">
            {hits.map((hit, index) => (
              <div
                key={`${hit.kind} ${hit.id}`}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={index === active}
                onMouseMove={() => setActive(index)}
                onClick={() => choose(hit)}
                className="aria-selected:bg-active min-h-target rounded-control aria-selected:outline-accent flex cursor-pointer flex-col justify-center px-3 py-1 text-sm wrap-anywhere -outline-offset-2 aria-selected:outline-2"
              >
                {hit.kind === "task" ? (
                  <span>
                    <ShortId id={hit.shortId} />
                    {hit.title}
                  </span>
                ) : (
                  <Named
                    kind={hit.kind}
                    id={hit.id}
                    symbol={hit.symbol}
                    name={hit.title}
                  />
                )}
                <span className="text-muted text-[0.8125rem]">
                  {KIND_NAMES[hit.kind]} in {hit.place}
                </span>
                {hit.restricted && (
                  <span className="text-notice text-[0.8125rem]">
                    {RESTRICTED_NOTE}
                  </span>
                )}
              </div>
            ))}
          </div>
        ) : (
          <p className="text-muted px-3 py-2 text-sm">{said}</p>
        )}
      </div>
      <p role="status" className="sr-only">
        {said}
      </p>
    </>
  );
}
