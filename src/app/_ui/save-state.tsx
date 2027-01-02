"use client";

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Button } from "./button";
import type { Connection } from "./follow-changes";
import { Notice } from "./form";
import { Icon } from "./icons";
import { useAllSaved } from "./use-save";

/** local: kept on this device; saving: on its way; confirmed: the server has it; failed: not accepted or no answer. */
export type SaveState = "local" | "saving" | "confirmed" | "failed";

/** Only a save that takes longer than this is worth a word. */
export const SLOW_AFTER_MS = 3_000;
export const RESTORED_MS = 3_000;
export const RESTORED_TEXT = "Wieder verbunden, alles ist gespeichert.";

const FAILED = {
  icon: "warning",
  text: "Speichern fehlgeschlagen",
  tone: "text-negative",
} as const;
const RESTORED = {
  icon: "check",
  text: RESTORED_TEXT,
  tone: "text-positive",
} as const;
const CUT_OFF = {
  icon: "warning",
  text: "Keine Verbindung, noch nicht gespeichert",
  tone: "text-negative",
} as const;
// `local` is not necessarily kept on the device, so neither text may say so.
const SLOW = {
  local: { icon: "save", text: "Noch nicht gespeichert", tone: "text-muted" },
  saving: { icon: "save", text: "Wird noch gespeichert", tone: "text-muted" },
} as const;

function followConnection(listener: () => void) {
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);
  return () => {
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
  };
}

/** The connection that a notice above the page tells about, null without such a notice. */
export const ConnectionTold = createContext<Connection | null>(null);

/**
 * Whether to say that all is well again: for a moment, after trouble that could be seen, and only
 * once nothing is left unconfirmed.
 */
export function useRestored(trouble: boolean, isSaved: boolean) {
  const [had, setHad] = useState(false);
  const allSaved = useAllSaved();
  if (trouble && !had) setHad(true);
  const restored = had && !trouble && isSaved && allSaved;
  useEffect(() => {
    if (!restored) return;
    const timer = setTimeout(() => setHad(false), RESTORED_MS);
    return () => clearTimeout(timer);
  }, [restored]);
  return { had, restored };
}

/** Counts from the first unconfirmed change, however often it changes meanwhile. */
function useSlow(isPending: boolean) {
  const [slow, setSlow] = useState(false);
  if (slow && !isPending) setSlow(false);
  useEffect(() => {
    if (!isPending) return;
    const timer = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    return () => clearTimeout(timer);
  }, [isPending]);
  return slow;
}

/**
 * The state alone, for a place that is one of many and must not announce each change. It shows
 * nothing while all goes well; `data-save` always tells the state.
 */
export function SaveLook({
  state,
  compact = false,
  isOffline,
}: {
  state: SaveState;
  /** A phone shows the sign alone, with "always" every screen does. */
  compact?: boolean | "always";
  /** Given where a notice beside it tells about the connection. */
  isOffline?: boolean;
}) {
  const online = useSyncExternalStore(
    followConnection,
    () => navigator.onLine,
    () => true,
  );
  const pending = state === "local" || state === "saving";
  const cut = isOffline ?? (!online && pending);
  const slow = useSlow(pending);
  const told = useContext(ConnectionTold);
  // isOffline is about a connection of its own, which can break while that of the page is fine.
  const isTold = isOffline === undefined ? told !== null : told === "offline";
  const { had, restored } = useRestored(
    state === "failed" || (cut && !isTold),
    state === "confirmed",
  );
  const look = restored
    ? RESTORED
    : state === "failed"
      ? FAILED
      : !pending || isOffline
        ? null
        : cut
          ? CUT_OFF
          : slow || had
            ? SLOW[state]
            : null;
  if (!look) return <span data-save={state} hidden />;
  const always = compact === "always";
  return (
    <span
      data-save={state}
      data-tip={always ? look.text : undefined}
      className={`inline-flex items-center gap-1 text-sm ${look.tone}`}
    >
      <Icon name={look.icon} />
      <span
        className={
          always
            ? "sr-only noscript:not-sr-only"
            : compact && !restored
              ? "max-md:sr-only"
              : ""
        }
      >
        {look.text}
      </span>
    </span>
  );
}

/** Always render it, also without a state: a live region only announces later changes. */
export function SaveMark({
  state,
  compact,
  isOffline,
}: {
  state?: SaveState;
  compact?: boolean | "always";
  isOffline?: boolean;
}) {
  return (
    // With nothing to show it takes no room, not even a gap, and stays a live region.
    <span
      role="status"
      className="inline-flex text-sm empty:absolute has-[>[hidden]]:absolute"
    >
      {state && (
        <SaveLook state={state} compact={compact} isOffline={isOffline} />
      )}
    </span>
  );
}

