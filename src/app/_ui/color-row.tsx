"use client";

import { useRef, useState, type ReactNode } from "react";
import { placeByRoom } from "./place-box";
import { PopoverBox } from "./popover-box";

/** A setting of a color: its name, and a swatch that opens what chooses it beside it. */
export function ColorRow({
  label,
  note,
  swatch,
  height = 300,
  onOpen,
  children,
}: {
  label: string;
  /** What is chosen, in words. */
  note?: string;
  /** CSS of the color; without one the swatch is crossed out. */
  swatch?: string;
  /** About as high as the box gets, to choose the side it opens to. */
  height?: number;
  onOpen?: () => void;
  children: ReactNode;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [isOpen, setOpen] = useState(false);
  /** A press on the button of an open box closes it before the click comes, which must not open it again. */
  const wasOpen = useRef(false);

  function close() {
    const active = document.activeElement;
    if (!active || active === document.body || box.current?.contains(active)) {
      button.current!.focus();
    }
    setOpen(false);
  }

  return (
    <div className="min-h-target flex items-center justify-between gap-3 text-sm">
      <span className="min-w-0 wrap-anywhere">
        {label}
        {note && <span className="text-muted"> ({note})</span>}
      </span>
      <button
        ref={button}
        type="button"
        // Safari leaves out buttons otherwise.
        tabIndex={0}
        aria-label={`${label} wählen`}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        onPointerDown={() => {
          wasOpen.current = isOpen;
        }}
        onClick={() => {
          if (wasOpen.current) close();
          else {
            onOpen?.();
            setOpen(true);
          }
          wasOpen.current = false;
        }}
        className="border-control rounded-control h-9 w-16 shrink-0 cursor-pointer border p-1 pointer-coarse:h-11"
      >
        <span
          className="block size-full rounded-[0.25rem] forced-color-adjust-none"
          style={{
            background:
              swatch ??
              "linear-gradient(to top right, transparent calc(50% - 1px), var(--muted) 50%, transparent calc(50% + 1px))",
          }}
        />
      </button>
      {isOpen && (
        <PopoverBox
          box={box}
          role="dialog"
          label={label}
          state="open"
          anchor={() => button.current!.getBoundingClientRect()}
          arrange={(element, beside) => {
            element.style.maxHeight = "";
            const size = { width: element.offsetWidth, height };
            element.style.maxHeight = `${placeByRoom(element, beside, size)}px`;
          }}
          focus={(element) => element.focus({ preventScroll: true })}
          onKeyDownCapture={(event) => {
            if (event.key !== "Escape") return;
            // The window around it would close as well.
            event.preventDefault();
            event.stopPropagation();
            close();
          }}
          onClose={close}
          className="overflow-y-auto md:w-64"
        >
          <div
            className="flex flex-col gap-3 p-3 max-md:pb-[calc(0.75rem+env(safe-area-inset-bottom))]"
            onBlur={({ relatedTarget }) => {
              if (relatedTarget && !box.current?.contains(relatedTarget)) {
                close();
              }
            }}
          >
            {children}
          </div>
        </PopoverBox>
      )}
    </div>
  );
}
