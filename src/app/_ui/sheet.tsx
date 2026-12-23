"use client";

import {
  useEffect,
  useId,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Button } from "./button";

// The breakpoint of the lg: classes below.
const WIDE = "(min-width: 64rem)";

function watchWidth(onChange: () => void) {
  const query = window.matchMedia(WIDE);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/**
 * Modal dialog: from the bottom edge on a phone, centred on wider screens. With `side` it is a
 * panel at the right edge on wide screens instead, beside the page and not modal. Render it only
 * while it is open; on unmount the focus returns to where it was.
 */
export function Sheet({
  title,
  onClose,
  footer,
  side = false,
  wide: large = false,
  children,
}: {
  title: string;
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
  const wide = useSyncExternalStore(
    watchWidth,
    () => window.matchMedia(WIDE).matches,
    () => false,
  );
  const panel = side && wide;
  useEffect(() => {
    const dialog = ref.current!;
    const before = document.activeElement;
    if (panel) dialog.show();
    else dialog.showModal();
    // Otherwise the first focus lands on the close button.
    (dialog.querySelector<HTMLElement>("[data-autofocus]") ?? dialog).focus();
    return () => {
      dialog.close();
      if (before instanceof HTMLElement) before.focus();
    };
  }, [panel]);
  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      aria-labelledby={titleId}
      data-side-panel={panel ? "" : undefined}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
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
      <header className="flex min-h-14 items-center justify-between gap-2 py-1 pr-3 pl-5">
        <h2
          id={titleId}
          className="min-w-0 text-base font-semibold break-words"
        >
          {title}
        </h2>
        <Button look="quiet" icon="close" label="Schließen" onClick={onClose} />
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-4">
        {children}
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
