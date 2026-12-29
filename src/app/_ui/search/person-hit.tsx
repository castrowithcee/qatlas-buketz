import Link from "next/link";
import type { MouseEvent, ReactNode } from "react";
import {
  chatPersonPath,
  placeHomePath,
  SEARCH_PATH,
  workspaceMembersPath,
} from "@/lib/auth/routes";
import type { PersonHit } from "@/lib/search";
import { Avatar } from "../actor";
import { buttonClass } from "../button";
import { peopleListQuery } from "../people-list";
import { InlineSign } from "../symbol";
import { PEOPLE_TAB, searchQuery } from "./address";
import { HitItem } from "./hit";
import type { ShownPerson } from "./shown-person";

/** What Enter opens in a hit: itself or, for a person without a page, the first common place. */
const HIT_LINK = "a[data-hit], a[data-place]";

/** Null where only the common places lead on: nobody but who manages the members has a page about them. */
function personPath({
  workspace,
  name,
  managed,
  places,
}: PersonHit): string | null {
  if (managed) {
    const query = { text: name, roleId: null, groupId: null };
    return workspaceMembersPath(workspace.id) + peopleListQuery(query);
  }
  if (places.length > 0) return null;
  const query = { text: name, tab: PEOPLE_TAB, filters: {}, titleOnly: false };
  return SEARCH_PATH + searchQuery(query);
}

/** The links lie above that of the row. */
function CommonPlaces({
  person: { workspace, places, placeCount },
  tabIndex,
  onClick,
}: {
  person: PersonHit;
  tabIndex?: number;
  onClick?: (event: MouseEvent) => void;
}) {
  const others = placeCount - places.length;
  return (
    <>
      {places.map(({ id, kind, name }, at) => (
        <span key={id}>
          {at > 0 && (others > 0 || at < places.length - 1 ? ", " : " und ")}
          <Link
            href={placeHomePath(workspace.id, { kind, id })}
            prefetch={false}
            data-place={id}
            tabIndex={tabIndex}
            onClick={onClick}
            className="relative underline"
          >
            <InlineSign kind={kind} id={id} className="size-3.5" />
            {name}
          </Link>
        </span>
      ))}
      {others > 0 && ` und ${others} ${others === 1 ? "weiterer" : "weitere"}`}
    </>
  );
}

const roleText = ({ role, external }: PersonHit) =>
  role ?? (external ? "Gast" : null);
const groupText = ({ groups }: PersonHit) =>
  groups.map(({ name }) => name).join(", ");

/** What a hit for a person shows, in a row that is `relative`. The arrows of the page go to its name. */
export function PersonHitBody({
  hit: { id, person },
  withWorkspace,
  toWrite = false,
  tabIndex,
  nameClass = "",
  onFocus,
  onClick,
}: {
  hit: ShownPerson;
  withWorkspace: boolean;
  /** It leads to the direct conversation in the chat. The account has to be able to write to the person. */
  toWrite?: boolean;
  /** Of the links. */
  tabIndex?: number;
  nameClass?: string;
  onFocus?: () => void;
  onClick?: (event: MouseEvent) => void;
}) {
  const path = toWrite
    ? chatPersonPath(person.workspace.id, person.id)
    : personPath(person);
  const name = {
    "data-hit": id,
    onFocus,
    className: `min-w-0 font-semibold wrap-anywhere ${nameClass}`,
  };
  const label = (
    <>
      <span className="sr-only">Person: </span>
      {person.name}
    </>
  );
  const facts = [
    toWrite && "Nachricht schreiben",
    withWorkspace && toWrite && person.workspace.name,
    roleText(person),
    groupText(person),
    person.email,
    withWorkspace && !toWrite && person.workspace.name,
  ].filter(Boolean);
  return (
    <>
      <span className="flex size-8 shrink-0 items-center justify-center">
        <Avatar name={person.name} id={person.id} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
        {path ? (
          <Link
            {...name}
            href={path}
            prefetch={false}
            tabIndex={tabIndex}
            onClick={onClick}
            className={`${name.className} after:absolute after:inset-0`}
          >
            {label}
          </Link>
        ) : (
          <span
            {...name}
            tabIndex={-1}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              openHit(event.currentTarget.closest("li"));
            }}
          >
            {label}
          </span>
        )}
        <span className="text-faint flex flex-wrap gap-x-2.5 gap-y-1 text-xs leading-[1.125rem]">
          {facts.map((fact, at) => (
            <span key={at} className="min-w-0 wrap-anywhere">
              {fact}
            </span>
          ))}
          {person.places.length > 0 && (
            <span className="min-w-0 wrap-anywhere">
              Gemeinsam:{" "}
              <CommonPlaces
                person={person}
                tabIndex={tabIndex}
                onClick={onClick}
              />
            </span>
          )}
        </span>
      </div>
    </>
  );
}

/** One row of a list of hits. */
export const PersonRow = ({
  selected,
  onSelect,
  ...body
}: {
  hit: ShownPerson;
  withWorkspace: boolean;
  selected: boolean;
  onSelect: () => void;
}) => (
  <HitItem selected={selected} onSelect={onSelect}>
    <PersonHitBody
      {...body}
      onFocus={onSelect}
      nameClass="text-[0.9375rem] outline-none"
    />
  </HitItem>
);

/** A click, so that the task sheet catches it as any other. */
export const openHit = (row: Element | null | undefined) =>
  row?.querySelector<HTMLElement>(HIT_LINK)?.click();

/** The chosen person beside the list, on wide screens. */
export function PersonPreview({
  person,
  withWorkspace,
}: {
  person: PersonHit;
  withWorkspace: boolean;
}) {
  const facts: [string, ReactNode][] = [
    ["Art", "Person"],
    ["Rolle", roleText(person)],
    ["Gruppen", groupText(person)],
    ["E-Mail", person.email],
    ["Workspace", withWorkspace && person.workspace.name],
    [
      "Gemeinsam",
      person.places.length > 0 ? (
        <CommonPlaces person={person} />
      ) : (
        "Keine gemeinsamen Orte"
      ),
    ],
  ];
  return (
    <div className="flex flex-col items-start gap-4">
      <h2 className="flex items-center gap-2.5 text-lg leading-[1.625rem] font-[650] wrap-anywhere">
        <Avatar name={person.name} id={person.id} />
        <span className="min-w-0">{person.name}</span>
      </h2>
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
      {person.managed && (
        <Link
          href={personPath(person)!}
          prefetch={false}
          className={buttonClass("primary")}
        >
          In den Mitgliedern öffnen
        </Link>
      )}
    </div>
  );
}
