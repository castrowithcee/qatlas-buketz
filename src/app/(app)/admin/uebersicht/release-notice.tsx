"use client";

import { useState } from "react";
import { Sheet } from "@/app/_ui/sheet";
import type { NewRelease } from "@/lib/releases";

/** Says that there is a newer Qatlas One and opens what it brings. The text of a release stays plain text. */
export function ReleaseNotice({ release }: { release: NewRelease }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="min-h-target text-fg inline-flex items-center text-left underline"
        onClick={() => setOpen(true)}
      >
        {release.version} ist verfügbar
      </button>
      {open && (
        <Sheet
          title={`Version ${release.version}`}
          onClose={() => setOpen(false)}
        >
          {release.notes.length > 0 && (
            <ul
              aria-label="Neuerungen"
              className="flex list-disc flex-col gap-1 pl-5 text-sm break-words"
            >
              {release.notes.map((note, index) => (
                <li key={index} lang="en">
                  {note}
                </li>
              ))}
            </ul>
          )}
          <p className="text-sm">
            <strong>Nächster Schritt:</strong> Sichere die Instanz, hol das neue
            Image und starte sie neu.
          </p>
        </Sheet>
      )}
    </>
  );
}
