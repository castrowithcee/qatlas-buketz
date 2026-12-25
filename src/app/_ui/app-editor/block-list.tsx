import type { PointerEvent } from "react";
import type { AppEditorOptions } from "@/lib/apps";
import { MAX_BLOCKS, type AppPage } from "@/lib/apps/format";
import { Icon } from "../icons";
import { BLOCK_KINDS, type BlockKind } from "./kinds";

/** What can be added to the page: with a click at the first free place, or dragged to where it is wanted. */
export function BlockList({
  page,
  options,
  onAdd,
  onPick,
}: {
  page: AppPage;
  options: AppEditorOptions;
  onAdd: (kind: BlockKind) => void;
  onPick: (event: PointerEvent, kind: BlockKind) => void;
}) {
  const isFull = page.blocks.length >= MAX_BLOCKS;
  return (
    <section aria-labelledby="app-editor-blocks">
      <h2
        id="app-editor-blocks"
        className="mb-2 text-[0.8125rem] font-semibold"
      >
        Bausteine
      </h2>
      {isFull && (
        <p className="text-muted mb-2 text-xs">
          {`Auf eine Seite passen höchstens ${MAX_BLOCKS} Bausteine.`}
        </p>
      )}
      <ul className="flex flex-col gap-1.5">
        {BLOCK_KINDS.filter(
          ({ onlyOnList }) => !onlyOnList || page.kind === "list",
        ).map((kind) => {
          const { id, label, icon } = kind;
          const found = kind.create(page, options);
          const why = typeof found === "string" ? found : null;
          const isOff = isFull || why !== null;
          const whyId = `app-editor-why-${id}`;
          return (
            <li key={id}>
              <button
                type="button"
                data-kind={id}
                // Not disabled: then nobody would reach the reason with the keyboard.
                aria-disabled={isOff || undefined}
                aria-describedby={why ? whyId : undefined}
                onClick={() => !isOff && onAdd(kind)}
                onPointerDown={(event) => {
                  const isGrip = (event.target as Element).closest(
                    "[data-grip]",
                  );
                  if (isOff || !event.isPrimary) return;
                  if (!isGrip && event.pointerType !== "mouse") return;
                  onPick(event, kind);
                }}
                className={`border-control bg-bg rounded-control flex min-h-10 w-full min-w-0 items-center gap-2 border pl-2.5 text-left text-sm select-none [-webkit-touch-callout:none] ${isOff ? "text-muted cursor-not-allowed border-dashed" : "hover:bg-raise cursor-grab"}`}
              >
                <Icon name={icon} />
                <span className="min-w-0 flex-1 py-1 wrap-anywhere">
                  {label}
                </span>
                {!isOff && (
                  <span
                    data-grip="new"
                    aria-hidden="true"
                    className="text-muted hidden size-11 shrink-0 touch-none items-center justify-center any-pointer-coarse:flex"
                  >
                    <Icon name="drag" />
                  </span>
                )}
              </button>
              {why && (
                <p id={whyId} className="text-muted mt-1 text-xs wrap-anywhere">
                  {why}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
