import { API_V1_PREFIX } from "@/lib/auth/routes";

/**
 * Follows the change stream of a workspace. It asks for a refresh of the page when something the
 * open place, a project or a teamspace, shows has changed, and tells of the pages of every place.
 * Holds a connection only while the tab is visible.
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

type Change = {
  type: string;
  id: string;
  projectId: string | null;
  teamspaceId?: string;
  baseId?: string;
  kind: string;
};

/** Objects without a place that no view of a place shows. */
const ELSEWHERE = new Set(["page", "file", "workspace_view"]);

export function followChanges({
  workspaceId,
  placeId,
  refresh,
  onPages,
  onConnection,
}: {
  workspaceId: string;
  /** Null: no place is open, only the pages are followed. */
  placeId: string | null;
  /** The caller reports the end of the refresh with refreshed(). */
  refresh: () => void;
  /** Pages of this place changed; null when that may be true of any place. */
  onPages: (placeId: string | null) => void;
  onConnection: (connection: Connection) => void;
}) {
  const address = `${API_V1_PREFIX}workspaces/${workspaceId}/changes`;
  let source: EventSource | null = null;
  let cursor: string | null = null;
  let connected = false;
  let ended = false;
  let due = false;
  let busy = false;
  let delay = RETRY_MS;
  type Timer = ReturnType<typeof setTimeout> | undefined;
  let quiet: Timer;
  let latest: Timer;
  let silence: Timer;
  let offline: Timer;
  let retry: Timer;

  const hidden = () => document.visibilityState === "hidden";

  function flush() {
    clearTimeout(quiet);
    clearTimeout(latest);
    latest = undefined;
    // Without a connection the request would fail and take the whole page with it.
    if (!connected || busy || !due) return;
    due = false;
    busy = true;
    refresh();
  }

  function request() {
    if (placeId === null) return;
    due = true;
    if (!connected || busy) return;
    clearTimeout(quiet);
    quiet = setTimeout(flush, QUIET_MS);
    latest ??= setTimeout(flush, MAX_WAIT_MS);
  }

  function disconnect() {
    source?.close();
    source = null;
    connected = false;
    for (const timer of [quiet, latest, silence, offline, retry]) {
      clearTimeout(timer);
    }
    latest = offline = undefined;
  }

  function end(connection: "signed_out" | "lost") {
    ended = true;
    disconnect();
    onConnection(connection);
  }

  function interrupted() {
    connected = false;
    clearTimeout(silence);
    offline ??= setTimeout(() => onConnection("offline"), OFFLINE_AFTER_MS);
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
    if (back) {
      onConnection("ok");
      if (due) request();
    }
  }

  function missed() {
    onPages(null);
    request();
  }

  function received(event: MessageEvent) {
    alive();
    const first = cursor === null;
    cursor = event.lastEventId || cursor;
    // The stream began after the page was read: what happened in between is only in the data.
    if (first) missed();
  }

  function lostAccess(change: Change) {
    return (
      change.kind === "access_lost" &&
      (change.type === "workspace"
        ? change.id === workspaceId
        : change.id === placeId)
    );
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
      if (lostAccess(change)) return end("lost");
      received(event);
      const changedIn =
        change.projectId ?? change.teamspaceId ?? change.baseId ?? null;
      const ofPages = change.type === "page" || change.kind === "access_lost";
      if (ofPages && changedIn) onPages(changedIn);
      if (
        changedIn === null ? !ELSEWHERE.has(change.type) : changedIn === placeId
      ) {
        request();
      }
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
    if (ended) return;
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
    refreshed() {
      busy = false;
      if (due) request();
    },
    stop() {
      ended = true;
      disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
    },
  };
}
