import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { chatChannelPath, chatPersonPath } from "@/lib/auth/routes";
import { PEOPLE_TEXT_MAX_LENGTH } from "@/lib/people/rules";
import { controlClass } from "../control-class";
import { Icon } from "../icons";
import { isPlainClick } from "../item-view";
import { beginsWith, findOptions, OptionLook, type Option } from "../option";
import { usePeopleSearch } from "../people-search";
import type { ChatChannel } from "./api";

/** More are found with more of the name. */
const LISTED = 50;

type Hit = { key: string; href: string; option: Option; isChannel: boolean };
type Group = { name: string; hits: Hit[]; hasMore: boolean };

/**
 * Finds channels of the account and people to write to, who are searched on the server. The best hit is chosen: a channel
 * whose name begins like that, otherwise a person. Without a text it shows what is in it.
 */
export function ChatSearch({
  workspaceId,
  channels,
  children,
}: {
  workspaceId: string;
  channels: readonly ChatChannel[];
  children: ReactNode;
}) {
  const router = useRouter();
  const id = useId();
  const [query, setQuery] = useState("");
  const text = query.trim();
  const isSearching = text !== "";
  const { options, lookup } = usePeopleSearch(
    isSearching ? { scope: { kind: "chat_direct", workspaceId } } : null,
  );
  /** The key of the hit that the arrows or the mouse went to. */
  const [chosen, setChosen] = useState<string | null>(null);
  /** Enter came before the answer that has the best hit. */
  const awaitsBest = useRef(false);

  const byName = isSearching ? findOptions(channels, text) : [];
  const first = byName.filter(({ name }) => beginsWith(name, text));
  const found = [...new Set([...first, ...byName])];
  const ofChannels: Group = {
    name: "Channels",
    hasMore: found.length > LISTED,
    hits: found.slice(0, LISTED).map(({ id, name, kind }) => ({
      key: id,
      href: chatChannelPath(workspaceId, id),
      isChannel: true,
      option: {
        id,
        name,
        sign: (
          <Icon
            name={kind === "private" ? "lock" : "hash"}
            className="text-muted mx-[0.1875rem] size-4"
          />
        ),
      },
    })),
  };
  const ofPeople: Group = {
    name: "Personen",
    hasMore: lookup.more !== undefined,
    hits: options.map((option) => ({
      key: option.id,
      href: chatPersonPath(workspaceId, option.id),
      isChannel: false,
      option,
    })),
  };
  const groups = (
    first.length > 0 ? [ofChannels, ofPeople] : [ofPeople, ofChannels]
  ).filter(({ hits }) => hits.length > 0);
  const hits = groups.flatMap(({ hits }) => hits);
  const at = Math.max(
    0,
    hits.findIndex(({ key }) => key === chosen),
  );
  const optionId = (key: string) => `${id}-${key}`;

  function type(next: string) {
    awaitsBest.current = false;
    setQuery(next);
    setChosen(null);
    lookup.search(next);
  }
  function open(hit: Hit | undefined) {
    if (!hit) return;
    type("");
    router.push(hit.href);
  }
  const { isPending } = lookup;
  const hasFailed = lookup.message?.isError ?? false;
  const openAwaited = useEffectEvent(() => {
    if (!awaitsBest.current) return;
    awaitsBest.current = false;
    // An effect is no place to render at once.
    if (!hasFailed) queueMicrotask(() => open(hits[at]));
  });
  useEffect(() => {
    if (!isPending) openAwaited();
  }, [isPending]);

  function onKeyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing || !isSearching) return;
    const { key, ctrlKey, metaKey, shiftKey, altKey } = event;
    if (ctrlKey || metaKey || shiftKey || altKey) return;
    if (key === "Escape") {
      event.preventDefault();
      type("");
    } else if (key === "Enter") {
      event.preventDefault();
      const hit = hits[at];
      // The people that stand there belong to an earlier text, and one of the others may come before a channel.
      const isBest = hit?.isChannel && (first.length > 0 || hit.key === chosen);
      if (isPending && !isBest) awaitsBest.current = true;
      else open(hit);
    } else if (key === "ArrowDown" || key === "ArrowUp") {
      event.preventDefault();
      const next = hits[at + (key === "ArrowDown" ? 1 : -1)];
      if (!next) return;
      setChosen(next.key);
      document
        .getElementById(optionId(next.key))
        ?.scrollIntoView({ block: "nearest" });
    }
  }

  return (
    <>
      <div className="relative mx-0.5 mb-1">
        <Icon
          name="search"
          className="text-muted pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2"
        />
        <input
          type="search"
          role="combobox"
          aria-label="Person oder Channel suchen"
          aria-expanded={hits.length > 0}
          aria-controls={id}
          aria-autocomplete="list"
          aria-activedescendant={hits[at] && optionId(hits[at].key)}
          placeholder="Person oder Channel"
          autoComplete="off"
          enterKeyHint="go"
          maxLength={PEOPLE_TEXT_MAX_LENGTH}
          value={query}
          className={`${controlClass} placeholder:text-muted pl-8`}
          onChange={(event) => type(event.target.value)}
          onKeyDown={onKeyDown}
          onBlur={() => {
            awaitsBest.current = false;
          }}
        />
      </div>
      {isSearching ? (
        <div
          id={id}
          role="listbox"
          aria-label="Treffer"
          aria-busy={isPending}
          className="flex flex-col gap-1"
        >
          {groups.map(({ name, hits: own, hasMore }) => (
            <div key={name} role="group" aria-label={name}>
              <p
                aria-hidden="true"
                className="text-muted flex min-h-8 items-center px-2.5 text-xs font-semibold"
              >
                {name}
              </p>
              {own.map(({ key, href, option }) => (
                <div
                  key={key}
                  id={optionId(key)}
                  role="option"
                  aria-selected={key === hits[at]!.key}
                  className="aria-selected:bg-hover rounded-control -outline-offset-2 forced-colors:aria-selected:outline-2"
                  onPointerMove={(event) => {
                    if (event.pointerType !== "mouse" || isPending) return;
                    if (key !== chosen) setChosen(key);
                  }}
                >
                  <Link
                    href={href}
                    // Each of them would ask the server, only to be ready for a click.
                    prefetch={false}
                    tabIndex={-1}
                    // So the field keeps the focus until the page is there.
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={(event) => {
                      if (isPlainClick(event)) type("");
                    }}
                    className="min-h-target flex items-center px-2.5 py-1 text-sm max-md:min-h-12 max-md:text-base"
                  >
                    <OptionLook option={option} isLine />
                  </Link>
                </div>
              ))}
              {hasMore && (
                <p
                  role="presentation"
                  className="text-muted px-2.5 py-1 text-sm"
                >
                  Es gibt weitere. Gib mehr vom Namen ein.
                </p>
              )}
            </div>
          ))}
        </div>
      ) : (
        children
      )}
      <p
        role="status"
        className={
          isSearching && (hits.length === 0 || hasFailed)
            ? "text-muted px-2.5 text-sm"
            : "sr-only"
        }
      >
        {!isSearching
          ? ""
          : hasFailed
            ? lookup.message!.text
            : isPending
              ? hits.length === 0
                ? "Wird geladen…"
                : ""
              : hits.length === 0
                ? "Nichts gefunden"
                : `${hits.length} Treffer`}
      </p>
    </>
  );
}
