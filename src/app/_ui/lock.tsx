"use client";

import { useEffect, useRef, useTransition, type ReactNode } from "react";
import { NO_ANSWER } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/use-send";
import { Button } from "./button";
import { Icon } from "./icons";
import { offerUndo } from "./undo";

/**
 * Something is locked against changes by mistake. What that is, who may lock it and how is known only to whoever shows
 * these parts.
 */

/** Sets it, also after the view is gone, and says what came of it. */
export type SetLock = (
  isLocked: boolean,
) => Promise<{ ok: boolean; message: string }>;

function useSetLock(setLock: SetLock) {
  const [isBusy, startTransition] = useTransition();
  function set(isLocked: boolean) {
    if (isBusy) return;
    startTransition(async () => {
      const { ok, message } = await setLock(isLocked).catch(() => ({
        ok: false,
        message: NO_ANSWER,
      }));
      offerUndo({
        text: message,
        ...(ok && { undo: () => setLock(!isLocked) }),
      });
    });
  }
  return { isBusy, set };
}

const LOOK =
  "rounded-control inline-flex shrink-0 items-center data-locked:bg-notice-soft data-locked:text-notice";

/** The lock in a head, to be used by who may do that. Everybody else only sees that something is locked. */
export function LockMark({
  isLocked,
  setLock,
}: {
  isLocked: boolean;
  setLock?: SetLock;
}) {
  if (setLock) return <LockButton isLocked={isLocked} setLock={setLock} />;
  if (!isLocked) return null;
  return (
    <span
      title="Gesperrt"
      data-locked
      className={`${LOOK} min-h-target gap-[0.4375rem] px-3 font-[550] max-md:px-2`}
    >
      <Icon name="lock" />
      <span className="max-md:sr-only">Gesperrt</span>
    </span>
  );
}

function LockButton({
  isLocked,
  setLock,
}: {
  isLocked: boolean;
  setLock: SetLock;
}) {
  const { isBusy, set } = useSetLock(setLock);
  return (
    // Without script it does nothing.
    <span
      data-locked={isLocked || undefined}
      className={`${LOOK} noscript:hidden`}
    >
      <Button
        look="quiet"
        compact
        icon={isLocked ? "lock" : "lockOpen"}
        // The name tells the state, so it is no pressed button as well.
        label={isLocked ? "Gesperrt, entsperren" : "Offen, sperren"}
        title={isLocked ? "Gesperrt" : "Offen für alle mit Bearbeitungsrecht"}
        aria-busy={isBusy}
        data-lock-button
        className="in-data-locked:text-notice in-data-locked:hover:text-fg! in-data-locked:hover:bg-transparent! max-md:size-[44px]"
        onClick={() => set(!isLocked)}
      >
        {isLocked ? "Gesperrt" : null}
      </Button>
    </span>
  );
}

/** Says that something is locked, with the way to unlock it for who may do that. */
export function LockNotice({
  setLock,
  children,
}: {
  setLock?: SetLock;
  children: ReactNode;
}) {
  return (
    <div className="bg-raise text-muted rounded-control flex flex-wrap items-center gap-2.5 py-2 pr-2 pl-3 text-sm">
      <Icon name="lock" />
      <p className="min-w-0 flex-1 basis-40">{children}</p>
      {setLock && <UnlockButton setLock={setLock} />}
    </div>
  );
}

function UnlockButton({ setLock }: { setLock: SetLock }) {
  const { isBusy, set } = useSetLock(setLock);
  const wasUsed = useRef(false);
  // It goes with the lock, and the focus with it.
  useEffect(
    () => () => {
      if (!wasUsed.current) return;
      setTimeout(() => {
        if (document.activeElement !== document.body) return;
        document
          .querySelector<HTMLElement>("[data-lock-button]")
          ?.focus({ preventScroll: true });
      });
    },
    [],
  );
  return (
    <Button
      aria-busy={isBusy}
      className="noscript:hidden"
      onClick={() => {
        wasUsed.current = true;
        set(false);
      }}
    >
      Entsperren
    </Button>
  );
}
