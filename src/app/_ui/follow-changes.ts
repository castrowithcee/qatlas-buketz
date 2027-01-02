import { API_V1_PREFIX } from "@/lib/auth/routes";
import type { ChatSaid, ReadState } from "./chat/api";

/**
 * Follows the change stream of a workspace for a part of the page. It asks for a refresh when
 * something the part shows has changed, and tells of the pages of every place. All parts of a tab
 * share one connection per workspace, which is held only while the tab is visible.
 */

export type Connection = "ok" | "offline" | "signed_out" | "lost";

/** Changes this close together make one refresh, a steady stream still one per MAX_WAIT_MS. */
export const QUIET_MS = 300;
export const MAX_WAIT_MS = 2_000;
/** The server sends something at least every 20 seconds. */
export const SILENCE_MS = 45_000;
/** Shorter interruptions are not shown. */
export const OFFLINE_AFTER_MS = 3_000;
export const RETRY_MS = 1_000;
export const RETRY_MAX_MS = 30_000;

export type Change = {
  type: string;
  id: string;
  projectId: string | null;
  teamspaceId?: string;
  personalId?: string;
  baseId?: string;
  kind: string;
  /** After the change. Null for an object without versions. */
  version?: number | null;
};

/** Objects without a place that no view of a place shows. */
const ELSEWHERE = new Set([
  "page",
  "file",
  "workspace_view",
  "project_list_view",
  // Of a workspace, which only the frame shows.
  "symbol",
  "instructions",
  "chat_retention",
  "chat_channel",
  "chat_channel_member",
]);

export const placeOf = ({
  projectId,
  teamspaceId,
  baseId,
  personalId,
}: Change) => projectId ?? teamspaceId ?? baseId ?? personalId ?? null;

/** Of a list that one project has for itself, and that its tasks keep in every other project they are in. */
const OF_TASKS = new Set(["task_status", "task_type"]);

/** What the pages of a project or teamspace show. */
export const shownIn = (placeId: string) => (change: Change) => {
  const changedIn = placeOf(change);
  return changedIn === null
    ? !ELSEWHERE.has(change.type)
    : changedIn === placeId || OF_TASKS.has(change.type);
};

/**
 * What the pages of a base show. Not its entries, their comments and files: whatever shows some of them follows them
 * itself, because it loads only those in sight. Nor its views and forms on pages, which it does not show.
 */
export const shownInBase = (baseId: string) => (change: Change) =>
  change.type !== "base_entry" &&
  change.type !== "base_comment" &&
  change.type !== "base_entry_files" &&
  change.type !== "base_page_view" &&
  change.type !== "base_page_form" &&
  shownIn(baseId)(change);

/** The places this tab is leaving, each with who has to hear of its loss if the tab stays. */
const leaving = new Map<string, (() => void)[]>();
/** The change may come after the answer, while the next page is still loading. */
const LEAVING_MS = 10_000;

/**
 * This tab deletes a place that it shows and then goes elsewhere, so its loss is no surprise. The
 * returned function ends that and says whether the tab goes.
 */
export function leavePlace(placeId: string): (goes: boolean) => void {
  const held: (() => void)[] = [];
  leaving.set(placeId, held);
  const end = () => {
    if (leaving.get(placeId) === held) leaving.delete(placeId);
  };
  return (goes) => {
    if (goes) return void setTimeout(end, LEAVING_MS);
    end();
    for (const tell of held) tell();
  };
}

function tellLoss(placeId: string, tell: () => void) {
  const held = leaving.get(placeId);
  if (held) held.push(tell);
  else tell();
}

/**
 * The same in a project of a personal area, which also shows tasks of the team. What happens to those is
 * told in the projects of the team alone, and access to the last of these decides whether they are shown.
 */
export const shownInPersonal = (projectId: string) => {
  const shown = shownIn(projectId);
  return (change: Change) =>
    shown(change) ||
    change.type.startsWith("task") ||
    (change.kind.startsWith("access_") && !ELSEWHERE.has(change.type));
};

/** What a part of the page hears of the connection it shares with others. */
type Listener = {
  changed: (change: Change) => void;
  /** Changes may have passed unnoticed. */
  missed: () => void;
  connection: (connection: Connection) => void;
  /** Something was written, changed or deleted in a channel of the chat. */
  chat?: (channelId: string, said: ChatSaid) => void;
  /** The account has read in a channel, maybe on another device. */
  chatRead?: (channelId: string, state: ReadState) => void;
  /** The same as chat for a reply in a thread. */
  chatReply?: (channelId: string, threadId: string, said: ChatSaid) => void;
  /** How far the account has read in a thread that it takes part in, after anything happened there. */
  chatThread?: (channelId: string, threadId: string, state: ReadState) => void;
  /** An agent that the account can see in the chat runs. */
  chatAgent?: (agent: { agentId: string; runningUntil: string }) => void;
  /**
   * A connection stands. Unlike changes, what happened in the chat before that is told by none, so
   * whoever shows it has to catch up now, before it takes the next event.
   */
  connected?: () => void;
};

