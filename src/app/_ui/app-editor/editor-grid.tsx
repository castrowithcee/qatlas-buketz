import {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import type { AppEntry } from "@/lib/apps";
import {
  COLUMNS,
  inReadingOrder,
  movedTo,
  sizedTo,
  type AppPage,
  type Rect,
} from "@/lib/apps/format";
import { isSame } from "@/lib/boards/format/element";
import { AppBlock } from "../apps/block";
import { Icon } from "../icons";
import type { Content } from "./contents";
import { useLaid, type BlockDrag } from "./drag-block";
import { ROW_REM } from "./tracks";

export const placeText = ({ x, y, w, h }: Rect) =>
  `Spalte ${x + 1}, Zeile ${y + 1}, ${w} breit, ${h} hoch`;

/** Of an empty page. */
const LEAST_ROWS = 8;
/** Empty ones below the last block. */
const SPARE_ROWS = 2;
/** Presses of a key that follow each other more slowly are movements of their own. */
const PAUSE_MS = 1_000;

export const frameIn = (grid: HTMLElement | null, blockId: string) =>
  [...(grid?.querySelectorAll<HTMLElement>("[data-block]") ?? [])].find(
    (one) => one.dataset.block === blockId,
  );

const HINT_ID = "app-editor-keys";
const COLUMN_LINES: CSSProperties = {
  backgroundImage:
    "linear-gradient(to right, var(--line) 1px, transparent 1px)",
  backgroundSize: "calc((100% + 0.75rem) / 12) 100%",
};
const STACKED_HINT =
  "Auf dem Handy stehen die Bausteine untereinander. Verschieben und Größe ändern geht in der Vorschau für Rechner oder Tablet.";
const areaOf = ({ x, y, w, h }: Rect): CSSProperties => ({
  gridColumn: `${x + 1} / span ${w}`,
  gridRow: `${y + 1} / span ${h}`,
});

/**
 * The blocks of a page on the same grid that the open app lays them out on, but always with all of its columns. They
 * are reached in the order in which they are read. What is in them can be neither reached nor used.
 */
export function EditorGrid({
  page,
  contents,
  entry,
  selectedId,
  isReadOnly,
  isStacked = false,
  drag,
  ref,
  focusNextRef,
  onPick,
  onPlace,
  onRemove,
  onSelect,
  onRefused,
}: {
  page: AppPage;
  contents: ReadonlyMap<string, Content>;
  /** The one that a page of kind list shows, null without any. Undefined on one of kind free. */
  entry: AppEntry | null | undefined;
  selectedId: string | null;
  isReadOnly: boolean;
  /** As on a phone: below each other, where they are chosen but not moved. */
  isStacked?: boolean;
  drag: BlockDrag;
  ref: RefObject<HTMLDivElement | null>;
  /** The block that gets the focus once it is there. */
  focusNextRef: { current: string | null };
  /** A block is moved, or sized by its corner. */
  onPick: (event: PointerEvent, blockId: string, how: "move" | "size") => void;
  /** With the same gesture as before it goes on with that movement. */
  onPlace: (blockId: string, place: Rect, gesture: string) => void;
  onRemove: (blockId: string) => void;
  /** With goesOn to its settings. */
  onSelect: (blockId: string | null, goesOn: boolean) => void;
  /** Why a key did nothing, to be said. */
  onRefused?: (reason: string) => void;
}) {
  const { blocks } = page;
  const laid = useLaid(drag);
  const ordered = inReadingOrder(blocks);

  // Somebody else has changed the page meanwhile: what is on its way began on another one.
  useEffect(() => () => drag.stop(), [drag, blocks]);

  const focused = useRef<string | null>(null);
  useLayoutEffect(() => {
    const frameOf = (id: string) => frameIn(ref.current, id);
    const next = focusNextRef.current && frameOf(focusNextRef.current);
    if (next) {
      focusNextRef.current = null;
      next.focus({ preventScroll: true });
      next.scrollIntoView({ block: "nearest" });
    } else if (focused.current && !frameOf(focused.current)) {
      focused.current = null;
      // Otherwise the next key would go to the top of the page.
      if (document.activeElement === document.body) {
        ref.current?.focus({ preventScroll: true });
      }
    }
  });

  const gesture = useRef({ of: "", at: 0, count: 0 });
  /** now: the time of the key press. */
  function gestureFor(of: string, now: number): string {
    const { current } = gesture;
    if (current.of !== of || now - current.at > PAUSE_MS) current.count++;
    Object.assign(current, { of, at: now });
    return `${of}:${current.count}`;
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    const { key, shiftKey } = event;
    const { block: id } = (event.target as HTMLElement).dataset;
    const block = blocks.find((one) => one.id === id);
    if (!block || event.ctrlKey || event.metaKey || event.altKey) return;
    if (key === "Escape") {
      if (selectedId !== null) onSelect(null, false);
      return;
    }
    if (key === "Enter" || key === " ") {
      event.preventDefault();
      return onSelect(block.id, key === "Enter");
    }
    if (isReadOnly) return;
    if (key === "Delete" || key === "Backspace") {
      event.preventDefault();
      const at = ordered.indexOf(block);
      focusNextRef.current = (ordered[at + 1] ?? ordered[at - 1])?.id ?? null;
      return onRemove(block.id);
    }
    const by = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    }[key];
    if (!by) return;
    event.preventDefault();
    if (isStacked) return onRefused?.(STACKED_HINT);
    const [across, down] = by as [number, number];
    const place = shiftKey
      ? sizedTo(block, block.w + across, block.h + down)
      : movedTo(block, block.x + across, block.y + down);
    const how = shiftKey ? "size" : "move";
    onPlace(block.id, place, gestureFor(`${how}:${block.id}`, event.timeStamp));
  }

  function onPointerDown(event: PointerEvent<HTMLElement>) {
    if (isReadOnly || isStacked || !event.isPrimary) return;
    const target = event.target as Element;
    const id =
      target.closest<HTMLElement>("[data-block]")?.dataset.block ?? null;
    const grip = target.closest<HTMLElement>("[data-grip]")?.dataset.grip;
    // Anywhere else a finger or a pen scrolls.
    if (id === null || (!grip && event.pointerType !== "mouse")) return;
    onPick(event, id, grip === "size" ? "size" : "move");
  }

  const lowest = Math.max(0, ...blocks.map(({ y, h }) => y + h));
  const rows = laid?.rows ?? Math.max(LEAST_ROWS, lowest + SPARE_ROWS);
  return (
    <>
      <p id={HINT_ID} className="sr-only">
        {isReadOnly
          ? "Die Eingabetaste zeigt, was eingestellt ist."
          : isStacked
            ? `${STACKED_HINT} Entfernen löscht den Baustein, die Eingabetaste führt zu seinen Einstellungen.`
            : "Pfeiltasten verschieben den Baustein, mit Umschalttaste ändern sie seine Größe. Entfernen löscht ihn, die Eingabetaste führt zu seinen Einstellungen."}
      </p>
      {isStacked && !isReadOnly && (
        <p aria-hidden="true" className="text-muted text-sm">
          {STACKED_HINT}
        </p>
      )}
      <div
        ref={ref}
        // The arrow keys are meant for the blocks, not for the cursor of a screen reader.
        role="application"
        aria-label={`Bausteine der Seite „${page.name}“`}
        tabIndex={-1}
        data-dragging={laid?.how}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onFocus={({ target }) => {
          focused.current = target.dataset.block ?? null;
        }}
        onBlur={() => {
          focused.current = null;
        }}
        className={`relative grid min-w-0 gap-3 outline-none ${isStacked ? "grid-cols-1" : "grid-cols-12"}`}
        style={
          isStacked
            ? undefined
            : {
                gridTemplateRows: `repeat(${rows}, minmax(${ROW_REM}rem, auto))`,
                ...(laid && COLUMN_LINES),
              }
        }
      >
        {ordered.map((block) => {
          const { x, y, w, h } = laid?.places.get(block.id) ?? block;
          const isOut = laid?.block.id === block.id && laid.size !== null;
          return (
            <Frame
              key={block.id}
              {...{ id: block.id, x, y, w, h, entry, isReadOnly, isStacked }}
              content={contents.get(block.id)!}
              isSelected={block.id === selectedId}
              width={isOut ? laid.size!.width : undefined}
              height={isOut ? laid.size!.height : undefined}
            />
          );
        })}
        {laid && laid.how !== "size" && (
          <div
            aria-hidden="true"
            data-landing
            style={areaOf(laid.block)}
            className="border-accent bg-accent-soft rounded-content border-2 border-dashed"
          />
        )}
        {blocks.length === 0 && !laid && (
          <p
            style={
              isStacked ? undefined : areaOf({ x: 0, y: 0, w: COLUMNS, h: 2 })
            }
            className="text-muted self-center text-center text-sm"
          >
            Diese Seite ist noch leer. Zieh einen Baustein hierher, oder wähle
            ihn in der Liste an.
          </p>
        )}
      </div>
    </>
  );
}

