"use client";

import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Button } from "./button";
import { PullHandle, usePullDown } from "./pull-down";
import { useMedia } from "./use-media";

// The breakpoint of the lg: classes below.
const WIDE = "(min-width: 64rem)";

/** Below it a sheet lies at the bottom edge. */
const SMALL = "(width < 40rem)";

/** The place beside the close button. Undefined outside of a sheet, null until it is there. */
const ActionsContext = createContext<HTMLElement | null | undefined>(undefined);

/** Puts what belongs to the content into the head of the sheet around it; without one it stays. */
export function SheetActions({ children }: { children: ReactNode }) {
  const place = useContext(ActionsContext);
  if (place === undefined) return children;
  return place && createPortal(children, place);
}

/**
 * Modal dialog: from the bottom edge on a phone, centred on wider screens. With `side` it is a
 * panel at the right edge on wide screens instead, beside the page and not modal. Render it only
 * while it is open; on unmount the focus returns to where it was.
 */
export function Sheet({
  title,
  head,
  onClose,
  footer,
  side = false,
  wide: large = false,
  children,
}: {
  title: string;
  /** Shown in place of the title, which then only names the dialog. */
  head?: ReactNode;
  onClose: () => void;
  /** null: no footer. */
  footer?: ReactNode;
  side?: boolean;
  /** A dialog that shows content, such as a preview, instead of a few inputs. */
  wide?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const wide = useMedia(WIDE);
  const panel = side && wide;
  usePullDown(ref, onClose, SMALL, !side);
  useEffect(() => {
    const dialog = ref.current!;
    const before = document.activeElement;
    if (panel) dialog.show();
    else dialog.showModal();
    // Otherwise the first focus lands on the close button.
    (dialog.querySelector<HTMLElement>("[data-autofocus]") ?? dialog).focus();
    return () => {
      dialog.close();
      // The text of a page is one element, longer than the window. The page would jump to its beginning.
      if (before instanceof HTMLElement)
        before.focus({ preventScroll: before.isContentEditable });
    };
  }, [panel]);
  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      aria-labelledby={titleId}
      data-side-panel={panel ? "" : undefined}
      onKeyDown={(event) => {
        // While the input method composes, Escape belongs to it.
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        // A sheet inside another one closes alone.
        event.stopPropagation();
        onClose();
      }}
      // Closing requests without a key, such as the back gesture on Android.
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      // The panel lies flush within the content area of AppFrame, which has a margin of 0.5rem.
      className={`text-fg flex-col overflow-hidden open:flex ${side ? "bg-bg" : "bg-surface"} ${
        panel
          ? "border-line rounded-r-content fixed top-2 right-2 bottom-2 left-auto z-30 m-0 h-[calc(100dvh-1rem)] max-h-none w-(--panel-width) max-w-full border pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)]"
          : `rounded-t-sheet backdrop:bg-scrim sm:rounded-sheet mt-auto mb-0 max-h-[88dvh] w-full max-w-none shadow-lg sm:m-auto ${large ? "sm:max-w-3xl" : "sm:max-w-md"} ${side ? "max-md:m-0 max-md:h-dvh max-md:max-h-none max-md:rounded-none max-md:pt-[env(safe-area-inset-top)]" : ""}`
      }`}
    >
      {!side && <PullHandle className="mx-auto mt-2 -mb-1.5 sm:hidden" />}
      <header className="flex min-h-14 items-center justify-between gap-2 py-1 pr-3 pl-5">
        <h2
          id={titleId}
          className={
            head ? "sr-only" : "min-w-0 text-base font-semibold break-words"
          }
        >
          {title}
        </h2>
        {head}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <div ref={setActions} className="contents" />
          <Button
            look="quiet"
            icon="close"
            label="Schließen"
            data-edge-back={side || undefined}
            onClick={onClose}
          />
        </div>
      </header>
      <div
        className={`flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain ${side ? "px-5 py-2" : "p-4"} ${footer === null ? "pb-[max(1rem,env(safe-area-inset-bottom))]" : ""} has-data-pinned:scroll-pb-(--pinned-bar) has-data-pinned:pb-0`}
      >
        <ActionsContext value={actions}>{children}</ActionsContext>
      </div>
      {footer !== null && (
        <footer className="border-line flex flex-wrap justify-end gap-2 border-t p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {footer ?? (
            <Button look="primary" onClick={onClose}>
              Fertig
            </Button>
          )}
        </footer>
      )}
    </dialog>
  );
}
