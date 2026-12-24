"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/app/_ui/button";
import { Icon } from "@/app/_ui/icons";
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
      className="group outline-none"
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
}: {
  workspaceId: string;
  baseId: string;
  diagram: BaseDiagram;
  onEdit?: Edit;
  onCreate?: () => void;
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

  const nodes = useMemo(
    () => [
      ...tables.map((table) => ({ node: table.id, table })),
      ...["task", "project", "page", "hidden"]
        .filter((kind) => relations.some(({ to }) => to === kind))
        .map((node) => ({ node, table: null })),
    ],
    [tables, relations],
  );
  const placed = useMemo(
    () =>
      placeCards(
        nodes.map(({ node, table }) => ({
          node,
          height: cardHeight(table, false),
        })),
        positions,
      ),
    [nodes, positions],
  );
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

  /** The height at which a line meets a card: at the field, else at its head. */
  const anchor = (node: string, fieldId: string | null) => {
    const table = tables.find(({ id }) => id === node);
    const row =
      table && fieldId
        ? shownFields(table, expanded.has(node)).fields.findIndex(
            ({ id }) => id === fieldId,
          )
        : -1;
    return at(node).y + (row < 0 ? HEAD / 2 : HEAD + ROW * (row + 0.5));
  };
  const label = (relation: DiagramRelation) =>
    `${nodeName(relation.tableId, tables)}, Feld ${fieldName(tables, relation.fieldId)}, zu ${nodeName(relation.to, tables)}: ${relationKind(relation)}`;
  const width =
    Math.max(...nodes.map(({ node }) => at(node).x)) + CARD_WIDTH + 24;
  const height =
    Math.max(
      ...nodes.map(
        ({ node, table }) => at(node).y + cardHeight(table, expanded.has(node)),
      ),
    ) + 20;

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
          className="relative"
          style={{ width: rem(width), height: rem(height) }}
        >
          <svg
            className="absolute inset-0 overflow-visible"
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
                  onEdit={onEdit}
                />
              );
            })}
          </svg>
          {nodes.map(({ node, table }) => (
            <Card
              key={node}
              node={node}
              name={table ? table.name : nodeName(node, tables)}
              table={table}
              href={
                table ? baseTablePath(workspaceId, table.baseId, node) : null
              }
              x={at(node).x}
              y={at(node).y}
              expanded={expanded.has(node)}
              canArrange={canArrange}
              onExpand={expand}
              onMove={move}
              onDrop={drop}
              onEdit={onEdit}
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
                  {onEdit && (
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
