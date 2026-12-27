"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { trashActions } from "@/app/(app)/papierkorb/trash-actions";
import { Button, buttonClass } from "@/app/_ui/button";
import { Notice } from "@/app/_ui/form";
import { OlderButton } from "@/app/_ui/older-button";
import { TRASH_KINDS } from "@/app/_ui/search/address";
import type { ShownHit } from "@/app/_ui/search/hit";
import { useRestore } from "@/app/_ui/search/restore";
import { useOlder } from "@/app/_ui/use-older";
import { loadContents, restoreContents } from "./actions";
import type { LineContent } from "./data";
import { RESULT_TEXTS, type RestoreOutcome } from "./results";
import type { ContentView } from "./rows";

export function ContentList({
  items,
  action,
}: {
  items: (ContentView & { id?: string })[];
  /** What stands beside a content, and the hit of its row. */
  action?: (index: number) => { node: ReactNode; hit?: string };
}) {
  return (
    <ul aria-label="Betroffene Inhalte" className="divide-line divide-y">
      {items.map((item, index) => {
        const beside = action?.(index);
        const line = /\n/.test(`${item.change?.before}${item.change?.after}`)
          ? "block"
          : "";
        return (
          <li
            key={item.id ?? index}
            data-hit={beside?.hit}
            tabIndex={beside?.hit ? -1 : undefined}
            className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2"
          >
            <span className="min-w-0 flex-1 basis-40 wrap-anywhere">
              <b className="block font-medium">{item.name}</b>
              <span className="text-muted text-[0.8125rem]">
                {item.notes.join(", ")}
              </span>
              {item.change && (
                <span className="block whitespace-pre-line">
                  <del className={`text-muted mr-2 ${line}`}>
                    <span className="sr-only">Vorher: </span>
                    {item.change.before}
                  </del>
                  <ins className={`no-underline ${line}`}>
                    <span className="sr-only">Nachher: </span>
                    {item.change.after}
                  </ins>
                </span>
              )}
            </span>
            {beside?.node}
          </li>
        );
      })}
    </ul>
  );
}

type Contents = NonNullable<Awaited<ReturnType<typeof loadContents>>>;

type Line = {
  workspaceId: string;
  lineId: string;
  /** The trash with what this line deleted. */
  trashHref?: string;
};

type Result = RestoreOutcome & { key: string; name: string };

type Run = { busy: boolean; results: Result[]; total: number; failed?: true };

const NOTHING: Run = { busy: false, results: [], total: 0 };

/**
 * Restores everything of the line, page by page. First all of it is read, so that what comes back along with another
 * one is told as restored.
 */
async function restoreAll(
  { workspaceId, lineId }: Line,
  report: (run: Run) => void,
) {
  const pages: { after: string | null; items: LineContent[] }[] = [];
  let after: string | null = null;
  do {
    const page: Contents | null = await loadContents(
      workspaceId,
      lineId,
      after,
    ).catch(() => null);
    if (!page) return report({ ...NOTHING, failed: true });
    pages.push({ after, items: page.items });
    after = page.next;
  } while (after !== null);

  const total = pages
    .flatMap(({ items }) => items)
    .filter(({ trash }) => trash?.state === "open").length;
  const results: Result[] = [];
  report({ busy: true, results, total });
  for (const page of pages) {
    const outcomes = page.items.some(({ trash }) => trash?.state === "open")
      ? await restoreContents(workspaceId, lineId, page.after).catch(() => null)
      : [];
    if (!outcomes) {
      return report({ busy: false, results, total, failed: true });
    }
    page.items.forEach(({ id, name, trash }, index) => {
      if (!trash) return;
      const outcome =
        trash.state === "open"
          ? (outcomes.find((one) => one.index === index)?.outcome ?? {
              restored: true,
              text: RESULT_TEXTS.restored,
            })
          : { restored: false, text: RESULT_TEXTS[trash.state] };
      results.push({ key: id, name, ...outcome });
    });
    report({ busy: true, results: [...results], total });
  }
  report({ busy: false, results, total });
}

