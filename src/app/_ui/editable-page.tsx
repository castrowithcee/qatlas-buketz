"use client";

import type { ContentPlaceKind } from "@/lib/permissions";
import { useState, type ReactNode } from "react";
import { Notice } from "./form";
import { useLazyComponent } from "./use-lazy-component";

/** What of a page is shown: the HTML of the server, the editor, or nothing, because the page is gone. */
export type PageDisplay = "html" | "editor" | "nothing";

const loadEditor = () =>
  import("./editor/page-editor").then(({ PageEditor }) => PageEditor);

/** The content of a page. Who may edit it writes in it at once, everybody else reads the HTML. */
export function EditablePage({
  canEdit,
  children,
  ...page
}: {
  canEdit: boolean;
  accountId: string;
  workspaceId: string;
  placeKind: ContentPlaceKind;
  placeId: string;
  pageId: string;
  maxFileBytes: number;
  /** The content as HTML, also as long as the editor cannot show it. */
  children: ReactNode;
}) {
  const { Component: Editor, hasFailed } = useLazyComponent(
    canEdit,
    loadEditor,
  );
  const [display, setDisplay] = useState<PageDisplay>("html");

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
