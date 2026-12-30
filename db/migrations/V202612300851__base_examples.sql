-- The example entries that a base has from a template that comes with the app. All of them can be deleted at once as long
-- as the base names them, and whoever does so or wants to keep them ends that for everybody. Nothing takes the list
-- along: a copy has other entries. One that is gone for good may still be on it.
ALTER TABLE app.base ADD COLUMN example_entries uuid[] NOT NULL DEFAULT '{}';

-- Ends it for whoever may write entries, and tells which of the examples are still there. untouched: nobody has changed
-- the entry since it was made. A link that ended because the other entry was deleted is no change of it, a new one is,
-- and so is a file, of which the entry itself knows nothing. Changes nothing in an archived base. The lock on the base
-- keeps away everybody who writes its entries, so the caller can delete them table by table.
CREATE FUNCTION app.end_base_examples(of_base uuid) RETURNS TABLE (entry_id uuid, table_id uuid, untouched boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  examples uuid[];
BEGIN
  IF app.has_place_permission(of_base, 'project.edit') IS NOT TRUE THEN
    RAISE EXCEPTION 'the account may not write entries of the base' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT b.example_entries INTO examples FROM app.base b
   WHERE b.id = of_base AND b.archived_at IS NULL FOR NO KEY UPDATE;
  PERFORM app.check_base_writable(of_base);
  UPDATE app.base b SET example_entries = '{}' WHERE b.id = of_base AND cardinality(examples) > 0;
  RETURN QUERY
  SELECT e.id, e.table_id,
         e.updated_at = e.created_at AND NOT EXISTS (SELECT 1 FROM app.base_entry_file f WHERE f.entry_id = e.id)
    FROM app.base_entry e JOIN app.base_table t ON t.id = e.table_id
   WHERE e.id = ANY (examples) AND e.base_id = of_base;
END;
$$;
