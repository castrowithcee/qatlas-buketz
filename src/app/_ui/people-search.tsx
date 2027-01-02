"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  NO_PEOPLE,
  PEOPLE_TEXT_MAX_LENGTH,
  type FoundPerson,
  type PeopleCursor,
  type PeoplePage,
  type PeopleScope,
} from "@/lib/people/rules";
import { Avatar } from "./actor";
import { groupChoice } from "./holder-choice";
import { Icon } from "./icons";
import type { MenuItem } from "./menu";
import { findOptions, type Lookup, type Option } from "./option";
import {
  noteName,
  pickedName,
  recentPeople,
  rememberPerson,
  type PersonName,
} from "./picked-people";

export type FindPeople = (
  scope: PeopleScope,
  input: { text: string; recent: string[]; after?: PeopleCursor },
) => Promise<PeoplePage>;

export const PeopleContext = createContext<{
  accountId: string;
  find: FindPeople;
} | null>(null);

/** Around every page with a choice of people: who chooses, and the server action that finds them. */
export function PeopleProvider({
  accountId,
  find,
  children,
}: {
  accountId: string;
  find: FindPeople;
  children: ReactNode;
}) {
  const value = useMemo(() => ({ accountId, find }), [accountId, find]);
  return <PeopleContext value={value}>{children}</PeopleContext>;
}

/** From whom somebody chooses. */
export type PeopleChoice = {
  scope: PeopleScope;
  /** The names that the page knows, at least of those that are chosen. */
  known?: readonly PersonName[];
  /** Can be chosen as well, but the search does not find them. */
  outside?: readonly PersonName[];
  /** What else can be chosen, such as groups. It comes behind the people, unless they only match by it. */
  besides?: readonly Option[];
  /**
   * An address that finds nobody can be chosen as it was typed, and this stands beside it. Its id is the address. What
   * becomes of it is up to the server.
   */
  address?: string;
};

/** Leave for the server to judge what an address is. */
const ADDRESS = /^[^\s@]+@[^\s@]+$/;

/** Groups as what can be chosen besides people. */
export const groupOptions = (
  groups: readonly { id: string; name: string }[],
): Option[] =>
  groups.map(({ id, name }) => ({
    id: groupChoice(id),
    name,
    sign: <Icon name="users" className="text-muted mx-[0.1875rem]" />,
    group: "Gruppen",
  }));

const SEARCH_DELAY_MS = 150;
/** So much is still to scroll when the next ones are fetched. */
const END_PX = 200;
const NOBODY: readonly never[] = [];

/** One person as an entry of a list, with what tells it apart from others of the same name. */
export function personOption({
  id,
  name,
  email,
  groups = [],
  external,
}: PersonName & Partial<FoundPerson>): Option {
  const detail = [email, ...groups.map((group) => group.name)]
    .filter(Boolean)
    .join(", ");
  return {
    id,
    name,
    sign: <Avatar name={name} id={id} />,
    ...(external && {
      look: (
        <>
          <span>{name}</span> <strong>Extern</strong>
        </>
      ),
    }),
    ...(detail && { detail }),
  };
}

type Answer = PeoplePage & {
  key: string;
  text: string;
  recent: string[];
  hasFailed: boolean;
};

/**
 * The entries of a list to choose people from: the server is asked for every text and only ever for the first ones that
 * fit. Null while the list is closed, which also ends the search.
 */
