import { STATUS_CATEGORIES, type StatusCategory } from "@/lib/catalogs/rules";
import type { ListGroup } from "../aufgaben/list-data";
import {
  CATEGORY_NAMES,
  hiddenCategories,
  hiddenStatuses,
  statusGroups,
  type ViewOptions,
  type ViewSource,
} from "../aufgaben/view-options";

/** One column of the board. */
export type Lane = {
  key: string;
  name: string;
  /** Of the status the column stands for, or the category itself. */
  category?: StatusCategory;
  /** The ids of all statuses whose tasks are in it, while the columns are statuses or categories. */
  statuses?: string[];
  /** Whether tasks can be added and moved here. A deactivated status only keeps those it has. */
  open: boolean;
  /**
   * Null while the display hides its tasks; `show` is the query that shows them. With both there are only tasks of other
   * lists to see, whose status is of another category.
   */
  group: ListGroup | null;
  show?: string;
};

/**
 * The columns in their order. A status whose tasks are hidden by default stays a column, because
 * otherwise no task could be moved there. What has a status that is not known here comes last.
 */
export function boardLanes(
  options: ViewOptions,
  source: ViewSource,
  groups: ListGroup[],
): Lane[] {
  if (options.columns === "kategorie") {
    const hidden = hiddenCategories(options, source);
    return STATUS_CATEGORIES.flatMap((category): Lane[] => {
      const show = hidden.find(({ id }) => id === category)?.query;
      const group =
        groups.find(
          ({ key, count }) =>
            key === category && (show === undefined || count > 0),
        ) ?? null;
      if (!group && show === undefined) return [];
      return [
        {
          key: category,
          name: CATEGORY_NAMES[category],
          category,
          statuses: source.statuses.flatMap((status) =>
            status.category === category ? [status.id] : [],
          ),
          open: true,
          group,
          show,
        },
      ];
    });
  }
  if (options.columns !== "status") {
    return groups.map((group) => ({
      key: group.key,
      name: group.name,
      open: true,
      group,
    }));
  }
  const hidden = hiddenStatuses(options, source);
  const known = statusGroups(source);
  const lanes = known.flatMap(({ id, name, active, category, ids }): Lane[] => {
    const show = hidden.find((status) => status.id === id)?.query;
    const group =
      groups.find(
        ({ key, count }) => key === id && (show === undefined || count > 0),
      ) ?? null;
    if (!group && show === undefined) return [];
    return [
      {
        key: id,
        name: group?.name ?? name,
        category,
        statuses: ids,
        open: active,
        group,
        show,
      },
    ];
  });
  const others = groups.flatMap((group): Lane[] => {
    const { key, name } = group;
    return known.some(({ id }) => id === key)
      ? []
      : [{ key, name, statuses: [key], open: false, group }];
  });
  return [...lanes, ...others];
}
