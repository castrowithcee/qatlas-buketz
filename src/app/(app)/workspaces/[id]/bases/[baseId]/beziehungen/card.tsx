"use client";

import Link from "next/link";
import {
  memo,
  useRef,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import {
  BASE_FIELD_TYPE_ICONS,
  BASE_FIELD_TYPE_LABELS,
} from "@/app/_ui/field-type-labels";
import { Icon } from "@/app/_ui/icons";
import type { DiagramTable } from "@/lib/bases/diagram";
import { CARD_WIDTH, HEAD, shownFields, TOGGLE, type Point } from "./geometry";

export const rem = (pixels: number) => `${pixels / 16}rem`;

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

export type CardProps = {
  node: string;
  name: string;
  /** Null for a card that is not a table. */
  table: DiagramTable | null;
  /** Address of the table. */
  href: string | null;
  x: number;
  y: number;
  /** The height of its field rows; missing while unknown, then `coarseY` and the styles decide. */
  row?: number;
  coarseY?: number;
  expanded: boolean;
  canArrange: boolean;
  onExpand: (node: string) => void;
  onMove: (node: string, to: Point) => void;
  /** The move is over, so that it can be stored. */
  onDrop: (node: string, at: Point) => void;
  /** Makes those link fields into buttons that edit them. */
  onEdit?: (fieldId: string) => void;
  editable?: ReadonlySet<string>;
};

/** One card of the diagram. Memoized: while one is dragged, the others are not drawn again. */
export const Card = memo(function Card({
  node,
  name,
  table,
  href,
  x,
  y,
  row,
  coarseY,
  expanded,
  canArrange,
  onExpand,
  onMove,
  onDrop,
  onEdit,
  editable,
}: CardProps) {
  const drag = useRef<{ from: Point; at: Point; to: Point | null } | null>(
    null,
  );
  const dragged = useRef(false);
  const keyed = useRef<Point | null>(null);
  const { fields, foldable } = table
    ? shownFields(table, expanded)
    : { fields: [], foldable: false };

  function down(event: PointerEvent<HTMLElement>) {
    dragged.current = false;
    if (event.button !== 0) return;
    drag.current = {
      from: { x: event.clientX, y: event.clientY },
      at: { x, y },
      to: null,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }
  function move(event: PointerEvent<HTMLElement>) {
    const now = drag.current;
    if (!now) return;
    const dx = event.clientX - now.from.x;
    const dy = event.clientY - now.from.y;
    if (!now.to && Math.hypot(dx, dy) < 5) return;
    dragged.current = true;
    const unit =
      parseFloat(getComputedStyle(document.documentElement).fontSize) / 16 || 1;
    now.to = {
      x: Math.max(0, Math.round(now.at.x + dx / unit)),
      y: Math.max(0, Math.round(now.at.y + dy / unit)),
    };
    onMove(node, now.to);
  }
  function up() {
    const to = drag.current?.to;
    drag.current = null;
    if (to) onDrop(node, to);
  }
  function key(event: KeyboardEvent) {
    const arrow = ARROWS[event.key];
    if (!arrow) return;
    event.preventDefault();
    const step = event.shiftKey ? 50 : 10;
    const from = keyed.current ?? { x, y };
    keyed.current = {
      x: Math.max(0, from.x + arrow[0] * step),
      y: Math.max(0, from.y + arrow[1] * step),
    };
    onMove(node, keyed.current);
  }
  /** Stored once the key is released, not for every repeat. */
  function release() {
    if (keyed.current) onDrop(node, keyed.current);
    keyed.current = null;
  }

  const handle = canArrange
    ? {
        onPointerDown: down,
        onPointerMove: move,
        onPointerUp: up,
        onPointerCancel: up,
        onKeyDown: key,
        onKeyUp: release,
        onBlur: release,
        "aria-describedby": "relations-move-hint",
      }
    : {};
  const head = `flex w-full items-center gap-2 px-2.5 text-left focus-visible:-outline-offset-2 ${canArrange ? "hover:bg-hover cursor-grab touch-none select-none" : ""}`;
  const title: ReactNode = (
    <>
      <Icon
        name={table ? "table" : node === "hidden" ? "lock" : "link"}
        className="size-4 shrink-0"
      />
      <b className="min-w-0 flex-1 truncate font-semibold">{name}</b>
      {table?.baseName && (
        <small className="text-muted max-w-[45%] truncate text-xs">
          {table.baseName}
        </small>
      )}
    </>
  );
  const height = { height: rem(HEAD) };
  return (
    <div
      role="group"
      aria-label={table?.baseName ? `${name}, ${table.baseName}` : name}
      data-card={node}
      className={`border-control bg-surface rounded-control absolute overflow-hidden border focus-within:z-10 ${coarseY === undefined ? "" : "top-(--top) pointer-coarse:top-(--coarse-top)"} ${table?.baseName || !table ? "border-dashed" : ""}`}
      style={{
        left: rem(x),
        width: rem(CARD_WIDTH),
        ...(coarseY === undefined
          ? { top: rem(y) }
          : ({ "--top": rem(y), "--coarse-top": rem(coarseY) } as object)),
      }}
    >
      {href ? (
        <Link
          prefetch={false}
          href={href}
          draggable={false}
          data-tip={name}
          className={`${head} ${fields.length ? "border-line border-b" : ""}`}
          style={height}
          onClickCapture={(event) => {
            if (dragged.current) event.preventDefault();
            dragged.current = false;
          }}
          {...handle}
        >
          {title}
        </Link>
      ) : canArrange ? (
        <button
          type="button"
          data-tip={name}
          className={head}
          style={height}
          {...handle}
        >
          {title}
        </button>
      ) : (
        <div data-tip={name} className={head} style={height}>
          {title}
        </div>
      )}
      {fields.length > 0 && (
        <ul>
          {fields.map((field) => {
            const linked = field.type === "link";
            const inner = (
              <>
                <Icon
                  name={BASE_FIELD_TYPE_ICONS[field.type]}
                  className={`size-3.5 shrink-0 ${linked ? "text-accent" : ""}`}
                />
                <span className="min-w-0 truncate">{field.name}</span>
                <span className="sr-only">
                  , {BASE_FIELD_TYPE_LABELS[field.type]}
                </span>
              </>
            );
            const height = row === undefined ? undefined : rem(row);
            const line = `flex w-full items-center gap-2 px-2.5 text-[0.8125rem] ${linked ? "text-fg" : "text-muted"} ${
              row !== undefined
                ? ""
                : onEdit
                  ? "h-[1.625rem] pointer-coarse:h-[2.75rem]"
                  : "h-[1.625rem]"
            }`;
            return (
              <li key={field.id} data-tip={field.name}>
                {linked && onEdit && (editable?.has(field.id) ?? true) ? (
                  <button
                    type="button"
                    className={`${line} hover:bg-hover`}
                    style={{ height }}
                    onClick={() => onEdit(field.id)}
                  >
                    {inner}
                  </button>
                ) : (
                  <span className={line} style={{ height }}>
                    {inner}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {table && (foldable || expanded) && (
        <button
          type="button"
          aria-expanded={expanded}
          className="text-muted hover:bg-hover border-line w-full border-t px-2.5 text-left text-[0.8125rem] focus-visible:-outline-offset-2"
          style={{ height: rem(TOGGLE) }}
          onClick={() => onExpand(node)}
        >
          {expanded ? "Weniger Felder" : `Alle ${table.fields.length} Felder`}
        </button>
      )}
    </div>
  );
});
