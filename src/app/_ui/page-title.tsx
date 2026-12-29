"use client";

import type { Editor } from "@tiptap/core";
import { useRef, useState } from "react";
import type { PagePlace } from "@/lib/pages";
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
  return saved.value.trim() || saved.confirmed;
}

/** Puts the cursor at the start of the text below, once it can be written in. */
function intoText(field: HTMLElement) {
  const text = field
    .closest("article")
    ?.querySelector<HTMLElement & { editor?: Editor }>(
      '.ProseMirror[contenteditable="true"]',
    );
  if (text?.editor) text.editor.commands.focus("start");
  else field.blur();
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
  const discard = () => {
    save.discard();
    previewTitle(pageId, save.confirmed);
  };
  return (
    <div className="flex flex-col gap-2">
      <TitleHeading
        ref={field}
        value={save.value}
        onFocus={() => setWriting(true)}
        onChange={(text) => {
          save.edit(text);
          previewTitle(pageId, text.trim() || save.confirmed);
        }}
        onLeave={(text) => {
          setWriting(false);
          const next = text.replace(/\s+/g, " ").trim();
          // Without a title nothing is stored and the old one stays.
          if (!next) return discard();
          if (next !== text) save.edit(next);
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
