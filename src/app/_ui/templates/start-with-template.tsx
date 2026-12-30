"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "../button";
import { NO_ANSWER } from "../button-run";
import { useOwnPlaces } from "../own-places";
import { reloadPlace } from "../page-tree-store";
import { createFromTemplateAction } from "./actions";
import { TemplatePicker } from "./picker";

export type StartWith = {
  workspaceId: string;
  placeId: string;
  pageId: string;
};

/**
 * Below the text of an empty page. Nothing for a guest. The window stays when somebody else begins to
 * write, and says then why nothing is taken over.
 */
export function StartWithTemplate({
  workspaceId,
  placeId,
  pageId,
  isEmpty,
}: StartWith & { isEmpty: boolean }) {
  const [isOpen, setOpen] = useState(false);
  const isTaken = useRef(false);
  // The button goes with the first content, so the focus goes into the text.
  useEffect(() => {
    if (isEmpty || isOpen || !isTaken.current) return;
    isTaken.current = false;
    document
      .querySelector<HTMLElement>('.ProseMirror[contenteditable="true"]')
      ?.focus({ preventScroll: true });
  }, [isEmpty, isOpen]);
  if (!useOwnPlaces().templates.has(workspaceId)) return null;

  async function use(templateId: string) {
    const answer = await createFromTemplateAction(templateId, {
      pageId,
    }).catch(() => ({ status: "refused" as const, message: NO_ANSWER }));
    if (answer.status === "refused") return answer.message;
    isTaken.current = true;
    setOpen(false);
    reloadPlace(placeId);
    return null;
  }

  return (
    <>
      {isEmpty && (
        <Button
          look="quiet"
          icon="template"
          aria-haspopup="dialog"
          className="start-with-template self-start"
          onClick={() => setOpen(true)}
        >
          Mit Vorlage beginnen
        </Button>
      )}
      {isOpen && (
        <TemplatePicker
          workspaceId={workspaceId}
          kind="page"
          title="Mit Vorlage beginnen"
          confirm="Übernehmen"
          onUse={use}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
