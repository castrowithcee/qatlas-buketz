import {
  TEMPLATE_CORE_FIELDS,
  templateCreationSchema,
  templateListQuerySchema,
} from "@/lib/api/endpoints/templates";
import { nameCursorSchema } from "@/lib/api/endpoints/projektwissen";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { opening } from "@/app/api/v1/boards/content-answer";
import { converting } from "@/app/api/v1/pages/content-answer";
import {
  savedAnswer,
  throwTemplateRefusal,
} from "@/app/api/v1/templates/refusal";
import { discardCopies } from "@/lib/files";
import { listTemplates, prepareTemplate, saveTemplate } from "@/lib/templates";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(templateListQuerySchema, new URL(request.url));
    const { limit, search, kind } = query;
    const page = await listTemplates(auth.actor, workspaceId, {
      ...{ limit, search, kind },
      after: query.cursor ? decodeCursor(query.cursor, nameCursorSchema) : null,
    });
    if (!page) throw errors.notFound();
    const fields = selectFields(query.fields, TEMPLATE_CORE_FIELDS);
    return listResponse(
      request,
      page.items.map((item) => project(item, fields)),
      page.next && encodeCursor(page.next),
    );
  },
);

export const POST = apiRoute(
  {
    access: "any",
    prepare: async ({ request, auth, params }) => {
      const { workspaceId } = parseInput(
        workspaceParamsSchema,
        params,
        "parameter",
      );
      const body = await parseBody(templateCreationSchema, request);
      const { pageId, boardId, projectId, teamspaceId, baseId, ...rest } = body;
      const { withSubpages = true, leaveOut = [], ...others } = rest;
      const { withEntries = false, ...about } = others;
      const [source] = (
        [
          { kind: "page", id: pageId },
          { kind: "board", id: boardId },
          { kind: "project", id: projectId },
          { kind: "teamspace", id: teamspaceId },
          { kind: "base", id: baseId },
        ] as const
      ).flatMap(({ kind, id }) => (id === undefined ? [] : [{ kind, id }]));
      const prepared = await opening(
        converting(
          prepareTemplate(auth.actor, source!, {
            ...{ withSubpages, withEntries, workspaceId },
            leavesOut: [...new Set(leaveOut)],
          }),
        ),
      );
      return prepared.status === "prepared"
        ? { prepared, about }
        : throwTemplateRefusal(prepared);
    },
    discard: ({ auth }, { prepared }) =>
      discardCopies(auth.actor, prepared.copies),
  },
  async ({ auth }, { prepared, about }) => {
    const result = await converting(saveTemplate(auth.actor, prepared, about));
    return result.status === "saved"
      ? Response.json(savedAnswer(result), { status: 201 })
      : throwTemplateRefusal(result);
  },
);
