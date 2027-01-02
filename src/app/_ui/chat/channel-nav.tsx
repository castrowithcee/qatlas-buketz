import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  chatBrowsePath,
  chatChannelPath,
  chatPath,
  chatPersonPath,
  chatThreadsPath,
} from "@/lib/auth/routes";
import { MAX_UNREAD_COUNT } from "@/lib/notifications/rules";
import { Avatar } from "../actor";
import { Button, buttonClass } from "../button";
import { Icon } from "../icons";
import { usePathAhead } from "../page-loading/ahead";
import { PeopleButton } from "../people-button";
import { UnreadText } from "../unread";
import { AgentPicker } from "./agent-picker";
import { AgentState } from "./agent-state";
import type { ChatChannel } from "./api";
import { isMember, NO_CHANNELS } from "./channel-list";
import { CHAT_LIST } from "./chat-grid";
import { ChatSearch } from "./chat-search";
import { NewChannel } from "./new-channel";
import type { Store } from "./store";
import { NO_THREADS } from "./thread-list";
import { chatOf } from "./workspace-chat";

/** More are found with the search. */
const LISTED = 50;
/** After the pointer has rested for so long nobody is about to click. */
const REST_MS = 2_000;
const HEADING =
  "text-muted flex min-h-8 items-center justify-between pr-1 pl-2.5 text-xs font-semibold";
