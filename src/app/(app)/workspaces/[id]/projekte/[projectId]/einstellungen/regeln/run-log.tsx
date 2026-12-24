"use client";

import { useEffect, useState } from "react";
import { Icon } from "@/app/_ui/icons";
import { OlderButton } from "@/app/_ui/older-button";
import { Sheet } from "@/app/_ui/sheet";
import { useOlder } from "@/app/_ui/use-older";
import { loadRunsAction } from "./actions";
import type { RunItem } from "./rule-data";

type Page = { items: RunItem[]; next: string | null };
type Of = { workspaceId: string; projectId: string; ruleId: string };

function Runs({ first, ...of }: Of & { first: Page }) {
  const list = useOlder(first, (after) =>
    loadRunsAction(of.workspaceId, of.projectId, of.ruleId, after),
  );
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
              {run.task ? (
                // A full load: the window would stay over a task that opens beside the page.
                <a
                  href={run.task.href}
                  className="min-h-target flex items-center wrap-anywhere underline"
                >
                  {run.task.title}
                </a>
              ) : (
                <p className="text-muted">Aufgabe nicht sichtbar</p>
              )}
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
  onClose,
  ...of
}: Of & { title: string; onClose: () => void }) {
  const [first, setFirst] = useState<Page | "failed" | null>(null);
  const { workspaceId, projectId, ruleId } = of;
  useEffect(() => {
    let isOpen = true;
    loadRunsAction(workspaceId, projectId, ruleId, null)
      .catch(() => null)
      .then((page) => {
        if (isOpen) setFirst(page ?? "failed");
      });
    return () => {
      isOpen = false;
    };
  }, [workspaceId, projectId, ruleId]);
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
        <Runs {...of} first={first} />
      )}
    </Sheet>
  );
}
