"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { controlClass } from "@/app/_ui/choice";
import { Notice } from "@/app/_ui/form";
import { Icon } from "@/app/_ui/icons";
import { Sheet } from "@/app/_ui/sheet";
import type { BaseEntry } from "@/lib/bases";
import type { LinkChoice, LinkChoices, LinkedTargets } from "@/lib/bases";
import { entryName } from "./entry-text";
import {
  createLinkTargetAction,
  loadLinksAction,
  saveLinksAction,
  searchLinksAction,
  type LinkPlace,
} from "./link-actions";
import { useSource } from "./source";

const NO_ANSWER =
  "Der Server hat nicht geantwortet. Prüfe die Verbindung und versuche es erneut.";
const WAIT = 250;
/** Stands for the option that makes a new target. */
const CREATE = "create";

const nameOf = ({ name }: { name: string | null }) => name ?? "Ohne Namen";
export const hiddenText = (hidden: number) =>
  `Keine Berechtigung: ${hidden.toLocaleString("de-DE")} ${hidden === 1 ? "Verknüpfung" : "Verknüpfungen"}`;

/** The window of one link field of one entry: what is chosen, a search and a way to create. */
export function FieldLinks({
  entry: opened,
  fieldId,
  typed = "",
  onClose,
}: {
  entry: BaseEntry;
  fieldId: string;
  /** What was typed to open the window. */
  typed?: string;
  onClose: () => void;
}) {
  const { place, fields, people, find, put } = useSource();
  const field = fields.find(({ id }) => id === fieldId);
  if (!field) return null;
  const entry = find(opened.id) ?? opened;
  const { workspaceId, baseId, tableId } = place;
  return (
    <LinksSheet
      title={field.name}
      subject={`${field.name} von „${entryName(entry, fields, people)}“`}
      at={{ workspaceId, baseId, tableId, fieldId }}
      entryId={entry.id}
      typed={typed}
      onSaved={put}
      onClose={onClose}
    />
  );
}

