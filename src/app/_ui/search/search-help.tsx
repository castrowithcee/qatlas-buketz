"use client";

import { useState } from "react";
import { Button } from "../button";
import { Sheet } from "../sheet";

const EXAMPLES = [
  ["wein messe", "beide Begriffe"],
  ["riesling|silvaner", "einer davon"],
  ["!katalog", "ohne dieses Wort"],
  ["„neue Preise“", "genau diese Folge"],
  ["=Rückgabe", "genau dieses Wort, ohne andere Formen und Synonyme"],
  ["contains:gabe", "auch mitten in einem Wort"],
];

export function SearchHelp() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        look="quiet"
        className="shrink-0 text-[0.8125rem] font-normal!"
        onClick={() => setOpen(true)}
      >
        Genauer suchen
      </Button>
      {open && (
        <Sheet title="Genauer suchen" onClose={() => setOpen(false)}>
          <p className="text-muted">
            Ohne Zeichen findet die Suche auch andere Wortformen und Synonyme.
          </p>
          <dl className="flex flex-col gap-2">
            {EXAMPLES.map(([typed, found]) => (
              <div
                key={typed}
                className="flex flex-wrap items-baseline gap-x-3.5"
              >
                <dt className="basis-36">
                  <code className="bg-raise rounded-control px-1.5 text-[0.8125rem]">
                    {typed}
                  </code>
                </dt>
                <dd className="min-w-0 flex-1 basis-40">{found}</dd>
              </div>
            ))}
          </dl>
        </Sheet>
      )}
    </>
  );
}
