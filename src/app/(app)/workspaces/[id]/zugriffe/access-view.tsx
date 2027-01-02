"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState, type ReactNode } from "react";
import { Avatar } from "@/app/_ui/actor";
import { Button, buttonClass } from "@/app/_ui/button";
import { Chip } from "@/app/_ui/chip";
import { controlClass } from "@/app/_ui/choice";
import { EmptyState } from "@/app/_ui/empty-state";
import { Notice } from "@/app/_ui/form";
import { Icon } from "@/app/_ui/icons";
import { OlderButton } from "@/app/_ui/older-button";
import { useOlder } from "@/app/_ui/use-older";
import type {
  AccessInvitation,
  AccessLink,
  AccessOfPerson,
  AccessPerson,
  AccessPlace,
  AccessTotals,
} from "@/lib/access";
import {
  workspaceAccessPath,
  workspacePublicSharesPath,
  type AccessView as View,
} from "@/lib/auth/routes";
import {
  loadAccessAction,
  personAccessAction,
  placeAccessAction,
} from "./actions";
import {
  ACCESS_VIEWS,
  accessCount,
  agentCount,
  changeAccessPath,
  entryPath,
  entryText,
  guestCount,
  hiddenPlacesText,
  HIDES_PLACES,
  KIND_ICONS,
  linkText,
  MAX_SEARCH,
  NO_ACCESS,
  personCount,
  placeKindText,
  roleText,
  waysText,
} from "./view";

export type Person = AccessPerson | AccessInvitation;
export type ListData = { next: string | null } & (
  | {
      view: "personen" | "externe";
      items: Person[];
    }
  | { view: "orte"; items: AccessPlace[] }
  | { view: "links"; items: AccessLink[] }
);

type Shared = {
  workspaceId: string;
  search: string;
  /** Of the person whose access is open. */
  person: string;
  timeZone: string;
  publicUrl: string;
};

