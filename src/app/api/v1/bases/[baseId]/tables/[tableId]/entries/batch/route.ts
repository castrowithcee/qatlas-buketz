import {
  baseEntryBatchChangeSchema,
  baseEntryBatchFrameSchema,
  baseEntryCreationSchema,
  ENTRIES_MAX_BYTES,
} from "@/lib/api/endpoints/base-entries";
import { baseFieldTableParamsSchema } from "@/lib/api/endpoints/base-fields";
import { ApiError, errorBody, errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute, type ApiContext } from "@/lib/api/route";
import { baseEntryRefusal } from "@/app/api/v1/bases/answer";
import {
  MAX_WRITTEN_ENTRIES,
  writeBaseEntries,
  type BaseEntryChange,
  type BaseEntryCreation,
} from "@/lib/bases";

export const dynamic = "force-dynamic";

const refused = (index: number, { init }: ApiError) => ({
  index,
  status: init.status,
  ...errorBody(init),
});

/** An entry of the call, or what is wrong with its form. */
function parseEntry(
  entry: unknown,
): BaseEntryChange | BaseEntryCreation | ApiError {
  try {
    return typeof entry === "object" && entry !== null && "id" in entry
      ? parseInput(baseEntryBatchChangeSchema, entry, "field")
      : parseInput(baseEntryCreationSchema, entry, "field");
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
}

/** One change per entry. What the call itself has wrong is found and refused later. */
async function countEntries({ request }: ApiContext): Promise<number> {
  const text = await request.clone().text();
  if (text.length > ENTRIES_MAX_BYTES) return 1;
  try {
    const count = JSON.parse(text)?.entries?.length;
    return Number.isInteger(count)
      ? Math.min(Math.max(count, 1), MAX_WRITTEN_ENTRIES)
      : 1;
  } catch {
    return 1;
  }
}

export const POST = apiRoute(
  { access: "any", changes: countEntries },
  async ({ request, auth, params }) => {
    const { baseId, tableId } = parseInput(
      baseFieldTableParamsSchema,
      params,
      "parameter",
    );
    const { byteLength } = await request.clone().arrayBuffer();
    if (byteLength > ENTRIES_MAX_BYTES) {
      throw errors.tooLarge(
        `The body is larger than ${ENTRIES_MAX_BYTES} bytes.`,
        "body",
        "Split the entries into several calls and send each with a new Idempotency-Key.",
      );
    }
    const body = await parseBody(baseEntryBatchFrameSchema, request);
    const parsed = body.entries.map(parseEntry);
    const written = await writeBaseEntries(
      auth.actor,
      baseId,
      tableId,
      parsed.filter(
        (entry): entry is Exclude<typeof entry, ApiError> =>
          !(entry instanceof ApiError),
      ),
    );
    if (written.status !== "written") throw baseEntryRefusal(written);
    const rest = written.results.values();
    return Response.json({
      results: parsed.map((entry, index) => {
        if (entry instanceof ApiError) return refused(index, entry);
        const result = rest.next().value!;
        return "id" in result
          ? {
              index,
              status: result.status === "created" ? 201 : 200,
              id: result.id,
              version: result.version,
            }
          : refused(index, baseEntryRefusal(result));
      }),
    });
  },
);
