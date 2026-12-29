import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { chatBrowsePath, chatChannelPath, chatPath } from "@/lib/auth/routes";
import { MAX_UNREAD_COUNT } from "@/lib/notifications/rules";
import { Button, buttonClass } from "../button";
import { controlClass } from "../control-class";
import { Icon } from "../icons";
import { findOptions } from "../option";
import { UnreadText } from "../unread";
import type { ChatChannel } from "./api";
import { isMember, NO_CHANNELS } from "./channel-list";
import { NewChannel } from "./new-channel";
import type { Store } from "./store";
import { chatOf } from "./workspace-chat";

/** More are found with the search. */
const LISTED = 50;
/** After the pointer has rested for so long nobody is about to click. */
const REST_MS = 2_000;

/**
 * The channels at the top of the list, those with something new. The opened one stays where it was
 * while it is read, until another one is opened.
 */
const withNews = (
  channels: ChatChannel[],
  before: ReadonlySet<string> | null,
  opened: string | null,
): ReadonlySet<string> =>
  new Set(
    channels
      .filter(({ id, unread }) =>
        before && id === opened ? before.has(id) : (unread ?? 0) > 0,
      )
      .map(({ id }) => id),
  );

const isSame = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  a.size === b.size && [...a].every((id) => b.has(id));

/** Holds the order while somebody points at the list or goes through it with the keys. */
function useHeldOrder() {
  const [isPointed, setPointed] = useState(false);
  const [isFocused, setFocused] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return {
    isHeld: isPointed || isFocused,
    handlers: {
      onPointerMove() {
        setPointed(true);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setPointed(false), REST_MS);
      },
      onPointerLeave() {
        clearTimeout(timer.current);
        setPointed(false);
      },
      onFocus: (event: React.FocusEvent) =>
        setFocused(event.target.matches("a:focus-visible")),
      onBlur: () => setFocused(false),
    },
  };
}

/** The channels the account is in. On a phone it is a page of its own in front of them. */
export function ChannelNav({
  workspaceId,
  accountId,
  opened: openedStore,
}: {
  workspaceId: string;
  accountId: string;
  opened: Store<string | null>;
}) {
  const chat = chatOf(workspaceId, accountId);
  const { channels: list } = chat;
  const state = useSyncExternalStore(
    list.subscribe,
    list.snapshot,
    () => NO_CHANNELS,
  );
  const { status, channels } = state;
  const [isCreating, setCreating] = useState(false);
  const opened = useSyncExternalStore(
    openedStore.subscribe,
    openedStore.snapshot,
    () => null,
  );
  const router = useRouter();
  const isStart = usePathname() === chatPath(workspaceId);
  const [query, setQuery] = useState("");
  const { isHeld, handlers } = useHeldOrder();
  const [news, setNews] = useState<ReadonlySet<string> | null>(null);

  const own = channels.filter(({ id, archived }) => !archived || id === opened);
  if (status === "ready" && (!news || !isHeld)) {
    const next = withNews(own, news, opened);
    if (!news || !isSame(news, next)) setNews(next);
  }
  const ordered = [
    ...own.filter(({ id }) => news?.has(id)),
    ...own.filter(({ id }) => !news?.has(id)),
  ];
  const isSearching = query.trim() !== "";
  const found = isSearching ? [...findOptions(ordered, query)] : ordered;
  const shown = found.filter(
    ({ id }, index) => index < LISTED || (!isSearching && id === opened),
  );
  const left = found.length - shown.length;

  return (
    <>
      <nav
        aria-label="Channels"
        {...handlers}
        className={`border-line row-start-2 flex min-h-0 min-w-0 flex-col gap-1 overflow-y-auto px-2 pt-2.5 pb-6 md:col-start-1 md:border-r ${isStart ? "" : "max-md:hidden"} ${status === "ready" && own.length === 0 ? "max-md:hidden" : ""}`}
      >
        <div className="relative mx-0.5 mb-1">
          <Icon
            name="search"
            className="text-muted pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2"
          />
          <input
            type="search"
            aria-label="Channel suchen"
            placeholder="Channel suchen"
            autoComplete="off"
            value={query}
            className={`${controlClass} placeholder:text-muted pl-8`}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Escape" && query) {
                event.preventDefault();
                setQuery("");
              }
              const first = shown[0];
              if (event.key === "Enter" && isSearching && first) {
                event.preventDefault();
                setQuery("");
                router.push(chatChannelPath(workspaceId, first.id));
              }
            }}
          />
        </div>
        {/* What can be done with the channels stands at the end of this line. */}
        <div className="text-muted flex min-h-8 items-center justify-between pr-1 pl-2.5 text-xs font-semibold">
          <h2>Channels</h2>
          {isMember(state) && (
            <span className="flex">
              <Link
                href={chatBrowsePath(workspaceId)}
                prefetch={false}
                aria-label="Channels durchsuchen"
                title="Channels durchsuchen"
                className={buttonClass("quiet", "square")}
              >
                <Icon name="bullets" />
              </Link>
              <Button
                look="quiet"
                icon="plus"
                label="Channel anlegen"
                aria-haspopup="dialog"
                onClick={() => setCreating(true)}
              />
            </span>
          )}
        </div>
        <ul>
          {shown.map(({ id, name, kind, unread }) => {
            const count = unread ?? 0;
            return (
              <li key={id}>
                <Link
                  href={chatChannelPath(workspaceId, id)}
                  // Each of them would ask the server, only to be ready for a click.
                  prefetch={false}
                  aria-current={id === opened ? "page" : undefined}
                  className={`hover:bg-hover aria-[current]:bg-active aria-[current]:text-fg rounded-control min-h-target flex items-center gap-2 px-2.5 py-1 text-sm focus-visible:-outline-offset-2 max-md:min-h-12 max-md:text-base ${count > 0 ? "text-fg font-semibold" : "text-muted"}`}
                  onClick={() => setQuery("")}
                >
                  <Icon name={kind === "private" ? "lock" : "hash"} />
                  <span className="min-w-0 truncate">{name}</span>
                  {kind === "private" && (
                    <span className="sr-only">, privat</span>
                  )}
                  {count > 0 && (
                    <span
                      aria-hidden="true"
                      className="bg-accent text-accent-fg ml-auto min-w-5 shrink-0 rounded-full px-1.5 text-center text-[0.6875rem] leading-[1.125rem] tabular-nums"
                    >
                      {count < MAX_UNREAD_COUNT
                        ? count
                        : `${MAX_UNREAD_COUNT - 1}+`}
                    </span>
                  )}
                  <UnreadText count={count} />
                </Link>
              </li>
            );
          })}
        </ul>
        {left > 0 && (
          <p className="text-muted px-2.5 py-1 text-sm">
            {`${left} weitere. ${isSearching ? "Gib mehr vom Namen ein." : "Finde sie über die Suche."}`}
          </p>
        )}
        <p
          role="status"
          className={
            isSearching && found.length > 0
              ? "sr-only"
              : "text-muted px-2.5 text-sm"
          }
        >
          {status === "failed"
            ? "Die Channels lassen sich gerade nicht laden. Es wird weiter versucht."
            : isSearching
              ? found.length === 0
                ? "Kein Channel gefunden."
                : `${found.length} ${found.length === 1 ? "Channel" : "Channels"} gefunden`
              : ""}
        </p>
      </nav>
      {isCreating && (
        <NewChannel
          chat={chat}
          workspaceId={workspaceId}
          onClose={() => setCreating(false)}
        />
      )}
    </>
  );
}
