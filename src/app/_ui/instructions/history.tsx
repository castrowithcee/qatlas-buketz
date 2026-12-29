"use client";

import { useState, useTransition } from "react";
import type { DiffBlock } from "@/lib/diff";
import { Button } from "../button";
import { DiffHunk } from "../diff-hunk";
import { Notice } from "../form";
import { OlderButton } from "../older-button";
import { RestoreDisclosure } from "../restore-disclosure";
import { useOlder } from "../use-older";
import {
  compareVersionsAction,
  loadVersionsAction,
  restoreVersionAction,
} from "./actions";
import type { InstructionsView, VersionRows } from "./view";

const FAILED =
  "Das Laden ist fehlgeschlagen. Lade die Seite neu und versuche es erneut.";

/** The earlier texts, each to compare with the current one and to restore. */
export function InstructionsHistory({
  view: { target, version, changeDenied },
  versions,
}: {
  view: InstructionsView;
  versions: VersionRows;
}) {
  const list = useOlder(versions, (after) => loadVersionsAction(target, after));
  /** `against`: the current version at that time, a later one closes the comparison. */
  const [shown, setShown] = useState<{
    number: number;
    against: number;
    blocks: DiffBlock[] | null;
  } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const open = shown?.against === version ? shown : null;

  function compare(number: number) {
    setMessage(null);
    if (open?.number === number) return setShown(null);
    start(async () => {
      const blocks = await compareVersionsAction(target, number, version).catch(
        () => null,
      );
      start(() => setShown({ number, against: version, blocks }));
    });
  }

  function restore(number: number) {
    setMessage(null);
    start(async () => {
      const refused = await restoreVersionAction(target, number, version).catch(
        () => "Der Server hat nicht geantwortet. Versuche es erneut.",
      );
      start(() => {
        setMessage(refused);
        if (!refused) setShown(null);
      });
    });
  }

  return (
    <details className="border-line rounded-box border px-3">
      <summary className="min-h-target cursor-pointer content-center font-medium">
        Frühere Fassungen
      </summary>
      <div className="flex flex-col gap-3 pb-3">
        {message && <Notice tone="error">{message}</Notice>}
        <ul aria-label="Fassungen" className="divide-line divide-y">
          {list.items.map((row) => (
            <li key={row.id} className="flex flex-col gap-2 py-2 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 wrap-anywhere">
                  <span className="font-semibold">Fassung {row.number}</span>
                  {` · ${row.author} · ${row.createdAt}`}
                </span>
                {row.number === version ? (
                  <span className="text-muted">Aktuell</span>
                ) : (
                  <Button
                    onClick={() => compare(row.number)}
                    disabled={busy}
                    aria-expanded={open?.number === row.number}
                    aria-label={`Fassung ${row.number} vergleichen`}
                  >
                    Vergleichen
                  </Button>
                )}
              </div>
              {open?.number === row.number &&
                (open.blocks === null ? (
                  <Notice tone="error">{FAILED}</Notice>
                ) : (
                  <>
                    <p className="text-muted">
                      Verglichen mit der aktuellen Fassung. Neues ist
                      unterstrichen, Entferntes durchgestrichen.
                    </p>
                    {open.blocks.length === 0 && (
                      <p>Am Text hat sich nichts geändert.</p>
                    )}
                    <ol
                      aria-label="Unterschiede"
                      className="flex flex-col gap-2"
                    >
                      {open.blocks.map((block, index) => (
                        <DiffHunk
                          key={index}
                          block={block}
                          heading={`Geändert ab Zeile ${block.newStart}`}
                        />
                      ))}
                    </ol>
                    {changeDenied === null && (
                      <RestoreDisclosure label={`Fassung ${row.number}`}>
                        <div className="flex flex-col items-start gap-2 pb-3">
                          <p>
                            Die Anweisungen bekommen wieder den Text dieser
                            Fassung. Der jetzige Stand bleibt als Fassung
                            erhalten.
                          </p>
                          <Button
                            look="primary"
                            disabled={busy}
                            onClick={() => restore(row.number)}
                          >
                            Fassung wiederherstellen
                          </Button>
                        </div>
                      </RestoreDisclosure>
                    )}
                  </>
                ))}
            </li>
          ))}
        </ul>
        <OlderButton list={list}>Ältere Fassungen laden</OlderButton>
      </div>
    </details>
  );
}
