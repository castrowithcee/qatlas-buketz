import type { PublicBaseContent } from "./public-format";

/**
 * How much of its bases a public page shows at most, all blocks together: visitors have one process that makes
 * the HTML, and a page can hold hundreds of blocks. The rest is left out and told as further entries.
 */
export const MAX_PUBLIC_CELLS = 20_000;
/** Of the texts as JSON. */
export const MAX_PUBLIC_CHARACTERS = 400_000;

/** To be asked for each block in its order: what of its content still fits. */
export function publicBudget(): (
  content: PublicBaseContent,
) => PublicBaseContent {
  let cells = MAX_PUBLIC_CELLS;
  let characters = MAX_PUBLIC_CHARACTERS;
  const spend = (values: unknown[]) => {
    cells -= values.length;
    characters -= JSON.stringify(values).length;
    return cells >= 0 && characters >= 0;
  };
  return (content) => {
    const { presentation, columns } = content;
    const isTable = presentation === "table";
    const groups: PublicBaseContent["groups"] = [];
    let isAll = true;
    for (const { rows, ...group } of content.groups) {
      // A table names its columns once for each group, a list and cards in every entry.
      isAll &&= spend(isTable ? [group.name, ...columns] : [group.name]);
      if (!isAll) break;
      const kept = [];
      for (const row of rows) {
        isAll = spend(row) && (isTable || spend(columns));
        if (!isAll) break;
        kept.push(row);
      }
      if (kept.length > 0) groups.push({ ...group, rows: kept });
      if (!isAll) break;
    }
    return { ...content, groups, more: content.more || !isAll };
  };
}