export function usePeopleSearch(
  choice: PeopleChoice | null,
  {
    fixed = NOBODY,
    chosen = NOBODY,
    typed = "",
  }: {
    /** Always there, such as one for nobody. Its name typed in full is the first hit, else people come first. */
    fixed?: readonly Option[];
    /** Ids of those that are chosen. They are listed also when they cannot be chosen any more. */
    chosen?: readonly string[];
    /** What the search starts with. */
    typed?: string;
  } = {},
): {
  options: Option[];
  lookup: Lookup;
  /** Has to be told what is chosen, so that it is remembered. */
  note: (id: string) => void;
} {
  const context = useContext(PeopleContext);
  const accountId = context?.accountId;
  const key = choice && JSON.stringify(choice.scope);
  const [text, setText] = useState(() => cleaned(typed));
  const [last, setLast] = useState<Answer | null>(null);
  if (key === null && (last !== null || text !== "")) {
    setLast(null);
    setText("");
  }
  // Every refresh of the page hands over another function that does the same.
  const latest = useRef(context);
  useEffect(() => {
    latest.current = context;
  });
  const isFetching = useRef(false);

  async function ask(
    scope: PeopleScope,
    input: Parameters<FindPeople>[1],
  ): Promise<PeoplePage & { hasFailed: boolean }> {
    try {
      const page = await latest.current!.find(scope, input);
      return { ...page, hasFailed: false };
    } catch {
      return { ...NO_PEOPLE, hasFailed: true };
    }
  }

  const pressEnd = usePressEnd(key !== null);
  // The first answer moves nothing that is there already.
  const isFirst = useRef(true);
  const start = useRef(ask);
  useEffect(() => {
    if (key === null) {
      isFirst.current = true;
      return;
    }
    // An answer to an earlier text is dropped.
    let isStale = false;
    const recent = text || !accountId ? [] : recentPeople(accountId);
    const timer = setTimeout(
      async () => {
        const scope = JSON.parse(key) as PeopleScope;
        const page = await start.current(scope, { text, recent });
        if (!isFirst.current) await pressEnd();
        if (isStale) return;
        isFirst.current = false;
        setLast({ recent, ...page, key, text });
      },
      text ? SEARCH_DELAY_MS : 0,
    );
    return () => {
      isStale = true;
      clearTimeout(timer);
    };
  }, [key, text, accountId, pressEnd]);

  const answer = last?.key === key ? last : null;
  const people = answer?.items ?? NOBODY;
  const next = answer?.next;
  async function more() {
    if (!answer || !next || !choice || isFetching.current) return;
    isFetching.current = true;
    const { recent } = answer;
    const page = await ask(choice.scope, { text, recent, after: next });
    isFetching.current = false;
    setLast((now) => {
      if (now !== answer) return now;
      const known = new Set(answer.items.map(({ id }) => id));
      const items = page.items.filter(({ id }) => !known.has(id));
      return { ...answer, ...page, items: [...answer.items, ...items] };
    });
  }

  const isPending = key !== null && answer?.text !== text;
  const options = choice
    ? arranged({
        // Not before the people, whose place they would take.
        choice: answer ? choice : { ...choice, besides: [] },
        fixed,
        chosen,
        people,
        // Until the first answer nothing is narrowed down.
        text: answer?.text ?? "",
        recent: answer?.recent ?? [],
        me: accountId,
      })
    : [];
  const message = answer?.hasFailed
    ? {
        isError: true,
        text: "Die Personen wurden nicht geladen. Prüfe die Verbindung und suche erneut.",
      }
    : isPending && people.length === 0
      ? { isError: false, text: "Wird geladen…" }
      : key !== null && options.length === 0
        ? {
            isError: false,
            text: text ? "Nichts gefunden" : "Keine Einträge",
          }
        : null;
  return {
    options,
    lookup: {
      search: (next) => setText(cleaned(next)),
      isPending,
      message,
      more: next && !isPending ? () => void more() : undefined,
    },
    note(id) {
      if (ADDRESS.test(id)) noteName({ id, name: id });
      const person = people.find((one) => one.id === id);
      if (!person || !accountId) return;
      noteName(person);
      rememberPerson(accountId, id);
    },
  };
}

/** The click of a finger comes a little after it was lifted. */
const CLICK_MS = 100;

/**
 * Gives a function to wait with until nothing is pressed any more. If an entry went elsewhere between pressing and
 * letting go, the browser would take it for no click.
 */
function usePressEnd(isOn: boolean): () => Promise<void> {
  const pressed = useRef<Promise<void>>(undefined);
  useEffect(() => {
    if (!isOn) return;
    let end = () => {};
    const down = ({ button }: PointerEvent) => {
      end();
      if (button !== 0) return;
      pressed.current = new Promise((resolve) => {
        end = resolve;
      });
    };
    const up = () => void setTimeout(end, CLICK_MS);
    const ends = ["pointerup", "pointercancel", "contextmenu"] as const;
    window.addEventListener("pointerdown", down, true);
    for (const type of ends) window.addEventListener(type, up, true);
    return () => {
      end();
      window.removeEventListener("pointerdown", down, true);
      for (const type of ends) window.removeEventListener(type, up, true);
    };
  }, [isOn]);
  return useCallback(async () => pressed.current, []);
}

