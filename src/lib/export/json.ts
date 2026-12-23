const BLOCK_BYTES = 64 * 1024;

/** A JSON array whose entries are read while it is written, so that nobody holds all of them. */
export class StreamedList {
  constructor(readonly items: AsyncIterable<unknown>) {}

  /** JSON.stringify would leave the entries out without a word. */
  toJSON(): never {
    throw new Error("A streamed list is out of reach here");
  }
}

/** One page of a list; next is where the following one starts, null on the last page. */
type ReadPage<T, Cursor> = (
  after: Cursor | null,
) => Promise<{ items: T[]; next: Cursor | null } | null>;

/** Every entry of a list that is read page by page. A page that cannot be read ends the export. */
export async function* allPages<T, Cursor>(
  read: ReadPage<T, Cursor>,
): AsyncGenerator<T> {
  let after: Cursor | null = null;
  do {
    const page = await read(after);
    if (!page) throw new Error("A list of the export cannot be read");
    yield* page.items;
    after = page.next;
  } while (after !== null);
}

/**
 * Splits entries that belong to tasks into a list per task. The entries come task by task, and the
 * lists are read in that order, each to its end. So one read serves many tasks.
 */
export function entriesByTask<T>(
  entries: AsyncIterator<{ task: string; entry: T }>,
): (task: string) => AsyncGenerator<T> {
  let ahead: IteratorResult<{ task: string; entry: T }> | undefined;
  return async function* (task) {
    ahead ??= await entries.next();
    while (!ahead.done && ahead.value.task === task) {
      yield ahead.value.entry;
      ahead = await entries.next();
    }
  };
}

const holdsList = (value: unknown): value is object =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).some((entry) => entry instanceof StreamedList);

/**
 * The JSON text of a value in pieces. A StreamedList is found as a property of the value, of an
 * object that is such a property next to another list, and of the entries of a list. Anywhere else
 * it is an error.
 */
export async function* jsonText(value: unknown): AsyncGenerator<string> {
  if (!holdsList(value)) {
    yield JSON.stringify(value);
    return;
  }
  let before = "{";
  for (const [name, entry] of Object.entries(value)) {
    if (entry === undefined) continue;
    const start = `${before}${JSON.stringify(name)}:`;
    before = ",";
    if (holdsList(entry)) {
      yield start;
      yield* jsonText(entry);
      continue;
    }
    if (!(entry instanceof StreamedList)) {
      yield start + JSON.stringify(entry);
      continue;
    }
    yield `${start}[`;
    let first = true;
    for await (const item of entry.items) {
      if (!first) yield ",";
      first = false;
      yield* jsonText(item);
    }
    yield "]";
  }
  yield "}";
}

/** Joins the pieces to blocks worth sending. */
export async function* blocks(
  text: AsyncIterable<string>,
  size = BLOCK_BYTES,
): AsyncGenerator<Buffer> {
  let pieces: string[] = [];
  let length = 0;
  for await (const piece of text) {
    pieces.push(piece);
    length += piece.length;
    if (length >= size) {
      yield Buffer.from(pieces.join(""));
      pieces = [];
      length = 0;
    }
  }
  if (length > 0) yield Buffer.from(pieces.join(""));
}
