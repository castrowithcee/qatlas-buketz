import { z } from "zod";
import {
  pageOutlineQuerySchema,
  pageParamsSchema,
  PAGE_OUTLINE_FIELDS,
} from "@/lib/api/endpoints/projektwissen";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { converting } from "@/app/api/v1/pages/content-answer";
import { readPageOutline } from "@/lib/pages";

export const dynamic = "force-dynamic";

/** The heading the next part starts behind. */
const cursorSchema = z.object({ after: z.string() });

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { pageId } = parseInput(pageParamsSchema, params, "parameter");
    const { limit, cursor, fields } = parseQuery(
      pageOutlineQuerySchema,
      new URL(request.url),
    );
    const outline = await converting(readPageOutline(auth.actor, pageId));
    if (!outline) throw errors.notFound();
    const { headings, revision } = outline;
    let from = 0;
    if (cursor !== undefined) {
      const { after } = decodeCursor(cursor, cursorSchema);
      from = headings.findIndex(({ id }) => id === after) + 1;
      if (from === 0) {
        throw errors.invalidRequest(
          "The cursor is not valid.",
          "cursor",
          "Request the start again without 'cursor'.",
        );
      }
    }
    const selected = selectFields(fields, PAGE_OUTLINE_FIELDS);
    const part = headings.slice(from, from + limit);
    const response = listResponse(
      request,
      part.map((heading) => project({ ...heading }, selected)),
      from + limit < headings.length
        ? encodeCursor({ after: part.at(-1)!.id })
        : null,
    );
    response.headers.set("ETag", `"${revision}"`);
    return response;
  },
);
