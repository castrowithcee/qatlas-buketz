"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { DispensableFile, KeptFile } from "@/lib/files/dispensable";
import {
  FILE_MOVE_MAX_ITEMS,
  QUIET_DAYS,
  type DispensableList,
} from "@/lib/files/rules";
import { Button, buttonClass } from "../button";
import { Check } from "../choice";
import { EmptyState } from "../empty-state";
import { Notice } from "../form";
import { Icon } from "../icons";
import { PagePath } from "../page-path";
import { Sheet } from "../sheet";
import { TabNav } from "../tab-nav";
import {
  deleteVersionsAction,
  trashCleanupAction,
  type CleanupAnswer,
} from "./cleanup-actions";
import { CLEANUP_LISTS } from "./cleanup-lists";
import { CleanupUses, USE_NOUNS, type ShownUses } from "./cleanup-uses";
import { iconOf } from "./content-type";
import { fileSize } from "./size";
import { usageTitle } from "./usages";

export type CleanupRow = Omit<DispensableFile, "uses"> & {
  uses: ShownUses;
  href: string;
};

const NO_ANSWER = "Keine Antwort. Prüfe die Verbindung und versuche es erneut.";
/** Said every time, whether or not it matters: nothing may tell whether there is something. */
const PERSONAL =
  "Verwendungen in persönlichen Bereichen anderer werden aus Datenschutzgründen nicht berücksichtigt und nicht angezeigt.";

const EMPTY: Record<DispensableList, string> = {
  unused: "Hier liegt keine Datei, die nirgends verwendet wird.",
  archived: "Hier liegt keine Datei, die nur an Archiviertem hängt.",
  not_opened: "Hier liegt keine Datei, die lange niemand geöffnet hat.",
  old_versions: "Hier liegt keine Datei mit früheren Versionen.",
};

const counted = (count: number, one: string, many: string) =>
  `${count.toLocaleString("de-DE")} ${count === 1 ? one : many}`;
const files = (count: number) => counted(count, "Datei", "Dateien");
const versions = (count: number) =>
  counted(count, "alte Version", "alte Versionen");

const day = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString("de-DE", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "UTC",
  });

function opened({ opens, lastOpenedOn }: CleanupRow, since: string) {
  if (opens === 0) return `keine Aufrufe seit dem ${day(since)} bekannt`;
  const often = `${opens.toLocaleString("de-DE")} Mal angesehen`;
  return lastOpenedOn ? `${often}, zuletzt am ${day(lastOpenedOn)}` : often;
}

function laterDay(date: string, days: number) {
  const later = new Date(`${date}T00:00:00Z`);
  later.setUTCDate(later.getUTCDate() + days);
  return day(later.toISOString().slice(0, 10));
}

const total = (rows: CleanupRow[], field: "size" | "oldSize") =>
  rows.reduce((sum, row) => sum + row[field], 0);

/** What a kept file is still needed by, in one phrase. */
function neededBy(uses: KeptFile["uses"]) {
  const named = uses?.items.map(
    ({ kind, title }) => `${USE_NOUNS[kind]} „${usageTitle(title)}“`,
  );
  if (!named?.length) return "an Stellen, die hier nicht genannt werden";
  const more = uses!.more + uses!.hidden + (uses!.elsewhere ? 1 : 0);
  return `in ${named.join(", ")}${more > 0 ? " und an weiteren Stellen" : ""}`;
}

const KEPT: Record<KeptFile["reason"], (uses: KeptFile["uses"]) => string> = {
  not_found: () => "gibt es nicht mehr, oder du siehst sie nicht",
  forbidden: () => "dafür fehlt dir die Berechtigung",
  archived: () => "liegt in einer archivierten Base",
  elsewhere: () => "ist gerade an einen anderen Ort gekommen",
  used: (uses) => `wird inzwischen verwendet ${neededBy(uses)}`,
  uses_changed: (uses) => `wird inzwischen anders verwendet ${neededBy(uses)}`,
};

type Result = { done: string; hasTrash: boolean; kept: string[] };

