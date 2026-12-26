"use client";

import { useState, useTransition } from "react";
import type { FileVersion } from "@/lib/files/versions";
import { Actor } from "../actor";
import { Button } from "../button";
import { Notice } from "../form";
import { lastChangeDay } from "../last-change";
import { uploaderOf } from "./adder";
import { fileAction } from "./actions";

/** The versions of a file, with the way back to an earlier one for who may edit. */
export function VersionList({
  file,
  versions,
  canRestore,
}: {
  file: string;
  versions: FileVersion[];
  canRestore: boolean;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const current = versions.find(({ isCurrent }) => isCurrent);

  const restore = (number: number) =>
    start(async () => {
      setError(null);
      const answer = await fileAction({
        intent: "restoreVersion",
        id: file,
        number,
        version: current!.number,
      }).catch(() => null);
      if (answer?.status !== "done") {
        setError(
          answer?.status === "refused"
            ? answer.message
            : "Die Version konnte nicht wiederhergestellt werden.",
        );
      }
    });

  return (
    <div className="flex flex-col gap-2">
      {error && <Notice tone="error">{error}</Notice>}
      <ul aria-label="Versionen" className="divide-line flex flex-col divide-y">
        {versions.map((version) => (
          <li
            key={version.number}
            className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2"
          >
            <span
              className={`rounded-control flex min-h-6 min-w-6 items-center justify-center px-1 text-xs tabular-nums ${version.isCurrent ? "bg-active" : "bg-raise text-muted"}`}
            >
              <span className="sr-only">{`Version ${version.number}`}</span>
              <span aria-hidden>{version.number}</span>
            </span>
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="font-medium">
                {`${version.isCurrent ? "Aktuell, " : ""}${lastChangeDay({ on: version.on, at: version.at, by: null })}`}
              </span>
              {version.at !== null && (
                <Actor
                  actor={uploaderOf(
                    version.by,
                    version.byToken,
                    version.byGuest,
                  )}
                  prefix="von "
                />
              )}
            </div>
            {canRestore && current && !version.isCurrent && (
              <Button
                look="quiet"
                icon="restore"
                disabled={busy}
                aria-label={`Version ${version.number} wiederherstellen`}
                onClick={() => restore(version.number)}
              >
                Wiederherstellen
              </Button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
