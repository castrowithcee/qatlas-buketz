"use client";

import { useActionState, useState } from "react";
import { PAGE_TITLE_MAX_LENGTH } from "@/lib/pages/rules";
import type { ContentPlaceKind } from "@/lib/permissions";
import { Button } from "./button";
import { Field, Notice } from "./form";
import {
  restoreVersionAction,
  saveVersionAction,
} from "./page-version-actions";
import { RestoreDisclosure } from "./restore-disclosure";

export type PageAddress = {
  workspaceId: string;
  place: { kind: ContentPlaceKind; id: string };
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
  label,
  version,
  ...address
}: PageAddress & {
  /** Which of the two compared versions it is. */
  label: string;
  version: {
    number: number;
    name: string;
    /** Of the page as it was when this was opened. */
    revision: number;
    /** What the restoration does beside the content, in sentences. */
    changes: string[];
  };
}) {
  const [answer, action, busy] = useActionState(restoreVersionAction, null);
  // A refresh in the background must not move the base under what was seen, nor the version itself.
  const [seen] = useState(version);
  return (
    <div className="flex flex-col gap-2">
      {answer && (
        <Notice tone={answer.status === "done" ? "info" : "error"}>
          {answer.message}
        </Notice>
      )}
      <RestoreDisclosure label={label}>
        <form
          action={action}
          data-restore={seen.number}
          className="flex flex-col items-start gap-2 pb-3 text-sm"
        >
          <Address {...address} />
          <input type="hidden" name="number" value={seen.number} />
          <input
            type="hidden"
            name="revision"
            value={answer?.revision ?? seen.revision}
          />
          <p className="wrap-anywhere">
            Die Seite bekommt wieder den Inhalt dieser Fassung: {seen.name}. Der
            jetzige Stand bleibt als Fassung erhalten.
          </p>
          {seen.changes.map((change) => (
            <p key={change} className="wrap-anywhere">
              {change}
            </p>
          ))}
          <Button type="submit" look="primary" aria-busy={busy}>
            {busy ? "Wird wiederhergestellt…" : "Fassung wiederherstellen"}
          </Button>
        </form>
      </RestoreDisclosure>
    </div>
  );
}
