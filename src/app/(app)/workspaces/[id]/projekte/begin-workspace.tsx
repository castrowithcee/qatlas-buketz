"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/app/_ui/button";
import { NO_ANSWER } from "@/app/_ui/button-run";
import { EmptyState } from "@/app/_ui/empty-state";
import { Notice } from "@/app/_ui/form";
import { pollUntil } from "@/app/_ui/poll";
import { useFocusAfter } from "@/app/_ui/use-focus-after";
import {
  readWorkspaceSet,
  SET_WORDS,
  WorkspaceSetChoice,
} from "@/app/_ui/workspace-set-choice";
import type {
  WorkspaceBegin,
  WorkspaceBeginFailure,
} from "@/lib/workspaces/begin-rules";
import { beginWorkspaceAction, isBeginOverAction } from "./begin-actions";

const FAILED: Record<WorkspaceBeginFailure, string> = {
  templates_off:
    "Alle Vorlagen dafür sind ausgeschaltet. In den Einstellungen unter „Vorlagen“ schaltest du sie wieder ein.",
  internal: "Beim Anlegen ist ein Fehler passiert. Versuche es erneut.",
};

/** An owner chooses here what an empty workspace begins with, and sees that the worker is still making it. */
export function BeginWorkspace({
  workspaceId,
  begin,
}: {
  workspaceId: string;
  begin: WorkspaceBegin;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const hasChosen = useRef(false);
  const box = useRef<HTMLDivElement>(null);
  const isPending = begin.status === "pending";
  useFocusAfter();

  useEffect(() => {
    if (!isPending) return;
    // The button that was just pressed is gone.
    if (hasChosen.current) box.current?.focus();
    const stop = new AbortController();
    void pollUntil(
      async () => (await isBeginOverAction(workspaceId)) || null,
      stop.signal,
    );
    return () => stop.abort();
  }, [isPending, workspaceId]);

  async function choose(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    hasChosen.current = true;
    setBusy(true);
    setError(
      await beginWorkspaceAction(
        workspaceId,
        readWorkspaceSet(new FormData(event.currentTarget)),
      ).catch(() => NO_ANSWER),
    );
    setBusy(false);
  }

  return (
    <div ref={box} tabIndex={-1} className="outline-none">
      <p role="status" className="sr-only">
        {isPending ? "Der Workspace wird eingerichtet." : ""}
      </p>
      {begin.status === "pending" ? (
        <EmptyState title="Der Workspace wird eingerichtet">
          „{SET_WORDS[begin.set].label}“ entsteht gerade und erscheint hier von
          selbst. Du kannst die Seite so lange verlassen.
        </EmptyState>
      ) : (
        <EmptyState
          title="Womit fangt ihr an?"
          action={
            <form
              onSubmit={choose}
              className="flex w-full min-w-0 flex-col items-start gap-4"
            >
              {begin.status === "failed" && (
                <Notice tone="error">
                  „{SET_WORDS[begin.set].label}“ wurde nicht angelegt.{" "}
                  {FAILED[begin.reason]}
                </Notice>
              )}
              <WorkspaceSetChoice
                preset={begin.status === "failed" ? begin.set : "company"}
              />
              {error && <Notice tone="error">{error}</Notice>}
              {/* Not disabled while it waits: that would lose the focus. */}
              <Button type="submit" look="primary" aria-busy={busy}>
                {begin.status === "failed" ? "Erneut versuchen" : "Beginnen"}
              </Button>
            </form>
          }
        >
          Hier ist noch nichts. Wähle, was du vorfinden willst. Nur Owner sehen
          diese Auswahl.
        </EmptyState>
      )}
    </div>
  );
}