type Stream = {
  isConnected: () => boolean;
  /** Returns how to leave; the last one closes the connection. */
  join: (listener: Listener) => () => void;
};

const streams = new Map<string, Stream>();

function openStream(workspaceId: string): Stream {
  const address = `${API_V1_PREFIX}workspaces/${workspaceId}/changes`;
  const listeners = new Set<Listener>();
  let source: EventSource | null = null;
  let cursor: string | null = null;
  let connected = false;
  let isOffline = false;
  let ended = false;
  let delay = RETRY_MS;
  type Timer = ReturnType<typeof setTimeout> | undefined;
  let silence: Timer;
  let offline: Timer;
  let retry: Timer;

  const hidden = () => document.visibilityState === "hidden";

  function tell(connection: Connection) {
    isOffline = connection === "offline";
    for (const listener of listeners) listener.connection(connection);
  }

  function disconnect() {
    source?.close();
    source = null;
    connected = false;
    for (const timer of [silence, offline, retry]) clearTimeout(timer);
    offline = undefined;
  }

  function close() {
    ended = true;
    disconnect();
    document.removeEventListener("visibilitychange", onVisibility);
    // Whoever comes later begins anew, such as after signing in again.
    streams.delete(workspaceId);
  }

  function end(connection: "signed_out" | "lost") {
    close();
    tell(connection);
  }

  function interrupted() {
    connected = false;
    clearTimeout(silence);
    offline ??= setTimeout(() => tell("offline"), OFFLINE_AFTER_MS);
  }

  /** Only after an event: a stream over the limit opens as well, just to end. */
  function alive() {
    const back = !connected;
    connected = true;
    delay = RETRY_MS;
    clearTimeout(offline);
    offline = undefined;
    clearTimeout(silence);
    silence = setTimeout(() => {
      source?.close();
      interrupted();
      open();
    }, SILENCE_MS);
    if (!back) return;
    tell("ok");
    for (const listener of listeners) listener.connected?.();
  }

  function missed() {
    for (const listener of listeners) listener.missed();
  }

  function received(event: MessageEvent) {
    alive();
    const first = cursor === null;
    cursor = event.lastEventId || cursor;
    // The stream began after the page was read: what happened in between is only in the data.
    if (first) missed();
  }

  function open() {
    // A late answer in giveUp may come before a retry that was planned meanwhile.
    clearTimeout(retry);
    const after = cursor ? `?after=${encodeURIComponent(cursor)}` : "";
    const stream = new EventSource(`${address}/stream${after}`);
    source = stream;
    // A server that never answers counts as silence, too.
    silence = setTimeout(() => {
      stream.close();
      interrupted();
      open();
    }, SILENCE_MS);
    stream.onerror = () => {
      interrupted();
      // Otherwise the browser connects again by itself.
      if (stream.readyState === EventSource.CLOSED) giveUp();
    };
    stream.addEventListener("cursor", received);
    stream.addEventListener("expired", (event) => {
      received(event);
      missed();
    });
    stream.addEventListener("change", (event) => {
      const change = JSON.parse(event.data) as Change;
      if (
        change.kind === "access_lost" &&
        change.type === "workspace" &&
        change.id === workspaceId
      ) {
        return end("lost");
      }
      received(event);
      for (const listener of listeners) listener.changed(change);
    });
    // Without an id: the cursor stays that of the changes.
    stream.addEventListener("chat", (event) => {
      alive();
      const { channelId, ...said } = JSON.parse(event.data);
      for (const listener of listeners) listener.chat?.(channelId, said);
    });
    stream.addEventListener("chat_read", (event) => {
      alive();
      const { channelId, ...state } = JSON.parse(event.data);
      for (const listener of listeners) listener.chatRead?.(channelId, state);
    });
    stream.addEventListener("chat_reply", (event) => {
      alive();
      const { channelId, threadId, ...said } = JSON.parse(event.data);
      for (const listener of listeners) {
        listener.chatReply?.(channelId, threadId, said);
      }
    });
    stream.addEventListener("chat_thread", (event) => {
      alive();
      const { channelId, threadId, ...state } = JSON.parse(event.data);
      for (const listener of listeners) {
        listener.chatThread?.(channelId, threadId, state);
      }
    });
    stream.addEventListener("chat_agent", (event) => {
      alive();
      const agent = JSON.parse(event.data);
      for (const listener of listeners) listener.chatAgent?.(agent);
    });
    stream.addEventListener("end", (event) => {
      const { reason } = JSON.parse(event.data) as { reason: string };
      if (reason === "too_many_streams") return wait();
      end(reason === "access_lost" ? "lost" : "signed_out");
    });
  }

  /** Other windows of the account hold every stream it may have. */
  function wait() {
    source?.close();
    source = null;
    interrupted();
    retry = setTimeout(open, delay);
    delay = Math.min(delay * 2, RETRY_MAX_MS);
  }

  /** The browser does not say why it gave up, so the changes call is asked. */
  function giveUp() {
    source = null;
    clearTimeout(retry);
    retry = setTimeout(async () => {
      const status = await fetch(address).then(
        (response) => response.status,
        () => 0,
      );
      if (ended || source || hidden()) return;
      if (status === 401) end("signed_out");
      else if (status === 404) end("lost");
      else open();
    }, delay);
    delay = Math.min(delay * 2, RETRY_MAX_MS);
  }

  function onVisibility() {
    if (hidden()) disconnect();
    else if (!source) {
      clearTimeout(retry);
      interrupted();
      open();
    }
  }

  document.addEventListener("visibilitychange", onVisibility);
  if (!hidden()) {
    interrupted();
    open();
  }

  return {
    isConnected: () => connected,
    join(listener) {
      listeners.add(listener);
      if (isOffline) listener.connection("offline");
      // The part may show something older than the stream.
      if (cursor !== null) listener.missed();
      if (connected) listener.connected?.();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && !ended) close();
      };
    },
  };
}

