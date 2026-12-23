"use client";

import { useActionState, useState } from "react";
import { PAGE_TITLE_MAX_LENGTH } from "@/lib/pages/rules";
import { Button } from "./button";
import { Field, Notice } from "./form";
import {
  restoreVersionAction,
  saveVersionAction,
} from "./page-version-actions";

export type PageAddress = {
  workspaceId: string;
  place: { kind: "project" | "teamspace"; id: string };
  pageId: string;
};

function Address({ workspaceId, place, pageId }: PageAddress) {
  return (
    <>
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name={`${place.kind}Id`} value={place.id} />
      <input type="hidden" name="pageId" value={pageId} />
    </>
  );
}

export function SaveVersionForm(address: PageAddress) {
  const [answer, action, busy] = useActionState(saveVersionAction, null);
  return (
    <form
      action={action}
      data-save-version
      className="flex flex-col items-start gap-2"
    >
      <Address {...address} />
      {answer && (
        <Notice tone={answer.status === "done" ? "info" : "error"}>
          {answer.message}
        </Notice>
      )}
      <Field
        label="Aktuellen Stand mit Namen sichern"
        name="name"
        autoComplete="off"
        required
        maxLength={PAGE_TITLE_MAX_LENGTH}
      />
      <Button type="submit" aria-busy={busy}>
        {busy ? "Wird gesichert…" : "Stand sichern"}
      </Button>
    </form>
  );
}

/** Asks before it restores. */
export function RestoreForm({
  number,
  revision,
  changes,
  ...address
}: PageAddress & {
  number: number;
  /** Of the page as it was when this was opened. */
  revision: number;
  /** What the restoration does beside the content, in sentences. */
  changes: string[];
}) {
  const [answer, action, busy] = useActionState(restoreVersionAction, null);
  // A refresh in the background must not move the base under what was seen.
  const [seen] = useState(revision);
  return (
    <div className="flex flex-col gap-2">
      {answer && (
        <Notice tone={answer.status === "done" ? "info" : "error"}>
          {answer.message}
        </Notice>
      )}
      <details className="border-line rounded-box border px-3">
        <summary className="min-h-target cursor-pointer content-center font-medium wrap-anywhere">
          Wiederherstellen…
        </summary>
        <form
          action={action}
          data-restore
          className="flex flex-col items-start gap-2 pb-3 text-sm"
        >
          <Address {...address} />
          <input type="hidden" name="number" value={number} />
          <input
            type="hidden"
            name="revision"
            value={answer?.revision ?? seen}
          />
          <p>
            Die Seite bekommt wieder den Inhalt dieser Version. Der jetzige
            Stand bleibt als Version erhalten.
          </p>
          {changes.map((change) => (
            <p key={change} className="wrap-anywhere">
              {change}
            </p>
          ))}
          <Button type="submit" look="primary" aria-busy={busy}>
            {busy ? "Wird wiederhergestellt…" : "Version wiederherstellen"}
          </Button>
        </form>
      </details>
    </div>
  );
}
