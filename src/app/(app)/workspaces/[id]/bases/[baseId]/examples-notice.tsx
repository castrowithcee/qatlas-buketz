"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { Button } from "@/app/_ui/button";
import { Icon } from "@/app/_ui/icons";
import { focusLock, NOTICE } from "@/app/_ui/lock";
import { offerUndo } from "@/app/_ui/undo";
import { NO_ANSWER } from "../../projekte/[projectId]/aufgaben/detail/use-send";

/** Deletes the examples or keeps them, and says what came of it. */
export type EndExamples = (
  deletes: boolean,
) => Promise<{ ok: boolean; message: string }>;

/** Says that a base from a template has example entries, for who may delete them. */
export function ExamplesNotice({ end }: { end: EndExamples }) {
  const [isBusy, startTransition] = useTransition();
  /** What was chosen last. */
  const [deletes, setDeletes] = useState<boolean>();
  const wasUsed = useRef(false);
  // It goes once that is done, and the focus with it.
  useEffect(
    () => () => {
      if (wasUsed.current) focusLock();
    },
    [],
  );

  function choose(next: boolean) {
    if (isBusy) return;
    wasUsed.current = true;
    setDeletes(next);
    startTransition(async () => {
      const answer = await end(next).catch(() => ({
        ok: false,
        message: NO_ANSWER,
      }));
      offerUndo({ text: answer.message, failed: !answer.ok });
    });
  }
  return (
    <div className={`${NOTICE} items-center`}>
      <Icon name="info" />
      <p className="min-w-0 flex-1 basis-40">
        Diese Base enthält Beispieleinträge.
      </p>
      <div className="flex flex-wrap gap-2 noscript:hidden">
        <Button
          look="quiet"
          aria-busy={isBusy && deletes === false}
          onClick={() => choose(false)}
        >
          Beispiele behalten
        </Button>
        <Button
          aria-busy={isBusy && deletes === true}
          onClick={() => choose(true)}
        >
          Beispiele entfernen
        </Button>
      </div>
    </div>
  );
}
