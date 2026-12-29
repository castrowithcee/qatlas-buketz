"use client";

import Link from "next/link";
import { useState, type ComponentProps } from "react";
import { newTaskPath } from "@/lib/auth/routes";
import { buttonClass } from "@/app/_ui/button";
import { Icon } from "@/app/_ui/icons";
import { isItemOver } from "@/app/_ui/item-view";
import { Sheet } from "@/app/_ui/sheet";
import { useNewTaskOpener } from "./new-task-opener";
import { QuickAdd } from "./quick-add";

/**
 * The main action of a project. It opens a new task in the view below, or the quick add where that
 * offers none; without JavaScript, or in a new tab, it leads to the full form.
 */
export function NewTaskButton(
  props: Omit<ComponentProps<typeof QuickAdd>, "autoFocus" | "onOpenTask">,
) {
  const [open, setOpen] = useState(false);
  const openInView = useNewTaskOpener();
  return (
    <>
      <Link
        href={newTaskPath(props.workspaceId, props.projectId)}
        aria-haspopup={openInView ? undefined : "dialog"}
        data-tip="Aufgabe anlegen"
        aria-description="Aufgabe anlegen"
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey) return;
          event.preventDefault();
          // A task as a whole page hides the view.
          if (openInView && !isItemOver("whole")) openInView();
          else setOpen(true);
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
