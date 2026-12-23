"use client";

import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import type { PageEditorProps } from "./editor/page-editor";
import { Notice } from "./form";

/** What of a page is shown: the HTML of the server, the editor, or nothing, because the page is gone. */
export type PageDisplay = "html" | "editor" | "nothing";

/** The content of a page. Who may edit it writes in it at once, everybody else reads the HTML. */
export function EditablePage({
  canEdit,
  children,
  ...page
}: {
  canEdit: boolean;
  accountId: string;
  placeId: string;
  pageId: string;
  /** The content as HTML, also as long as the editor cannot show it. */
  children: ReactNode;
}) {
  const [Editor, setEditor] = useState<ComponentType<PageEditorProps>>();
  const [hasFailed, setFailed] = useState(false);
  const [display, setDisplay] = useState<PageDisplay>("html");

  // Loaded only here, and by hand: a component of next/dynamic takes the page with it when that fails.
  useEffect(() => {
    if (!canEdit) return;
    let isGone = false;
    import("./editor/page-editor").then(
      ({ PageEditor }) => isGone || setEditor(() => PageEditor),
      () => isGone || setFailed(true),
    );
    return () => void (isGone = true);
  }, [canEdit]);

  return (
    <>
      {canEdit && hasFailed && (
        <Notice tone="error">
          Der Editor konnte nicht geladen werden. Du kannst die Seite lesen.
          Lade sie neu, um zu schreiben.
        </Notice>
      )}
      {!canEdit && Editor && (
        <p
          role="status"
          className="border-control rounded-box border p-3 text-sm"
        >
          Du darfst diese Seite nur noch lesen.
        </p>
      )}
      {canEdit && Editor && <Editor {...page} onDisplay={setDisplay} />}
      {display === "html" && children}
    </>
  );
}
