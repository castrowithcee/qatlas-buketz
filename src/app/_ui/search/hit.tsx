import Link from "next/link";
import type { MouseEvent, ReactNode } from "react";
import { ShortId } from "../short-id";
import {
  baseAppEntryPath,
  baseEntryPath,
  basePath,
  boardPath,
  chatMessagePath,
  chatThreadPath,
  commentPath,
  filePath,
  pagePath,
  personalPath,
  projectPath,
  sharedPagePath,
  taskPath,
  teamspacePath,
} from "@/lib/auth/routes";
import type { SearchHit } from "@/lib/search";
import type { SearchKind } from "@/lib/search/kinds";
import { Actor, actorLabel } from "../actor";
import { buttonClass } from "../button";
import { dayOf, timeOf } from "../chat/message-rows";
import { Chip } from "../chip";
import { Icon, type IconName } from "../icons";
import { knownAs } from "../page-loading/known-task";
import { InlineSign, SymbolTile, useShownSymbol } from "../symbol";
import { SHARED_NAME, utcDay } from "./address";
import { Marked } from "./marked";

/** What is shown of a hit, the same as the search of the API gives without `fields`. */
export type ShownHit = Omit<SearchHit, "labels" | "pageType" | "updatedAt">;

const KINDS: Record<
  SearchKind,
  { name: string; icon: IconName; isPlace?: boolean }
> = {
  task: { name: "Aufgabe", icon: "tasks" },
  comment: { name: "Kommentar", icon: "comment" },
  message: { name: "Nachricht", icon: "chat" },
  page: { name: "Seite", icon: "page" },
  board: { name: "Board", icon: "layers" },
  file: { name: "Datei", icon: "file" },
  project: { name: "Projekt", icon: "projects", isPlace: true },
  teamspace: { name: "Teamspace", icon: "knowledge", isPlace: true },
  base: { name: "Base", icon: "database", isPlace: true },
  personal: { name: "Persönlicher Bereich", icon: "lock", isPlace: true },
  base_table: { name: "Tabelle", icon: "table" },
  base_field: { name: "Feld", icon: "columns" },
  base_entry: { name: "Eintrag", icon: "text" },
  base_app: { name: "App", icon: "grid" },
};

/** Null for what is in the trash and for what has no page of its own. */
export function hitPath(hit: ShownHit): string | null {
  if (hit.deletion) return null;
  const { kind, id, parent, section } = hit;
  const { id: workspaceId } = hit.workspace;
  if (hit.message) {
    const { channel, threadId } = hit.message;
    return threadId
      ? chatThreadPath(workspaceId, channel.id, threadId, id)
      : chatMessagePath(workspaceId, channel.id, id);
  }
  const anchor = section ? `#${section.id}` : "";
  if (!hit.place) return sharedPagePath(workspaceId, id) + anchor;
  const place = { kind: hit.place.kind, id: hit.place.id };
  switch (kind) {
    case "task":
      return taskPath(workspaceId, place.id, id);
    case "comment":
      return parent && commentPath(workspaceId, place.id, parent.id, id);
    case "page":
      if (place.kind === "base") return null;
      return (
        pagePath(workspaceId, { kind: place.kind, id: place.id }, id) + anchor
      );
    case "board":
      if (place.kind === "base") return null;
      return boardPath(workspaceId, { kind: place.kind, id: place.id }, id);
    case "file":
      return filePath(workspaceId, place, id);
    case "project":
      return projectPath(workspaceId, id);
    case "teamspace":
      return teamspacePath(workspaceId, id);
    case "base":
      return basePath(workspaceId, id);
    case "personal":
      return personalPath(workspaceId, id);
    case "base_entry":
      return parent && baseEntryPath(workspaceId, place.id, parent.id, id);
    case "base_app":
      return baseAppEntryPath(workspaceId, place.id, id);
    // Has its path above.
    case "message":
    // Only found in the trash.
    case "base_table":
    case "base_field":
      return null;
  }
}

