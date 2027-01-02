"use client";

import {
  startTransition,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { NO_ANSWER } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/use-send";
import { CONTENT_ID } from "./content-id";
import { Icon } from "./icons";

/** What was just done and how to take it back. */
export type UndoOffer = {
  text: string;
  /**
   * Says what came of it. Refused, it can be tried again unless `final`. It has to work without the
   * page that offered it.
   */
  undo: () => Promise<{ ok: boolean; message: string; final?: boolean }>;
};

/** Without undo only the message. */
type Offered = Omit<UndoOffer, "undo"> &
  Partial<Pick<UndoOffer, "undo">> & {
    /** It says that something went wrong, and stays until it is closed. */
    failed?: boolean;
    /** A later message with the same key takes the place of this one. */
    key?: string;
    /** Moves the focus to "Rückgängig", because what had it is gone. */
    focus?: boolean;
    /** Told when the message goes: closed, run out or pushed out. */
    onClose?: () => void;
  };

type Notice = {
  id: number;
  offer: Offered;
  text: string;
  failed: boolean;
  /** There is nothing left to take back. */
  done: boolean;
  busy: boolean;
};

export const NOTICE_MS = 5_000;
const SHOWN = 3;
const NONE: Notice[] = [];

/** Oldest first. Beyond the first three they wait for room. */
let notices = NONE;
let count = 0;
const listeners = new Set<() => void>();
/** Pointers and focus that rest on the stack. While there is one, no time passes. */
const held = new Set<object>();
const POINTER = {};
const left = new Map<number, number>();
const timers = new Map<
  number,
  { since: number; timer: ReturnType<typeof setTimeout> }
>();
const focusWanted = new Set<number>();
/** The hosts of open sheets. Only the last one shows messages, those behind it are out of reach. */
let sheets: object[] = [];

function setSheets(next: object[]) {
  sheets = next;
  for (const listener of listeners) listener();
}

/** Starts and stops the clocks of the messages that are seen. */
function keepTime() {
  const running = new Set(
    held.size > 0
      ? []
      : notices
          .slice(0, SHOWN)
          .filter(({ failed, busy }) => !failed && !busy)
          .map(({ id }) => id),
  );
  for (const [id, { since, timer }] of timers) {
    if (running.has(id)) continue;
    clearTimeout(timer);
    timers.delete(id);
    left.set(id, (left.get(id) ?? NOTICE_MS) - (Date.now() - since));
  }
  for (const id of running) {
    if (timers.has(id)) continue;
    const timer = setTimeout(() => close(id), left.get(id) ?? NOTICE_MS);
    timers.set(id, { since: Date.now(), timer });
  }
}

function set(next: Notice[]) {
  notices = next;
  keepTime();
  for (const listener of listeners) listener();
}

function forget(id: number) {
  clearTimeout(timers.get(id)?.timer);
  timers.delete(id);
  left.delete(id);
  focusWanted.delete(id);
  // What goes from below the pointer does not tell that it was left.
  held.delete(POINTER);
}

function close(id: number) {
  const notice = notices.find((one) => one.id === id);
  if (!notice) return;
  forget(id);
  set(notices.filter((one) => one !== notice));
  notice.offer.onClose?.();
}

/**
 * Shows a message in the stack, with "Rückgängig" when there is a way back. It belongs to the frame
 * of the app, so whoever offers it may be gone when it is used. Null clears everything, which is
 * for tests: to withdraw one message, use dismissNotice.
 */
export function offerUndo(offer: Offered | null) {
  if (!offer) {
    for (const { id } of notices) forget(id);
    held.clear();
    return set(NONE);
  }
  const notice: Notice = {
    id: ++count,
    offer,
    text: offer.text,
    failed: offer.failed ?? false,
    done: false,
    busy: false,
  };
  if (offer.focus) focusWanted.add(notice.id);
  const next = [...notices];
  const same = offer.key
    ? next.findIndex((one) => one.offer.key === offer.key)
    : -1;
  if (same < 0) next.push(notice);
  else {
    forget(next[same]!.id);
    next[same] = notice;
  }
  const dropped: Notice[] = [];
  while (next.length > SHOWN) {
    // Never the one just added: after three errors it waits its turn.
    const at = next.findIndex(
      (one) => one !== notice && !one.failed && !one.busy,
    );
    if (at < 0) break;
    const [gone] = next.splice(at, 1);
    forget(gone!.id);
    dropped.push(gone!);
  }
  set(next);
  for (const gone of dropped) gone.offer.onClose?.();
}

export const isOffered = (key: string) =>
  notices.some(({ offer }) => offer.key === key);

/** Takes away the message with this key, and no other. */
export function dismissNotice(key: string) {
  const notice = notices.find(({ offer }) => offer.key === key);
  if (!notice) return;
  forget(notice.id);
  set(notices.filter((one) => one !== notice));
}

function update(id: number, change: Partial<Notice>) {
  set(notices.map((one) => (one.id === id ? { ...one, ...change } : one)));
}

async function takeBack({ id, offer, busy }: Notice) {
  if (!offer.undo || busy) return;
  update(id, { busy: true });
  const answer = await offer
    .undo()
    .catch(() => ({ ok: false, message: NO_ANSWER, final: false }));
  left.set(id, NOTICE_MS);
  update(id, {
    busy: false,
    text: answer.message,
    failed: !answer.ok,
    done: answer.ok || !!answer.final,
  });
}

function hold(token: object, on: boolean) {
  if (held.has(token) === on) return;
  if (on) held.add(token);
  else held.delete(token);
  keepTime();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/**
 * Whether the last thing used was a key. `:focus-visible` is no help: WebKit gives a button that was clicked no focus,
 * and then shows the one that is set by a script.
 */
let byKey = false;

const ACTION =
  "rounded-control hover:bg-surface/20 min-h-target min-w-target inline-flex shrink-0 cursor-pointer items-center justify-center px-2.5 font-semibold disabled:opacity-60";

function Card({
  notice,
  cameFrom,
}: {
  notice: Notice;
  /** What had the focus before it came to the stack. */
  cameFrom: RefObject<HTMLElement | null>;
}) {
  const { id, offer, text, failed, done, busy } = notice;
  const card = useRef<HTMLDivElement>(null);
  const undo = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!focusWanted.has(id)) return;
    undo.current?.focus();
    // Behind an open dialog it cannot take it.
    if (document.activeElement === undo.current) focusWanted.delete(id);
  }, [id]);
  useLayoutEffect(() => {
    const element = card.current!;
    const origin = cameFrom;
    return () => {
      if (!element.contains(document.activeElement)) return;
      const beside = [
        ...(element.parentElement?.querySelectorAll("button") ?? []),
      ].find((button) => !element.contains(button));
      const back = origin.current?.isConnected ? origin.current : null;
      (beside ?? back ?? document.getElementById(CONTENT_ID))?.focus({
        preventScroll: true,
      });
    };
  }, [cameFrom]);
  return (
    <div
      ref={card}
      className="bg-fg text-surface rounded-box pointer-events-auto flex max-w-full items-center gap-2 py-0.5 ps-3.5 pe-1 text-sm shadow-lg motion-safe:transition motion-safe:starting:translate-y-2 motion-safe:starting:opacity-0"
    >
      {failed ? (
        <p
          role="alert"
          className="flex min-w-0 flex-1 items-center gap-2 py-1 wrap-anywhere"
        >
          <Icon name="warning" />
          {text}
        </p>
      ) : (
        <p className="min-w-0 flex-1 py-1 wrap-anywhere">{text}</p>
      )}
      {offer.undo && !done && (
        <button
          ref={undo}
          type="button"
          data-undo
          aria-keyshortcuts="F8"
          disabled={busy}
          className={ACTION}
          onClick={({ currentTarget }) => {
            const dismiss = currentTarget.nextElementSibling;
            startTransition(async () => {
              await takeBack(notice);
              // The button that was used is gone or was disabled.
              if (document.activeElement === document.body) {
                (dismiss as HTMLElement | null)?.focus();
              }
            });
          }}
        >
          Rückgängig
        </button>
      )}
      <button
        type="button"
        aria-label="Hinweis schließen"
        className={ACTION}
        onClick={() => close(id)}
      >
        <Icon name="close" />
      </button>
    </div>
  );
}

