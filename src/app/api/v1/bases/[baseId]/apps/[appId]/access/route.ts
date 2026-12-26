import {
  grantAnswer,
  throwAccessRefusal,
} from "@/app/api/v1/bases/[baseId]/apps/[appId]/access/answer";
import {
  APP_GRANT_FIELDS,
  appGrantCreationSchema,
  appGrantCursorSchema,
  appGrantListQuerySchema,
} from "@/lib/api/endpoints/app-access";
import { baseAppParamsSchema } from "@/lib/api/endpoints/apps";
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
import {
  giveAppAccess,
  listAppGrants,
  prepareAppGuest,
  type AppGrantHolder,
} from "@/lib/apps";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "session" },
  async ({ request, auth, params }) => {
    const { baseId, appId } = parseInput(
      baseAppParamsSchema,
      params,
      "parameter",
    );
    const { limit, cursor, fields } = parseQuery(
      appGrantListQuerySchema,
      new URL(request.url),
    );
    const page = await listAppGrants(auth.actor, baseId, appId, {
      limit,
      after: cursor ? decodeCursor(cursor, appGrantCursorSchema) : null,
    });
    if (page.status !== "ok") return throwAccessRefusal(page);
    const selected = selectFields(fields, APP_GRANT_FIELDS);
    return listResponse(
      request,
      page.items.map((grant) => project(grant, selected)),
      page.next && encodeCursor(page.next),
    );
  },
);

export const POST = apiRoute(
  {
    access: "session",
    // An invitation sends a mail, which no transaction may wait for.
    prepare: async ({ request, auth, params }) => {
      const { baseId, appId } = parseInput(
        baseAppParamsSchema,
        params,
        "parameter",
      );
      const { level, ...whom } = await parseBody(
        appGrantCreationSchema,
        request,
      );
      if (!("email" in whom)) {
        const holder: AppGrantHolder = whom;
        return { baseId, appId, level, holder };
      }
      const result = await prepareAppGuest(
        request.headers,
        auth.actor,
        baseId,
        appId,
        whom,
      );
      if (result.status !== "prepared") return throwAccessRefusal(result);
      const holder: AppGrantHolder = { guest: result.guest };
      return { baseId, appId, level, holder };
    },
  },
  async ({ auth }, { baseId, appId, ...access }) => {
    const result = await giveAppAccess(auth.actor, baseId, appId, access);
    if (result.status !== "granted") return throwAccessRefusal(result);
    return Response.json(grantAnswer(result.grant), { status: 201 });
  },
);
