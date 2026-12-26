"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/app/_ui/button";
import { Icon } from "@/app/_ui/icons";
import { useKnownMedia } from "@/app/_ui/use-media";
import { baseTablePath } from "@/lib/auth/routes";
import type { BaseDiagram, DiagramRelation } from "@/lib/bases/diagram";
import { arrangeAction } from "./actions";
import { Card, rem } from "./card";
import {
  CARD_WIDTH,
  cardHeight,
  edgePath,
  endLabel,
  fieldName,
  HEAD,
  nodeName,
  placeCards,
  relationKind,
  ROW,
  shownFields,
  startLabel,
  TOUCH_ROW,
  type Point,
} from "./geometry";

type Edit = (fieldId: string) => void;

const Edge = memo(function Edge({
  d,
  fromX,
  fromY,
  toX,
  toY,
  from,
  to,
  label,
  fieldId,
  onEdit,
  className,
}: {
  d: string;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  from: string;
  to: string;
  label: string;
  fieldId: string;
  onEdit?: Edit;
  className?: string;
}) {
  const end = (x: number, y: number, text: string) => (
    <g>
      <circle cx={x} cy={y} r="9" className="fill-surface stroke-control" />
      <text
        x={x}
        y={y + 4}
        textAnchor="middle"
        className="fill-fg text-[12px] font-semibold"
      >
        {text}
      </text>
    </g>
  );
  return (
    <g
      className={`group outline-none ${className ?? ""}`}
      {...(onEdit && {
        role: "button",
        tabIndex: 0,
        "aria-label": `${label}. Bearbeiten`,
        onClick: () => onEdit(fieldId),
        onKeyDown: (event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          onEdit(fieldId);
        },
      })}
    >
      {onEdit && (
        <path d={d} className="fill-none stroke-transparent stroke-16" />
      )}
      <path
        d={d}
        data-edge={fieldId}
        className="stroke-control group-focus-visible:stroke-accent fill-none stroke-[1.5] group-focus-visible:stroke-[2.5]"
      />
      {end(fromX, fromY, from)}
      {end(toX, toY, to)}
    </g>
  );
});

/**
 * The relations of a base as a diagram and as a list, which holds everything that the diagram shows.
 * `onEdit` and `onCreate` add the ways to change a link; without them nothing offers that.
 */