const thisYear = new Intl.DateTimeFormat("de-DE", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
const otherYear = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "medium",
  timeZone: "UTC",
});

/** Both YYYY-MM-DD in UTC. */
export function dayText(day: string, today: string): string {
  if (day === today) return "Heute";
  if (day === utcDay(Date.parse(today) - 86_400_000)) return "Gestern";
  const format = day.slice(0, 4) === today.slice(0, 4) ? thisYear : otherYear;
  return format.format(new Date(day));
}

/** Day and time of a message. today: YYYY-MM-DD. */
export const sentText = (at: string, today: string) =>
  `${dayText(dayOf(new Date(at)), today)}, ${timeOf(at)}`;
const whenText = ({ message, updatedOn }: ShownHit, today: string) =>
  message ? sentText(message.sentAt, today) : dayText(updatedOn, today);

/** Who wrote a message, whose title names them. */
export function authorOf({ person }: ShownHit): { name: string; id?: string } {
  if (!person || person.type === "import") return { name: "Gelöschtes Konto" };
  return { name: actorLabel(person), id: person.account?.id };
}

export function HitTitle({ hit }: { hit: ShownHit }) {
  if (hit.message) {
    const { kind, name } = hit.message.channel;
    const author = authorOf(hit).name;
    if (kind !== "direct") return `${author} in ${name}`;
    // The conversation is called like the other person.
    return author === name ? author : `${author} an ${name}`;
  }
  // An entry of a base may have no name.
  const title = (
    <Marked text={hit.title || "Ohne Namen"} matches={hit.titleMatches} />
  );
  const named = (
    <>
      <ShortId id={hit.shortId} />
      {title}
    </>
  );
  return hit.kind === "comment" ? <>Kommentar zu „{named}“</> : named;
}

export function HitIcon({ hit }: { hit: ShownHit }) {
  const { kind, id, title, symbol } = hit;
  const known = useShownSymbol(id) ?? symbol;
  if (
    known &&
    (kind === "page" ||
      kind === "project" ||
      kind === "teamspace" ||
      kind === "base" ||
      kind === "personal")
  ) {
    return (
      <SymbolTile kind={kind} id={id} name={title} symbol={known} size="list" />
    );
  }
  return (
    <span className="bg-raise text-muted group-data-selected:@min-[58rem]:bg-active flex size-8 shrink-0 items-center justify-center rounded-[0.5625rem]">
      <Icon name={KINDS[kind].icon} />
    </span>
  );
}

const CHANNELS = {
  open: "Channel",
  private: "Privater Channel",
  place: "Channel",
  direct: "Direktnachricht",
  agent: "Agent",
};

/** Where it is, as far as the account knows, from the workspace down to its table or the pages above it. */
export function pathText(hit: ShownHit, withWorkspace: boolean): string {
  const { message } = hit;
  return [
    ...(withWorkspace ? [hit.workspace.name] : []),
    ...(message
      ? [
          hit.place?.name ?? CHANNELS[message.channel.kind],
          ...(message.threadId ? ["Thread"] : []),
        ]
      : [
          KINDS[hit.kind].isPlace
            ? KINDS[hit.kind].name
            : (hit.place?.name ?? SHARED_NAME),
        ]),
    ...(hit.path ?? []).map(({ title }) => title),
  ].join(" / ");
}

/** The same with the symbol of the place. */
export function HitPath({
  hit,
  withWorkspace,
}: {
  hit: ShownHit;
  withWorkspace: boolean;
}) {
  const { kind, place } = hit;
  if (KINDS[kind].isPlace || !place) return pathText(hit, withWorkspace);
  return (
    <>
      <InlineSign kind={place.kind} id={place.id} className="size-3.5" />
      {pathText(hit, withWorkspace)}
    </>
  );
}

const URGENT_DAYS = 7;