function streamOf(workspaceId: string): Stream {
  const stream = streams.get(workspaceId) ?? openStream(workspaceId);
  streams.set(workspaceId, stream);
  return stream;
}

/** Whether the tab hears at once what happens in the workspace. Not while it is hidden. */
export const isStreamConnected = (workspaceId: string) =>
  streams.get(workspaceId)?.isConnected() ?? false;

/** Hears everything the stream of the tab tells, over the connection of followChanges. Returns how to leave. */
export const joinStream = (workspaceId: string, listener: Listener) =>
  streamOf(workspaceId).join(listener);

export function followChanges({
  workspaceId,
  placeId = null,
  concerns,
  refresh,
  onPages = () => {},
  onProjectLost = () => {},
  onConnection,
}: {
  workspaceId: string;
  /** The project or teamspace without which there is nothing left to follow. */
  placeId?: string | null;
  /** Whether the part of the page may show something else after the change. */
  concerns: (change: Change) => boolean;
  /** The caller reports the end of the refresh with refreshed(). */
  refresh: () => void;
  /** Pages of this place or their symbols changed; null when that may be true of any place. */
  onPages?: (placeId: string | null) => void;
  /** The account can no longer see this project, another place than `placeId`. */
  onProjectLost?: (projectId: string) => void;
  onConnection: (connection: Connection) => void;
}) {
  let due = false;
  let busy = false;
  let quiet: ReturnType<typeof setTimeout> | undefined;
  let latest: ReturnType<typeof setTimeout> | undefined;

  const stream = streamOf(workspaceId);

  function flush() {
    clearTimeout(quiet);
    clearTimeout(latest);
    latest = undefined;
    // Without a connection the request would fail and take the whole page with it.
    if (!stream.isConnected() || busy || !due) return;
    due = false;
    busy = true;
    refresh();
  }

  function request() {
    due = true;
    if (!stream.isConnected() || busy) return;
    clearTimeout(quiet);
    quiet = setTimeout(flush, QUIET_MS);
    latest ??= setTimeout(flush, MAX_WAIT_MS);
  }

  const leave = stream.join({
    connection(connection) {
      onConnection(connection);
      if (connection === "ok" && due) request();
    },
    missed() {
      onPages(null);
      request();
    },
    changed(change) {
      const lost = change.kind === "access_lost";
      if (lost && change.id === placeId) {
        stop();
        return tellLoss(change.id, () => onConnection("lost"));
      }
      const changedIn = placeOf(change);
      if (
        changedIn &&
        // A place has a symbol as well, which none of its pages shows.
        (lost ||
          change.type === "page" ||
          (change.type === "symbol" && change.id !== changedIn))
      ) {
        onPages(changedIn);
      }
      if (lost && change.type === "project") {
        tellLoss(change.id, () => onProjectLost(change.id));
      }
      if (concerns(change)) request();
    },
  });

  function stop() {
    clearTimeout(quiet);
    clearTimeout(latest);
    leave();
  }

  return {
    refreshed() {
      busy = false;
      if (due) request();
    },
    stop,
  };
}

/**
 * Tells when the account has lost a place or has one back, which changes what the frame lists.
 * What may have passed unnoticed does not count: every page would load twice.
 */
export function followPlaces(
  workspaceId: string,
  concerns: (change: Change) => boolean,
  changed: () => void,
): () => void {
  let isDue = false;
  const following = followChanges({
    workspaceId,
    concerns(change) {
      const isMeant =
        change.kind.startsWith("access_") &&
        change.type !== "workspace" &&
        !ELSEWHERE.has(change.type) &&
        concerns(change);
      isDue ||= isMeant;
      return isMeant;
    },
    refresh() {
      following.refreshed();
      if (!isDue) return;
      isDue = false;
      changed();
    },
    onConnection: () => {},
  });
  return following.stop;
}