/** One block with its grips. A width and height are those that it keeps while it is out of the grid. */
const Frame = memo(function Frame({
  id,
  x,
  y,
  w,
  h,
  width,
  height,
  content,
  entry,
  isSelected,
  isReadOnly,
  isStacked,
}: Rect & {
  id: string;
  width: number | undefined;
  height: number | undefined;
  content: Content;
  entry: AppEntry | null | undefined;
  isSelected: boolean;
  isReadOnly: boolean;
  isStacked: boolean;
}) {
  const isOut = width !== undefined;
  return (
    <div
      role="group"
      aria-roledescription="Baustein"
      aria-label={`${content.name}, ${placeText({ x, y, w, h })}`}
      aria-describedby={HINT_ID}
      aria-current={isSelected || undefined}
      tabIndex={0}
      data-block={id}
      style={
        isOut
          ? { position: "absolute", width, height }
          : ({
              ...(!isStacked && areaOf({ x, y, w, h })),
              "--h": h,
            } as CSSProperties)
      }
      className={`rounded-content in-data-dragging:bg-ground relative flex min-w-0 flex-col outline-offset-2 select-none [-webkit-touch-callout:none] ${isReadOnly || isStacked ? "" : "cursor-grab"} ${isOut ? "bg-bg! z-20 opacity-90 shadow-lg" : ""} ${isSelected ? "outline-accent z-10 outline-2" : "hover:outline-control hover:outline hover:outline-dashed"}`}
    >
      <BlockContent content={content} entry={entry} />
      {isSelected && !isReadOnly && !isStacked && (
        <>
          <span
            data-grip="move"
            aria-hidden="true"
            className="absolute -top-4 -left-4 flex size-11 cursor-grab touch-none items-center justify-center"
          >
            <span className="bg-accent text-accent-fg rounded-control flex size-6 items-center justify-center">
              <Icon name="drag" />
            </span>
          </span>
          <span
            data-grip="size"
            aria-hidden="true"
            className="absolute -right-4 -bottom-4 flex size-11 cursor-nwse-resize touch-none items-center justify-center"
          >
            <span className="bg-accent border-bg size-4 rounded-[0.3125rem] border-2" />
          </span>
        </>
      )}
    </div>
  );
});

