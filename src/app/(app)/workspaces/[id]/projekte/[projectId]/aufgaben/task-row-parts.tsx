"use client";

import {
  createContext,
  useContext,
  useId,
  useState,
  type ReactNode,
} from "react";
import { Icon } from "@/app/_ui/icons";

/** What of a row of the list needs a script. Everything beside the title lies above its link. */

const Fold = createContext<{
  id: string;
  isOpen: boolean;
  toggle: () => void;
} | null>(null);

/** Around a row: its button and what it folds out stand at different places in it. */
export function RowFold({ children }: { children: ReactNode }) {
  const id = useId();
  const [isOpen, setOpen] = useState(false);
  return (
    <Fold value={{ id, isOpen, toggle: () => setOpen(!isOpen) }}>
      {children}
    </Fold>
  );
}

export function RowFoldButton({
  label,
  children,
}: {
  /** What the short text stands for. */
  label: string;
  children: ReactNode;
}) {
  const { id, isOpen, toggle } = useContext(Fold)!;
  return (
    <button
      type="button"
      aria-label={label}
      data-tip={label}
      aria-expanded={isOpen}
      aria-controls={id}
      onClick={toggle}
      className="text-muted hover:bg-hover rounded-control pointer-coarse:min-h-target relative z-1 flex min-h-6 shrink-0 items-center gap-1 px-1 text-[0.8125rem] whitespace-nowrap"
    >
      {children}
      <Icon name="chevron" className={`size-3 ${isOpen ? "" : "-rotate-90"}`} />
    </button>
  );
}

export function RowFoldContent({ children }: { children: ReactNode }) {
  const { id, isOpen } = useContext(Fold)!;
  return (
    <div id={id} hidden={!isOpen} className="pb-2 pl-7">
      {children}
    </div>
  );
}

/** The signs show their meaning on hover, so they cannot lie below the link; a click still opens it. */
export function RowFacts({ children }: { children: ReactNode }) {
  return (
    <span
      onClick={(event) =>
        event.currentTarget
          .closest("[data-task-row]")!
          .querySelector("a")!
          .dispatchEvent(new MouseEvent("click", event.nativeEvent))
      }
      className="text-muted relative z-1 flex max-w-full cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 text-[0.8125rem] empty:hidden"
    >
      {children}
    </span>
  );
}
