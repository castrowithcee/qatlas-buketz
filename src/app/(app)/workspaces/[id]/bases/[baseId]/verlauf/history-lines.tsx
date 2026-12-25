"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { Avatar } from "@/app/_ui/actor";
import { Button } from "@/app/_ui/button";
import { dayName, dayOf, timeOf } from "@/app/_ui/history/history-list";
import { OlderButton } from "@/app/_ui/older-button";
import { useOlder } from "@/app/_ui/use-older";
import { baseEntryPath } from "@/lib/auth/routes";
import type {
  BaseHistoryChange,
  BaseHistoryLine,
  BaseUndoTarget,
} from "@/lib/bases";
import { lineChangesAction, olderLinesAction } from "./actions";
import { ChangeFields } from "./change-fields";
import type { AskedFilter } from "./filter";
import { lineText, momentText, whoActed } from "./text";
import { UndoSheet } from "./undo";

type Place = {
  workspaceId: string;
  baseId: string;
  canUndo: boolean;
};

/** The lines of the history of a base by day, the last one first. */
export function HistoryLines({
  first,
  filter,
  now,
  ...place
}: Place & {
  first: { items: BaseHistoryLine[]; next: string | null };
  filter: AskedFilter;
  /** When the server rendered the page. */
  now: string;
}) {
  const list = useOlder(first, (after) =>
    olderLinesAction(place.baseId, filter, after),
  );
  const root = useRef<HTMLDivElement>(null);
  const before = useRef<number | null>(null);
  useEffect(() => {
    if (before.current === null || list.items.length <= before.current) return;
    const id = list.items[before.current]!.id;
    before.current = null;
    root.current!.querySelector<HTMLElement>(`[data-line="${id}"]`)?.focus();
  }, [list.items]);

  const days: { name: string; lines: BaseHistoryLine[] }[] = [];
  for (const line of list.items) {
    const name = dayName(line.endedAt, now);
    if (days.at(-1)?.name === name) days.at(-1)!.lines.push(line);
    else days.push({ name, lines: [line] });
  }
  return (
    <div ref={root} className="flex flex-col gap-4">
      {days.map(({ name, lines }) => (
        <section key={name} aria-label={name}>
          <h3 className="pb-1 text-sm font-[650]">{name}</h3>
          <ol>
            {lines.map((line) => (
              <Line key={line.id} line={line} {...place} />
            ))}
          </ol>
        </section>
      ))}
      <OlderButton
        list={{
          ...list,
          loadOlder: () => {
            before.current = list.items.length;
            void list.loadOlder();
          },
        }}
      >
        Ältere Einträge laden
      </OlderButton>
    </div>
  );
}

const timeRange = ({ startedAt, endedAt }: BaseHistoryLine) => {
  if (dayOf(startedAt) !== dayOf(endedAt)) {
    return `${momentText(startedAt)} bis ${momentText(endedAt)}`;
  }
  const [from, to] = [timeOf(startedAt), timeOf(endedAt)];
  return from === to ? to : `${from} bis ${to}`;
};

const undoneText = ({ actor, at }: BaseHistoryLine["undoneBy"][number]) =>
  `${whoActed(actor)} am ${momentText(at)}`;

function Line({ line, ...place }: Place & { line: BaseHistoryLine }) {
  const [isOpen, setOpen] = useState(false);
  const [target, setTarget] = useState<BaseUndoTarget | null>(null);
  const item = useRef<HTMLLIElement>(null);
  const panel = useId();
  const { actor, kind, tables, undoneBy } = line;
  const whole = undoneBy.find(({ operationId }) => operationId === null);
  const parts = undoneBy.filter(({ operationId }) => operationId !== null);
  const canUndo = place.canUndo && kind !== "conversion";

  function close() {
    setTarget(null);
    // What opened the sheet may be gone with the change.
    setTimeout(() => {
      if (document.activeElement === document.body) item.current?.focus();
    });
  }
  return (
    <li
      ref={item}
      tabIndex={-1}
      data-line={line.id}
      className="border-rule grid grid-cols-[1.375rem_minmax(0,1fr)] gap-x-3 border-t py-3"
    >
      <Avatar
        name={actor.account?.name ?? "?"}
        id={actor.account?.id}
        agent={actor.type === "agent"}
      />
      <div className="flex min-w-0 flex-col gap-1 wrap-anywhere">
        <p>
          <span className="font-semibold">{whoActed(actor)}</span>{" "}
          {lineText(line)}
        </p>
        <p className="text-muted text-[0.8125rem]">
          {tables.map(({ name }) => name).join(", ")}
          {tables.length > 0 && " · "}
          <time dateTime={line.endedAt}>{timeRange(line)}</time>
          {line.operations > 1 && ` · ${line.operations} Vorgänge`}
        </p>
        {whole && (
          <p className="text-[0.8125rem]">
            Zurückgenommen von {undoneText(whole)}
          </p>
        )}
        {!whole && parts.length > 0 && (
          <p className="text-[0.8125rem]">
            Teilweise zurückgenommen von {undoneText(parts.at(-1)!)}
          </p>
        )}
        {place.canUndo && kind === "conversion" && (
          <p className="text-muted text-[0.8125rem]">
            Eine Umwandlung lässt sich nicht zurücknehmen. Du kannst das Feld
            erneut umwandeln.
          </p>
        )}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Button
            look="quiet"
            aria-expanded={isOpen}
            aria-controls={panel}
            className="-ml-3"
            onClick={() => setOpen(!isOpen)}
          >
            {isOpen ? "Einzelheiten ausblenden" : "Einzelheiten zeigen"}
          </Button>
          {canUndo && (
            <Button onClick={() => setTarget({ lineId: line.id })}>
              Zurücknehmen
            </Button>
          )}
        </div>
        <div id={panel} hidden={!isOpen}>
          <Opened isOpen={isOpen}>
            <Changes
              line={line}
              {...place}
              canUndo={canUndo}
              onUndo={(operationId) =>
                setTarget({ lineId: line.id, operationId })
              }
            />
          </Opened>
        </div>
      </div>
      {target && (
        <UndoSheet baseId={place.baseId} target={target} onClose={close} />
      )}
    </li>
  );
}