/** It is drawn anew for something else in it alone, never for its place. */
const BlockContent = memo(
  function BlockContent({
    content: { name, icon, drawn, isStored, reasons, key },
    entry,
  }: {
    content: Content;
    entry: AppEntry | null | undefined;
  }) {
    const isAbout =
      drawn?.type === "field" ||
      drawn?.type === "linked" ||
      drawn?.type === "button";
    const shown = isAbout && entry === null ? null : drawn;
    return (
      <div inert className="flex min-w-0 flex-1 flex-col gap-2">
        {shown && <AppBlock key={key} block={shown} entry={entry} />}
        {(!shown || reasons.length > 0) && (
          <div className="border-control bg-bg rounded-content flex min-h-11 flex-1 flex-col justify-center gap-1 border border-dashed px-3 py-2 text-sm">
            {!shown && (
              <p className="text-muted flex min-w-0 items-center gap-2">
                <Icon name={icon} />
                <span className="min-w-0 wrap-anywhere">{name}</span>
              </p>
            )}
            {!isStored && (
              <p className="text-muted">
                Zeigt seinen Inhalt, sobald gespeichert ist.
              </p>
            )}
            {reasons.map((reason) => (
              <p key={reason} className="text-notice flex min-w-0 gap-2">
                <Icon name="warning" className="mt-0.5 size-4" />
                <span className="min-w-0 wrap-anywhere">{reason}</span>
              </p>
            ))}
          </div>
        )}
      </div>
    );
  },
  (before, now) =>
    before.entry === now.entry && isSame(before.content, now.content),
);
