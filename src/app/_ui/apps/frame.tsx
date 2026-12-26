import { useId, type ReactNode, type Ref } from "react";
import { Button } from "../button";
import { Notice } from "../form";
import { Icon } from "../icons";
import { PRESENTATION } from "../presentations";
import type { BlockOf } from "./types";
import type { Remote } from "./use-remote";

export type Loading = Pick<Remote<unknown>, "value" | "state"> & {
  run: () => void;
};

/** What says that a block could not be loaded, and offers to try again. */
export const LoadFailed = ({
  isOld = false,
  onRetry,
}: {
  /** Something is shown from before. */
  isOld?: boolean;
  onRetry: () => void;
}) => (
  <div className="flex flex-col items-start gap-2">
    <Notice tone="error">
      {isOld
        ? "Nicht alles konnte geladen werden. Was du siehst, ist möglicherweise unvollständig oder nicht aktuell."
        : "Das konnte nicht geladen werden. Prüfe deine Verbindung und versuche es erneut."}
    </Notice>
    <Button onClick={onRetry}>Erneut versuchen</Button>
  </div>
);

/**
 * Around a view: its name and what has been loaded. Until then it keeps the height that its place has at least, and
 * where there is nothing to be shown it leaves that place empty without a word.
 */
export function ViewFrame({
  block: { name, presentation, options },
  ref,
  remote: { value, state, run },
  children,
}: {
  block: BlockOf<"view">;
  /** What has to come near for it to be loaded. */
  ref: Ref<HTMLElement>;
  remote: Loading;
  children: ReactNode;
}) {
  const titleId = useId();
  // The same element as before, so that it is noticed when there is something again.
  if (state === "gone") return <section ref={ref} />;
  const isNumber = options.chart?.kind === "number";
  const isEmpty = value === null;
  return (
    <section
      ref={ref}
      aria-labelledby={titleId}
      aria-busy={state === "busy"}
      className={`border-line rounded-content bg-bg flex min-w-0 flex-1 flex-col border ${isEmpty && state === "busy" ? "min-h-[calc(var(--h,2)*2.75rem)]" : ""}`}
    >
      {isNumber ? (
        <h2
          id={titleId}
          className="px-4 pt-3 text-sm font-semibold wrap-anywhere"
        >
          {name}
        </h2>
      ) : (
        <h2
          id={titleId}
          className="border-line flex min-h-11 min-w-0 items-center gap-2 border-b px-3 py-2 text-sm font-semibold"
        >
          <Icon
            name={PRESENTATION[presentation].icon}
            className="size-4 shrink-0"
          />
          <span className="min-w-0 wrap-anywhere">{name}</span>
        </h2>
      )}
      <div
        className={`flex min-w-0 flex-1 flex-col gap-3 ${isNumber ? "px-4 pb-3" : "p-3"}`}
      >
        {state === "failed" && (
          <LoadFailed isOld={!isEmpty} onRetry={() => run()} />
        )}
        {!isEmpty && children}
      </div>
    </section>
  );
}
