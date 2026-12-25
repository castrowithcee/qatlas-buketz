-- The name of an entry is the value of the first field of its table. Whoever only edits the base may put another one
-- first, so a version fixes which field it was, and an app shows no other value as a name until it is published again.

-- By table, for those whose entries a version names: of its lists and views, and those of the base that its links lead
-- to. Judged as whoever asks sees the base.
CREATE FUNCTION app.app_entry_names(of_base uuid, document jsonb, views jsonb) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH shown AS (
    SELECT DISTINCT (f.id #>> '{}')::uuid AS id FROM (
      SELECT jsonb_path_query(document, '$.pages[*].subtitleFieldId')
      UNION ALL SELECT jsonb_path_query(document, '$.pages[*].blocks[*] ? (@.type == "field" || @.type == "linked").fieldId')
      UNION ALL SELECT jsonb_path_query(views, '$.*.options.fields[*]')) f (id)
  )
  SELECT COALESCE(jsonb_object_agg(t.id, n.id), '{}')
    FROM app.base_table t
   CROSS JOIN LATERAL (
     SELECT f.id FROM app.base_field f WHERE f.table_id = t.id ORDER BY f.position, f.id LIMIT 1) n
   WHERE t.base_id = of_base AND t.id IN (
     SELECT (x.id #>> '{}')::uuid FROM (
       SELECT jsonb_path_query(document, '$.pages[*].tableId')
       UNION ALL SELECT jsonb_path_query(views, '$.*.tableId')) x (id)
     UNION ALL
     SELECT l.target_table_id FROM shown s JOIN app.base_link l ON l.field_id = s.id
     UNION ALL
     SELECT l.table_id FROM shown s JOIN app.base_link l ON l.target_field_id = s.id)
$$;

-- Never part of shown. A table that is missing has no names.
ALTER TABLE app.base_app_version ADD COLUMN names jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(names) = 'object');
UPDATE app.base_app_version v SET names = app.app_entry_names(v.base_id, v.document, v.views);
