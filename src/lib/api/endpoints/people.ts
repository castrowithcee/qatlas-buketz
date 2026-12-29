import { z } from "zod";
import type { Endpoint } from "../contract";
import { listQuery } from "../query";
import { peopleSearch } from "./people-search";
import { workspaceParamsSchema } from "./zugriff";

/** The people of a workspace, to find somebody by name. */

const named = z.object({ id: z.uuid(), name: z.string() });
export const personSchema = z.object({
  id: z.uuid().meta({ description: "Id of the account." }),
  name: z.string(),
  email: z.string().nullable().meta({
    description:
      "null unless a signed-in person who manages the members asks, always null for a token.",
  }),
  role: z.string().nullable().meta({
    description:
      "Name of the role in the workspace, for display. null for an own role of the workspace that the caller may not see.",
  }),
  external: z
    .boolean()
    .meta({ description: "Whether the account is a guest of the workspace." }),
  groups: z.array(named).meta({
    description: "The groups of the account that the caller sees, by name.",
  }),
  places: z
    .array(
      named.extend({
        kind: z.enum(["project", "teamspace", "base"]),
        archived: z.boolean(),
      }),
    )
    .meta({
      description:
        "The first places that both the account and the caller see, by name. Personal areas and what is in them are left out without a word.",
    }),
  placeCount: z
    .int()
    .meta({ description: "How many such places there are in all." }),
});
export const PERSON_CORE_FIELDS = ["id", "name", "groups"] as const;
export const peopleListQuerySchema = listQuery(
  Object.keys(personSchema.shape),
  PERSON_CORE_FIELDS,
).extend({
  q: peopleSearch(
    ", in the name of a group or, for a person who manages the members, in the address of e-mail",
  ),
});
export const peopleCursorSchema = z.object({
  rank: z.int32(),
  name: z.string(),
  id: z.uuid(),
});

export const peopleEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: "/api/v1/workspaces/{workspaceId}/people",
    summary: "Find people in a workspace",
    description:
      "A member finds everybody in the workspace. A guest finds only people who have access to a place that it sees, and so does a token that is restricted to places. Locked accounts are left out. With q the best match first: words at the start of a name, then at the start of a word elsewhere, then inside a word. Without q the account itself first and then everybody by name. Paged with limit and cursor; a cursor belongs to its q.",
    params: workspaceParamsSchema,
    query: peopleListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(personSchema.partial()),
        nextCursor: z.string().nullable().meta({
          description: "Cursor of the next page, null on the last page.",
        }),
      }),
    },
  },
];
