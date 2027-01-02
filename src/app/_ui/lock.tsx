"use client";

import Link from "next/link";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from "react";
import { NO_ANSWER } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/use-send";
import { Avatar } from "./actor";
import { Button } from "./button";
import { Icon } from "./icons";
import {
  hiddenText,
  lockPersonName,
  type Lock,
  type LockPeople,
} from "./lock-people";
import { LockWindow, useLockChange, type LockWindowProps } from "./lock-window";
import { offerUndo } from "./undo";

/**
 * Something is locked against changes by mistake, or left to certain people. What that is, who may change that and how
 * is known only to whoever shows these parts.
 */

/** Sets it, also after the view is gone, and says what came of it. `isFinal`: it cannot be taken back. */
export type SetLock = (
  isLocked: boolean,
) => Promise<{ ok: boolean; message: string; isFinal?: boolean }>;

const WindowContext = createContext<(() => void) | null>(null);

/** Opens the window of LockScope. Null outside of one. */
export const useLockWindow = () => useContext(WindowContext);

/** Holds the window for all parts in it, some of which come and go with the lock. */
export function LockScope({
  children,
  ...shown
}: LockWindowProps & { children: ReactNode }) {
  const [isOpen, setOpen] = useState(false);
  const state = useLockChange(shown);
  const { setAnswer } = state;
  const open = useCallback(() => {
    setAnswer(undefined);
    setOpen(true);
  }, [setAnswer]);
  return (
    <WindowContext value={open}>
      {children}
      {isOpen && (
        <LockWindow
          {...shown}
          state={state}
          onClose={() => {
            setOpen(false);
            focusLock();
          }}
        />
      )}
    </WindowContext>
  );
}

/** Where the focus goes when what had it is gone. */
export function focusLock() {
  setTimeout(() => {
    if (document.activeElement !== document.body) return;
    document
      .querySelector<HTMLElement>("[data-lock-button]")
      ?.focus({ preventScroll: true });
  });
}

function useSetLock(setLock?: SetLock) {
  const [isBusy, startTransition] = useTransition();
  function set(isLocked: boolean) {
    if (isBusy || !setLock) return;
    startTransition(async () => {
      const answer: Awaited<ReturnType<SetLock>> = await setLock(
        isLocked,
      ).catch(() => ({ ok: false, message: NO_ANSWER }));
      offerUndo({
        text: answer.message,
        failed: !answer.ok,
        ...(answer.ok && !answer.isFinal && { undo: () => setLock(!isLocked) }),
      });
    });
  }
  return { isBusy, set };
}

const LOOK =
  "rounded-control inline-flex shrink-0 items-center data-locked:bg-notice-soft data-locked:text-notice";
const NAMES = { locked: "Gesperrt", restricted: "Eingeschränkt" };

/** The lock in a head, to be used by who may do that. Everybody else only sees that something is locked. */
export function LockMark({
  lock,
  setLock,
  opens = false,
}: {
  lock: Lock | null;
  /** Not for a restriction, which does not end with one click. */
  setLock?: SetLock;
  /** Whether it leads to the window of LockScope. */
  opens?: boolean;
}) {
  const open = useLockWindow();
  const window = opens ? open : null;
  if (window || (setLock && lock !== "restricted")) {
    return <LockButton lock={lock} setLock={setLock} open={window} />;
  }
  if (!lock) return null;
  return (
    <span
      data-tip={NAMES[lock]}
      data-locked
      className={`${LOOK} min-h-target gap-[0.4375rem] px-3 font-[550] max-md:px-2`}
    >
      <Icon name="lock" />
      <span className="max-md:sr-only">{NAMES[lock]}</span>
    </span>
  );
}

const QUIET =
  "in-data-locked:text-notice in-data-locked:hover:text-fg! in-data-locked:hover:bg-transparent!";

