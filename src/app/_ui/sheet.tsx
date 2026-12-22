"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { Button } from "./button";

/**
 * Modal dialog: from the bottom edge on a phone, centred on wider screens. Render it only while
 * it is open; on unmount the focus returns to where it was.
 */
export function Sheet({
  title,
  onClose,
  footer,
  children,
}: {
  title: string;
  onClose: () => void;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current!;
    const before = document.activeElement;
    dialog.showModal();
    // Otherwise the first focus lands on the close button.
    (dialog.querySelector<HTMLElement>("[data-autofocus]") ?? dialog).focus();
    return () => {
      dialog.close();
      if (before instanceof HTMLElement) before.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        onClose();
      }}
      // Closing requests without a key, such as the back gesture on Android.
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="bg-surface text-fg rounded-t-sheet backdrop:bg-scrim sm:rounded-sheet mt-auto mb-0 max-h-[88dvh] w-full max-w-none flex-col overflow-hidden open:flex sm:m-auto sm:max-w-md"
    >
      <header className="border-line flex items-center justify-between gap-2 border-b py-1 pr-1 pl-4">
        <h2
          id={titleId}
          className="min-w-0 text-base font-semibold break-words"
        >
          {title}
        </h2>
        <Button look="quiet" icon="close" label="Schließen" onClick={onClose} />
      </header>
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain p-4">
        {children}
      </div>
      <footer className="border-line flex flex-wrap justify-end gap-2 border-t p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        {footer ?? (
          <Button look="primary" onClick={onClose}>
            Fertig
          </Button>
        )}
      </footer>
    </dialog>
  );
}
