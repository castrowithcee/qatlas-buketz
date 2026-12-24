import type {
  DiagramPosition,
  DiagramRelation,
  DiagramTable,
} from "@/lib/bases/diagram";

// Sizes in pixels at 16px text. The page draws them in rem, so that they grow with the text.
export const CARD_WIDTH = 186;
export const HEAD = 44;
export const ROW = 26;
/** For rows that are buttons, on a coarse pointer. */
export const TOUCH_ROW = 44;
export const TOGGLE = 44;
const COLUMNS = 4;
const COLUMN = CARD_WIDTH + 60;
const GAP = 20;
const TOP = 16;
/** A card with more fields than this starts with those that have a line. */
const FOLD_ABOVE = 12;

export type Point = { x: number; y: number };

/** The fields a card shows, and whether it has a switch for the others. */
export function shownFields(table: DiagramTable, expanded: boolean) {
  const foldable = table.fields.length > FOLD_ABOVE;
  const fields =
    foldable && !expanded
      ? table.fields.filter(
          (field, index) => index === 0 || field.type === "link",
        )
      : table.fields;
  return { fields, foldable: foldable && table.fields.length > fields.length };
}

export function cardHeight(
  table: DiagramTable | null,
  expanded: boolean,
  row = ROW,
) {
  if (!table) return HEAD;
  const { fields } = shownFields(table, expanded);
  const folds = table.fields.length > FOLD_ABOVE;
  return HEAD + row * fields.length + (folds ? TOGGLE : 0);
}

/**
 * The stored places, and for every other card the highest free one in four columns. A card without a
 * stored place never covers another one.
 */
export function placeCards(
  cards: { node: string; height: number }[],
  stored: DiagramPosition[],
): Map<string, Point> {
  const kept = new Map(stored.map(({ node, x, y }) => [node, { x, y }]));
  const places = new Map<string, Point>();
  const taken: (Point & { height: number })[] = [];
  for (const { node, height } of cards) {
    const at = kept.get(node);
    if (!at) continue;
    places.set(node, at);
    taken.push({ ...at, height });
  }
  for (const { node, height } of cards) {
    if (places.has(node)) continue;
    let best: Point | null = null;
    for (let column = 0; column < COLUMNS; column++) {
      const x = column * COLUMN;
      let y = TOP;
      let inTheWay;
      while (
        (inTheWay = taken.find(
          (other) =>
            Math.abs(other.x - x) < CARD_WIDTH + GAP &&
            other.y < y + height + GAP &&
            y < other.y + other.height + GAP,
        ))
      ) {
        y = inTheWay.y + inTheWay.height + GAP;
      }
      if (!best || y < best.y) best = { x, y };
    }
    places.set(node, best!);
    taken.push({ ...best!, height });
  }
  return places;
}

/** A line between two cards, from the height `fromY` to the height `toY`, with the places of its labels. */
export function edgePath(from: Point, fromY: number, to: Point, toY: number) {
  const right = to.x >= from.x + CARD_WIDTH;
  const left = to.x + CARD_WIDTH <= from.x;
  // Where the cards overlap sideways, both ends leave to the right.
  const start = { x: left ? from.x : from.x + CARD_WIDTH, y: fromY };
  const end = { x: right ? to.x : to.x + CARD_WIDTH, y: toY };
  const out = left ? -1 : 1;
  const back = right ? -1 : 1;
  const bend = Math.max(26, Math.min(90, Math.abs(end.x - start.x) / 2));
  return {
    d: `M${start.x} ${start.y}C${start.x + out * bend} ${start.y} ${end.x + back * bend} ${end.y} ${end.x} ${end.y}`,
    from: { x: start.x + out * 13, y: start.y },
    to: { x: end.x + back * 13, y: end.y },
  };
}

export const startLabel = (relation: DiagramRelation) =>
  relation.shared ? "n" : "1";
export const endLabel = (relation: DiagramRelation) =>
  relation.many ? "n" : "1";

export function relationKind({ many, shared }: DiagramRelation) {
  return `${shared ? "viele" : "einer"} zu ${many ? "vielen" : "einem"}`;
}

const KIND_NAMES: Record<string, string> = {
  task: "Aufgaben",
  project: "Projekte",
  page: "Seiten",
  hidden: "Keine Berechtigung",
};

/** What a card is called, with its base where that is another one. */
export function nodeName(node: string, tables: DiagramTable[]) {
  const table = tables.find(({ id }) => id === node);
  if (!table) return KIND_NAMES[node] ?? "";
  return table.baseName ? `${table.baseName} / ${table.name}` : table.name;
}

export const fieldName = (tables: DiagramTable[], fieldId: string) =>
  tables.flatMap(({ fields }) => fields).find(({ id }) => id === fieldId)
    ?.name ?? "";