export function Relations({
  workspaceId,
  baseId,
  diagram,
  onEdit,
  onCreate,
  editable,
}: {
  workspaceId: string;
  baseId: string;
  diagram: BaseDiagram;
  onEdit?: Edit;
  onCreate?: () => void;
  /** The link fields that can be edited, all of them when missing. */
  editable?: ReadonlySet<string>;
}) {
  const { tables, relations, positions, canArrange } = diagram;
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [moved, setMoved] = useState<Record<string, Point>>({});
  /** Cards whose place the server does not know yet, with how many moves of each are on their way. */
  const [pending, setPending] = useState<Record<string, number>>({});
  const [seen, setSeen] = useState(positions);
  const [said, setSaid] = useState("");
  const [failed, setFailed] = useState("");
  // What the server sends replaces the moves that it has heard of.
  if (seen !== positions) {
    setSeen(positions);
    setMoved(
      Object.fromEntries(
        Object.entries(moved).filter(([node]) => pending[node]),
      ),
    );
  }

  /** From a field of a card, either end, to the link field that its window edits. */
  const owners = useMemo(
    () =>
      new Map(
        relations
          .filter(({ fieldId }) => editable?.has(fieldId) ?? true)
          .flatMap(({ fieldId, toFieldId }) => [
            [fieldId, fieldId] as const,
            ...(toFieldId ? [[toFieldId, fieldId] as const] : []),
          ]),
      ),
    [relations, editable],
  );
  const cardFields = useMemo(() => new Set(owners.keys()), [owners]);
  const editField = useCallback(
    (fieldId: string) => onEdit?.(owners.get(fieldId)!),
    [onEdit, owners],
  );
  const coarse = useKnownMedia("(pointer: coarse)");

  const nodes = useMemo(
    () => [
      ...tables.map((table) => ({ node: table.id, table })),
      ...["task", "project", "page", "hidden"]
        .filter((kind) => relations.some(({ to }) => to === kind))
        .map((node) => ({ node, table: null })),
    ],
    [tables, relations],
  );
  /** Field rows are higher under a finger once they are buttons. The server draws both. */
  const rows = !onEdit
    ? [ROW]
    : coarse === null
      ? [ROW, TOUCH_ROW]
      : [coarse ? TOUCH_ROW : ROW];
  const places = useMemo(
    () =>
      new Map(
        [ROW, TOUCH_ROW].map((row) => [
          row,
          placeCards(
            nodes.map(({ node, table }) => ({
              node,
              height: cardHeight(table, false, row),
            })),
            positions,
          ),
        ]),
      ),
    [nodes, positions],
  );
  const placed = places.get(rows[0]!)!;
  const at = (node: string) => moved[node] ?? placed.get(node)!;

  const latest = useRef({ at, nodes, positions });
  useEffect(() => {
    latest.current = { at, nodes, positions };
  });

  const expand = useCallback((node: string) => {
    setExpanded((now) => {
      const next = new Set(now);
      if (!next.delete(node)) next.add(node);
      return next;
    });
  }, []);
  const move = useCallback((node: string, to: Point) => {
    setMoved((now) => ({ ...now, [node]: to }));
    setSaid("");
  }, []);
  const drop = useCallback(
    async (node: string, to: Point) => {
      const { at, nodes, positions } = latest.current;
      const stored = new Set(positions.map((position) => position.node));
      const others = nodes
        .filter((other) => other.node !== node && !stored.has(other.node))
        .map((other) => ({ node: other.node, ...at(other.node) }));
      const name = nodeName(
        node,
        nodes.flatMap(({ table }) => table ?? []),
      );
      const count = (by: number) =>
        setPending((now) => ({ ...now, [node]: (now[node] ?? 0) + by }));
      count(1);
      setFailed("");
      const refusal = await arrangeAction(
        workspaceId,
        baseId,
        [{ node, ...to }],
        others,
      ).catch(() => "Die Anordnung wurde nicht gespeichert.");
      count(-1);
      if (refusal === null) {
        setSaid(`„${name}“ verschoben und gespeichert`);
        return;
      }
      setFailed(refusal);
      setMoved((now) => {
        const next = { ...now };
        delete next[node];
        return next;
      });
    },
    [workspaceId, baseId],
  );

  const label = (relation: DiagramRelation) =>
    `${nodeName(relation.tableId, tables)}, Feld ${fieldName(tables, relation.fieldId)}, zu ${nodeName(relation.to, tables)}: ${relationKind(relation)}`;
  const drawings = rows.map((row) => {
    const at = (node: string) => moved[node] ?? places.get(row)!.get(node)!;
    /** The height at which a line meets a card: at the field, else at its head. */
    const anchor = (node: string, fieldId: string | null) => {
      const table = tables.find(({ id }) => id === node);
      const index =
        table && fieldId
          ? shownFields(table, expanded.has(node)).fields.findIndex(
              ({ id }) => id === fieldId,
            )
          : -1;
      return at(node).y + (index < 0 ? HEAD / 2 : HEAD + row * (index + 0.5));
    };
    return {
      row,
      at,
      anchor,
      width: Math.max(...nodes.map(({ node }) => at(node).x)) + CARD_WIDTH + 24,
      height:
        Math.max(
          ...nodes.map(
            ({ node, table }) =>
              at(node).y + cardHeight(table, expanded.has(node), row),
          ),
        ) + 20,
    };
  });
  const [first, second] = drawings;
  /** While the pointer is unknown the styles choose between the two drawings. */
  const either = (name: string, a: number, b: number | undefined) =>
    b === undefined
      ? { [name]: rem(a) }
      : { [`--${name}`]: rem(a), [`--coarse-${name}`]: rem(b) };

  return (
    <div data-wide className="flex flex-col gap-5 pt-2">
      <div
        role="region"
        aria-label="Schaubild der Tabellen, in sich verschiebbar"
        tabIndex={0}
        data-no-edge-back
        className="border-line bg-raise rounded-content max-h-[60dvh] overflow-auto border p-3"
      >
        <div
          className={`relative ${second ? "h-(--height) w-(--width) pointer-coarse:h-(--coarse-height) pointer-coarse:w-(--coarse-width)" : ""}`}
          style={{
            ...either("width", first!.width, second?.width),
            ...either("height", first!.height, second?.height),
          }}
        >
          {drawings.map(({ row, at, anchor, width, height }) => (
            <svg
              key={row}
              className={`absolute inset-0 overflow-visible ${!second ? "" : row === ROW ? "pointer-coarse:hidden" : "hidden pointer-coarse:block"}`}
              width="100%"
              height="100%"
              viewBox={`0 0 ${width} ${height}`}
              aria-hidden={onEdit ? undefined : true}
            >
              {relations.map((relation) => {
                const line = edgePath(
                  at(relation.tableId),
                  anchor(relation.tableId, relation.fieldId),
                  at(relation.to),
                  anchor(relation.to, relation.toFieldId),
                );
                return (
                  <Edge
                    key={relation.fieldId}
                    d={line.d}
                    fromX={line.from.x}
                    fromY={line.from.y}
                    toX={line.to.x}
                    toY={line.to.y}
                    from={startLabel(relation)}
                    to={endLabel(relation)}
                    label={label(relation)}
                    fieldId={relation.fieldId}
                    onEdit={owners.has(relation.fieldId) ? onEdit : undefined}
                  />
                );
              })}
            </svg>
          ))}
          {nodes.map(({ node, table }) => (
            <Card
              key={node}
              node={node}
              name={table ? table.name : nodeName(node, tables)}
              table={table}
              href={
                table ? baseTablePath(workspaceId, table.baseId, node) : null
              }
              x={first!.at(node).x}
              y={first!.at(node).y}
              coarseY={second?.at(node).y}
              row={second ? undefined : first!.row}
              expanded={expanded.has(node)}
              canArrange={canArrange}
              onExpand={expand}
              onMove={move}
              onDrop={drop}
              onEdit={onEdit && editField}
              editable={cardFields}
            />
          ))}
        </div>
      </div>
      {canArrange && (
        <p id="relations-move-hint" className="sr-only">
          Mit den Pfeiltasten verschieben, mit der Umschalttaste in größeren
          Schritten.
        </p>
      )}
      <p role="status" className="sr-only">
        {said}
      </p>
      {failed && (
        <p role="alert" className="text-negative">
          {failed}
        </p>
      )}
      <section aria-labelledby="relations-list">
        <h2 id="relations-list" className="mb-2 text-base font-semibold">
          Verknüpfungen{" "}
          <span className="text-muted tabular-nums">{relations.length}</span>
        </h2>
        {relations.length ? (
          <ul className="border-line divide-line max-w-[45rem] divide-y border-y">
            {relations.map((relation) => {
              const other =
                relation.toFieldId && fieldName(tables, relation.toFieldId);
              return (
                <li
                  key={relation.fieldId}
                  className="flex items-center gap-3 py-2"
                >
                  <Icon name="link" className="text-muted size-4 shrink-0" />
                  <div className="min-w-0 flex-1 break-words">
                    <p>
                      {nodeName(relation.tableId, tables)}{" "}
                      <span className="text-muted">zu</span>{" "}
                      {nodeName(relation.to, tables)}
                    </p>
                    <p className="text-muted text-sm">
                      Feld „{fieldName(tables, relation.fieldId)}“,{" "}
                      {relationKind(relation)}.{" "}
                      {other
                        ? `Am anderen Ende: „${other}“`
                        : "Am anderen Ende nicht sichtbar"}
                    </p>
                  </div>
                  {onEdit && owners.has(relation.fieldId) && (
                    <Button
                      look="secondary"
                      aria-label={`${label(relation)}. Bearbeiten`}
                      onClick={() => onEdit(relation.fieldId)}
                    >
                      Bearbeiten
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-muted">
            Noch keine.
            {onCreate && " Mit „Verknüpfung“ verbindest du zwei Tabellen."}
          </p>
        )}
      </section>
    </div>
  );
}