/** How long it can still be restored. */
function DaysLeft({ days }: { days: number | null }) {
  if (days === null) return <Chip>Ohne Frist</Chip>;
  return (
    <Chip tone={days <= URGENT_DAYS ? "negative" : "neutral"}>
      {days === 1 ? "Letzter Tag" : `Noch ${days} Tage`}
    </Chip>
  );
}

function HitState({ hit }: { hit: ShownHit }) {
  if (hit.deletion) return <DaysLeft days={hit.deletion.daysLeft} />;
  return (hit.place ?? hit.message?.channel)?.archived ? (
    <Chip>Archiviert</Chip>
  ) : null;
}

const personText = ({ person }: ShownHit) =>
  person &&
  (person.type === "import"
    ? `${person.name} (importiert)`
    : actorLabel(person));

/** What came along into the trash. */
function belowText({ kind, deletion }: ShownHit): string | null {
  const count = deletion?.below ?? 0;
  if (count === 0) return null;
  const [one, many] =
    kind === "page"
      ? ["Unterseite", "Unterseiten"]
      : kind === "base_table"
        ? ["Eintrag", "Einträgen"]
        : ["Unteraufgabe", "Unteraufgaben"];
  return `mit ${count} ${count === 1 ? one : many}`;
}

const CONTENT = {
  pending: "Inhalt wird noch gelesen",
  unreadable: "Inhalt nicht lesbar",
  read: null,
};

export function HitFacts({
  hit,
  today,
  withWorkspace,
}: {
  hit: ShownHit;
  today: string;
  /** Whether there is more than one workspace to tell apart. */
  withWorkspace: boolean;
}) {
  const person = personText(hit);
  const facts = [
    <HitPath key="path" hit={hit} withWorkspace={withWorkspace} />,
    hit.section?.text,
    hit.deletion
      ? `Gelöscht${person ? ` von ${person}` : ""}, ${dayText(hit.updatedOn, today)}`
      : // The title says it already.
        !hit.message && person,
    belowText(hit),
    hit.contentState && CONTENT[hit.contentState],
  ];
  return (
    <span className="text-faint flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs leading-[1.125rem]">
      <HitState hit={hit} />
      {facts.map(
        (fact, at) =>
          fact && (
            <span key={at} className="min-w-0 wrap-anywhere">
              {fact}
            </span>
          ),
      )}
    </span>
  );
}

/**
 * Leads to the hit. What leads nowhere can still be reached with the arrow keys. An attribute for
 * those keys is up to the caller.
 */
export function HitLink({
  hit,
  children,
  ...rest
}: {
  hit: ShownHit;
  className?: string;
  "data-hit"?: string;
  tabIndex?: number;
  onClick?: (event: MouseEvent) => void;
  onFocus?: () => void;
  children: ReactNode;
}) {
  const path = hitPath(hit);
  if (!path) {
    return (
      <span tabIndex={-1} {...rest}>
        {children}
      </span>
    );
  }
  // Not prefetched: every letter typed would ask for a page of new ones.
  return (
    <Link
      href={path}
      prefetch={false}
      {...((hit.kind === "task" || hit.kind === "comment") &&
        knownAs({ title: hit.title, shortId: hit.shortId }))}
      {...rest}
    >
      {children}
    </Link>
  );
}

/** The element of a row in a list of hits. */
export function HitItem({
  selected,
  onSelect,
  children,
}: {
  /** The one that the preview shows. */
  selected: boolean;
  onSelect: () => void;
  children: ReactNode;
}) {
  return (
    <li
      data-selected={selected || undefined}
      onPointerMove={(event) => {
        if (event.pointerType === "mouse" && !selected) onSelect();
      }}
      className="rounded-box has-[[data-hit]:focus-visible]:outline-accent data-selected:@min-[58rem]:bg-raise group relative flex gap-3 px-2 py-2.5 has-[[data-hit]:focus-visible]:outline-2 has-[[data-hit]:focus-visible]:-outline-offset-2 md:scroll-mt-(--search-head)"
    >
      {children}
    </li>
  );
}

