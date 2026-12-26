"use client";

import Link from "next/link";
import { DEFAULT_TIME_ZONE } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/values";
import { actorLabel, Avatar } from "../actor";
import { buttonClass } from "../button";
import { OlderButton } from "../older-button";
import { Disclosure } from "../section";
import { useOlder } from "../use-older";
import {
  bundlesOf,
  historyHref,
  isHidden,
  type HistoryEntry,
  type HistoryFilter,
  type HistoryPart,
} from "./items";

const dayFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: DEFAULT_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const timeFormat = new Intl.DateTimeFormat("de-DE", {
  timeStyle: "short",
  timeZone: DEFAULT_TIME_ZONE,
});
const headingFormat = (year?: "numeric") =>
  new Intl.DateTimeFormat("de-DE", {
    day: "numeric",
    month: "long",
    year,
    timeZone: "UTC",
  });
const inYear = headingFormat();
const withYear = headingFormat("numeric");

/** As YYYY-MM-DD. */
export const dayOf = (at: string) => dayFormat.format(new Date(at));
export const timeOf = (at: string | null) =>
  at === null ? "Zeitpunkt unbekannt" : timeFormat.format(new Date(at));

export function dayName(at: string | null, now: string): string {
  if (at === null) return "Früher";
  const day = dayOf(at);
  const today = dayOf(now);
  const noon = new Date(`${today}T12:00:00Z`);
  noon.setUTCDate(noon.getUTCDate() - 1);
  if (day === today) return "Heute";
  if (day === noon.toISOString().slice(0, 10)) return "Gestern";
  const format = day.slice(0, 4) === today.slice(0, 4) ? inYear : withYear;
  return format.format(new Date(`${day}T00:00:00Z`));
}

type Compare = {
  /** Of the history. */
  path: string;
  filter: HistoryFilter;
  /** The versions that somebody chose to compare. */
  compared: number[];
  /** Whether there are two versions at all. */
  canCompare: boolean;
};

/** Everything that was done, the newest first, with a way to compare what came about. */
export function HistoryList({
  first,
  load,
  now,
  dayHeading: Heading,
  ...compare
}: Compare & {
  first: HistoryPart;
  /** The part that begins after `next` of another one; null when it cannot be read. */
  load: (after: string) => Promise<HistoryPart | null>;
  /** When the server rendered the page, so that both sides speak of the same day. */
  now: string;
  dayHeading: "h2" | "h3";
}) {
  const list = useOlder(first, load);
  const days: { name: string; bundles: HistoryEntry[][] }[] = [];
  for (const bundle of bundlesOf(list.items, dayOf)) {
    const name = dayName(bundle[0]!.at, now);
    if (days.at(-1)?.name === name) days.at(-1)!.bundles.push(bundle);
    else days.push({ name, bundles: [bundle] });
  }
  const hidden = list.items.filter(isHidden).length;
  return (
    <div className="flex flex-col gap-4">
      {days.length === 0 && (
        <p className="text-muted">Dazu gibt es noch nichts.</p>
      )}
      {days.map(({ name, bundles }, index) => (
        <section key={`${name}-${index}`} aria-label={name}>
          <Heading className="pb-1 text-sm font-[650]">{name}</Heading>
          <ol>
            {bundles.map((bundle) => (
              // The oldest one: newer ones join in front while somebody reads.
              <Bundle
                key={bundle.at(-1)!.id}
                bundle={bundle}
                compare={compare}
              />
            ))}
          </ol>
        </section>
      ))}
      {hidden > 0 && (
        <p className="text-muted text-sm">
          {hidden === 1
            ? "1 Eintrag ist verborgen, weil er etwas betrifft, das du nicht sehen darfst."
            : `${hidden} Einträge sind verborgen, weil sie etwas betreffen, das du nicht sehen darfst.`}
        </p>
      )}
      <OlderButton list={list}>Ältere Einträge laden</OlderButton>
    </div>
  );
}

