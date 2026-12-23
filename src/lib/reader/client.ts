/** Client of the reader service (src/reader). The service handles hostile files, so its answer is not trusted. */
import {
  cleanText,
  DEFAULT_READER_URL,
  MAX_TEXT_CHARS,
  textOutcomeSchema,
  type Hint,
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
}

export async function readText(
  content: Uint8Array | AsyncIterable<Uint8Array> | ReadableStream<Uint8Array>,
  options: { hint?: Hint; baseUrl?: string; timeoutMs?: number } = {},
): Promise<TextOutcome> {
  const url = new URL(
    "/text",
    options.baseUrl ?? (process.env.READER_URL || DEFAULT_READER_URL),
  );
  if (options.hint) url.searchParams.set("hint", options.hint);
  try {
    const response = await fetch(url, {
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
      throw new ReaderUnavailableError(`status ${response.status}`);
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      // Leaving the loop cancels the rest of the body.
      if (size > MAX_RESPONSE_BYTES) {
        throw new ReaderUnavailableError("answer too large");
      }
      chunks.push(chunk);
    }
    const outcome = textOutcomeSchema.parse(
      JSON.parse(Buffer.concat(chunks).toString("utf8")),
    );
    if (outcome.status !== "text") return outcome;
    const text = cleanText(outcome.text);
    return text.trim() ? { ...outcome, text } : { status: "empty" };
  } catch (error) {
    if (error instanceof ReaderUnavailableError) throw error;
    // No message of the cause: a parser error would quote the answer, that is the content.
    throw new ReaderUnavailableError("no usable answer");
  }
}
