"use client";

import { useState, type ReactNode } from "react";
import type { PageEditorProps } from "./editor/page-editor";
import { Notice } from "./form";
import {
  StartWithTemplate,
  type StartWith,
} from "./templates/start-with-template";
import { useLazyComponent } from "./use-lazy-component";

/** What of a page is shown: the HTML of the server, the editor, or nothing, because the page is gone. */
export type PageDisplay = "html" | "editor" | "nothing";

const loadEditor = () =>
  import("./editor/page-editor").then(({ PageEditor }) => PageEditor);

/**
 * The content of a page. Who may edit it writes in it at once, everybody else reads the HTML. While a lock keeps the
 * account from it, the editor only shows it: it hears first when that ends.
 */
export function EditablePage({
  canEdit,
  startWith,
  children,
  ...page
}: Omit<PageEditorProps, "onDisplay" | "onEmptyChange"> & {
  canEdit: boolean;
  /** Offers a template below the editor as long as the page has no content. */
  startWith?: StartWith | false;
  /** The content as HTML, also as long as the editor cannot show it. */
  children: ReactNode;
}) {
  const { Component: Editor, hasFailed } = useLazyComponent(
    canEdit,
    loadEditor,
  );
  const [display, setDisplay] = useState<PageDisplay>("html");
  const [isEmpty, setEmpty] = useState(false);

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
      {canEdit && Editor && (
        <Editor {...page} onDisplay={setDisplay} onEmptyChange={setEmpty} />
      )}
      {startWith && (
        <StartWithTemplate
          {...startWith}
          isEmpty={display === "editor" && isEmpty}
        />
      )}
      {display === "html" && children}
    </>
  );
}
