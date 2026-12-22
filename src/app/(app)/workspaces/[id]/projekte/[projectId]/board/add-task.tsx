"use client";

import Link from "next/link";
import {
  createContext,
  useContext,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { newTaskPath } from "@/lib/auth/routes";
import { Sheet } from "@/app/_ui/sheet";
import { QuickAdd } from "../aufgaben/quick-add";

/** The column a task is added to: a section, null for none, or a status. */
type Place = { name: string } & (
  { section: string | null } | { status: string }
);

const Context = createContext<((place: Place) => void) | null>(null);

/**
 * Holds the quick add above the columns: a column can go away with any answer, and the input and
 * the message would be lost with it.
 */
export function AddTaskProvider({
  sections,
  children,
  ...quickAdd
}: Pick<
  ComponentProps<typeof QuickAdd>,
  "workspaceId" | "projectId" | "options" | "sections"
> & { children: ReactNode }) {
  const [place, setPlace] = useState<Place | null>(null);
  return (
    <Context value={setPlace}>
      {children}
      {place && (
        <Sheet
          title={`Neue Aufgabe in „${place.name}“`}
          onClose={() => setPlace(null)}
        >
          {"status" in place ? (
            <QuickAdd
              {...quickAdd}
              status={place.status}
              sections={sections}
              autoFocus
              onOpenTask={() => setPlace(null)}
            />
          ) : (
            <QuickAdd
              {...quickAdd}
              section={place.section}
              autoFocus
              onOpenTask={() => setPlace(null)}
            />
          )}
        </Sheet>
      )}
    </Context>
  );
}

/** Without JavaScript, or in a new tab, it leads to the full form. */
export function AddTask({
  workspaceId,
  projectId,
  place,
}: {
  workspaceId: string;
  projectId: string;
  place: Place;
}) {
  const open = useContext(Context);
  return (
    <Link
      href={newTaskPath(workspaceId, projectId)}
      prefetch={false}
      aria-haspopup="dialog"
      aria-label={`Aufgabe hinzufügen: ${place.name}`}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        open!(place);
      }}
      className="min-h-target flex items-center self-start px-1 text-sm underline"
    >
      Aufgabe hinzufügen
    </Link>
  );
}
