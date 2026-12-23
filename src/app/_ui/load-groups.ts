import type { DisplayGroup } from "./display-options";

const ITEMS_PER_PAGE = 50;
/** Groups read at once, so that one page does not take the whole connection pool. */
const PARALLEL = 4;

/** Each group with its first entries, one more page per occurrence of its key in `more`. */
export async function loadGroups<
  Group extends DisplayGroup<unknown>,
  Page extends { more: boolean },
>(
  groups: Group[],
  more: string[],
  empty: Page,
  list: (group: Group, limit: number) => Promise<Page | null>,
): Promise<(Group & Page)[] | null> {
  const load = async (group: Group): Promise<(Group & Page) | null> => {
    if (group.count === 0) return { ...group, ...empty };
    const pages = Math.min(
      1 + more.filter((key) => key === group.key).length,
      Math.ceil(group.count / ITEMS_PER_PAGE),
    );
    const found = await list(group, pages * ITEMS_PER_PAGE);
    return found && { ...group, ...found };
  };
  const loaded: (Group & Page)[] = [];
  for (let start = 0; start < groups.length; start += PARALLEL) {
    const chunk = await Promise.all(
      groups.slice(start, start + PARALLEL).map(load),
    );
    if (!chunk.every((group) => group !== null)) return null;
    loaded.push(...chunk);
  }
  return loaded;
}
