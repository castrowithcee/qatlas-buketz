"use client";

import { useState } from "react";
import { flushSync } from "react-dom";
import { Button } from "./button";
import { OutlineList } from "./page-outline-list";
import { useOutline } from "./page-outline-source";
import { Sheet } from "./sheet";

/** Opens the outline on a phone, where a page has no edge for it. */
export function OutlineButton() {
  const { headings, jump } = useOutline();
  const [isOpen, setOpen] = useState(false);
  if (headings.length === 0) return null;
  return (
    <>
      <Button
        look="quiet"
        icon="contents"
        label="Inhaltsverzeichnis"
        aria-haspopup="dialog"
        className="md:hidden noscript:hidden"
        onClick={() => setOpen(true)}
      />
      {isOpen && (
        <Sheet
          title="Auf dieser Seite"
          onClose={() => setOpen(false)}
          footer={null}
        >
          <nav aria-label="Inhaltsverzeichnis">
            <OutlineList
              onJump={(id) => {
                // Closing gives the focus back to the button, and only then the heading can take it.
                flushSync(() => setOpen(false));
                jump(id);
              }}
            />
          </nav>
        </Sheet>
      )}
    </>
  );
}

/** Keeps the place of a button that floats above the page. */
export function OutlineButtonRoom() {
  const { headings } = useOutline();
  return (
    headings.length > 0 && (
      <span
        aria-hidden="true"
        data-outline-room
        className="w-[44px] shrink-0 md:hidden"
      />
    )
  );
}