/**
 * What `useSave` tells about one input and what can be done about it. Belongs into the form of the
 * input: sending is its submit button. When somebody else changed the value too, both stand next
 * to each other, given as `current` and `own`.
 */
export function SaveBar({
  save,
  editor = false,
  submitLabel,
  field,
  trigger,
  onDiscard = save.discard,
  current,
  own,
}: {
  save: {
    state?: SaveState;
    unsent: boolean;
    sending: boolean;
    message?: string;
    current?: unknown;
    discard: () => void;
    overwrite: () => void;
  };
  /**
   * For a form that opens and closes: it offers to save and to cancel also before anything is
   * entered, and the mark stands outside, where it is still seen after closing.
   */
  editor?: boolean;
  /** Names the submit button, which is then offered also before anything is entered. */
  submitLabel?: string;
  /** An input that is sent: the button named by `submitLabel` stands beside it. */
  field?: ReactNode;
  /**
   * For an input that opens in place and saves by itself: what opens it, and takes the focus back.
   * The mark stands beside it, and the bar only offers what to do with an input that is not saved.
   */
  trigger?: { current: Pick<HTMLElement, "focus"> | null };
  onDiscard?: () => void;
  current?: ReactNode;
  own?: ReactNode;
}) {
  const conflict = save.current !== undefined;
  const bar = useRef<HTMLDivElement>(null);
  // The buttons go away with what they do; the focus stays in their place.
  const keepFocus = () => (trigger ?? bar).current?.focus();
  const waits = save.unsent && !save.sending;
  function discard() {
    keepFocus();
    onDiscard();
  }
  if (field) {
    return (
      <div ref={bar} tabIndex={-1} className="flex flex-col gap-1">
        {save.message && <Notice tone="error">{save.message}</Notice>}
        {/* With large text the button goes below. */}
        <div className="flex flex-wrap items-end justify-end gap-2">
          <div className="min-w-0 flex-1 basis-48">{field}</div>
          <Button type="submit" disabled={save.sending} onClick={keepFocus}>
            {save.state === "failed" ? "Erneut senden" : submitLabel}
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-x-2">
          <SaveMark state={save.state} />
          {save.unsent && (
            <Button look="quiet" onClick={discard} disabled={save.sending}>
              Abbrechen
            </Button>
          )}
        </div>
      </div>
    );
  }
  return (
    <div ref={bar} tabIndex={-1} className="flex flex-col gap-2 empty:hidden">
      {!editor && !trigger && <SaveMark state={save.state} />}
      {save.message ? (
        <Notice tone="error">{save.message}</Notice>
      ) : (
        trigger &&
        waits && <Notice>Deine Eingabe ist noch nicht gespeichert.</Notice>
      )}
      {conflict && (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(9rem,100%),1fr))] gap-2">
          <Side title="Aktueller Stand" value={current}>
            <Button onClick={discard}>Aktuellen Stand behalten</Button>
          </Side>
          <Side title="Deine Eingabe" value={own}>
            <Button
              type="submit"
              onClick={(event) => {
                // Without JavaScript the form is sent, based on the current value.
                event.preventDefault();
                keepFocus();
                save.overwrite();
              }}
            >
              Deine Eingabe übernehmen
            </Button>
          </Side>
        </div>
      )}
      {!conflict && (editor || submitLabel || waits) && (
        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            look={trigger ? "secondary" : "primary"}
            disabled={save.sending}
            onClick={keepFocus}
          >
            {trigger || save.state === "failed"
              ? "Erneut senden"
              : (submitLabel ?? "Speichern")}
          </Button>
          {(!submitLabel || save.unsent) && (
            <Button onClick={discard} disabled={save.sending}>
              {trigger ? "Verwerfen" : "Abbrechen"}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function Side({
  title,
  value,
  children,
}: {
  title: string;
  value: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className="border-line rounded-box flex min-w-0 flex-col gap-2 border p-2 text-sm"
    >
      <h4 className="font-semibold">{title}</h4>
      {/* Focusable, so that a long text can be scrolled with the keyboard. */}
      <div
        tabIndex={0}
        className="max-h-60 flex-1 overflow-y-auto break-words whitespace-pre-wrap"
      >
        {value}
      </div>
      {children}
    </section>
  );
}
