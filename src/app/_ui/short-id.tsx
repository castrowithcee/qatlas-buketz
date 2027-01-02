"use client";

import { createContext, useContext, type ReactNode } from "react";
import { copyText } from "./copy-link";
import { offerUndo } from "./undo";

// Whether a short id is shown: inside a project its setting counts, elsewhere that of the project
// whose code the id starts with. Hiding changes only what is shown, the search still finds it.

const HiddenCodes = createContext<ReadonlySet<string>>(new Set());
const ProjectHides = createContext<boolean | null>(null);

/** Around the app: the codes of the projects that hide their short ids. */
export function ShortIdCodes({
  hidden,
  children,
}: {
  hidden: string[];
  children: ReactNode;
}) {
  return <HiddenCodes value={new Set(hidden)}>{children}</HiddenCodes>;
}

/** Around whatever is seen inside one project. */
export function ShortIdProject({
  hidden,
  children,
}: {
  hidden: boolean;
  children: ReactNode;
}) {
  return <ProjectHides value={hidden}>{children}</ProjectHides>;
}

/** Whether the short id of a task is shown here. */
export function useShowsShortId(): (id: string) => boolean {
  const project = useContext(ProjectHides);
  const codes = useContext(HiddenCodes);
  return (id) => !(project ?? codes.has(id.slice(0, id.lastIndexOf("-"))));
}

/** The short id as far as it is shown here, otherwise null. */
export function useShownShortId(id: string | null | undefined): string | null {
  const isShown = useShowsShortId();
  return id && isShown(id) ? id : null;
}

const look = "text-faint text-xs font-normal whitespace-nowrap tabular-nums";

/**
 * The short id of a task, small and pale. With `copy` it is a button that copies it, which must
 * not stand inside a link or another button.
 */
export function ShortId({
  id,
  copy = false,
  className = "",
}: {
  id: string | null | undefined;
  copy?: boolean;
  className?: string;
}) {
  const shown = useShownShortId(id);
  if (!shown) return null;
  if (!copy) {
    // The space keeps it apart from the name where the two are read together.
    return <span className={`${look} me-1.5 ${className}`}>{shown} </span>;
  }
  return (
    <button
      type="button"
      aria-label={`Nummer ${shown} kopieren`}
      data-tip="Nummer kopieren"
      onClick={async () => {
        const result = await copyText(shown, `Kurz-ID ${shown} kopiert.`);
        offerUndo({
          text: result.text,
          failed: result.tone === "error",
          key: "short-id",
        });
      }}
      className={`${look} hover:bg-active hover:text-fg rounded-control relative z-1 cursor-pointer px-1.5 py-0.5 ${className}`}
    >
      {shown}
    </button>
  );
}
