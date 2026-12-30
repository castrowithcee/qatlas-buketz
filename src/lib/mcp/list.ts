import { z } from "zod";
import { bytesOf, LIST_BYTES } from "./answer";
import type { List } from "./api";

/** What the tools that answer with a part of a list share. */

export const cursor = z
  .string()
  .min(1)
  .max(8192)
  .optional()
  .meta({ description: "To go on with a list: the cursor its answer named." });
export const limit = z.int().min(1).max(100).default(25).meta({
  description:
    "Results at once, 1 to 100. The answer holds fewer when they are long.",
});
const goOn = (cursor: string | null) =>
  cursor === null
    ? undefined
    : `There is more. Call the tool again with the same arguments and this cursor: ${cursor}`;

/** Asks for fewer at once until they fit, because a cursor only leads on from the end of an answer. */
export async function fitting<T, P extends List<T> = List<T>>(
  wanted: number,
  readPage: (limit: number) => Promise<P>,
  write: (page: P) => string,
  tellNext: (page: P) => string | undefined = ({ nextCursor }) =>
    goOn(nextCursor),
): Promise<{ text: string; next: string | undefined }> {
  let limit = wanted;
  for (;;) {
    const page = await readPage(limit);
    const text = write(page);
    const count = page.data.length;
    if (count <= 1 || bytesOf(text) <= LIST_BYTES) {
      return { text, next: tellNext(page) };
    }
    limit = Math.max(1, Math.floor((count * 0.9 * LIST_BYTES) / bytesOf(text)));
  }
}