const cleaned = (text: string) => text.trim().slice(0, PEOPLE_TEXT_MAX_LENGTH);

function arranged({
  choice: { known = [], outside = [], besides = [], address },
  fixed,
  chosen,
  people,
  text,
  recent,
  me,
}: {
  choice: PeopleChoice;
  fixed: readonly Option[];
  chosen: readonly string[];
  people: readonly FoundPerson[];
  text: string;
  recent: string[];
  me: string | undefined;
}): Option[] {
  const listed = new Set([...fixed, ...besides, ...people].map(({ id }) => id));
  const others = outside.filter(({ id }) => !listed.has(id));
  const named = (person: PersonName) => ({
    ...personOption(person),
    group: "Außerdem genannt",
  });
  if (text) {
    const start = text.toLowerCase();
    const hits = fixed.filter(({ name }) =>
      name.toLowerCase().startsWith(start),
    );
    const isWhole = ({ name }: Option) => name.length === text.length;
    const found = findOptions(besides, text);
    const wholes = found.filter(isWhole);
    const parts = found.filter((one) => !isWhole(one));
    // The best match is first, so without a name there nobody was found by one.
    const isByName =
      findOptions(
        people.slice(0, 1).map(({ id, name }) => ({ id, name })),
        text,
      ).length > 0;
    return [
      ...hits.filter(isWhole),
      ...wholes,
      ...(isByName ? [] : parts),
      ...people.map(personOption),
      ...(isByName ? parts : []),
      ...hits.filter((one) => !isWhole(one)),
      ...findOptions(others, text).map(named),
      ...(address !== undefined && people.length === 0 && ADDRESS.test(text)
        ? [{ id: text, name: text, detail: address }]
        : []),
    ];
  }
  const isRecent = (id: string) => id !== me && recent.includes(id);
  const hasRecent = people.some(({ id }) => isRecent(id));
  const missing = chosen.filter((id) => id !== "" && !listed.has(id));
  return [
    ...fixed,
    ...missing.map((id) =>
      personOption(
        [...known, ...outside].find((one) => one.id === id) ?? {
          id,
          name: pickedName(id),
        },
      ),
    ),
    ...people.map((person) => ({
      ...personOption(person),
      ...(hasRecent &&
        person.id !== me && {
          group: isRecent(person.id) ? "Zuletzt" : "Alle Personen",
        }),
    })),
    ...others.filter(({ id }) => !missing.includes(id)).map(named),
    ...besides,
  ];
}

/** Fetches more once the end of a list comes near, which is the element or the listbox in it. */
export function useMoreAtEnd(
  box: RefObject<HTMLElement | null>,
  more: Lookup["more"],
) {
  useEffect(() => {
    if (!more || !box.current) return;
    const element =
      box.current.querySelector<HTMLElement>('[role="listbox"]') ?? box.current;
    const check = () => {
      const { clientHeight, scrollHeight, scrollTop } = element;
      // Closed, it has no height.
      if (clientHeight && scrollHeight - scrollTop - clientHeight < END_PX) {
        more();
      }
    };
    check();
    element.addEventListener("scroll", check);
    return () => element.removeEventListener("scroll", check);
  });
}

/** What stands below the entries that a list has so far. In a menu it is one of the items. */
export const LookupMessage = ({ message }: Pick<Lookup, "message">) =>
  message && (
    <p
      role={message.isError ? "alert" : "status"}
      className="text-muted min-h-target flex shrink-0 items-center px-[0.5625rem] text-sm max-md:px-3"
    >
      {message.text}
    </p>
  );

/** The entries as items of a menu, which gets the `lookup` as well. */
export const peopleItems = (
  { options, lookup: { message } }: ReturnType<typeof usePeopleSearch>,
  chosen: readonly string[],
  /** What all of them have in common. Their own heading comes first. */
  common: Pick<MenuItem, "group" | "keep" | "toggle"> = {},
): MenuItem[] => [
  ...options.map(({ id, name, sign, look, detail, group }) => ({
    ...common,
    id,
    label: look ?? name,
    text: name,
    sign,
    detail,
    checked: chosen.includes(id),
    group: group ?? common.group,
  })),
  ...(message
    ? [
        {
          id: "message",
          info: true,
          label: (
            <span role={message.isError ? "alert" : "status"}>
              {message.text}
            </span>
          ),
        },
      ]
    : []),
];
