import {
  FIELD_CORE_FIELDS,
  fieldCreationSchema,
  fieldCursorSchema,
  fieldListQuerySchema,
  MAX_NEW_OPTIONS,
} from "@/lib/api/endpoints/felder";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { throwFieldRefusal } from "@/app/api/v1/workspaces/[workspaceId]/fields/refusal";
import { parseBody, parseInput } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute, type ApiContext } from "@/lib/api/route";
import type { Actor } from "@/lib/auth/actor";
import { normalizeEntryName } from "@/lib/catalogs/rules";
import {
  bindField,
  createField,
  createOption,
  hasOptions,
  listFieldsPage,
  type FieldType,
} from "@/lib/fields";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(fieldListQuerySchema, new URL(request.url));
    const fields = selectFields(query.fields, FIELD_CORE_FIELDS);
    const page = await listFieldsPage(auth.actor, workspaceId, {
      limit: query.limit,
      after: query.cursor
        ? decodeCursor(query.cursor, fieldCursorSchema)
        : null,
    });
    if (!page) throw errors.notFound();
    return listResponse(
      request,
      page.items.map((item) => project(item, fields)),
      page.next ? encodeCursor(page.next) : null,
    );
  },
);

/** One change per object. What the call itself has wrong is found and refused later. */
async function countCreated({ request }: ApiContext): Promise<number> {
  const body = await request
    .clone()
    .json()
    .catch(() => null);
  const options = Array.isArray(body?.options) ? body.options.length : 0;
  return 1 + Math.min(options, MAX_NEW_OPTIONS) + (body?.addToProject ? 1 : 0);
}

/** Refuses what the options have wrong before anything is written. */
function checkOptions(type: FieldType, options: { name: string }[]) {
  if (!hasOptions(type)) {
    throw errors.invalidRequest(
      "Only single_select and multi_select have options.",
      "options",
    );
  }
  const names = options.map(({ name }) =>
    normalizeEntryName(name)?.toLowerCase(),
  );
  if (names.includes(undefined)) {
    throw errors.invalidRequest(
      "A name of an option is empty or longer than 100 characters.",
      "options",
    );
  }
  if (new Set(names).size !== names.length) {
    throw errors.invalidRequest("Two options have the same name.", "options");
  }
}

async function addToNewField(actor: Actor, projectId: string, fieldId: string) {
  const result = await bindField(actor, projectId, {
    fieldId,
    target: "task",
    required: false,
    defaultValue: null,
  });
  switch (result.status) {
    case "created":
      return result.projectField;
    case "not_found":
      throw errors.invalidRequest(
        "There is no such project, or it is hidden from this account.",
        "addToProject",
      );
    case "forbidden":
      throw errors.forbidden(
        "The account may not add fields to this project. It needs the permission to manage the project.",
      );
    default:
      throw errors.invalidRequest(
        "This project cannot use such a field.",
        "addToProject",
      );
  }
}

export const POST = apiRoute(
  { access: "any", changes: countCreated },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const { options, addToProject, ...body } = await parseBody(
      fieldCreationSchema,
      request,
    );
    if (options) checkOptions(body.type, options);
    const result = await createField(auth.actor, workspaceId, body);
    if (result.status === "exists") {
      const { id, name, version, archived } = result.field;
      throw errors.conflict(
        `A field named '${name}' exists already: id ${id}, version ${version}${archived ? ", archived" : ""}.`,
        "name",
        archived
          ? "Use that field instead of a second one: bring it back with archived false, then add it to the project if it is missing there."
          : "Use that field instead of a second one: add it to the project if it is missing there.",
      );
    }
    if (result.status === "created") {
      // Every refusal below is thrown, which takes back the field as well.
      const { field } = result;
      const made = [];
      for (const option of options ?? []) {
        const added = await createOption(
          auth.actor,
          workspaceId,
          field.id,
          option,
        );
        if (added.status !== "created") return throwFieldRefusal(added.status);
        made.push(added.option);
      }
      const projectField =
        addToProject &&
        (await addToNewField(auth.actor, addToProject, field.id));
      return Response.json(
        {
          ...field,
          ...(options && { options: made }),
          ...(projectField && { projectField }),
        },
        { status: 201 },
      );
    }
    if (result.status === "invalid_project") {
      throw errors.invalidRequest(
        "There is no such project in this workspace, or it is hidden from this account.",
        "projectId",
      );
    }
    return throwFieldRefusal(result.status);
  },
);