/** One row of a list of hits, the whole of it leads to the hit. */
export function HitRow({
  hit,
  today,
  withWorkspace,
  selected,
  onSelect,
  actions,
}: {
  hit: ShownHit;
  today: string;
  withWorkspace: boolean;
  /** The one that the preview shows. */
  selected: boolean;
  onSelect: () => void;
  /** Buttons of the row, such as those that restore it. */
  actions?: ReactNode;
}) {
  return (
    <HitItem selected={selected} onSelect={onSelect}>
      <HitIcon hit={hit} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <HitLink
            hit={hit}
            data-hit={hit.id}
            onFocus={onSelect}
            className="min-w-0 flex-1 basis-40 text-[0.9375rem] font-semibold wrap-anywhere outline-none after:absolute after:inset-0"
          >
            <span className="sr-only">{KINDS[hit.kind].name}: </span>
            <HitTitle hit={hit} />
          </HitLink>
          {!hit.deletion && (
            <time
              dateTime={hit.message?.sentAt ?? hit.updatedOn}
              className="text-faint shrink-0 text-[0.8125rem]"
            >
              {whenText(hit, today)}
            </time>
          )}
        </div>
        {hit.excerpt && (
          <span className="text-muted line-clamp-2 wrap-anywhere">
            <Marked {...hit.excerpt} />
          </span>
        )}
        <HitFacts hit={hit} today={today} withWorkspace={withWorkspace} />
      </div>
      {actions && (
        // Above the link, which covers the row.
        <div className="relative flex shrink-0 items-center gap-1 self-center">
          {actions}
        </div>
      )}
    </HitItem>
  );
}

/** The chosen hit beside the list, on wide screens. */
export function HitPreview({
  hit,
  today,
  withWorkspace,
  actions,
}: {
  hit: ShownHit;
  today: string;
  withWorkspace: boolean;
  actions?: ReactNode;
}) {
  const { kind, person, deletion, message } = hit;
  const who =
    person?.type === "import"
      ? personText(hit)
      : person && <Actor actor={person} />;
  const facts: [string, ReactNode][] = [
    ["Art", KINDS[kind].name],
    [kind === "base_entry" ? "Feld" : "Abschnitt", hit.section?.text],
    [deletion ? "Gelöscht von" : "Person", who],
    [
      deletion ? "Gelöscht" : message ? "Gesendet" : "Geändert",
      whenText(hit, today),
    ],
  ];
  return (
    <div className="flex flex-col items-start gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="text-lg leading-[1.625rem] font-[650] wrap-anywhere">
          <HitTitle hit={hit} />
        </h2>
        <p className="text-muted text-[0.8125rem] wrap-anywhere">
          <HitPath hit={hit} withWorkspace={withWorkspace} />
        </p>
      </div>
      <HitState hit={hit} />
      <p className="text-[0.9375rem] leading-6 wrap-anywhere">
        {hit.excerpt ? <Marked {...hit.excerpt} /> : "Ohne weiteren Text."}
      </p>
      <dl className="border-line grid w-full grid-cols-[6rem_minmax(0,1fr)] gap-x-2.5 gap-y-1.5 border-t pt-4">
        {facts.map(
          ([name, value]) =>
            value && (
              <div key={name} className="contents">
                <dt className="text-muted">{name}</dt>
                <dd className="wrap-anywhere">{value}</dd>
              </div>
            ),
        )}
      </dl>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      {hitPath(hit) ? (
        <HitLink hit={hit} className={buttonClass("primary")}>
          Öffnen
        </HitLink>
      ) : (
        !deletion && (
          <p className="text-muted">Hier lässt sich das noch nicht öffnen.</p>
        )
      )}
    </div>
  );
}
