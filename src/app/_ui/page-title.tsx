"use client";

import type { Editor } from "@tiptap/core";
import { useEffect, useRef, useState } from "react";
import type { PagePlace } from "@/lib/pages";
import { UNTITLED_PAGE } from "@/lib/pages/rules";
import { claimNewPage } from "./new-page";
import { renamePageTitleAction } from "./page-title-actions";
import { previewTitle, reloadPlace } from "./page-tree-store";
import { TitleHeading } from "./title-heading";
import { SaveBar } from "./save-state";
import { useSave, useSaved } from "./use-save";

type Shown = {
  accountId: string;
  pageId: string;
  title: string;
  version: number;
};

const keyOf = ({ accountId, pageId }: Shown) =>
  `${accountId}:page:${pageId}:title`;

/** The title as it is being written, for the path line. */
export function LivePageTitle(shown: Shown) {
  const { title: value, version } = shown;
  const saved = useSaved({ key: keyOf(shown), value, version });
  return saved.value.trim() || UNTITLED_PAGE;
}

/** How long the text below is waited for. */
const TEXT_MS = 10_000;
const waiting = new WeakSet<HTMLElement>();

/**
 * Puts the cursor at the start of the text below. Right after the page opens its editor may not be
 * ready: until then the title keeps the focus, and what is typed goes into the text afterwards.
 */
function intoText(field: HTMLElement) {
  if (waiting.has(field)) return;
  const article = field.closest("article")!;
  let typed = "";
  let hasLeft = false;
  function enter() {
    const editor = article.querySelector<HTMLElement & { editor?: Editor }>(
      '.ProseMirror[contenteditable="true"]',
    )?.editor;
    if (!editor) return false;
    // Whoever went elsewhere meanwhile stays there.
    if (!hasLeft) editor.commands.focus("start");
    if (typed) editor.view.dispatch(editor.state.tr.insertText(typed, 1));
    return true;
  }
  if (enter()) return;
  const hold = (event: InputEvent) => {
    if (!event.data) return;
    event.preventDefault();
    typed += event.data;
  };
  const leave = () => {
    hasLeft = true;
  };
  const stop = () => {
    waiting.delete(field);
    observer.disconnect();
    clearTimeout(timer);
    field.removeEventListener("beforeinput", hold);
    field.removeEventListener("blur", leave);
  };
  const observer = new MutationObserver(() => {
    if (enter()) stop();
  });
  const timer = setTimeout(() => {
    stop();
    if (typed) {
      // Without a text it stays in the title, so that nothing typed is lost.
      field.append(` ${typed}`);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }
    field.blur();
  }, TEXT_MS);
  waiting.add(field);
  field.addEventListener("beforeinput", hold);
  field.addEventListener("blur", leave);
  observer.observe(article, {
    subtree: true,
    childList: true,
    attributeFilter: ["contenteditable"],
  });
}

/** The title over the text of a page, saved when it is left. */
export function PageTitle({ place, ...shown }: Shown & { place: PagePlace }) {
  const { pageId, title, version } = shown;
  const field = useRef<HTMLHeadingElement>(null);
  const [isWriting, setWriting] = useState(false);
  const save = useSave<string>({
    key: keyOf(shown),
    value: title,
    version,
    async send(next, base) {
      const answer = await renamePageTitleAction({
        place: { kind: place.kind, id: place.id },
        pageId,
        title: next,
        base,
      });
      if (answer.status === "saved") reloadPlace(place.id);
      return answer;
    },
  });
  const write = (text: string) => {
    save.edit(text);
    previewTitle(pageId, text.trim() || UNTITLED_PAGE);
  };
  // The title of a page that was just asked for has the cursor.
  useEffect(() => {
    const typed = claimNewPage(pageId);
    if (typed === null) return;
    const heading = field.current!;
    heading.focus();
    if (!typed) return;
    heading.textContent = typed;
    window.getSelection()?.selectAllChildren(heading);
    window.getSelection()?.collapseToEnd();
    write(typed);
    // Only when the page arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageId]);
  const discard = () => {
    save.discard();
    previewTitle(pageId, save.confirmed);
  };
  return (
    <div className="flex flex-col gap-2">
      <TitleHeading
        ref={field}
        value={save.value}
        blank={UNTITLED_PAGE}
        onFocus={() => setWriting(true)}
        onChange={write}
        onLeave={(text) => {
          setWriting(false);
          const next = text.replace(/\s+/g, " ").trim() || UNTITLED_PAGE;
          if (next !== text) write(next);
          save.save();
        }}
        onJump={intoText}
      />
      {(save.state === "failed" ||
        (!isWriting && save.unsent && !save.sending)) && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            save.save();
          }}
        >
          <SaveBar
            save={save}
            trigger={field}
            onDiscard={discard}
            current={save.current}
            own={save.value}
          />
        </form>
      )}
    </div>
  );
}
