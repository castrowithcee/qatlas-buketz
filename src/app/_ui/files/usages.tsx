"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  fileUsagesAction,
  type FileUsages as Usages,
} from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/attachment-actions";
import { Button } from "@/app/_ui/button";
import { Notice } from "@/app/_ui/form";
import { InlineSign } from "@/app/_ui/symbol";

export const USAGE_NOUNS = {
  board: "Board",
  entry: "Eintrag",
  page: "Seite",
  task: "Aufgabe",
};

/** An entry can be without a name. */
export const usageTitle = (title: string) => title || "Ohne Namen";

/** Which tasks, entries, pages and boards use a file. Without `first` they load when it is shown. */
export function FileUsages({
  workspaceId,
  file,
  name,
  first = null,
}: {
  workspaceId: string;
  file: string;
  name: string;
  first?: Usages | null;
}) {
  const [usages, setUsages] = useState(first);
  const [state, setState] = useState<"loading" | "ready" | "failed">(
    first ? "ready" : "loading",
  );
  // What a refresh brings replaces the list only when it says something else.
  const [known, setKnown] = useState(JSON.stringify(first));
  if (first && JSON.stringify(first) !== known) {
    setKnown(JSON.stringify(first));
    setUsages(first);
  }
  const list = useRef<HTMLUListElement>(null);
  // The button for more goes with the last page, so the focus moves on to what it brought.
  const focusFrom = useRef<number | null>(null);
  useEffect(() => {
    if (focusFrom.current === null) return;
    // A board has no link.
    [...(list.current?.children ?? [])]
      .slice(focusFrom.current)
      .flatMap((item) => item.querySelector("a") ?? [])[0]
      ?.focus();
    focusFrom.current = null;
  }, [usages]);

  const page = (after: Usages["next"]) =>
    fileUsagesAction(workspaceId, file, after).catch(() => null);
  const asked = useRef(() => (first ? null : page(null)));
  useEffect(() => {
    let isShown = true;
    void asked.current()?.then((answer) => {
      if (!isShown) return;
      setUsages(answer);
      setState(answer ? "ready" : "failed");
    });
    return () => {
      isShown = false;
    };
  }, []);

  async function more(before: Usages) {
    if (state === "loading") return;
    setState("loading");
    const answer = await page(before.next);
    if (!answer) return setState("failed");
    focusFrom.current = before.items.length;
    setUsages({
      items: [...before.items, ...answer.items],
      hidden: before.hidden,
      next: answer.next,
    });
    setState("ready");
  }

  return (
    <div className="flex flex-col items-start gap-2">
      {state === "loading" && <Notice>Verwendungen werden geladen.</Notice>}
      {state === "failed" && (
        <Notice tone="error">
          Die Verwendungen konnten nicht geladen werden.
        </Notice>
      )}
      {usages && usages.items.length === 0 && !usages.hidden && (
        <p className="text-muted">Wird nirgends verwendet.</p>
      )}
      {usages && usages.items.length > 0 && (
        <ul
          ref={list}
          aria-label={`Verwendungen von „${name}“`}
          className="flex w-full flex-col gap-1"
        >
          {usages.items.map((usage) => (
            <li key={`${usage.kind} ${usage.id}`} className="break-words">
              <span className="text-muted">
                {`${USAGE_NOUNS[usage.kind]}: `}
              </span>
              {usage.symbol && (
                <InlineSign
                  kind={usage.kind === "board" ? "board" : "page"}
                  id={usage.id}
                  symbol={usage.symbol}
                />
              )}
              {usage.href ? (
                <Link
                  prefetch={false}
                  href={usage.href}
                  className="min-h-target inline-flex items-center underline"
                >
                  {usageTitle(usage.title)}
                </Link>
              ) : (
                usageTitle(usage.title)
              )}
              <span className="text-muted">{` (${usage.placeName})`}</span>
            </li>
          ))}
        </ul>
      )}
      {!!usages?.hidden && (
        <p className="text-muted">
          {usages.hidden === 1
            ? "1 weitere Stelle, die du nicht siehst."
            : `${usages.hidden} weitere Stellen, die du nicht siehst.`}
        </p>
      )}
      {usages?.next && (
        <Button look="quiet" onClick={() => void more(usages)}>
          Weitere Verwendungen laden
        </Button>
      )}
    </div>
  );
}