/** Renders from the first opening on, and keeps what it loaded while closed. */
function Opened({
  isOpen,
  children,
}: {
  isOpen: boolean;
  children: React.ReactNode;
}) {
  const [opened, setOpened] = useState(isOpen);
  if (isOpen && !opened) setOpened(true);
  return opened ? children : null;
}

type Loaded = { items: BaseHistoryChange[]; next: string | null };

const KIND_LABELS = {
  created: "angelegt",
  changed: "geändert",
  deleted: "gelöscht",
  restored: "zurückgeholt",
  discarded: "angelegt und wieder gelöscht",
} as const;

function Changes({
  line,
  workspaceId,
  baseId,
  canUndo,
  onUndo,
}: Place & {
  line: BaseHistoryLine;
  onUndo: (operationId: string) => void;
}) {
  const [loaded, setLoaded] = useState<Loaded>({ items: [], next: null });
  const [state, setState] = useState<"busy" | "failed" | "done">("busy");
  const list = useRef<HTMLDivElement>(null);
  const focusAt = useRef<number | null>(null);

  async function load(after: string | null) {
    setState("busy");
    const page = await lineChangesAction(baseId, line.id, after).catch(
      () => null,
    );
    if (!page) return setState("failed");
    setLoaded((now) => ({
      items: after === null ? page.items : [...now.items, ...page.items],
      next: page.next,
    }));
    setState("done");
  }
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void load(null);
  });
  useEffect(() => {
    if (focusAt.current === null || loaded.items.length <= focusAt.current) {
      return;
    }
    list
      .current!.querySelectorAll<HTMLElement>("[data-change]")
      [focusAt.current]?.focus();
    focusAt.current = null;
  }, [loaded]);

  const groups: BaseHistoryChange[][] = [];
  for (const change of loaded.items) {
    const last = groups.at(-1);
    if (last?.[0]!.operationId === change.operationId) last.push(change);
    else groups.push([change]);
  }
  return (
    <div
      ref={list}
      className="bg-raise rounded-box mt-1 flex flex-col gap-3 p-3 text-sm"
    >
      {groups.map((group, index) => {
        const { operationId, at } = group[0]!;
        const back = line.undoneBy.find(
          (undone) => undone.operationId === operationId,
        );
        return (
          // Operations at the same time can take turns.
          <div key={`${operationId} ${index}`} className="flex flex-col gap-2">
            {line.operations > 1 && (
              <div className="flex flex-wrap items-center gap-2">
                <h4 className="font-[650]">Vorgang um {timeOf(at)}</h4>
                {back && <span>Zurückgenommen von {undoneText(back)}</span>}
                {canUndo && (
                  <Button
                    aria-label={`Vorgang um ${timeOf(at)} zurücknehmen`}
                    onClick={() => onUndo(operationId)}
                  >
                    Zurücknehmen
                  </Button>
                )}
              </div>
            )}
            <ul className="flex flex-col gap-3">
              {group.map((change) => {
                const { entry } = change;
                const table = line.tables.find(
                  ({ id }) => id === entry.tableId,
                );
                const name = entry.name ?? "Ohne Namen";
                return (
                  <li
                    key={entry.id}
                    data-change
                    tabIndex={-1}
                    className="flex flex-col gap-1"
                  >
                    <p>
                      {entry.deleted ? (
                        <span className="font-semibold">{name}</span>
                      ) : (
                        <Link
                          href={baseEntryPath(
                            workspaceId,
                            baseId,
                            entry.tableId,
                            entry.id,
                          )}
                          prefetch={false}
                          className="min-h-target inline-flex min-w-0 items-center font-semibold underline"
                        >
                          {name}
                        </Link>
                      )}{" "}
                      <span className="text-muted">
                        {KIND_LABELS[change.kind]}
                        {line.tables.length > 1 && table && ` in ${table.name}`}
                      </span>
                    </p>
                    <ChangeFields baseId={baseId} change={change} />
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
      {state === "busy" && <p role="status">Lädt.</p>}
      {state === "failed" && (
        <p role="alert">
          Das Laden ist fehlgeschlagen.{" "}
          <button
            type="button"
            className="min-h-target underline"
            onClick={() => void load(loaded.next)}
          >
            Erneut versuchen
          </button>
        </p>
      )}
      {state === "done" && loaded.items.length === 0 && (
        <p>Dazu gibt es keine Einzelheiten.</p>
      )}
      {loaded.next !== null && state !== "failed" && (
        <Button
          disabled={state === "busy"}
          className="self-start"
          onClick={() => {
            focusAt.current = loaded.items.length;
            void load(loaded.next);
          }}
        >
          Weitere Änderungen laden
        </Button>
      )}
    </div>
  );
}
