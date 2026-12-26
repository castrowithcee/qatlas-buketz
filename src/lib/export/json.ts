const BLOCK_BYTES = 64 * 1024;

/** A JSON array whose entries are read while it is written, so that nobody holds all of them. */
export class StreamedList {
  constructor(readonly items: AsyncIterable<unknown>) {}

  /** JSON.stringify would leave the entries out without a word. */
  toJSON(): never {
    throw new Error("A streamed list is out of reach here");
  }
}

/** A value that is JSON text already and is written as it is, without being parsed first. */
export class RawJson {
  constructor(readonly text: string) {}

  toJSON(): never {
    throw new Error("Raw JSON is out of reach here");
  }
}

/** One page of a list; next is where the following one starts, null on the last page. */
type ReadPage<T, Cursor> = (
  after: Cursor | null,
) => Promise<{ items: T[]; next: Cursor | null } | null>;

/** What the list belongs to is gone, or the account sees it no more. */
export class ListGone extends Error {
  constructor() {
    super("A list of the export cannot be read");
    this.name = "ListGone";
  }
}

/** Every entry of a list that is read page by page. A page that cannot be read ends the export. */
export async function* allPages<T, Cursor>(
  read: ReadPage<T, Cursor>,
): AsyncGenerator<T> {
  let after: Cursor | null = null;
  do {
    const page = await read(after);
    if (!page) throw new ListGone();
    yield* page.items;
    after = page.next;
  } while (after !== null);
}

/**
 * Splits entries that belong to several owners, such as tasks, into a list per owner. The entries
 * come owner by owner, and the lists are read in that order, each to its end. So one read serves many.
 */
export function entriesByOwner<T>(
  entries: AsyncIterator<{ owner: string; entry: T }>,
): (owner: string) => AsyncGenerator<T> {
  let ahead: IteratorResult<{ owner: string; entry: T }> | undefined;
  return async function* (owner) {
    ahead ??= await entries.next();
    while (!ahead.done && ahead.value.owner === owner) {
      yield ahead.value.entry;
      ahead = await entries.next();
    }
  };
}

const holdsPart = (value: unknown): value is object =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).some(
    (entry) =>
      entry instanceof StreamedList ||
      entry instanceof RawJson ||
      holdsPart(entry),
  );

/**
 * The JSON text of a value in pieces. A StreamedList or RawJson is found as a property of the value, of
 * the objects in it and of the entries of a StreamedList. Inside of an array it is an error.
 */
export async function* jsonText(value: unknown): AsyncGenerator<string> {
  if (!holdsPart(value)) {
    yield JSON.stringify(value);
    return;
  }
  let before = "{";
  for (const [name, entry] of Object.entries(value)) {
    if (entry === undefined) continue;
    const start = `${before}${JSON.stringify(name)}:`;
    before = ",";
    if (holdsPart(entry)) {
      yield start;
      yield* jsonText(entry);
      continue;
    }
    if (entry instanceof RawJson) {
      yield start + entry.text;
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

/** The same for bytes: joins small ones and hands on large ones as they are. */
export async function* gathered(
  chunks: AsyncIterable<Buffer>,
  size = BLOCK_BYTES,
): AsyncGenerator<Buffer> {
  let small: Buffer[] = [];
  let length = 0;
  for await (const chunk of chunks) {
    small.push(chunk);
    length += chunk.length;
    if (length >= size) {
      yield small.length === 1 ? chunk : Buffer.concat(small);
      small = [];
      length = 0;
    }
  }
  if (length > 0) yield Buffer.concat(small);
}