function RunResults({ run }: { run: Run }) {
  const restored = run.results.filter((one) => one.restored).length;
  return (
    <div className="flex flex-col gap-2">
      <p role="status">
        {run.busy
          ? `Wird wiederhergestellt … ${run.results.length > 0 ? `${restored} erledigt` : ""}`
          : run.results.length > 0
            ? `${restored} von ${run.results.length} wiederhergestellt.`
            : ""}
      </p>
      {run.failed && (
        <Notice tone="error">
          Es konnte nicht alles bearbeitet werden. Lade die Seite neu und prüfe,
          was noch im Papierkorb liegt.
        </Notice>
      )}
      {run.results.length > 0 && (
        <ul
          aria-label="Ergebnis je Inhalt"
          className="border-line rounded-box max-h-80 overflow-y-auto border p-2"
        >
          {run.results.map(({ key, name, restored, text }) => (
            <li key={key} className="py-1 wrap-anywhere">
              <b className="font-medium">{name}</b>:{" "}
              <span className={restored ? "text-muted" : "text-negative"}>
                {text}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function LineContents(line: Line) {
  const { workspaceId, lineId } = line;
  const [first, setFirst] = useState<Contents | null>();
  // Counts the restorations of this component: then the contents are read again.
  const [round, setRound] = useState(0);
  const [run, setRun] = useState(NOTHING);
  useEffect(() => {
    let current = true;
    loadContents(workspaceId, lineId, null)
      .catch(() => null)
      .then((page) => current && setFirst(page));
    return () => {
      current = false;
    };
  }, [workspaceId, lineId, round]);
  if (first === undefined) {
    return <p role="status">Inhalte werden geladen …</p>;
  }
  if (first === null) {
    return (
      <Notice tone="error">
        Die Inhalte konnten nicht geladen werden. Lade die Seite neu.
      </Notice>
    );
  }
  const reload = () => setRound((n) => n + 1);
  return (
    <>
      <RunResults run={run} />
      <Loaded
        // A list of its own for each reading, with what it has grown by.
        key={JSON.stringify(first.items.map(({ trash }) => trash?.state))}
        {...line}
        first={first}
        isBusy={run.busy}
        onAll={async () => {
          setRun({ ...NOTHING, busy: true });
          await restoreAll(line, setRun);
          reload();
        }}
        onOne={async (after, index, name) => {
          setRun({ ...NOTHING, busy: true });
          const outcomes = await restoreContents(
            workspaceId,
            lineId,
            after,
            index,
          ).catch(() => null);
          setRun({
            busy: false,
            total: 1,
            results: (outcomes ?? []).map(({ outcome }) => ({
              key: name,
              name,
              ...outcome,
            })),
            ...(!outcomes && { failed: true }),
          });
          reload();
        }}
      />
    </>
  );
}

const daysLeft = (hit: ShownHit) => {
  const days = hit.deletion!.daysLeft;
  return days === null ? "" : `Noch ${days} ${days === 1 ? "Tag" : "Tage"}`;
};

function Loaded({
  workspaceId,
  lineId,
  trashHref,
  first,
  isBusy,
  onAll,
  onOne,
}: Line & {
  first: Contents;
  isBusy: boolean;
  onAll: () => void;
  onOne: (after: string | null, index: number, name: string) => void;
}) {
  const list = useOlder(first, (after) =>
    loadContents(workspaceId, lineId, after),
  );
  const box = useRef<HTMLDivElement>(null);
  const hits = list.items.flatMap(({ trash }) =>
    trash?.state === "open" ? [trash.hit] : [],
  );
  const trash = useRestore(
    trashActions,
    // The same object may stand in a line twice.
    [...new Map(hits.map((hit) => [hit.id, hit])).values()],
    box,
  );
  const openCount = trash.items.length;
  // Of what is not loaded yet, the server has told whether anything can come back.
  const unseen = list.more && first.restorable === true;

  return (
    <div ref={box} className="flex flex-col gap-2">
      {trash.notice}
      <div className="flex flex-wrap gap-2">
        {(unseen || openCount > 1) && (
          <Button
            icon="restore"
            aria-disabled={isBusy}
            onClick={() => {
              if (!isBusy) onAll();
            }}
          >
            Alles wiederherstellen
          </Button>
        )}
        {trashHref && (unseen || openCount > 0) && (
          <Link
            className={buttonClass("quiet")}
            href={trashHref}
            prefetch={false}
          >
            Im Papierkorb ansehen
          </Link>
        )}
      </div>
      <ContentList
        items={list.items}
        action={(index) => {
          const { id, name, trash: state } = list.items[index]!;
          if (state?.state !== "open") return { node: null };
          const hit = trash.items.find((one) => one.id === state.hit.id);
          if (!hit) {
            return {
              node: (
                <span className="text-muted">Nicht mehr im Papierkorb</span>
              ),
            };
          }
          const [after, at] = id.split(" ");
          return {
            hit: hit.id,
            node: (
              <span className="flex flex-wrap items-center gap-2">
                <span className="text-muted text-[0.8125rem]">
                  {daysLeft(hit)}
                </span>
                {TRASH_KINDS[hit.kind] ? (
                  trash.actionsOf(hit, "row")
                ) : (
                  <Button
                    compact
                    icon="restore"
                    label={`Wiederherstellen: ${name}`}
                    aria-disabled={isBusy}
                    onClick={() => {
                      if (!isBusy) onOne(after || null, Number(at), name);
                    }}
                  >
                    Wiederherstellen
                  </Button>
                )}
              </span>
            ),
          };
        }}
      />
      <OlderButton list={list}>Weitere Inhalte laden</OlderButton>
      {trash.sheet}
    </div>
  );
}
