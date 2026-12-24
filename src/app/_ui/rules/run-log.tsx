"use client";

import { useEffect, useState } from "react";
import { Icon } from "../icons";
import { OlderButton } from "../older-button";
import { Sheet } from "../sheet";
import { useOlder } from "../use-older";
import type { RunPage } from "./types";

type Load = (after: string | null) => Promise<RunPage | null>;

function Runs({
  first,
  load,
  hidden,
}: {
  first: RunPage;
  load: Load;
  hidden: string;
}) {
  const list = useOlder(first, load);
  return (
    <>
      {list.items.length === 0 ? (
        <p className="text-muted text-sm">Noch nicht ausgeführt.</p>
      ) : (
        <ul
          aria-label="Ausführungen"
          className="divide-line border-line divide-y border-y"
        >
          {list.items.map((run) => (
            <li key={run.id} className="flex flex-col gap-1 py-3 text-sm">
              <p className="flex flex-wrap justify-between gap-x-3">
                <span
                  className={`flex items-center gap-2 font-semibold ${run.failed ? "text-negative" : ""}`}
                >
                  {run.failed && <Icon name="warning" />}
                  {run.result}
                </span>
                <span className="text-muted">{run.time}</span>
              </p>
              {run.target ? (
                // A full load: the window would stay over what opens beside the page.
                <a
                  href={run.target.href}
                  className="min-h-target flex items-center wrap-anywhere underline"
                >
                  {run.target.title}
                </a>
              ) : (
                <p className="text-muted">{hidden}</p>
              )}
              {run.by && <p className="text-muted wrap-anywhere">{run.by}</p>}
              {run.reason && (
                <p className="text-muted wrap-anywhere">{run.reason}</p>
              )}
            </li>
          ))}
        </ul>
      )}
      <OlderButton list={list}>Ältere laden</OlderButton>
    </>
  );
}

export function RunLog({
  title,
  load,
  hidden,
  onClose,
}: {
  title: string;
  load: Load;
  /** In place of what set off a run and is not seen. */
  hidden: string;
  onClose: () => void;
}) {
  const [first, setFirst] = useState<RunPage | "failed" | null>(null);
  // Of one window, so the first page is asked for once.
  const [ask] = useState(() => load);
  useEffect(() => {
    let isOpen = true;
    ask(null)
      .catch(() => null)
      .then((page) => {
        if (isOpen) setFirst(page ?? "failed");
      });
    return () => {
      isOpen = false;
    };
  }, [ask]);
  return (
    <Sheet title="Protokoll" onClose={onClose}>
      <p className="text-sm wrap-anywhere">{title}</p>
      <p className="text-muted text-sm">Das Protokoll reicht 30 Tage zurück.</p>
      {first === null ? (
        <p role="status" className="text-sm">
          Wird geladen…
        </p>
      ) : first === "failed" ? (
        <p role="alert" className="text-sm">
          Das Protokoll lässt sich nicht laden.
        </p>
      ) : (
        <Runs first={first} load={load} hidden={hidden} />
      )}
    </Sheet>
  );
}
