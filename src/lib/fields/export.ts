import type { FieldValue } from "./value";
import { VALUE_COLUMN, type ValueOwner } from "./values";

/** Like FieldValues, but an account comes with its name. */
export type ExportedFieldValues = Record<
  string,
  FieldValue | { id: string; name: string }
>;

/** Like fieldValuesSql, for ExportedFieldValues, without those that only projects in personal areas use. */
export const exportedFieldValuesSql = (
  column: ValueOwner["column"],
  id: string,
) =>
  `(SELECT COALESCE(json_object_agg(v.definition_id, COALESCE(
       ${Object.values(VALUE_COLUMN)
         .map((name) =>
           name === VALUE_COLUMN.person
             ? `(SELECT json_build_object('id', u.id, 'name', u.name)
                   FROM auth_user u WHERE u.id = v.${name})`
             : `to_json(v.${name})`,
         )
         .join(", ")}) ORDER BY v.definition_id), '{}'::json)
      FROM field_value v WHERE v.${column} = ${id} AND NOT v.private)`;
