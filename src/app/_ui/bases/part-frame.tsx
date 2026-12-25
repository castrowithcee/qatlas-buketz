import type { ReactNode } from "react";
import { Button } from "../button";
import { Notice } from "../form";

/** What a block of a page shows of a base besides its entries. */
export type PartKind = "Formular" | "Knopf";

/** Around it on the page, with a bar for whoever may set it up. */
export function PartFrame({
  kind,
  name,
  detail,
  isBusy,
  hasFailed,
  onRetry,
  onSetUp,
  children,
}: {
  kind: PartKind;
  name: string;
  /** What it is about. */
  detail: string;
  isBusy: boolean;
  hasFailed: boolean;
  onRetry: () => void;
  onSetUp?: () => void;
  children: ReactNode;
}) {
  const isFramed = kind === "Formular" || onSetUp !== undefined;
  return (
    <div
      role="group"
      aria-label={`${kind}: ${name}`}
      aria-busy={isBusy}
      // In the editor no text of a block can be selected, but in a field it has to be.
      className={`text-fg flex min-w-0 flex-col text-sm font-normal [&_:is(input,textarea)]:select-text ${isFramed ? "border-line rounded-content bg-bg border" : ""}`}
    >
      {onSetUp && (
        <div
          data-live-bar
          className="border-line flex min-h-11 min-w-0 items-center gap-2 border-b py-1 pr-1.5 pl-3"
        >
          <span className="text-muted min-w-0 flex-1 text-[0.8125rem] wrap-anywhere">
            {`${kind} · ${detail}`}
          </span>
          <Button
            look="quiet"
            icon="settings"
            label={`${kind} einstellen`}
            onClick={onSetUp}
          />
        </div>
      )}
      <div
        // Otherwise a click beside the fields would put the focus into the text around the block.
        tabIndex={-1}
        className={`flex min-w-0 flex-col gap-3 ${isFramed ? "p-4" : ""}`}
      >
        {hasFailed && (
          <div className="flex flex-wrap items-center gap-2">
            <Notice tone="error">
              {`${kind === "Formular" ? "Das Formular" : "Der Knopf"} konnte nicht geladen werden. Was du siehst, ist möglicherweise nicht aktuell.`}
            </Notice>
            <Button onClick={onRetry}>Erneut versuchen</Button>
          </div>
        )}
        {children}
      </div>
    </div>
  );
}
