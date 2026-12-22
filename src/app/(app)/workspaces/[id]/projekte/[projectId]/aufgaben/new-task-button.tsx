"use client";

import Link from "next/link";
import { useState, type ComponentProps } from "react";
import { newTaskPath } from "@/lib/auth/routes";
import { buttonClass } from "@/app/_ui/button";
import { Sheet } from "@/app/_ui/sheet";
import { QuickAdd } from "./quick-add";

/**
 * The button that stays in view. It opens the quick add; without JavaScript, or in a new tab, it
 * leads to the full form.
 */
export function NewTaskButton(
  props: Omit<
    ComponentProps<typeof QuickAdd>,
    "section" | "autoFocus" | "onOpenTask"
  >,
) {
  const [open, setOpen] = useState(false);
  return (
    // Above the navigation bar of small screens.
    <div className="sticky bottom-[calc(4rem+env(safe-area-inset-bottom))] self-end md:bottom-4">
      <Link
        href={newTaskPath(props.workspaceId, props.projectId)}
        aria-haspopup="dialog"
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey) return;
          event.preventDefault();
          setOpen(true);
        }}
        className={`${buttonClass("primary")} shadow-lg`}
      >
        Neue Aufgabe
      </Link>
      {open && (
        <Sheet title="Neue Aufgabe" onClose={() => setOpen(false)}>
          <QuickAdd {...props} autoFocus onOpenTask={() => setOpen(false)} />
        </Sheet>
      )}
    </div>
  );
}
