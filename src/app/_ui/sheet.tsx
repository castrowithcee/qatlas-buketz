"use client";

import {
  useEffect,
  useId,
  useRef,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type SyntheticEvent,
} from "react";
import { Button } from "./button";
import { PullHandle, usePullDown } from "./pull-down";

/** Below it a sheet lies at the bottom edge. */
const SMALL = "(width < 40rem)";

/**
 * Opens the dialog of the returned ref as long as it is rendered. The focus returns to where it was
 * before. When the dialog becomes modal or stops to be, what had the focus in it keeps it.
 */
export function useDialog(isModal = true) {
  const ref = useRef<HTMLDialogElement>(null);
  // Before the effect below moves the focus.
  useEffect(() => {
    const dialog = ref.current!;
    const before = document.activeElement;
    return () => {
      dialog.close();
      // The text of a page is one element, longer than the window. The page would jump to its beginning.
      if (before instanceof HTMLElement)
        before.focus({ preventScroll: before.isContentEditable });
    };
  }, []);
  useEffect(() => {
    const dialog = ref.current!;
    const active = document.activeElement;
    const restore =
      dialog.open && active instanceof HTMLElement && dialog.contains(active)
        ? keepFocus(active)
        : null;
    if (dialog.open) dialog.close();
    if (isModal) dialog.showModal();
    else dialog.show();
    restore?.();
    if (restore && dialog.contains(document.activeElement)) return;
    // Otherwise the first focus lands on the close button.
    (dialog.querySelector<HTMLElement>("[data-autofocus]") ?? dialog).focus();
  }, [isModal]);
  return ref;
}

/** Remembers the focus with the cursor in it. Browsers may set another one in an editable text. */
function keepFocus(element: HTMLElement) {
  const selection = document.getSelection();
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection ?? {};
  return () => {
    element.focus({ preventScroll: true });
    if (!element.isContentEditable || !anchorNode || !focusNode) return;
    if (!element.contains(anchorNode) || !element.contains(focusNode)) return;
    selection!.setBaseAndExtent(
      anchorNode,
      anchorOffset!,
      focusNode,
      focusOffset!,
    );
  };
}

/** Where the mouse went down: marking text in a dialog may end beside it, which must not close it. */
let pressed: EventTarget | null = null;

/** Everything that asks a dialog to close, besides its button. */
export const closeRequests = (onClose: () => void) => ({
  onKeyDown(event: KeyboardEvent) {
    // While the input method composes, Escape belongs to it.
    if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    // A sheet inside another one closes alone.
    event.stopPropagation();
    onClose();
  },
  // Closing requests without a key, such as the back gesture on Android.
  onCancel(event: SyntheticEvent) {
    event.preventDefault();
    event.stopPropagation();
    onClose();
  },
  onMouseDown(event: MouseEvent) {
    pressed = event.target;
  },
  onClick({ target, currentTarget }: MouseEvent) {
    if (target === currentTarget && target === pressed) onClose();
  },
});

/**
 * Modal dialog: from the bottom edge on a phone, centred on wider screens. Render it only while it is
 * open; on unmount the focus returns to where it was.
 */
export function Sheet({
  title,
  head,
  onClose,
  footer,
  closeLabel = "Schließen",
  wide = false,
  full = false,
  children,
}: {
  title: string;
  /** Shown in place of the title, which then only names the dialog. */
  head?: ReactNode;
  onClose: () => void;
  /** null: no footer. */
  footer?: ReactNode;
  /** For a sheet whose texts are in the language of the page. */
  closeLabel?: string;
  /** A dialog that shows content, such as a preview, instead of a few inputs. "extra" has room for two columns. */
  wide?: boolean | "extra";
  /** Takes the whole screen of a phone. */
  full?: boolean;
  children: ReactNode;
}) {
  const ref = useDialog();
  const titleId = useId();
  usePullDown(ref, onClose, SMALL);
  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      aria-labelledby={titleId}
      {...closeRequests(onClose)}
      className={`text-fg bg-surface rounded-t-sheet backdrop:bg-scrim sm:rounded-sheet mt-auto mb-0 max-h-[88dvh] w-full max-w-none flex-col overflow-hidden shadow-lg open:flex sm:m-auto ${wide === "extra" ? "sm:max-w-[min(61.25rem,calc(100vw-3rem))]" : wide ? "sm:max-w-3xl" : "sm:max-w-md"} ${full ? "max-sm:h-dvh max-sm:max-h-none max-sm:rounded-none max-sm:pt-[env(safe-area-inset-top)]" : ""}`}
    >
      <PullHandle className="mx-auto mt-2 -mb-1.5 sm:hidden" />
      <header className="flex min-h-14 shrink-0 items-center justify-between gap-2 py-1 pr-3 pl-5">
        <h2
          id={titleId}
          className={
            head ? "sr-only" : "min-w-0 text-base font-semibold break-words"
          }
        >
          {title}
        </h2>
        {head}
        <div className="ml-auto shrink-0">
          <Button
            look="quiet"
            icon="close"
            label={closeLabel}
            onClick={onClose}
          />
        </div>
      </header>
      <div
        className={`flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-4 ${footer === null ? "pb-[max(1rem,env(safe-area-inset-bottom))]" : ""}`}
      >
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
