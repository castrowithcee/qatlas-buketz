import { parseAnyAddress } from "@/lib/links/address";
import { fileOf, viewOf, type BoardElement } from "./format";

/** What follows from the content of a board, apart from any database: its words and what it names. */

/** As many characters as the search takes of a text. */
const MAX_WORDS = 100_000;

/** The texts and the names of frames, from back to front. */
export function wordsOf(elements: Iterable<BoardElement>): string {
  const texts = viewOf(elements).flatMap((element) => {
    const { type, originalText, text, name } = element;
    const words =
      type === "text"
        ? // Without the breaks that only make it fit into a shape.
          (originalText ?? text)
        : type === "frame" || type === "magicframe"
          ? name
          : null;
    return typeof words === "string" && words.trim() ? [words] : [];
  });
  // PostgreSQL stores neither of the two.
  return texts
    .join("\n")
    .replaceAll("\0", "")
    .slice(0, MAX_WORDS)
    .toWellFormed();
}

export type NamedObject = {
  element: string;
  /** image: the file that an image shows. Everything else is what a link leads to. */
  kind: "image" | NonNullable<ReturnType<typeof parseAnyAddress>>["kind"];
  id: string;
};

/** The objects of this instance that the elements show or link to, in the order given. */
export function namedBy(
  elements: Iterable<BoardElement>,
  instance: URL,
): NamedObject[] {
  const found: NamedObject[] = [];
  for (const element of elements) {
    const file = fileOf(element);
    if (file) {
      found.push({
        element: element.id,
        kind: "image",
        id: file.toLowerCase(),
      });
    }
    const { link } = element;
    const target =
      typeof link === "string" ? parseAnyAddress(link, instance) : null;
    if (target) found.push({ element: element.id, ...target });
  }
  return found;
}