const NOTE = "text-muted px-2.5 py-1 text-sm";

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
      .filter(({ id, unread, notify }) =>
        before && id === opened
          ? before.has(id)
          : notify !== "muted" && (unread ?? 0) > 0,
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

function NavLink({
  href,
  sign,
  name,
  note,
  state: stateSign,
  count,
  isQuiet = false,
  isMuted = false,
  isCurrent,
}: {
  href: string;
  /** Decorative. */
  sign: ReactNode;
  name: string;
  /** For a screen reader, what the sign says. */
  note?: string;
  /** Behind the name, with its own words. */
  state?: ReactNode;
  /** What is unread there. */
  count: number;
  /** What is unread does not count, so it stands back. */
  isQuiet?: boolean;
  isMuted?: boolean;
  isCurrent: boolean;
}) {
  return (
    <Link
      href={href}
      // Each of them would ask the server, only to be ready for a click.
      prefetch={false}
      aria-current={isCurrent ? "page" : undefined}
      className={`hover:bg-hover aria-[current]:bg-active aria-[current]:text-fg rounded-control min-h-target flex items-center gap-2 px-2.5 py-1 text-sm focus-visible:-outline-offset-2 max-md:min-h-12 max-md:text-base ${count > 0 && !isQuiet ? "text-fg font-semibold" : "text-muted"}`}
    >
      {sign}
      <span className="min-w-0 truncate">{name}</span>
      {note && <span className="sr-only">{note}</span>}
      {stateSign}
      {isMuted && (
        <>
          <Icon name="bellOff" className="text-muted size-3.5 shrink-0" />
          <span className="sr-only">, stumm</span>
        </>
      )}
      {count > 0 && (
        <span
          aria-hidden="true"
          className={`ml-auto min-w-5 shrink-0 rounded-full px-1.5 text-center text-[0.6875rem] leading-[1.125rem] tabular-nums ${isQuiet ? "bg-active text-muted" : "bg-accent text-accent-fg"}`}
        >
          {count < MAX_UNREAD_COUNT ? count : `${MAX_UNREAD_COUNT - 1}+`}
        </span>
      )}
      <UnreadText count={count} />
    </Link>
  );
}

/** The channels the account is in and its direct conversations. On a phone it is a page of its own in front of them. */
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
  const { status, channels, conversations } = state;
  const [isCreating, setCreating] = useState(false);
  const opened = useSyncExternalStore(
    openedStore.subscribe,
    openedStore.snapshot,
    () => null,
  );
  const router = useRouter();
  const directId = useId();
  const agentsId = useId();
  /** Whether there is an agent that can be written to. */
  const [hasAgents, setHasAgents] = useState(false);
  const [agentProblem, setAgentProblem] = useState(false);
  useEffect(() => {
    let isLeft = false;
    chat.api.writableAgents("").then(
      (agents) => {
        if (!isLeft) setHasAgents(agents.length > 0);
      },
      () => {},
    );
    return () => {
      isLeft = true;
    };
  }, [chat]);
  async function writeTo(agentId: string) {
    setAgentProblem(false);
    try {
      router.push(
        chatChannelPath(workspaceId, await chat.converseWithAgent(agentId)),
      );
    } catch {
      setAgentProblem(true);
    }
  }
  const shownPath = usePathname();
  const ahead = usePathAhead();
  const pathname = ahead ?? shownPath;
  // The one of a page that is still loading, where it has an address of its own.
  const isOpen = (id: string) =>
    ahead ? ahead === chatChannelPath(workspaceId, id) : id === opened;
  const isStart = pathname === chatPath(workspaceId);
  const threads = useSyncExternalStore(
    chat.threads.subscribe,
    chat.threads.snapshot,
    () => NO_THREADS,
  );
  const { isHeld, handlers } = useHeldOrder();
  const [news, setNews] = useState<ReadonlySet<string> | null>(null);
  /** Ids of the conversations, as they are listed. */
  const [order, setOrder] = useState<string[]>([]);

  const own = channels.filter(({ id, archived }) => !archived || id === opened);
  if (status === "ready" && (!news || !isHeld)) {
    const next = withNews(own, news, opened);
    if (!news || !isSame(news, next)) setNews(next);
  }
  const ordered = [
    ...own.filter(({ id }) => news?.has(id)),
    ...own.filter(({ id }) => !news?.has(id)),
  ];
  const shown = ordered.filter(
    ({ id }, index) => index < LISTED || id === opened,
  );
  const left = ordered.length - shown.length;
  const latest = conversations.map(({ id }) => id);
  if (!isHeld && latest.join() !== order.join()) setOrder(latest);
  const placeOf = ({ id }: ChatChannel) =>
    order.includes(id) ? order.indexOf(id) : order.length;
  const direct = isHeld
    ? [...conversations].sort((a, b) => placeOf(a) - placeOf(b))
    : conversations;
  const withPeople = direct.filter(({ kind }) => kind !== "agent");
  const withAgents = direct.filter(({ kind }) => kind === "agent");

  return (
    <>
      <nav
        aria-label="Channels"
        {...handlers}
        className={`${CHAT_LIST} ${isStart ? "" : "max-md:hidden"}`}
      >
        <ChatSearch workspaceId={workspaceId} channels={ordered}>
          <NavLink
            href={chatThreadsPath(workspaceId)}
            sign={<Icon name="comment" />}
            name="Threads"
            count={threads.unread}
            isCurrent={pathname === chatThreadsPath(workspaceId)}
          />
          {/* What can be done with the channels stands at the end of this line. */}
          <div className={HEADING}>
            <h2>Channels</h2>
            {isMember(state) && (
              <span className="flex">
                <Link
                  href={chatBrowsePath(workspaceId)}
                  prefetch={false}
                  aria-label="Channels durchsuchen"
                  data-tip="Channels durchsuchen"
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
            {shown.map(({ id, name, kind, unread, notify, counts }) => (
              <li key={id}>
                <NavLink
                  href={chatChannelPath(workspaceId, id)}
                  sign={<Icon name={kind === "private" ? "lock" : "hash"} />}
                  name={name}
                  note={kind === "private" ? ", privat" : undefined}
                  count={unread ?? 0}
                  isQuiet={counts === false}
                  isMuted={notify === "muted"}
                  isCurrent={isOpen(id)}
                />
              </li>
            ))}
          </ul>
          {left > 0 && (
            <p
              className={NOTE}
            >{`${left} weitere. Finde sie über die Suche.`}</p>
          )}
          {status === "ready" && own.length === 0 && (
            <p className={NOTE}>
              Noch keine. Sobald dich jemand in einen Channel einlädt, steht er
              hier.
            </p>
          )}
          <div className={HEADING}>
            <h2 id={directId}>Direktnachrichten</h2>
            <PeopleButton
              look="quiet"
              iconOnly
              list="Personen"
              people={{ scope: { kind: "chat_direct", workspaceId } }}
              onPick={(id) => router.push(chatPersonPath(workspaceId, id))}
            >
              Nachricht schreiben
            </PeopleButton>
          </div>
          <ul aria-labelledby={directId}>
            {withPeople.map(({ id, name, person, unread, notify, counts }) => (
              <li key={id}>
                <NavLink
                  href={chatChannelPath(workspaceId, id)}
                  sign={<Avatar name={name} id={person?.id} />}
                  name={name}
                  count={unread ?? 0}
                  isQuiet={counts === false}
                  isMuted={notify === "muted"}
                  isCurrent={isOpen(id)}
                />
              </li>
            ))}
          </ul>
          {state.hasMoreConversations && (
            <Button
              look="quiet"
              className="self-start text-sm"
              onClick={chat.moreConversations}
            >
              Mehr anzeigen
            </Button>
          )}
          {(hasAgents || withAgents.length > 0) && (
            <>
              <div className={HEADING}>
                <h2 id={agentsId}>Agents</h2>
                {hasAgents && (
                  <AgentPicker
                    label="Agent anschreiben"
                    icon="plus"
                    look="quiet"
                    iconOnly
                    running={chat.running}
                    find={chat.api.writableAgents}
                    onPick={({ id }) => void writeTo(id)}
                  />
                )}
              </div>
              <ul aria-labelledby={agentsId}>
                {withAgents.map(
                  ({ id, name, agent, unread, notify, counts }) => (
                    <li key={id}>
                      <NavLink
                        href={chatChannelPath(workspaceId, id)}
                        sign={<Avatar name={name} id={agent?.id} agent />}
                        name={name}
                        state={
                          agent &&
                          !agent.deleted && (
                            <AgentState running={chat.running} id={agent.id} />
                          )
                        }
                        count={unread ?? 0}
                        isQuiet={counts === false}
                        isMuted={notify === "muted"}
                        isCurrent={isOpen(id)}
                      />
                    </li>
                  ),
                )}
              </ul>
              {agentProblem && (
                <p role="alert" className={NOTE}>
                  Die Unterhaltung lässt sich gerade nicht öffnen.
                </p>
              )}
            </>
          )}
        </ChatSearch>
        <p role="status" className="text-muted px-2.5 text-sm">
          {status === "failed" &&
            "Die Channels lassen sich gerade nicht laden. Es wird weiter versucht."}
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
