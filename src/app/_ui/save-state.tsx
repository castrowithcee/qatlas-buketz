"use client";

import { useRef, type ReactNode } from "react";
import { Button } from "./button";
import { Notice } from "./form";
import { Icon } from "./icons";

/** local: kept on this device; saving: on its way; confirmed: the server has it; failed: not accepted or no answer. */
export type SaveState = "local" | "saving" | "confirmed" | "failed";

const LOOK = {
  local: { icon: "save", text: "Lokal gespeichert", tone: "text-muted" },
  saving: { icon: "save", text: "Wird gespeichert", tone: "text-muted" },
  confirmed: {
    icon: "check",
    text: "Vom Server bestätigt",
    tone: "text-positive",
  },
  failed: {
    icon: "warning",
    text: "Speichern fehlgeschlagen",
    tone: "text-negative",
  },
} as const;

/** The state alone, for a place that is one of many and must not announce each change. */
export function SaveLook({
  state,
  compact = false,
}: {
  state: SaveState;
  /** A phone shows the sign alone. */
  compact?: boolean;
}) {
  const look = LOOK[state];
  return (
    <span className={`inline-flex items-center gap-1 text-sm ${look.tone}`}>
      <Icon name={look.icon} />
      <span className={compact ? "max-md:sr-only" : ""}>{look.text}</span>
    </span>
  );
}

/** Always render it, also without a state: a live region only announces later changes. */
export function SaveMark({ state }: { state?: SaveState }) {
  return (
    <span role="status" className="inline-flex text-sm">
      {state && <SaveLook state={state} />}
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
  onDiscard?: () => void;
  current?: ReactNode;
  own?: ReactNode;
}) {
  const conflict = save.current !== undefined;
  const bar = useRef<HTMLDivElement>(null);
  // The buttons go away with what they do; the focus stays in their place.
  const keepFocus = () => bar.current!.focus();
  function discard() {
    keepFocus();
    onDiscard();
  }
  return (
    <div ref={bar} tabIndex={-1} className="flex flex-col gap-2">
      {!editor && <SaveMark state={save.state} />}
      {save.message && <Notice tone="error">{save.message}</Notice>}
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
      {!conflict &&
        (editor || submitLabel || (save.unsent && !save.sending)) && (
          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              look="primary"
              disabled={save.sending}
              onClick={keepFocus}
            >
              {save.state === "failed"
                ? "Erneut senden"
                : (submitLabel ?? "Speichern")}
            </Button>
            {(!submitLabel || save.unsent) && (
              <Button onClick={discard} disabled={save.sending}>
                Abbrechen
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
