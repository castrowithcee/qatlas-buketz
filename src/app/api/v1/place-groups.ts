import {
  PLACE_GROUP_CORE_FIELDS,
  groupCursorSchema,
  placeGroupChangeSchema,
  placeGroupCreationSchema,
  placeGroupListQuerySchema,
  projectParamsSchema,
} from "@/lib/api/endpoints/zugriff";
import { teamspaceParamsSchema } from "@/lib/api/endpoints/projektwissen";
import { baseParamsSchema } from "@/lib/api/endpoints/bases";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import type { ApiContext } from "@/lib/api/route";
import type { Actor } from "@/lib/auth/actor";
import {
  addPlaceGroup,
  changePlaceGroupRole,
  listPlaceGroups,
  removePlaceGroup,
  type AddPlaceGroupResult,
  type ChangePlaceGroupResult,
  type PlaceGroup,
  type RemovePlaceGroupResult,
} from "@/lib/groups";
import { getBase } from "@/lib/bases";
import type { TeamPlaceKind } from "@/lib/permissions";
import { getProject } from "@/lib/projects";
import { getTeamspace } from "@/lib/teamspaces";
import { z } from "zod";

/** The handlers for the roles of groups, shared by the routes of all kinds of places. */

function placeIdOf(kind: TeamPlaceKind, params: ApiContext["params"]): string {
  switch (kind) {
    case "project":
      return parseInput(projectParamsSchema, params, "parameter").projectId;
    case "teamspace":
      return parseInput(teamspaceParamsSchema, params, "parameter").teamspaceId;
    case "base":
      return parseInput(baseParamsSchema, params, "parameter").baseId;
  }
}

const getPlace = {
  project: getProject,
  teamspace: getTeamspace,
  base: getBase,
};

const groupIdOf = (params: ApiContext["params"]) =>
  parseInput(z.object({ groupId: z.uuid() }), params, "parameter").groupId;

function toAnswer({ roleName, ...group }: PlaceGroup) {
  return { ...group, role: roleName };
}

type Refusal = Exclude<
  AddPlaceGroupResult | ChangePlaceGroupResult | RemovePlaceGroupResult,
  { status: "added" | "changed" | "removed" }
>;

/** Thrown, so that the transaction with its Idempotency-Key entry rolls back. */
async function throwRefusal(
  kind: TeamPlaceKind,
  actor: Actor,
  placeId: string,
  result: Refusal,
): Promise<never> {
  switch (result.status) {
    case "forbidden": {
      // The operation does not tell whether the place exists for the account.
      const seen = await getPlace[kind](actor, placeId);
      throw seen
        ? errors.forbidden(`The account may not manage this ${kind}.`)
        : errors.notFound();
    }
    case "invalid_role":
      throw errors.invalidRequest(
        `There is no such role for a group in a ${kind}.`,
        "roleId",
      );
    case "role_not_assignable":
      throw errors.forbidden(
        "The role holds rights that the account does not have here.",
      );
    case "unknown_group":
      throw errors.notFound();
    case "already_added":
      throw errors.conflict(
        `The group has a role in this ${kind} already.`,
        "groupId",
        "Change its role instead.",
      );
    case "version_conflict":
      throw errors.versionConflict(result.currentVersion);
    case "last_manager":
      throw errors.conflict(
        `This would leave the ${kind} without anybody who may manage it.`,
        undefined,
        `Let another account manage the ${kind} first.`,
      );
  }
}

export const listHandler =
  (kind: TeamPlaceKind) =>
  async ({ request, auth, params }: ApiContext) => {
    const placeId = placeIdOf(kind, params);
    const query = parseQuery(placeGroupListQuerySchema, new URL(request.url));
    const fields = selectFields(query.fields, PLACE_GROUP_CORE_FIELDS);
    const page = await listPlaceGroups(kind, auth.actor, placeId, {
      limit: query.limit,
      after: query.cursor
        ? decodeCursor(query.cursor, groupCursorSchema)
        : null,
    });
    if (page.status !== "ok") throw errors.notFound();
    return listResponse(
      request,
      page.groups.map((group) => project(toAnswer(group), fields)),
      page.next ? encodeCursor(page.next) : null,
      { roles: page.roles.map(({ id, name }) => ({ id, name })) },
    );
  };

export const addHandler =
  (kind: TeamPlaceKind) =>
  async ({ request, auth, params }: ApiContext) => {
    const placeId = placeIdOf(kind, params);
    const body = await parseBody(placeGroupCreationSchema, request);
    const result = await addPlaceGroup(kind, auth.actor, placeId, body);
    if (result.status === "added") {
      return Response.json(toAnswer(result.group), { status: 201 });
    }
    // Here the group is named in the body, not by the path.
    if (result.status === "unknown_group") {
      throw errors.invalidRequest(
        "There is no such group in the workspace.",
        "groupId",
      );
    }
    return throwRefusal(kind, auth.actor, placeId, result);
  };

export const changeHandler =
  (kind: TeamPlaceKind) =>
  async ({ request, auth, params }: ApiContext) => {
    const placeId = placeIdOf(kind, params);
    const groupId = groupIdOf(params);
    const { roleId, version } = await parseBody(
      placeGroupChangeSchema,
      request,
    );
    const result = await changePlaceGroupRole(
      kind,
      auth.actor,
      placeId,
      groupId,
      { roleId, version: requestedVersion(request, version) },
    );
    if (result.status !== "changed") {
      return throwRefusal(kind, auth.actor, placeId, result);
    }
    return Response.json(toAnswer(result.group));
  };

export const removeHandler =
  (kind: TeamPlaceKind) =>
  async ({ request, auth, params }: ApiContext) => {
    const placeId = placeIdOf(kind, params);
    const groupId = groupIdOf(params);
    const result = await removePlaceGroup(
      kind,
      auth.actor,
      placeId,
      groupId,
      requestedVersion(request),
    );
    if (result.status !== "removed") {
      return throwRefusal(kind, auth.actor, placeId, result);
    }
    return new Response(null, { status: 204 });
  };
