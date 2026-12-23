"use client";

import Link from "next/link";
import { useState, type ComponentProps } from "react";
import { newTaskPath } from "@/lib/auth/routes";
import { buttonClass } from "@/app/_ui/button";
import { Icon } from "@/app/_ui/icons";
import { Sheet } from "@/app/_ui/sheet";
import { QuickAdd } from "./quick-add";

/**
 * The main action of a project. It opens the quick add; without JavaScript, or in a new tab, it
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
    <>
      <Link
        href={newTaskPath(props.workspaceId, props.projectId)}
        aria-haspopup="dialog"
        title="Aufgabe anlegen"
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey) return;
          event.preventDefault();
          setOpen(true);
        }}
        className={buttonClass("primary", "compact")}
      >
        <Icon name="plus" />
        <span className="max-md:sr-only">Aufgabe</span>
      </Link>
      {open && (
        <Sheet title="Neue Aufgabe" onClose={() => setOpen(false)}>
          <QuickAdd {...props} autoFocus onOpenTask={() => setOpen(false)} />
        </Sheet>
      )}
    </>
  );
}