const summaryOf = (bundle: HistoryEntry[]) =>
  bundle.length === 1
    ? bundle[0]!.text
    : bundle[0]!.kind === "content"
      ? "hat den Inhalt bearbeitet"
      : `hat ${bundle.length} Angaben geändert`;

function Bundle({
  bundle,
  compare,
}: {
  bundle: HistoryEntry[];
  compare: Compare;
}) {
  const newest = bundle[0]!;
  const { actors } = newest;
  const agent = actors[0]?.type === "agent";
  const begin = timeOf(bundle.at(-1)!.at);
  const end = timeOf(newest.at);
  const summary = summaryOf(bundle);
  const version = bundle.find((entry) => entry.version !== undefined)?.version;
  const isCompared = bundle.some(
    (entry) =>
      entry.version !== undefined && compare.compared.includes(entry.version),
  );
  return (
    <li
      data-kind={newest.kind}
      className={`border-rule -mx-2 grid grid-cols-[1.375rem_minmax(0,1fr)] gap-x-3 gap-y-1 border-t px-2 py-3 @min-[24rem]:grid-cols-[1.375rem_minmax(0,1fr)_auto] ${isCompared ? "bg-raise" : ""}`}
    >
      <Avatar
        name={actors[0]?.account?.name ?? "?"}
        id={actors[0]?.account?.id}
        agent={agent}
      />
      <div className="flex min-w-0 flex-col gap-1 wrap-anywhere">
        <p>
          <span className="font-semibold">
            {actors.map(actorLabel).join(", ") || "Unbekannt"}
          </span>{" "}
          {actors.length > 1 ? summary.replace(/^hat /, "haben ") : summary}
        </p>
        {bundle.length === 1 && newest.note && (
          <p className="text-muted text-[0.8125rem]">{newest.note}</p>
        )}
        {newest.body}
        {bundle.length > 1 && (
          <Disclosure
            summaryClass="inline-flex text-muted hover:text-fg text-[0.8125rem]"
            summary={
              <>
                <span className="group-open:hidden">Einzeln zeigen</span>
                <span className="hidden group-open:inline">Zusammenfassen</span>
              </>
            }
          >
            <ul className="flex flex-col gap-2 pb-1 text-[0.8125rem]">
              {bundle.map((entry) => (
                <li key={entry.id} className="flex flex-col">
                  <span>
                    <span className="text-muted">{timeOf(entry.at)}</span>{" "}
                    {entry.text}
                  </span>
                  {entry.note && (
                    <span className="text-muted">{entry.note}</span>
                  )}
                  {entry.version !== undefined && (
                    <CompareLink
                      version={entry.version}
                      at={entry.at}
                      compare={compare}
                    />
                  )}
                </li>
              ))}
            </ul>
          </Disclosure>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 @max-[24rem]:col-start-2 @min-[24rem]:flex-col @min-[24rem]:items-end">
        <time
          dateTime={newest.at ?? undefined}
          className="text-muted text-[0.8125rem] whitespace-nowrap"
        >
          {begin === end ? end : `${begin} bis ${end}`}
        </time>
        {version !== undefined && (
          <CompareLink
            version={version}
            at={newest.at}
            compare={compare}
            isWhole
          />
        )}
      </div>
    </li>
  );
}

function CompareLink({
  version,
  at,
  compare: { path, filter, compared, canCompare },
  isWhole = false,
}: {
  version: number;
  at: string | null;
  compare: Compare;
  /** Of a whole bundle, not of one of its entries. */
  isWhole?: boolean;
}) {
  const label = canCompare ? "Vergleichen" : "Ansehen";
  return (
    <Link
      replace
      scroll={false}
      prefetch={false}
      href={historyHref(path, filter, { von: version })}
      aria-label={`${label}: Fassung, ${timeOf(at)}`}
      aria-current={compared.includes(version) ? "true" : undefined}
      className={
        isWhole
          ? `${buttonClass("quiet")} -mr-3 text-[0.8125rem] @max-[24rem]:-ml-3`
          : "min-h-target inline-flex items-center self-start underline"
      }
    >
      {label}
    </Link>
  );
}
