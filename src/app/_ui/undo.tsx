"use client";

import {
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
  type Ref,
} from "react";
import { NO_ANSWER } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/use-send";
import { Button } from "./button";
import { Notice } from "./form";

/** What was just done and how to take it back. */
export type UndoOffer = {
  text: string;
  /** Says what came of it. Refused, it can be tried again. */
  undo: () => Promise<{ ok: boolean; message: string }>;
};

/** Without undo only the message. */
type Offered = Omit<UndoOffer, "undo"> & Partial<Pick<UndoOffer, "undo">>;

let offered: Offered | null = null;
const listeners = new Set<() => void>();

/**
 * Shows the message with "Rückgängig", in place of the one before; null takes it away. It belongs to
 * the frame of the app, so whoever offers it may be gone when it is used.
 */
export function offerUndo(offer: Offered | null) {
  offered = offer;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const useUndoOffer = () =>
  useSyncExternalStore(
    subscribe,
    () => offered,
    () => null,
  );

/** The look of such a message. It waits for the close button, without a time limit. */
export function UndoBar({
  text,
  failed,
  onUndo,
  busy,
  undoRef,
  closeRef,
  onClose,
}: {
  /** Null: there is nothing to say. */
  text: string | null;
  /** The text says why it was not taken back. */
  failed: boolean;
  onUndo?: () => void;
  busy: boolean;
  undoRef?: Ref<HTMLButtonElement>;
  closeRef?: Ref<HTMLButtonElement>;
  onClose: () => void;
}) {
  return (
    // Always there, so that screen readers announce what appears in it.
    <div
      role="status"
      className="fixed right-2 bottom-[calc(env(safe-area-inset-bottom)+max(var(--phone-room),4.5rem))] left-2 z-40 md:bottom-4 md:left-auto md:max-w-sm"
    >
      {text !== null && (
        <div className="bg-surface text-fg border-control rounded-box flex flex-wrap items-center justify-end gap-2 border p-2 shadow-lg">
          <div className="min-w-0 flex-1 basis-32 text-sm wrap-anywhere">
            {failed ? <Notice tone="error">{text}</Notice> : text}
          </div>
          {onUndo && (
            <Button ref={undoRef} onClick={onUndo} disabled={busy}>
              Rückgängig
            </Button>
          )}
          <Button
            ref={closeRef}
            look="quiet"
            icon="close"
            label="Hinweis schließen"
            onClick={onClose}
          />
        </div>
      )}
    </div>
  );
}

/** Shows what offerUndo was given. */
export function UndoHost() {
  const offer = useUndoOffer();
  const [answered, setAnswered] = useState<{
    offer: Offered;
    ok: boolean;
    message: string;
  }>();
  const [busy, startTransition] = useTransition();
  const close = useRef<HTMLButtonElement>(null);
  const answer = answered?.offer === offer ? answered : undefined;

  function undo() {
    const back = offer?.undo;
    if (!back) return;
    startTransition(async () => {
      const result = await back().catch(() => ({
        ok: false,
        message: NO_ANSWER,
      }));
      setAnswered({ offer, ...result });
      // The button that was used is gone or was disabled.
      if (document.activeElement === document.body) close.current?.focus();
    });
  }

  return (
    <UndoBar
      text={offer && (answer?.message ?? offer.text)}
      failed={answer?.ok === false}
      onUndo={answer?.ok || !offer?.undo ? undefined : undo}
      busy={busy}
      closeRef={close}
      onClose={() => offerUndo(null)}
    />
  );
}
