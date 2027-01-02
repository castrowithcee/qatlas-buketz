import { useCallback, useRef } from "react";
import { OptionSign } from "../option-sign";
import { NO_ANSWER } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/use-send";
import type { AppEntryGroup, AppViewSummary } from "@/lib/apps";
import { DragArea, DragHandle, type Drop } from "../drag";
import { BoardColumn, laneId } from "../lane";
import { offerUndo } from "../undo";
import { useNear } from "../use-near";
import { changeValue, textsIn } from "./change-value";
import { useAppScene } from "./data";
import {
  EntryCard,
  MoreButton,
  NoEntries,
  useOpenEntry,
  useShownEntries,
} from "./entries-view";
import { LoadFailed, ViewFrame } from "./frame";
import { groupName, summaryTexts } from "./groups";
import type { BlockOf } from "./types";
import { useEntries, useRemote } from "./use-remote";
import type { ShownEntry } from "./values";

type View = BlockOf<"view">;

/** How many cards of a column come at once. */
const PART = 20;

/** What tells a column from the others and finds its entries: the id of an option or person, null for those without. */
const valueOf = ({ value }: AppEntryGroup) =>
  value === null || typeof value !== "object"
    ? value
    : "id" in value
      ? value.id
      : value.name;

/** The entries of a view in one column for each value of a field, as far as there are entries. */
export function BoardView({
  block,
  fieldId,
}: {
  block: View;
  /** Whose values the columns are. */
  fieldId: string;
}) {
  const scene = useAppScene();
  const { data, known } = scene;
  const frame = useRef<HTMLElement>(null);
  const isNear = useNear(frame);
  const { id } = block;
  const load = useCallback(
    (signal: AbortSignal) => data.summary(id, signal),
    [data, id],
  );
  const summary = useRemote<AppViewSummary>(load, isNear);
  const { place, editable, open, sheet, unsaved } = useOpenEntry(block);
  const groups = summary.value?.groups ?? [];
  // The sheet of an entry offers the same.
  const isMovable = editable.includes(fieldId);

  async function move({ item, list }: Drop) {
    const entry = known.find(id, item)?.entry;
    if (!entry) return;
    const answer = await changeValue(
      scene,
      place,
      item,
      fieldId,
      list === "" ? [] : [list],
      textsIn(entry, fieldId, scene),
    ).catch(() => ({ status: "refused", message: NO_ANSWER }) as const);
    if (answer.status !== "refused") return;
    const isLate = "current" in answer && answer.current !== undefined;
    offerUndo({
      failed: true,
      text: `„${entry.name ?? "Ohne Namen"}“ nicht verschoben. ${isLate ? "Der Eintrag wurde inzwischen geändert. Prüfe den Stand und versuche es erneut." : answer.message === NO_ANSWER ? NO_ANSWER : "Das ist hier nicht möglich."}`,
    });
  }

  return (
    <ViewFrame block={block} ref={frame} remote={summary}>
      {unsaved}
      {groups.length === 0 && <NoEntries />}
      <DragArea onDrop={(drop) => void move(drop)}>
        {/* Without room for all of them beside each other they go on below. */}
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))] items-start gap-2.5">
          {groups.map((group) => (
            <Lane
              key={JSON.stringify(valueOf(group))}
              {...{ block, fieldId, group, isNear, isMovable }}
              onOpen={open}
            />
          ))}
        </div>
      </DragArea>
      {sheet}
    </ViewFrame>
  );
}

function Lane({
  block,
  fieldId,
  group,
  isNear,
  isMovable,
  onOpen,
}: {
  block: View;
  fieldId: string;
  group: AppEntryGroup;
  isNear: boolean;
  /** Cards go from one column to another. */
  isMovable: boolean;
  onOpen: (shown: ShownEntry) => void;
}) {
  const { fields } = useAppScene();
  const value = valueOf(group);
  const asked = {
    limit: PART,
    filter: {
      match: "all" as const,
      conditions: [{ fieldId, comparison: "eq" as const, values: [value] }],
    },
  };
  const entries = useEntries(block.id, asked, isNear);
  const toShown = useShownEntries(block);
  const field = fields[fieldId];
  const name =
    value === null
      ? `Ohne ${field?.name ?? "Wert"}`
      : groupName(group.value, fieldId, fields);
  const color =
    group.value !== null &&
    typeof group.value === "object" &&
    "color" in group.value &&
    group.value.color;
  const icon =
    group.value !== null &&
    typeof group.value === "object" &&
    "icon" in group.value &&
    typeof group.value.icon === "string"
      ? group.value.icon
      : null;
  const told = summaryTexts(block.options.summaries, group.summary, fields);
  return (
    <BoardColumn
      id={laneId(`${block.id}-${value}`)}
      sign={color && <OptionSign color={color} icon={icon} />}
      name={name}
      count={group.count}
      drop={isMovable ? { list: String(value ?? ""), whole: true } : undefined}
      above={
        told.length > 0 && (
          <p className="text-muted px-2 text-xs wrap-anywhere">
            {told.join(", ")}
          </p>
        )
      }
      footer={
        <>
          {entries.state === "failed" && (
            <LoadFailed
              isOld={entries.value !== null}
              onRetry={() => entries.run()}
            />
          )}
          {entries.value?.next && (
            <MoreButton
              isBusy={entries.state === "busy"}
              about={name}
              onMore={entries.more}
            />
          )}
        </>
      }
      fluid
    >
      {entries.value?.items.map((entry) => (
        <li
          key={entry.id}
          data-drag-item={isMovable ? entry.id : undefined}
          className="group/card relative min-w-0 [--image:7rem]"
        >
          <EntryCard block={block} shown={toShown(entry)} onOpen={onOpen} />
          {isMovable && (
            <DragHandle className="bg-bg rounded-control absolute end-1 top-1 w-7 opacity-0 group-hover/card:opacity-100" />
          )}
        </li>
      ))}
    </BoardColumn>
  );
}
