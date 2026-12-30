"use client";

import Link from "next/link";
import {
  useEffect,
  useEffectEvent,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { Button } from "@/app/_ui/button";
import { Notice } from "@/app/_ui/form";
import { Icon } from "@/app/_ui/icons";
import {
  isPlainClick,
  ItemActions,
  ItemPage,
  ItemSheet,
} from "@/app/_ui/item-view";
import { UNAVAILABLE } from "@/app/_ui/own-text";
import type { BaseEntry } from "@/lib/bases";
import {
  EntryDescription,
  WaitContext,
  type ReadText,
} from "./entry-description";
import { EntryExtras } from "./entry-extras";
import { EntryHistoryLink } from "./entry-history-link";
import { OpenEntryMenu } from "./entry-menu";
import { NameHeading } from "./entry-names";
import { DeletedEntry, LostEntry } from "./entry-stand";
import type { EntrySteps } from "./entry-steps";
import { entryName } from "./entry-text";
import type { OpenedEntry } from "./entry-windows";
import { SourceContext, useSource } from "./source";
import type { EntryAddress } from "./use-entry-address";
import { ValueCell, ValueHost } from "./value-host";
import { WithoutAccountLine } from "./without-account-sign";

/**
 * The open entry of a table, whatever shows the others: as the account opens tasks, and as a whole page when
 * it was opened by its address.
 */
export function EntryItem({
  id,
  opened: { entry, state, version },
  address,
  steps,
  tableName,
  read,
  hasFailed,
}: {
  id: string;
  /** Without an entry only for one that is lost. */
  opened: Pick<OpenedEntry, "entry" | "state" | "version">;
  address: EntryAddress;
  steps: EntrySteps;
  tableName: string;
  /** Its description, when the page came with it. */
  read: ReadText | null;
  hasFailed: boolean;
}) {
  const { fields, people } = useSource();
  const name = entry ? entryName(entry, fields, people) : UNAVAILABLE;
  const frame = useRef<HTMLDivElement>(null);
  useStepKeys(steps.step, frame);

  const [start] = useState(id);
  const first = useRef(id);
  useLayoutEffect(() => {
    if (first.current === id) return;
    first.current = id;
    const { current } = frame;
    if (current!.closest("dialog")) current!.parentElement!.scrollTop = 0;
    else window.scrollTo({ top: 0 });
    // What had the focus went with the entry before.
    if (document.activeElement === document.body) {
      current!.focus({ preventScroll: true });
    }
  }, [id]);

  const head = (
    <Link
      href={address.view}
      prefetch={false}
      onClick={(event) => {
        if (!isPlainClick(event)) return;
        event.preventDefault();
        address.close();
      }}
      className="text-muted hover:text-fg min-h-target flex min-w-0 items-center gap-2 text-sm"
    >
      <Icon name="table" className="size-4 shrink-0" />
      <span className="line-clamp-2 min-w-0 wrap-anywhere">{tableName}</span>
    </Link>
  );
  const content = (
    <>
      <ItemActions isFirst>
        <StepButtons {...steps} />
      </ItemActions>
      <div
        ref={frame}
        tabIndex={-1}
        // A sheet in the middle of the window has the same height for each of them, or its buttons would move.
        className="flex min-w-0 flex-1 flex-col gap-4 focus:outline-none md:in-data-[open-as=sheet]:min-h-[calc(88dvh-4rem)]"
      >
        <p role="status" className="sr-only">
          {steps.message ?? (id === start ? "" : name)}
        </p>
        {steps.message && <Notice>{steps.message}</Notice>}
        {entry ? (
          <EntryDetail
            key={id}
            entry={entry}
            trash={state === "deleted" ? (version ?? null) : null}
            read={read}
            hasFailed={hasFailed}
          />
        ) : (
          <LostEntry key={id} id={id} />
        )}
      </div>
    </>
  );
  return address.isPage ? (
    <ItemPage view={address.view} inView={address} head={head}>
      {content}
    </ItemPage>
  ) : (
    <ItemSheet title={name} head={head} onClose={address.close}>
      {content}
    </ItemSheet>
  );
}

const STEPS = [
  { by: -1, can: "back", icon: "up", label: "Vorheriger Eintrag", key: "Up" },
  { by: 1, can: "on", icon: "down", label: "Nächster Eintrag", key: "Down" },
] as const;

function StepButtons({ step, canStep }: EntrySteps) {
  return (
    <span className="contents noscript:hidden">
      {STEPS.map(({ by, can, icon, label, key }) => (
        <Button
          key={by}
          look="quiet"
          icon={icon}
          label={label}
          data-tip={`${label} (Alt+${by < 0 ? "↑" : "↓"})`}
          aria-keyshortcuts={`Alt+Arrow${key}`}
          // Disabled for real it would lose the focus at the end of the way.
          aria-disabled={!canStep[can]}
          className="aria-disabled:opacity-60"
          onClick={() => void step(by)}
        />
      ))}
    </span>
  );
}

/** Alt with an arrow goes from entry to entry, but not out of a text, where it moves the cursor. */
function useStepKeys(
  step: EntrySteps["step"],
  frame: RefObject<HTMLElement | null>,
) {
  const go = useEffectEvent((by: 1 | -1) => void step(by));
  useEffect(() => {
    function listen(event: KeyboardEvent) {
      const { key, altKey, ctrlKey, metaKey, shiftKey, target } = event;
      const by = { ArrowUp: -1, ArrowDown: 1 }[key] as 1 | -1 | undefined;
      if (!by || !altKey || ctrlKey || metaKey || shiftKey) return;
      if (event.defaultPrevented || !(target instanceof Element)) return;
      if (target.closest("input, textarea, select, [contenteditable=true]")) {
        return;
      }
      const item = frame.current!.closest("[data-open-as]");
      const isWithin = target.closest("dialog, [data-open-as]") === item;
      if (!isWithin && target !== document.body) return;
      event.preventDefault();
      go(by);
    }
    document.addEventListener("keydown", listen);
    return () => document.removeEventListener("keydown", listen);
  }, [frame]);
}

function EntryDetail({
  entry,
  trash,
  read,
  hasFailed,
}: {
  entry: BaseEntry;
  /** The version to restore it from, null while it is there. */
  trash: number | null;
  read: ReadText | null;
  hasFailed: boolean;
}) {
  const source = useSource();
  const isDeleted = trash !== null;
  /** How many parts of the description are still being loaded. */
  const [waiting, setWaiting] = useState(0);
  const wait = useCallback(
    (by: 1 | -1) => setWaiting((count) => count + by),
    [],
  );
  // A deleted one is only read, like one without the right to edit.
  const shown = useMemo(
    () => (isDeleted ? { ...source, canEdit: false } : source),
    [source, isDeleted],
  );
  return (
    <SourceContext value={shown}>
      {isDeleted && <DeletedEntry id={entry.id} version={trash} />}
      <ValueHost entryId={entry.id}>
        <article className="item-wide:grid item-wide:grid-cols-[minmax(0,1fr)_18.5rem] item-wide:grid-rows-[auto_1fr] item-wide:gap-x-11 flex min-w-0 flex-1 flex-col gap-4">
          <header className="flex min-w-0 flex-col gap-2">
            <NameHeading entry={entry} />
            <WithoutAccountLine entry={entry} />
            {!isDeleted && <EntryHistoryLink entryId={entry.id} />}
            {!isDeleted && <OpenEntryMenu entry={entry} />}
          </header>
          {source.fields.length > 1 && (
            <ul
              aria-label="Felder"
              className="item-wide:border-line item-wide:rounded-content item-wide:col-start-2 item-wide:row-span-2 item-wide:row-start-1 item-wide:self-start item-wide:border item-wide:px-4 item-wide:py-2 flex min-w-0 flex-col"
            >
              {source.fields.slice(1).map((field) => (
                <li key={field.id} className="@container">
                  <ValueCell entry={entry} field={field} labelled />
                  {field.description !== "" && (
                    <p className="text-muted pb-1 text-xs wrap-anywhere whitespace-pre-wrap">
                      {field.description}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
          {/* A column of its own beside the values, otherwise only their neighbours. */}
          <div className="item-wide:col-start-1 item-wide:flex item-wide:min-w-0 item-wide:flex-col item-wide:gap-4 contents">
            <WaitContext value={wait}>
              <EntryDescription
                entry={entry}
                isLocked={isDeleted && source.canEdit}
                read={read}
                hasFailed={hasFailed}
              />
            </WaitContext>
            <EntryExtras
              entryId={entry.id}
              isDeleted={isDeleted}
              isSettled={waiting === 0}
            />
          </div>
        </article>
      </ValueHost>
    </SourceContext>
  );
}