function LinksSheet({
  title,
  subject,
  at,
  entryId,
  typed,
  onSaved,
  onClose,
}: {
  title: string;
  subject: string;
  at: LinkPlace;
  entryId: string;
  typed: string;
  onSaved: (entry: BaseEntry) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [held, setHeld] = useState<LinkedTargets | null>(null);
  /** Listed first, so that nothing jumps or goes while it is chosen and released. */
  const [pinned, setPinned] = useState<LinkChoice[]>([]);
  const [query, setQuery] = useState(typed);
  const [found, setFound] = useState<(LinkChoices & { query: string }) | null>(
    null,
  );
  const [active, setActive] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const asked = useRef(0);

  async function load() {
    const answer = await loadLinksAction(at, entryId).catch(() => null);
    if (answer?.status !== "ok") {
      setError(answer?.message ?? NO_ANSWER);
      return null;
    }
    setHeld(answer);
    return answer;
  }
  useEffect(() => {
    let gone = false;
    void loadLinksAction(at, entryId)
      .catch(() => null)
      .then((answer) => {
        if (gone) return;
        if (answer?.status !== "ok") {
          setError(answer?.message ?? NO_ANSWER);
          return;
        }
        setHeld(answer);
        setPinned(answer.targets);
      });
    return () => {
      gone = true;
    };
    // Once, the window belongs to one field of one entry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const text = query.trim();
  const canSearch = held !== null && !held.closed;
  useEffect(() => {
    if (!canSearch) return;
    const number = ++asked.current;
    const timer = setTimeout(
      async () => {
        const answer = await searchLinksAction(at, text).catch(() => null);
        // Only the newest question counts.
        if (number !== asked.current) return;
        if (answer?.status === "ok") setFound({ ...answer, query: text });
        else setError(answer?.message ?? NO_ANSWER);
      },
      text ? WAIT : 0,
    );
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, canSearch]);

  const chosen = new Set(held?.targets.map((target) => target.id));
  const current = found?.query === text ? found : null;
  const low = text.toLowerCase();
  const matches = (one: LinkChoice) => nameOf(one).toLowerCase().includes(low);
  const rows = [
    ...new Map<string, LinkChoice>(
      (text
        ? [
            ...(current?.hits ?? []),
            ...pinned.filter(matches),
            ...(held?.targets ?? []).filter(matches),
          ]
        : [...pinned, ...(current?.hits ?? []), ...(held?.targets ?? [])]
      ).map((one) => [one.id, one]),
    ).values(),
  ];
  const isNew =
    text !== "" &&
    current !== null &&
    !rows.some((one) => nameOf(one).toLowerCase() === low);
  const canCreate = isNew && current.create?.allowed === true;
  const options = [
    ...rows.map((one) => one.id),
    ...(canCreate ? [CREATE] : []),
  ];
  const activeId =
    active && options.includes(active) ? active : (options[0] ?? null);
  const optionId = (key: string) => `${id}-${key}`;
  useEffect(() => {
    if (activeId) {
      document
        .getElementById(optionId(activeId))
        ?.scrollIntoView({ block: "nearest" });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  async function run(work: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    await work();
    busyRef.current = false;
    setBusy(false);
  }

  async function save(target: LinkChoice) {
    if (!held) return;
    const ids = held.targets.map((one) => one.id);
    const isChosen = ids.includes(target.id);
    const next = isChosen
      ? ids.filter((one) => one !== target.id)
      : held.multiple
        ? [...ids, target.id]
        : [target.id];
    const names = Object.fromEntries(
      [...rows, target].map((one) => [one.id, nameOf(one)]),
    );
    const answer = await saveLinksAction(at, entryId, next, ids, names).catch(
      () => null,
    );
    if (answer?.status !== "saved") {
      // The choice stays as the server has it, which may have changed.
      await load();
      setError(answer?.message ?? NO_ANSWER);
      return;
    }
    onSaved(answer.entry);
    if (!held.multiple && !isChosen) return onClose();
    await load();
    setSaid(`„${nameOf(target)}“ ${isChosen ? "gelöst" : "verknüpft"}.`);
  }

  function choose(key: string) {
    if (key === CREATE) {
      void run(async () => {
        const answer = await createLinkTargetAction(at, text).catch(() => null);
        if (answer?.status !== "created") {
          setError(answer?.message ?? NO_ANSWER);
          return;
        }
        const made = { id: answer.id, name: answer.name };
        setPinned((all) => [...all, made]);
        await save(made);
      });
      return;
    }
    const target = rows.find((one) => one.id === key);
    if (target) void run(() => save(target));
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    const step =
      event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step) {
      event.preventDefault();
      const index = activeId ? options.indexOf(activeId) + step : 0;
      setActive(
        options[Math.min(Math.max(index, 0), options.length - 1)] ?? null,
      );
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (activeId) choose(activeId);
    }
  }

  const look = (key: string) =>
    `min-h-target flex cursor-pointer items-center gap-2 rounded-control px-2 py-1 ${key === activeId ? "bg-active outline-2 -outline-offset-2 outline-current" : "hover:bg-hover"}`;

  return (
    <Sheet title={title} onClose={onClose}>
      <p className="text-muted text-sm wrap-anywhere">{subject}</p>
      {error && <Notice tone="error">{error}</Notice>}
      {!held && !error && <Notice>Wird geladen…</Notice>}
      {held && held.hidden > 0 && (
        <p className="text-muted text-sm">{hiddenText(held.hidden)}</p>
      )}
      {held?.closed && held.hidden === 0 && (
        <p className="text-muted text-sm">
          Keine Berechtigung für das Ziel dieses Felds.
        </p>
      )}
      {!held?.closed && (
        <>
          <input
            data-autofocus
            role="combobox"
            aria-label="Suchen"
            aria-expanded="true"
            aria-controls={`${id}-list`}
            aria-activedescendant={activeId ? optionId(activeId) : undefined}
            aria-autocomplete="list"
            autoComplete="off"
            placeholder="Suchen…"
            className={controlClass}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(null);
              setError(null);
            }}
            onKeyDown={onKeyDown}
          />
          <ul
            id={`${id}-list`}
            role="listbox"
            aria-label={title}
            aria-multiselectable={held?.multiple}
            aria-busy={busy}
            // The focus stays in the search, whose keys do the same.
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              const key = (event.target as Element).closest<HTMLElement>(
                "[data-key]",
              )?.dataset.key;
              if (!key) return;
              setActive(key);
              choose(key);
            }}
            className="flex max-h-[45dvh] min-h-0 flex-col overflow-y-auto text-sm"
          >
            {rows.map((one) => (
              <li
                key={one.id}
                id={optionId(one.id)}
                data-key={one.id}
                role="option"
                aria-selected={chosen.has(one.id)}
                className={look(one.id)}
              >
                <span className="flex w-4 shrink-0">
                  {chosen.has(one.id) && (
                    <Icon name="check" className="size-4" />
                  )}
                </span>
                <span className="min-w-0 flex-1 wrap-anywhere">
                  {nameOf(one)}
                </span>
                {one.hint && (
                  <span className="text-muted text-xs wrap-anywhere">
                    {one.hint}
                  </span>
                )}
              </li>
            ))}
            {canCreate && (
              <li
                id={optionId(CREATE)}
                data-key={CREATE}
                role="option"
                aria-selected={false}
                className={look(CREATE)}
              >
                <Icon name="plus" className="size-4 shrink-0" />
                <span className="min-w-0 wrap-anywhere">„{text}“ anlegen</span>
              </li>
            )}
          </ul>
          <p role="status" className="sr-only">
            {said ||
              (current
                ? `${rows.length} ${rows.length === 1 ? "Ergebnis" : "Ergebnisse"}`
                : "")}
          </p>
          {!current && <p className="text-muted text-sm">Wird gesucht…</p>}
          {current && rows.length === 0 && !canCreate && (
            <p className="text-muted text-sm">Nichts gefunden.</p>
          )}
          {current?.more && (
            <p className="text-muted text-sm">
              Es gibt weitere Treffer. Grenze die Suche ein.
            </p>
          )}
          {isNew && current.create?.allowed === false && (
            <p className="text-muted text-sm">
              „{text}“ lässt sich hier nicht anlegen. {current.create.reason}
            </p>
          )}
        </>
      )}
    </Sheet>
  );
}