export function CleanupView({
  list,
  rows,
  summary,
  opensSince,
  listsSomething,
  keepsDays,
  withPlace,
  lists,
  filesHref,
  trashHref,
  more,
  next,
  start,
}: {
  list: DispensableList;
  rows: CleanupRow[];
  /** Of the whole list. */
  summary: { files: number; size: number };
  opensSince: string;
  /** Whether opens are counted long enough for `not_opened` to show something. */
  listsSomething: boolean;
  /** How long the trash keeps files. Null without an end, undefined when unknown. */
  keepsDays: number | null | undefined;
  withPlace: boolean;
  /** The addresses of the lists. */
  lists: Record<DispensableList, string>;
  filesHref: string;
  trashHref: string;
  more: string | null;
  next: string | null;
  start: string | null;
}) {
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  // The rows as they were shown when it was asked, so that nothing else is confirmed.
  const [asked, setAsked] = useState<CleanupRow[] | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const notice = useRef<HTMLDivElement>(null);
  // The button that opened the dialog goes with the selection, so the focus moves on to what happened.
  useEffect(() => {
    if (result) notice.current?.focus();
  }, [result]);

  const isVersions = list === "old_versions";
  const chosen = rows.filter(({ id }) => picked.has(id));
  const full = chosen.length >= FILE_MOVE_MAX_ITEMS;
  const selectable = rows.slice(0, FILE_MOVE_MAX_ITEMS);
  const all = selectable.length > 0 && chosen.length >= selectable.length;
  const size = total(chosen, isVersions ? "oldSize" : "size");

  function pick(id: string, on: boolean) {
    setPicked((before) => {
      const after = new Set(before);
      if (on) after.add(id);
      else after.delete(id);
      return after;
    });
  }

  function done(
    answer: Extract<CleanupAnswer, { status: "done" }>,
    sent: CleanupRow[],
  ) {
    const gone = new Set(answer.deleted.map(({ id }) => id));
    let text = "";
    if (isVersions) {
      const count = answer.deleted.reduce((n, it) => n + (it.versions ?? 0), 0);
      const freed = answer.deleted.reduce((n, it) => n + (it.size ?? 0), 0);
      if (count > 0) {
        text = `${versions(count)} gelöscht. ${fileSize(freed)} werden frei, sobald der Speicher aufgeräumt ist.`;
      }
    } else if (gone.size > 0) {
      const freed = total(
        sent.filter(({ id }) => gone.has(id)),
        "size",
      );
      text = `${files(gone.size)} in den Papierkorb gelegt. ${fileSize(freed)} wird frei, sobald der Papierkorb geleert ist.`;
    }
    setResult({
      done: text || "Nichts wurde gelöscht.",
      hasTrash: !isVersions && gone.size > 0,
      kept: answer.kept.map(({ id, reason, uses }) => {
        const name = sent.find((row) => row.id === id)?.name ?? "Eine Datei";
        return `„${name}“ bleibt: ${KEPT[reason](uses)}.`;
      }),
    });
    setPicked(new Set());
    setAsked(null);
  }

  return (
    <>
      <div className="border-rule @container border-b">
        <header className="flex min-h-12 flex-wrap items-center gap-1.5 px-1 py-1 md:px-6">
          <Link
            href={filesHref}
            aria-label="Zurück zu Dateien"
            data-edge-back
            className="text-muted rounded-control flex size-[44px] shrink-0 items-center justify-center md:hidden"
          >
            <Icon name="back" className="size-5" />
          </Link>
          <PagePath
            steps={[{ href: filesHref, name: "Dateien" }]}
            above="Übergeordnete Ordner"
          />
          <h1 className="min-w-0 font-[650] break-words">Aufräumen</h1>
          {chosen.length > 0 && (
            <Button
              look="danger"
              icon="trash"
              className="ml-auto"
              onClick={() => {
                setResult(null);
                setAsked(chosen);
              }}
            >
              {isVersions
                ? `Alte Versionen löschen, ${fileSize(size)}`
                : `${chosen.length} löschen, ${fileSize(size)}`}
            </Button>
          )}
        </header>
      </div>
      <section
        aria-label={CLEANUP_LISTS.find(({ id }) => id === list)!.title}
        className="flex min-w-0 flex-col gap-3 p-4 pt-2 md:px-6"
      >
        <TabNav
          label="Listen zum Aufräumen"
          current={lists[list]}
          items={CLEANUP_LISTS.map(({ id, title }) => ({
            title,
            href: lists[id],
          }))}
        />
        <p className="text-muted text-sm">{PERSONAL}</p>
        {list === "not_opened" && (
          <p className="text-muted text-sm">
            {`Aufrufe werden erst seit dem ${day(opensSince)} gezählt. `}
            {listsSomething
              ? `Hier stehen Dateien, die seit ${QUIET_DAYS} Tagen niemand geöffnet, hochgeladen oder verschoben hat.`
              : `Die Liste zeigt ab ${QUIET_DAYS} Tagen danach etwas, also ab dem ${laterDay(opensSince, QUIET_DAYS)}.`}
          </p>
        )}
        <div
          ref={notice}
          tabIndex={-1}
          className="flex flex-col gap-1 wrap-anywhere empty:hidden"
        >
          {result && (
            <>
              <Notice>{result.done}</Notice>
              {result.kept.map((line) => (
                <p key={line} role="alert" className="text-sm">
                  {line}
                </p>
              ))}
              {result.hasTrash && (
                <Link
                  href={trashHref}
                  className="min-h-target inline-flex items-center self-start text-sm underline"
                >
                  Zum Papierkorb
                </Link>
              )}
            </>
          )}
        </div>
        {start && (
          <Link href={start} className={`${buttonClass()} self-start`}>
            Zum Anfang der Liste
          </Link>
        )}
        {rows.length === 0 ? (
          <EmptyState title="Nichts aufzuräumen">{EMPTY[list]}</EmptyState>
        ) : (
          <>
            <p className="text-sm font-semibold">
              {`${files(summary.files)}, ${fileSize(summary.size)}${isVersions ? " in alten Versionen" : ""}`}
            </p>
            <div>
              <Check
                checked={all}
                onChange={(event) =>
                  setPicked(
                    new Set(
                      event.target.checked
                        ? selectable.map(({ id }) => id)
                        : [],
                    ),
                  )
                }
              >
                Alle auswählen
              </Check>
              {rows.length > FILE_MOVE_MAX_ITEMS && (
                <p className="text-muted text-sm">
                  {`Höchstens ${FILE_MOVE_MAX_ITEMS} Dateien auf einmal.`}
                </p>
              )}
            </div>
            <ul aria-label="Dateien" className="flex min-w-0 flex-col">
              {rows.map((row) => (
                <li
                  key={row.id}
                  className="border-rule flex min-w-0 items-start gap-1 border-t py-1"
                >
                  <label className="min-h-target min-w-target flex shrink-0 items-center justify-center">
                    <input
                      type="checkbox"
                      aria-label={`${row.name} auswählen`}
                      className="accent-accent size-5 min-h-0 min-w-0"
                      checked={picked.has(row.id)}
                      disabled={full && !picked.has(row.id)}
                      onChange={(event) => pick(row.id, event.target.checked)}
                    />
                  </label>
                  <span className="min-h-target flex shrink-0 items-center">
                    <Icon
                      name={iconOf({
                        kind: "file",
                        contentType: row.contentType,
                      })}
                      className="text-muted size-4"
                    />
                  </span>
                  <div className="flex min-w-0 flex-1 flex-wrap items-start gap-x-3 pl-1.5">
                    <div className="text-muted min-w-0 flex-[1_1_12rem] text-sm wrap-anywhere">
                      <Link
                        prefetch={false}
                        href={row.href}
                        className="text-fg min-h-target flex items-center font-[550]"
                      >
                        {row.name}
                      </Link>
                      {withPlace && <p>{row.placeName}</p>}
                      <p>{opened(row, opensSince)}</p>
                      {isVersions && (
                        <p>{`${versions(row.oldVersions)}, ${fileSize(row.oldSize)}`}</p>
                      )}
                      {row.uses.state !== null && (
                        <CleanupUses uses={row.uses} />
                      )}
                    </div>
                    <p className="text-muted min-h-target ml-auto flex items-center text-sm whitespace-nowrap tabular-nums">
                      {fileSize(row.size)}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
        {(more ?? next) && (
          <Link
            href={(more ?? next)!}
            replace={more !== null}
            scroll={more === null}
            className={`${buttonClass()} self-start`}
          >
            {more ? "Weitere laden" : "Nächste Einträge zeigen"}
          </Link>
        )}
      </section>
      {asked && (
        <ConfirmCleanup
          rows={asked}
          isVersions={isVersions}
          keepsDays={keepsDays}
          onClose={() => setAsked(null)}
          onDone={done}
        />
      )}
    </>
  );
}

function ConfirmCleanup({
  rows,
  isVersions,
  keepsDays,
  onClose,
  onDone,
}: {
  rows: CleanupRow[];
  isVersions: boolean;
  keepsDays: number | null | undefined;
  onClose: () => void;
  onDone: (
    answer: Extract<CleanupAnswer, { status: "done" }>,
    sent: CleanupRow[],
  ) => void;
}) {
  const [withUsed, setWithUsed] = useState(false);
  const [error, setError] = useState<string>();
  const [isSending, setSending] = useState(false);
  const sending = useRef(false);
  const used = isVersions ? [] : rows.filter((row) => row.uses.state !== null);
  const going =
    isVersions || withUsed
      ? rows
      : rows.filter((row) => row.uses.state === null);

  async function send() {
    if (sending.current) return;
    sending.current = true;
    setSending(true);
    setError(undefined);
    try {
      const answer = isVersions
        ? await deleteVersionsAction({
            files: going.map(({ id, version }) => ({ id, version })),
          })
        : await trashCleanupAction({
            files: going.map(({ id, uses }) => ({
              id,
              usesState: uses.state,
            })),
          });
      if (answer.status === "done") return onDone(answer, going);
      setError(answer.message);
    } catch {
      setError(NO_ANSWER);
    }
    sending.current = false;
    setSending(false);
  }

  const kept =
    keepsDays === undefined
      ? "Dort lassen sie sich zurückholen."
      : keepsDays === null
        ? "Dort lassen sie sich ohne Frist zurückholen."
        : `Dort liegen sie ${counted(keepsDays, "Tag", "Tage")} und lassen sich so lange zurückholen.`;
  return (
    <Sheet
      title={isVersions ? "Alte Versionen löschen?" : "Dateien löschen?"}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button
            look="danger"
            disabled={isSending || going.length === 0}
            onClick={() => void send()}
          >
            {isVersions ? "Endgültig löschen" : `${going.length} löschen`}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm wrap-anywhere">
        {isVersions ? (
          <p>
            <strong>Alte Versionen sind endgültig weg.</strong>
            {` ${versions(rows.reduce((n, row) => n + row.oldVersions, 0))} von ${files(rows.length)} werden gelöscht, ${fileSize(total(rows, "oldSize"))}. Die aktuelle Version bleibt.`}
          </p>
        ) : (
          <p>
            {`${files(going.length)} ${going.length === 1 ? "kommt" : "kommen"} in den Papierkorb. ${kept}`}
          </p>
        )}
        {used.length > 0 && (
          <>
            <p>
              {used.length === 1
                ? "1 ausgewählte Datei wird verwendet und fehlt dort nach dem Löschen:"
                : `${used.length} ausgewählte Dateien werden verwendet und fehlen dort nach dem Löschen:`}
            </p>
            <ul
              aria-label="Verwendete Dateien"
              // Can be scrolled with the keyboard.
              tabIndex={0}
              className="text-muted flex max-h-48 flex-col gap-2 overflow-y-auto"
            >
              {used.map((row) => (
                <li key={row.id}>
                  <strong className="text-fg">{row.name}</strong>
                  <CleanupUses uses={row.uses} />
                </li>
              ))}
            </ul>
            <Check
              checked={withUsed}
              onChange={(event) => setWithUsed(event.target.checked)}
            >
              Verwendete Dateien trotzdem löschen
            </Check>
          </>
        )}
        <p className="text-muted">{PERSONAL}</p>
        {error && <Notice tone="error">{error}</Notice>}
      </div>
    </Sheet>
  );
}