export function AccessOverview({
  totals,
  list,
  hidesPlaces,
  endsPublicLinks,
  agents = 0,
  ...shared
}: Shared & {
  /** Agents of the workspace in the shown list of people, not counted among them. */
  agents?: number;
  totals: AccessTotals;
  list: ListData;
  hidesPlaces: boolean;
  /** Whether the actor has the page that ends public links. */
  endsPublicLinks: boolean;
}) {
  const { workspaceId, search } = shared;
  const { view } = list;
  const counts: Record<View, number> = {
    personen: totals.people,
    orte: totals.places,
    externe: totals.externals + totals.invitations,
    links: totals.links,
  };
  return (
    <div data-wide className="@container flex min-w-0 flex-col gap-3">
      <div className="flex flex-col-reverse gap-2 @min-[40rem]:flex-row @min-[40rem]:items-center @min-[40rem]:justify-between">
        <nav aria-label="Zeigen">
          <ul className="flex flex-wrap gap-1">
            {ACCESS_VIEWS.map(({ id, name }) => (
              <li key={id}>
                <Link
                  href={workspaceAccessPath(workspaceId, { view: id })}
                  aria-current={id === view ? "page" : undefined}
                  className="text-muted hover:text-fg aria-[current]:bg-fg aria-[current]:text-bg min-h-target flex items-center gap-1.5 rounded-full px-3 text-sm aria-[current]:font-semibold"
                >
                  {name}
                  <span className="text-xs tabular-nums">{counts[id]}</span>
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <Search key={view} workspaceId={workspaceId} view={view} q={search} />
      </div>
      <AccessList key={`${view}|${search}`} {...shared} list={list} />
      {view === "personen" && agents > 0 && (
        <p className="text-muted px-2 text-sm">
          Dazu {agentCount(agents)} des Workspace.
        </p>
      )}
      {view === "orte" && totals.hiddenPlaces > 0 && (
        <p className="text-muted px-2 text-sm">
          {hiddenPlacesText(totals.hiddenPlaces)}
        </p>
      )}
      {view !== "orte" && hidesPlaces && (
        <p className="text-muted px-2 text-sm">{HIDES_PLACES}</p>
      )}
      {view === "links" && endsPublicLinks && (
        <Link
          href={workspacePublicSharesPath(workspaceId)}
          className={`${buttonClass()} self-start`}
        >
          Freigaben verwalten
        </Link>
      )}
    </div>
  );
}

/** Searches while typing; without scripts the form does it on Enter. */
function Search({
  workspaceId,
  view,
  q,
}: {
  workspaceId: string;
  view: View;
  q: string;
}) {
  const router = useRouter();
  const [text, setText] = useState(q);
  const label =
    view === "orte" || view === "links" ? "Ort suchen" : "Person suchen";
  useEffect(() => {
    if (text.trim() === q) return;
    const timer = setTimeout(
      () =>
        router.replace(
          workspaceAccessPath(workspaceId, { view, search: text.trim() }),
          { scroll: false },
        ),
      300,
    );
    return () => clearTimeout(timer);
  }, [text, q, view, workspaceId, router]);
  return (
    <form
      role="search"
      action={workspaceAccessPath(workspaceId)}
      className="min-w-0 @min-[40rem]:w-60"
      onSubmit={(event) => {
        event.preventDefault();
        router.replace(
          workspaceAccessPath(workspaceId, { view, search: text.trim() }),
          { scroll: false },
        );
      }}
    >
      {view !== "personen" && <input type="hidden" name="sicht" value={view} />}
      <input
        type="search"
        name="suche"
        aria-label={label}
        placeholder={label}
        autoComplete="off"
        maxLength={MAX_SEARCH}
        value={text}
        onChange={({ target }) => setText(target.value)}
        className={`${controlClass} w-full`}
      />
    </form>
  );
}

const EMPTY: Record<View, [string, string]> = {
  personen: ["Noch keine Personen", "Mitglieder erscheinen hier."],
  orte: ["Noch keine Orte", "Projekte, Teamspaces und Bases erscheinen hier."],
  externe: ["Keine Externen", "Gäste und offene Einladungen erscheinen hier."],
  links: ["Nichts ist öffentlich", "Öffentliche Links erscheinen hier."],
};

function AccessList({ list, ...shared }: Shared & { list: ListData }) {
  const { workspaceId, search } = shared;
  const older = useOlder<{ id: string }>(list, (cursor) =>
    loadAccessAction(workspaceId, list.view, search, cursor),
  );
  const { view } = list;
  const items = older.items;
  if (items.length === 0) {
    return search ? (
      <EmptyState title="Nichts gefunden">
        Prüfe die Schreibweise oder wechsle die Sicht.
      </EmptyState>
    ) : (
      <EmptyState title={EMPTY[view][0]}>{EMPTY[view][1]}</EmptyState>
    );
  }
  let rows: ReactNode;
  if (view === "orte") {
    rows = (items as AccessPlace[]).map((place) => (
      <PlaceRow key={place.id} {...shared} place={place} />
    ));
  } else if (view === "links") {
    rows = (items as AccessLink[]).map((link) => (
      <LinkRow key={link.id} {...shared} link={link} />
    ));
  } else {
    const people = items as Person[];
    const invited = people.findIndex(({ kind }) => kind === "invitation");
    rows = people.map((person, at) =>
      person.kind === "account" ? (
        <PersonRow key={person.id} {...shared} view={view} item={person} />
      ) : (
        <InvitationRow
          key={person.id}
          invitation={person}
          timeZone={shared.timeZone}
          isFirst={at === invited}
        />
      ),
    );
  }
  return (
    <>
      <ul
        aria-label={ACCESS_VIEWS.find(({ id }) => id === view)!.name}
        className="border-rule divide-rule divide-y border-y"
      >
        {rows}
      </ul>
      <OlderButton list={older}>Mehr laden</OlderButton>
    </>
  );
}

/** A line that opens to what is below it. The details load when it opens. */
function Opening({
  lead,
  name,
  below,
  beside,
  initialOpen = false,
  onToggle,
  children,
}: {
  lead: ReactNode;
  name: string;
  below: ReactNode;
  beside: ReactNode;
  initialOpen?: boolean;
  onToggle?: (isOpen: boolean) => void;
  children: () => ReactNode;
}) {
  const [isOpen, setOpen] = useState(initialOpen);
  const id = useId();
  return (
    <li className="min-w-0">
      <button
        type="button"
        aria-expanded={isOpen}
        aria-controls={isOpen ? id : undefined}
        onClick={() => {
          setOpen(!isOpen);
          onToggle?.(!isOpen);
        }}
        className="hover:bg-raise flex min-h-14 w-full items-center gap-3 px-2 py-2 text-left"
      >
        <span aria-hidden="true" className="flex shrink-0 @max-[16rem]:hidden">
          {lead}
        </span>
        <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <span className="min-w-0 flex-1 basis-40 wrap-anywhere">
            <span className="block text-sm font-semibold">{name}</span>
            <span className="text-muted block text-[0.8125rem]">{below}</span>
          </span>
          <span className="text-muted flex flex-wrap items-center gap-2 text-sm">
            {beside}
          </span>
        </span>
        <Icon
          name="chevron"
          className={`text-muted size-4 shrink-0 ${isOpen ? "" : "-rotate-90"}`}
        />
      </button>
      {isOpen && (
        <div
          id={id}
          className="bg-raise rounded-box mb-3 flex min-w-0 flex-col gap-2 p-3 @min-[34rem]:ml-12"
        >
          {children()}
        </div>
      )}
    </li>
  );
}

function PersonRow({
  workspaceId,
  view,
  search,
  person: openId,
  item: person,
}: Shared & { view: "personen" | "externe"; item: AccessPerson }) {
  return (
    <Opening
      lead={<Avatar name={person.name} id={person.id} agent={person.agent} />}
      name={person.name}
      below={[
        person.agent ? "Agent des Workspace" : person.role,
        ...person.groups.map(({ name }) => name),
      ].join(", ")}
      beside={
        <>
          {person.locked && <Chip tone="notice">Gesperrt</Chip>}
          <span className="tabular-nums">{accessCount(person)}</span>
        </>
      }
      initialOpen={openId === person.id}
      onToggle={(isOpen) =>
        window.history.replaceState(
          null,
          "",
          workspaceAccessPath(workspaceId, {
            view,
            search,
            person: isOpen ? person.id : undefined,
          }),
        )
      }
    >
      {() => (
        <Loaded load={() => personAccessAction(workspaceId, person.id, null)}>
          {(first) => (
            <Entries
              workspaceId={workspaceId}
              accountId={person.id}
              first={first}
            />
          )}
        </Loaded>
      )}
    </Opening>
  );
}

/** Loads once when it appears, and again on request after a failure. */
function Loaded<T>({
  load,
  children,
}: {
  load: () => Promise<T | null>;
  children: (value: T) => ReactNode;
}) {
  const [value, setValue] = useState<T | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let isLeft = false;
    load()
      .catch(() => null)
      .then((found) => {
        if (isLeft) return;
        if (found === null) setFailed(true);
        else setValue(found);
      });
    return () => {
      isLeft = true;
    };
    // Again only on request, not with every render of the row.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);
  if (value !== null) return children(value);
  return failed ? (
    <>
      <Notice tone="error">Das Laden ist fehlgeschlagen.</Notice>
      <Button
        className="self-start"
        onClick={() => {
          setFailed(false);
          setAttempt(attempt + 1);
        }}
      >
        Erneut versuchen
      </Button>
    </>
  ) : (
    <p role="status" className="text-muted text-sm">
      Wird geladen…
    </p>
  );
}

const ROW =
  "border-rule flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-t py-2 first:border-t-0 @min-[34rem]:grid @min-[34rem]:grid-cols-[minmax(0,1.15fr)_7rem_minmax(0,1.2fr)]";

/** Who or what, with which role and through what. */
function AccessTable({
  head,
  rows,
}: {
  head: string;
  rows: {
    id: string;
    who: ReactNode;
    role: string;
    via: string;
    besides: string;
  }[];
}) {
  return (
    <div className="min-w-0 text-sm">
      <p
        aria-hidden="true"
        className="text-muted hidden pb-1 text-xs @min-[34rem]:grid @min-[34rem]:grid-cols-[minmax(0,1.15fr)_7rem_minmax(0,1.2fr)] @min-[34rem]:gap-x-3"
      >
        <span>{head}</span>
        <span>Zugriff</span>
        <span>Wodurch</span>
      </p>
      <ul aria-label={`Zugriff je ${head}`}>
        {rows.map(({ id, who, role, via, besides }) => (
          <li key={id} className={ROW}>
            <span className="min-w-0 flex-1 basis-40 wrap-anywhere">{who}</span>
            <span className="min-w-0 wrap-anywhere">
              <span className="sr-only">Zugriff: </span>
              {role}
            </span>
            <span className="text-muted min-w-0 basis-full wrap-anywhere">
              <span className="sr-only">Wodurch: </span>
              {via}
              {besides && (
                <span className="block text-[0.8125rem]">{besides}</span>
              )}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Entries({
  workspaceId,
  accountId,
  first,
}: {
  workspaceId: string;
  accountId: string;
  first: NonNullable<Awaited<ReturnType<typeof personAccessAction>>>;
}) {
  const older = useOlder<AccessOfPerson>(first, (cursor) =>
    personAccessAction(workspaceId, accountId, cursor),
  );
  if (older.items.length === 0) {
    return <p className="text-muted text-sm">{NO_ACCESS}</p>;
  }
  return (
    <>
      <AccessTable
        head="Ort"
        rows={older.items.map((entry) => {
          const href = entryPath(workspaceId, entry);
          const name = (
            <>
              <span className="flex items-center gap-2">
                <Icon
                  name={KIND_ICONS[entry.kind]}
                  className="text-muted size-4 shrink-0"
                />
                <span className="min-w-0">
                  {entry.name}
                  <span className="text-muted block text-[0.8125rem]">
                    {entryText(entry)}
                  </span>
                </span>
              </span>
              {entry.archived && <Chip>Archiviert</Chip>}
            </>
          );
          return {
            id: entry.id,
            who: href ? (
              <Link
                prefetch={false}
                href={href}
                className="min-h-target block hover:underline"
              >
                {name}
              </Link>
            ) : (
              name
            ),
            role: roleText(entry.kind, entry.role),
            ...waysText(entry.kind, entry),
          };
        })}
      />
      <OlderButton list={older}>Mehr laden</OlderButton>
    </>
  );
}

function PlaceRow({ workspaceId, place }: Shared & { place: AccessPlace }) {
  return (
    <Opening
      lead={
        <Icon name={KIND_ICONS[place.kind]} className="text-muted size-4" />
      }
      name={place.name}
      below={placeKindText(place)}
      beside={
        <>
          {place.archived && <Chip>Archiviert</Chip>}
          {place.public && <Chip tone="accent">Öffentlich</Chip>}
          {place.agentCount > 0 && <Chip>{agentCount(place.agentCount)}</Chip>}
          {place.guestCount > 0 && <Chip>{guestCount(place.guestCount)}</Chip>}
          <span className="tabular-nums">{personCount(place.personCount)}</span>
        </>
      }
    >
      {() => (
        <Loaded load={() => placeAccessAction(workspaceId, place.id, null)}>
          {(first) => <People workspaceId={workspaceId} first={first} />}
        </Loaded>
      )}
    </Opening>
  );
}

function People({
  workspaceId,
  first,
}: {
  workspaceId: string;
  first: NonNullable<Awaited<ReturnType<typeof placeAccessAction>>>;
}) {
  const { place, groups } = first;
  const older = useOlder(first, (cursor) =>
    placeAccessAction(workspaceId, place.id, cursor),
  );
  const change = changeAccessPath(workspaceId, place);
  return (
    <>
      {groups.length > 0 && (
        <ul aria-label="Gruppen" className="text-sm">
          {groups.map((group) => (
            <li key={group.id} className="wrap-anywhere">
              Gruppe „{group.name}“: {roleText(place.kind, group.role)},{" "}
              {personCount(group.memberCount)}
              {group.responsible && ", verantwortlich"}
            </li>
          ))}
        </ul>
      )}
      {older.items.length === 0 ? (
        <p className="text-muted text-sm">Niemand ist eingetragen.</p>
      ) : (
        <AccessTable
          head="Person"
          rows={older.items.map((one) => ({
            id: one.id,
            who: (
              <span className="flex items-center gap-2">
                <span className="@max-[16rem]:hidden">
                  <Avatar name={one.name} id={one.id} agent={one.agent} />
                </span>
                <span className="min-w-0">{one.name}</span>
                {one.agent && <Chip>Agent</Chip>}
                {one.locked && <Chip tone="notice">Gesperrt</Chip>}
              </span>
            ),
            role: roleText(place.kind, one.role),
            ...waysText(place.kind, one),
          }))}
        />
      )}
      <OlderButton list={older}>Mehr laden</OlderButton>
      {place.public && (
        <p className="text-sm">
          Zusätzlich ohne Konto lesbar über den{" "}
          <Link
            href={workspaceAccessPath(workspaceId, { view: "links" })}
            className="text-accent underline"
          >
            öffentlichen Link
          </Link>
          .
        </p>
      )}
      {change && (
        <Link href={change} className={`${buttonClass()} self-start`}>
          Zugriff ändern
        </Link>
      )}
    </>
  );
}

const dateIn = (timeZone: string) => {
  const format = new Intl.DateTimeFormat("de-DE", {
    dateStyle: "medium",
    timeZone,
  });
  return (value: string) => format.format(new Date(value));
};

function InvitationRow({
  invitation,
  timeZone,
  isFirst,
}: {
  invitation: AccessInvitation;
  timeZone: string;
  isFirst: boolean;
}) {
  return (
    <li className="min-w-0 px-2 py-2">
      {isFirst && (
        <h2 className="pb-2 text-base font-semibold">Offene Einladungen</h2>
      )}
      <span className="flex items-center gap-3">
        <Icon
          name="mail"
          className="text-muted size-4 shrink-0 @max-[16rem]:hidden"
        />
        <span className="min-w-0 wrap-anywhere">
          <span className="block text-sm font-semibold">
            {invitation.name ?? invitation.email}
          </span>
          <span className="text-muted block text-[0.8125rem]">
            {invitation.role ?? "Ohne Rolle"}, gültig bis{" "}
            {dateIn(timeZone)(invitation.expiresAt)}
          </span>
        </span>
      </span>
    </li>
  );
}

function LinkRow({ link, publicUrl }: Shared & { link: AccessLink }) {
  // A calendar date and a moment, both in UTC like the list of the shares.
  const date = dateIn("UTC");
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-2 py-2">
      <Icon
        name={KIND_ICONS[link.kind]}
        className="text-muted size-4 shrink-0 @max-[16rem]:hidden"
      />
      <span className="min-w-0 flex-1 basis-40 wrap-anywhere">
        <span className="block text-sm font-semibold">{link.name}</span>
        <span className="text-muted block text-[0.8125rem]">
          {linkText(link, date)}
        </span>
        {link.path && (
          <span className="text-muted block text-[0.8125rem]">
            {new URL(link.path, publicUrl).href}
          </span>
        )}
      </span>
      {link.path && (
        <a
          href={link.path}
          target="_blank"
          rel="noreferrer"
          className={`${buttonClass()} ml-auto`}
        >
          Ansehen<span className="sr-only">: {link.name}</span>
        </a>
      )}
    </li>
  );
}
