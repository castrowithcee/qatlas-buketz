import type { StatusCategory } from "@/lib/catalogs";
import type { ListGroup } from "../aufgaben/list-data";
import {
  hiddenStatuses,
  type ViewOptions,
  type ViewSource,
} from "../aufgaben/view-options";

/** One column of the board. */
export type Lane = {
  key: string;
  name: string;
  /** Of the status the column stands for. */
  category?: StatusCategory;
  /** Whether tasks can be added and moved here. A deactivated status only keeps those it has. */
  open: boolean;
  /** Null while the display hides the tasks of the status; `show` is the query that shows them. */
  group: ListGroup | null;
  show?: string;
};

/** The id of the column in the page. */
export const laneId = (key: string) => `spalte-${key}`;

/**
 * The columns in their order. A status whose tasks are hidden by default stays a column, because
 * otherwise no task could be moved there.
 */
export function boardLanes(
  options: ViewOptions,
  source: ViewSource,
  groups: ListGroup[],
): Lane[] {
  if (options.columns === "abschnitt") {
    return groups.map((group) => ({
      key: group.key,
      name: group.name,
      open: true,
      group,
    }));
  }
  const hidden = hiddenStatuses(options, source);
  return source.statuses.flatMap(({ id, name, active, category }) => {
    const group = groups.find(({ key }) => key === id) ?? null;
    const show = hidden.find((status) => status.id === id)?.query;
    if (!group && show === undefined) return [];
    return [
      {
        key: id,
        name: group?.name ?? name,
        category,
        open: active,
        group,
        show,
      },
    ];
  });
}
