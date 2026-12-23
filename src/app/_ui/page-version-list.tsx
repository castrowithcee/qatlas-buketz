"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { PageVersion } from "@/lib/pages";
import { Button, buttonClass } from "./button";
import { OlderButton } from "./older-button";
import { olderVersionsAction } from "./page-version-actions";
import { VersionMeta, versionName, versionTime } from "./page-version-meta";
import { useOlder } from "./use-older";

type Part = { items: PageVersion[]; next: number | null };

const asList = ({ items, next }: Part) => ({
  items: items.map((version) => ({ id: String(version.number), version })),
  next: next === null ? null : String(next),
});

/** The versions of a page, the newest first. Two of them can be chosen to be compared. */
export function PageVersionList({
  pageId,
  path,
  first,
}: {
  pageId: string;
  /** Of the list itself, its versions lie below. */
  path: string;
  first: Part;
}) {
  const router = useRouter();
  const [shown, setShown] = useState(() => ({
    part: first,
    list: asList(first),
  }));
  // The same object as long as the server sends the same, as useOlder wants it.
  if (shown.part !== first) setShown({ part: first, list: asList(first) });
  const list = useOlder(shown.list, async (after) => {
    const older = await olderVersionsAction(pageId, Number(after));
    return older && asList(older);
  });
  const [chosen, setChosen] = useState<number[]>([]);
  const toggle = (number: number) =>
    setChosen((now) =>
      now.includes(number)
        ? now.filter((it) => it !== number)
        : [...now, number].slice(-2),
    );
  function compare() {
    const [older, newer] = [...chosen].sort((a, b) => a - b);
    router.push(`${path}/${newer}?von=${older}`);
  }
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 noscript:hidden">
        <Button onClick={compare} disabled={chosen.length !== 2}>
          Auswahl vergleichen
        </Button>
        <p aria-live="polite" className="text-muted text-sm">
          {chosen.length} von 2 Versionen gewählt
        </p>
      </div>
      <ol aria-label="Versionen" className="flex flex-col gap-2">
        {list.items.map(({ id, version }) => {
          const label = `${versionName(version)}, ${versionTime(version)}`;
          return (
            <li
              key={id}
              className="border-line rounded-box flex min-w-0 flex-col gap-2 border p-3"
            >
              <label className="min-h-target flex min-w-0 items-center gap-2 font-medium">
                <input
                  type="checkbox"
                  aria-label={`Zum Vergleich wählen: ${label}`}
                  checked={chosen.includes(version.number)}
                  onChange={() => toggle(version.number)}
                  className="accent-accent size-4 shrink-0 noscript:hidden"
                />
                <span className="min-w-0 wrap-anywhere">
                  {versionName(version)}
                </span>
              </label>
              <VersionMeta version={version} />
              <div className="flex flex-wrap gap-2">
                <Link
                  href={`${path}/${version.number}`}
                  aria-label={`Änderungen: ${label}`}
                  className={buttonClass()}
                >
                  Änderungen
                </Link>
                <Link
                  href={`${path}/${version.number}?ansicht=inhalt`}
                  aria-label={`Ansehen: ${label}`}
                  className={buttonClass()}
                >
                  Ansehen
                </Link>
              </div>
            </li>
          );
        })}
      </ol>
      <OlderButton list={list}>Ältere Versionen laden</OlderButton>
    </div>
  );
}