/** Shows what offerUndo was given. F8 leads to the newest message. A modal sheet has one of its own. */
export function UndoHost({ inSheet = false }: { inSheet?: boolean }) {
  const [host] = useState(() => ({}));
  const all = useSyncExternalStore(
    subscribe,
    () => (sheets.at(-1) === (inSheet ? host : undefined) ? notices : NONE),
    () => NONE,
  );
  useLayoutEffect(() => {
    if (!inSheet) return;
    setSheets([...sheets, host]);
    return () => setSheets(sheets.filter((one) => one !== host));
  }, [inSheet, host]);
  const region = useRef<HTMLDivElement>(null);
  const cameFrom = useRef<HTMLElement>(null);
  const [focusToken] = useState(() => ({}));
  const shown = all.slice(0, SHOWN).reverse();
  const isEmpty = shown.length === 0;

  useEffect(() => {
    // What is gone says nothing about having been left.
    if (!isEmpty) return;
    hold(POINTER, false);
    hold(focusToken, false);
  }, [isEmpty, focusToken]);
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      byKey = true;
      if (event.key !== "F8") return;
      const button =
        region.current?.querySelector<HTMLElement>("[data-undo]") ??
        region.current?.querySelector<HTMLElement>("button");
      if (!button) return;
      event.preventDefault();
      button.focus();
    }
    let touchedAt = -Infinity;
    const onTouch = () => void (touchedAt = Date.now());
    const onPointerDown = () => void (byKey = false);
    let last = "";
    // A message that appears below a pointer at rest is not pointed at, but browsers tell of a move there when
    // something scrolls or moves. Nor does a finger point, whose tap is followed by events of a mouse.
    const onPointerMove = (event: PointerEvent) => {
      const place = `${event.clientX} ${event.clientY}`;
      const isMoved = last !== "" && place !== last;
      last = place;
      // The one of the sheet and that behind it listen both.
      if (!isMoved || !region.current!.hasChildNodes()) return;
      hold(
        POINTER,
        event.pointerType !== "touch" &&
          Date.now() - touchedAt > 1_000 &&
          region.current!.contains(event.target as Node),
      );
    };
    const onPointerLeave = () => hold(POINTER, false);
    const root = document.documentElement;
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("touchstart", onTouch, {
      capture: true,
      passive: true,
    });
    document.addEventListener("pointermove", onPointerMove, true);
    root.addEventListener("pointerleave", onPointerLeave);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("touchstart", onTouch, true);
      document.removeEventListener("pointermove", onPointerMove, true);
      root.removeEventListener("pointerleave", onPointerLeave);
      hold(POINTER, false);
      hold(focusToken, false);
    };
  }, [focusToken]);

  return (
    // Always there, so that screen readers announce what appears in it, and only that. In the DOM
    // the newest comes first, on the screen it is the one nearest to the edge.
    <div
      ref={region}
      role="status"
      aria-atomic="false"
      className="pointer-events-none fixed right-2 bottom-[calc(env(safe-area-inset-bottom)+max(var(--phone-room),4.5rem))] left-2 z-40 flex flex-col-reverse items-center gap-2 md:bottom-4"
      onFocus={({ relatedTarget, currentTarget }) => {
        if (
          relatedTarget instanceof HTMLElement &&
          !currentTarget.contains(relatedTarget)
        ) {
          cameFrom.current = relatedTarget;
        }
        // After a click the message may run out although it has the focus.
        if (byKey) hold(focusToken, true);
      }}
      onBlur={({ relatedTarget, currentTarget }) => {
        if (!currentTarget.contains(relatedTarget)) hold(focusToken, false);
      }}
    >
      {shown.map((notice) => (
        <Card key={notice.id} notice={notice} cameFrom={cameFrom} />
      ))}
    </div>
  );
}