function LockButton({
  lock,
  setLock,
  open,
}: {
  lock: Lock | null;
  setLock?: SetLock;
  open: (() => void) | null;
}) {
  const { isBusy, set } = useSetLock(setLock);
  const isToggle = setLock !== undefined && lock !== "restricted";
  return (
    // Without script it does nothing.
    <span
      data-locked={lock ? "" : undefined}
      className={`${LOOK} noscript:hidden`}
    >
      <Button
        look="quiet"
        compact
        icon={lock ? "lock" : "lockOpen"}
        // The name tells the state, so it is no pressed button as well.
        label={
          isToggle
            ? lock
              ? "Gesperrt, entsperren"
              : "Offen, sperren"
            : `${lock ? NAMES[lock] : "Offen"}, zeigen, wer bearbeiten darf`
        }
        data-tip={lock ? NAMES[lock] : "Offen für alle mit Bearbeitungsrecht"}
        aria-description={
          lock ? NAMES[lock] : "Offen für alle mit Bearbeitungsrecht"
        }
        aria-haspopup={isToggle ? undefined : "dialog"}
        aria-busy={isBusy}
        data-lock-button
        className={`${QUIET} max-md:size-[44px]`}
        onClick={() => (isToggle ? set(!lock) : open?.())}
      >
        {lock ? NAMES[lock] : null}
      </Button>
      {open && (
        // A narrow head has no room for it. There the menu leads to the window.
        <Button
          look="quiet"
          icon="chevron"
          label="Festlegen, wer bearbeiten darf"
          data-tip="Wer darf bearbeiten?"
          aria-description="Wer darf bearbeiten?"
          aria-haspopup="dialog"
          className={`${QUIET} w-[24px]! max-md:hidden pointer-coarse:w-[44px]! [&>svg]:size-3`}
          onClick={open}
        />
      )}
    </span>
  );
}

/** The look of what stands between the head and the content. */
export const NOTICE =
  "bg-raise text-muted rounded-control flex flex-wrap gap-2.5 py-2 pr-2 pl-3 text-sm";

/** Says that something is locked, with the way to unlock it for who may do that. */
export function LockNotice({
  setLock,
  children,
}: {
  setLock?: SetLock;
  children: ReactNode;
}) {
  return (
    <div className={`${NOTICE} items-center`}>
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
      if (wasUsed.current) focusLock();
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

/** More of them stand only in the window. */
const NAMED_MAX = 8;

/** Says that something is left to certain people, and as far as that is known to whom. */
export function RestrictionNotice({
  what,
  isIn,
  people,
}: {
  /** At the start of a sentence, such as "Diese Seite". */
  what: string;
  /** Whether the reader is one of them and may edit. */
  isIn: boolean;
  people?: LockPeople;
}) {
  const open = useLockWindow();
  const named = people?.entered.slice(0, NAMED_MAX) ?? [];
  const more = people
    ? people.entered.length - named.length + people.hidden
    : 0;
  return (
    <div className={`${NOTICE} items-start`}>
      <Icon name="lock" className="mt-0.5 size-4" />
      <div className="flex min-w-0 flex-1 basis-40 flex-col gap-1.5">
        <p className="text-fg font-semibold">
          {isIn
            ? "Du gehörst zu den Personen, die hier bearbeiten dürfen"
            : `${what} dürfen nur bestimmte Personen bearbeiten`}
        </p>
        {people && (
          <>
            {named.length + more === 0 ? (
              <p>Noch niemand eingetragen</p>
            ) : (
              <ul
                aria-label="Dürfen bearbeiten"
                className="flex flex-wrap gap-x-3.5 gap-y-1.5"
              >
                {named.map((person) => (
                  <li
                    key={`${person.kind}:${person.id}`}
                    className="inline-flex min-w-0 items-center gap-1.5"
                  >
                    {person.kind === "group" ? (
                      <span className="bg-active inline-flex size-[1.375rem] shrink-0 items-center justify-center rounded-full">
                        <Icon name="users" className="size-3.5" />
                      </span>
                    ) : (
                      <Avatar name={person.name} id={person.id} />
                    )}
                    <span className="min-w-0 wrap-anywhere">
                      {lockPersonName(person)}
                    </span>
                  </li>
                ))}
                {more > 0 && <li>{hiddenText(more)}</li>}
              </ul>
            )}
            {people.from && (
              <p className="wrap-anywhere">
                Festgelegt an {people.from.where}{" "}
                <Link href={people.from.href} className="underline">
                  „{people.from.name}“
                </Link>
              </p>
            )}
          </>
        )}
      </div>
      {open && (
        <Button
          aria-haspopup="dialog"
          className="noscript:hidden"
          onClick={open}
        >
          Ansehen
        </Button>
      )}
    </div>
  );
}
