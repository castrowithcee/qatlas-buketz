import type { PoolClient } from "pg";
import type { BaseFieldType } from "@/lib/fields/value";
import { clientHasPlacePermission } from "@/lib/permissions";
import { entryActor, type EntryActor } from "@/lib/tasks/sql";
import { UUID } from "./shared";

/** What the lines of the history of a base and the changes on them have in common, see history.ts. */

export type BaseHistoryKind =
  | "edit"
  | "import"
  /** Of the type of a field. */
  | "conversion"
  | "undo";

export type BaseHistoryActor = EntryActor & {
  /** Null for a person, and for a token that is gone. */
  tokenId: string | null;
  /** The rule that acted for the account. Its id is null for whoever does not manage the base, and once it is deleted. */
  automation: { id: string | null } | null;
  /** Through a public app. Then there is no account, unlike for one that is deleted. */
  withoutAccount: boolean;
};

export type BaseHistoryField = {
  /** The id of a field, description for the text of the entry and files for those attached to it. */
  id: string;
  /** Null for description and files. */
  name: string | null;
  /** The present one, null for description and files. */
  type: BaseFieldType | null;
  /** It is in the trash. */
  deleted: boolean;
};

export type Denied = { status: "not_found" | "forbidden" };

export async function deniedFor(
  client: PoolClient,
  baseId: string,
): Promise<Denied | null> {
  const may = (permission: "project.view" | "project.history") =>
    clientHasPlacePermission(client, "base", baseId, permission);
  if (!UUID.test(baseId) || !(await may("project.view"))) {
    return { status: "not_found" };
  }
  return (await may("project.history")) ? null : { status: "forbidden" };
}

export const historyActor = (row: string) =>
  `(${entryActor(row)}::jsonb || jsonb_build_object('tokenId', ${row}.created_by_token,
     'withoutAccount', ${row}.actor = 'without account', 'automation',
     CASE WHEN ${row}.automation_id IS NOT NULL THEN
       (SELECT jsonb_build_object('id', r.id) FROM (SELECT) one LEFT JOIN automation r ON r.id = ${row}.automation_id) END))`;

/** A field with what its values were before each of its conversions, the oldest first. */
type KnownField = BaseHistoryField & {
  type: BaseFieldType;
  options: { id: string; name: string }[];
  conversions: Pick<KnownField, "id" | "type" | "options">[];
};

/** In their order. A field that was deleted for good is missing. */
export async function selectFields(
  client: PoolClient,
  baseId: string,
  keys: Iterable<string>,
): Promise<Map<string, KnownField>> {
  const ids = [...new Set(keys)].filter((key) => UUID.test(key));
  if (ids.length === 0) return new Map();
  const { rows } = await client.query<KnownField>(
    `SELECT id, name, type, is_trashed AS deleted, options, conversions
       FROM app.base_history_fields($1, $2::text[])`,
    [baseId, ids],
  );
  return new Map(rows.map((field) => [field.id, field]));
}

/** What the field was after one of its conversions, or before all of them. */
export function fieldSince(field: KnownField, conversionId?: string) {
  const { conversions } = field;
  // Not found is -1, and the first one tells what was before.
  return (
    conversions[conversions.findIndex(({ id }) => id === conversionId) + 1] ??
    field
  );
}

const shownField = ({ id, name, type, deleted }: KnownField) => ({
  id,
  name,
  type,
  deleted,
});
const OWN_KEYS = ["description", "files"];
const ownField = (id: string): BaseHistoryField => ({
  id,
  name: null,
  type: null,
  deleted: false,
});

export function fieldsOf(
  known: Map<string, KnownField>,
  keys: string[],
): BaseHistoryField[] {
  return [
    ...[...known.values()]
      .filter(({ id }) => keys.includes(id))
      .map(shownField),
    ...OWN_KEYS.filter((key) => keys.includes(key)).map(ownField),
  ];
}

/** Of a cursor in the history. */
export const NUMBER = /^\d{1,18}$/;
