/** Shows where others are in the page and tells them where the cursor is here. Decorations only. */

import { Extension } from "@tiptap/core";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import {
  absolutePositionToRelativePosition,
  relativePositionToAbsolutePosition,
  ySyncPluginKey,
} from "@tiptap/y-tiptap";
import * as Y from "yjs";
import type { Person, Presence } from "./presence";

const key = new PluginKey<DecorationSet>("remoteCursors");

function caret({ name, color }: Person) {
  const cursor = document.createElement("span");
  cursor.className = "remote-cursor";
  cursor.setAttribute("aria-hidden", "true");
  cursor.style.setProperty("--who", color);
  // Shown by the style sheet: as text it would be read, copied and searched.
  cursor.appendChild(document.createElement("span")).dataset.name = name;
  return cursor;
}

type Placed = { person: Person; anchor: number; head: number };

/** Where the others are in the page, as far as they write in it. */
function placesOf(state: EditorState, presence: Presence): Placed[] {
  const sync = ySyncPluginKey.getState(state);
  if (!sync?.binding?.mapping.size) return [];
  return presence.others().flatMap((person) => {
    if (!person.cursor) return [];
    const [anchor, head] = [person.cursor.anchor, person.cursor.head].map(
      (position) =>
        relativePositionToAbsolutePosition(
          sync.doc,
          sync.type,
          Y.createRelativePositionFromJSON(position),
          sync.binding.mapping,
        ),
    );
    return anchor == null || head == null ? [] : [{ person, anchor, head }];
  });
}

/** Asks for whom it is now, not for what was drawn last. */
export const othersIn = (state: EditorState): Placed[] => {
  const presence = presenceOf(state);
  return presence ? placesOf(state, presence) : [];
};

const presenceOf = (state: EditorState) =>
  key.get(state)?.spec.presence as Presence | undefined;

/** The page is one that others can have open, but there is no connection to them. */
export const isCutOff = (state: EditorState) =>
  presenceOf(state)?.isConnected() === false;

function draw(state: EditorState, presence: Presence): DecorationSet {
  const decorations: Decoration[] = [];
  for (const { person, anchor, head } of placesOf(state, presence)) {
    const end = state.doc.content.size;
    const [from, to] = [Math.min(anchor, head), Math.max(anchor, head)];
    decorations.push(
      Decoration.widget(Math.min(head, end), () => caret(person), {
        key: `${person.clientId} ${person.color} ${person.name}`,
        side: 10,
        ignoreSelection: true,
      }),
    );
    if (from < to) {
      decorations.push(
        Decoration.inline(from, Math.min(to, end), {
          class: "remote-selection",
          style: `--who: ${person.color}`,
        }),
      );
    }
  }
  return DecorationSet.create(state.doc, decorations);
}

/** A name that would reach over the right edge would let the page scroll sideways. */
function keepInside(view: EditorView) {
  const { right } = view.dom.getBoundingClientRect();
  for (const cursor of view.dom.querySelectorAll<HTMLElement>(
    ".remote-cursor",
  )) {
    const label = cursor.firstElementChild as HTMLElement;
    const { left } = cursor.getBoundingClientRect();
    cursor.toggleAttribute("data-end", left + label.offsetWidth > right);
  }
}

function connect(view: EditorView, presence: Presence) {
  const { awareness } = presence;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sent = "null";
  /** Reads the layout, so once before the next paint and not with every key. */
  let frame: number | undefined;

  const redraw = () => {
    timer ??= setTimeout(() => {
      timer = undefined;
      view.dispatch(view.state.tr.setMeta(key, true));
    });
  };
  const onAwareness = (changed: Record<string, number[]>) => {
    const ids = Object.values(changed).flat();
    if (ids.some((id) => id !== awareness.clientID)) redraw();
  };

  function publish() {
    const sync = ySyncPluginKey.getState(view.state);
    let cursor = null;
    if (view.hasFocus() && sync?.binding?.mapping.size) {
      const [anchor, head] = [
        view.state.selection.anchor,
        view.state.selection.head,
      ].map((position) =>
        absolutePositionToRelativePosition(
          position,
          sync.type,
          sync.binding.mapping,
        ),
      );
      cursor = { anchor, head };
    }
    const next = JSON.stringify(cursor);
    if (next === sent) return;
    sent = next;
    awareness.setLocalStateField("cursor", cursor);
  }

  awareness.on("change", onAwareness);
  const unsubscribe = presence.subscribe(redraw);
  view.dom.addEventListener("focusin", publish);
  view.dom.addEventListener("focusout", publish);
  redraw();
  return {
    update(_: EditorView, before: EditorState) {
      const { state } = view;
      if (key.getState(state) !== key.getState(before)) {
        frame ??= requestAnimationFrame(() => {
          frame = undefined;
          keepInside(view);
        });
      }
      if (state.doc === before.doc && state.selection.eq(before.selection)) {
        return;
      }
      publish();
    },
    destroy() {
      clearTimeout(timer);
      if (frame !== undefined) cancelAnimationFrame(frame);
      awareness.off("change", onAwareness);
      unsubscribe();
      view.dom.removeEventListener("focusin", publish);
      view.dom.removeEventListener("focusout", publish);
      awareness.setLocalStateField("cursor", null);
    },
  };
}

export const remoteCursorsPlugin = (presence: Presence) =>
  new Plugin<DecorationSet>({
    key,
    presence,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, set, _, state) {
        // Positions of others are looked up only when they or the page changed elsewhere.
        if (tr.getMeta(key) || tr.getMeta(ySyncPluginKey)?.isChangeOrigin) {
          return draw(state, presence);
        }
        return tr.docChanged ? set.map(tr.mapping, tr.doc) : set;
      },
    },
    props: { decorations: (state) => key.getState(state) },
    view: (view) => connect(view, presence),
  });

export const remoteCursors = (presence: Presence) =>
  Extension.create({
    name: "remoteCursors",
    addProseMirrorPlugins: () => [remoteCursorsPlugin(presence)],
  });
