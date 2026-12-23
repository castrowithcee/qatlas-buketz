import { errors } from "@/lib/api/errors";
import { CsvError, IMPORT_MAX_BYTES } from "@/lib/import";

const SPLIT =
  "Split the tasks into several imports and send each with a new Idempotency-Key.";

export async function requireImportSize(request: Request): Promise<void> {
  const { byteLength } = await request.clone().arrayBuffer();
  if (byteLength > IMPORT_MAX_BYTES) {
    throw errors.tooLarge(
      `The body is larger than ${IMPORT_MAX_BYTES} bytes.`,
      "body",
      SPLIT,
    );
  }
}

/** Turns what makes a CSV file unusable into the answer. */
export function readingCsv<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (!(error instanceof CsvError)) throw error;
    throw error.tooLarge
      ? errors.tooLarge(error.message, error.field, SPLIT)
      : errors.invalidRequest(error.message, error.field);
  }
}
