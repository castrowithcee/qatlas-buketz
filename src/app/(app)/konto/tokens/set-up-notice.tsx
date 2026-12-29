"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Notice } from "@/app/_ui/form";
import { loadSetUpAction, type SetUpEntry } from "./set-up-actions";

/** What goes on after these tokens end. It only informs and never holds up what it stands beside. */
export function SetUpNotice({ tokenIds }: { tokenIds: string[] }) {
  // Undefined while loading, null if it failed.
  const [entries, setEntries] = useState<SetUpEntry[] | null>();
  const key = tokenIds.join(",");
  useEffect(() => {
    if (!key) return;
    let open = true;
    loadSetUpAction(key.split(","))
      .catch(() => null)
      .then((result) => {
        if (open) setEntries(result);
      });
    return () => {
      open = false;
    };
  }, [key]);

  if (!key) return null;
  if (entries === undefined) {
    return (
      <p role="status" className="text-muted mt-3">
        Eingerichtete Webhooks und Regeln werden geladen …
      </p>
    );
  }
  if (entries === null) {
    return (
      <div className="mt-3">
        <Notice tone="error">
          Ob Webhooks und Regeln eingerichtet sind, konnte nicht geladen werden.
          Sie laufen nach dem Widerruf weiter.
        </Notice>
      </div>
    );
  }
  if (entries.length === 0) return null;
  return (
    <div className="mt-3 flex flex-col gap-2">
      <p>
        Eingerichtete Webhooks und Regeln ({entries.length}). Sie laufen nach
        dem Widerruf weiter, bis du sie an ihrem Ort ausschaltest oder löschst.
      </p>
      <ul
        aria-label="Eingerichtete Webhooks und Regeln"
        className="border-line rounded-box max-h-48 overflow-y-auto border px-3"
      >
        {entries.map((entry) => (
          <li key={entry.id} className="flex flex-col py-2">
            {entry.href ? (
              <Link href={entry.href} className="underline">
                {entry.title}
              </Link>
            ) : (
              <span>{entry.title}</span>
            )}
            <span className="text-muted">
              {entry.place}
              {!entry.active && " · Pausiert"}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
