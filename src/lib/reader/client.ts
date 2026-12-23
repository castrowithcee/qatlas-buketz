/** Client of the reader service (src/reader). The service handles hostile files, so its answer is not trusted. */
import {
  cleanText,
  DEFAULT_READER_URL,
  listOutcomeSchema,
  MAX_LIST_BYTES,
  MAX_TEXT_CHARS,
  textOutcomeSchema,
  unreadableSchema,
  type Hint,
  type ListOutcome,
  type TextOutcome,
} from "./protocol";

// Worst case of a JSON escaped character, plus the envelope.
const MAX_RESPONSE_BYTES = MAX_TEXT_CHARS * 6 + 1024;

/**
 * The service is unreachable, busy or answered nonsense: try again later. A file that cannot be read
 * is not an error but the outcome "unreadable", which is final.
 */
export class ReaderUnavailableError extends Error {
  override name = "ReaderUnavailableError";
  constructor(
    message: string,
    /** Set when the service answered with a status of its own. */
    readonly status?: number,
  ) {
    super(message);
  }
}

const baseOf = (baseUrl?: string) =>
  baseUrl ?? (process.env.READER_URL || DEFAULT_READER_URL);

/** Whether the service answers at all. */
export async function pingReader(baseUrl?: string): Promise<boolean> {
  try {
    const response = await fetch(new URL("/health", baseOf(baseUrl)), {
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

type Content =
  Uint8Array | AsyncIterable<Uint8Array> | ReadableStream<Uint8Array>;
type Options = { baseUrl?: string; timeoutMs?: number };

/** Sends the content and reads the answer with read. All that goes wrong is worth another try. */
async function ask<T>(
  path: string,
  content: Content,
  maxBytes: number,
  options: Options,
  read: (answer: Buffer, isJson: boolean) => T,
): Promise<T> {
  try {
    const response = await fetch(new URL(path, baseOf(options.baseUrl)), {
      method: "POST",
      body: content as BodyInit,
      // Required by fetch for a streamed body.
      duplex: "half",
      redirect: "error",
      // Above the limit of the service, which answers first with "timeout".
      signal: AbortSignal.timeout(options.timeoutMs ?? 90_000),
    } as RequestInit);
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      throw new ReaderUnavailableError(
        `status ${response.status}`,
        response.status,
      );
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      // Leaving the loop cancels the rest of the body.
      if (size > maxBytes) throw new ReaderUnavailableError("answer too large");
      chunks.push(chunk);
    }
    return read(
      Buffer.concat(chunks),
      response.headers.get("content-type") !== "application/octet-stream",
    );
  } catch (error) {
    if (error instanceof ReaderUnavailableError) throw error;
    // No message of the cause: a parser error would quote the answer, that is the content.
    throw new ReaderUnavailableError("no usable answer");
  }
}

const parseJson = (answer: Buffer): unknown =>
  JSON.parse(answer.toString("utf8"));

export function readText(
  content: Content,
  options: Options & { hint?: Hint } = {},
): Promise<TextOutcome> {
  const path = options.hint ? `/text?hint=${options.hint}` : "/text";
  return ask(path, content, MAX_RESPONSE_BYTES, options, (answer) => {
    const outcome = textOutcomeSchema.parse(parseJson(answer));
    if (outcome.status !== "text") return outcome;
    const text = cleanText(outcome.text);
    return text.trim() ? { ...outcome, text } : { status: "empty" };
  });
}

/** The entries of an archive. Their paths are as hostile as its author wants them. */
export const listArchive = (
  content: Content,
  options: Options = {},
): Promise<ListOutcome> =>
  ask("/list", content, MAX_LIST_BYTES, options, (answer) =>
    listOutcomeSchema.parse(parseJson(answer)),
  );

export type EntriesOutcome =
  | { status: "contents"; contents: Uint8Array[] }
  | Extract<ListOutcome, { status: "unreadable" }>;

/**
 * The contents of some entries, given by their place in the list and the size told there. At most
 * MAX_ENTRIES_PER_REQUEST with MAX_ENTRY_BYTES together.
 */
export function readArchiveEntries(
  content: Content,
  entries: readonly { index: number; size: number }[],
  options: Options = {},
): Promise<EntriesOutcome> {
  const total = entries.reduce((sum, { size }) => sum + size, 0);
  const path = `/entry?index=${entries.map(({ index }) => index).join(",")}`;
  // The reason for a refusal is short.
  return ask(path, content, total + 1024, options, (answer, isJson) => {
    if (isJson) return unreadableSchema.parse(parseJson(answer));
    if (answer.length !== total) {
      throw new ReaderUnavailableError("answer of another size");
    }
    let end = 0;
    const contents = entries.map(({ size }) =>
      answer.subarray(end, (end += size)),
    );
    return { status: "contents", contents };
  });
}
