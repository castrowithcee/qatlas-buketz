import { useCallback, useRef } from "react";
import type { AppEntryGroup, AppViewSummary } from "@/lib/apps";
import { ColorDot } from "../color";
import { BoardColumn, laneId } from "../lane";
import { useNear } from "../use-near";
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
  const { data } = useAppScene();
  const frame = useRef<HTMLElement>(null);
  const isNear = useNear(frame);
  const { id } = block;
  const load = useCallback(
    (signal: AbortSignal) => data.summary(id, signal),
    [data, id],
  );
  const summary = useRemote<AppViewSummary>(load, isNear);
  const { open, sheet } = useOpenEntry(block);
  const groups = summary.value?.groups ?? [];
  return (
    <ViewFrame block={block} ref={frame} remote={summary}>
      {groups.length === 0 && <NoEntries />}
      {/* Without room for all of them beside each other they go on below. */}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))] items-start gap-2.5">
        {groups.map((group) => (
          <Lane
            key={JSON.stringify(valueOf(group))}
            {...{ block, fieldId, group, isNear }}
            onOpen={open}
          />
        ))}
      </div>
      {sheet}
    </ViewFrame>
  );
}

function Lane({
  block,
  fieldId,
  group,
  isNear,
  onOpen,
}: {
  block: View;
  fieldId: string;
  group: AppEntryGroup;
  isNear: boolean;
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
  const told = summaryTexts(block.options.summaries, group.summary, fields);
  return (
    <BoardColumn
      id={laneId(`${block.id}-${value}`)}
      sign={color && <ColorDot color={color} />}
      name={name}
      count={group.count}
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
        <li key={entry.id} className="min-w-0 [--image:7rem]">
          <EntryCard block={block} shown={toShown(entry)} onOpen={onOpen} />
        </li>
      ))}
    </BoardColumn>
  );
}
