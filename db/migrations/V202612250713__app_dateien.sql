-- The content of a file that an app shows. It is asked for with the entry and the place in the app, all of which is
-- judged anew: having seen the file before is no way to it, and neither is its id.

-- The file of an entry of the page, or of the view in the block, that one of its shown fields has. Nothing for any
-- other file and any other entry, whether there is one or not. Internal.
CREATE FUNCTION app.read_app_file(
  of_app uuid, account uuid, grants uuid[], manages boolean, of_page text, of_block text, of_entry uuid, file uuid
) RETURNS TABLE (name text, content_type text, size bigint, sha256 text, storage_key text)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  s CONSTANT app.app_source := app.app_source(of_app, account, grants, manages, of_page, of_block, true);
BEGIN
  IF s.table_id IS NULL OR s.chart IS NOT NULL OR NOT EXISTS (
    SELECT 1 FROM app.page_of_entries(s.table_id, jsonb_build_object(
      'filters', s.filters, 'fields', '[]'::jsonb, 'limit', 1, 'entry', of_entry), s.reach)) THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT v.name, v.content_type, v.size, v.sha256, v.storage_key
      FROM app.base_entry_file r CROSS JOIN LATERAL app.app_file((s.reach).base_id, r.file_id) v
     WHERE r.entry_id = of_entry AND r.file_id = file AND r.field_id::text = ANY (s.shown)
     LIMIT 1;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.read_app_file(uuid, uuid, uuid[], boolean, text, text, uuid, uuid) FROM PUBLIC;

CREATE FUNCTION app.app_entry_file(of_app uuid, of_page text, of_block text, of_entry uuid, file uuid)
  RETURNS TABLE (name text, content_type text, size bigint, sha256 text, storage_key text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT f.* FROM app.app_access(of_app) x
   CROSS JOIN LATERAL app.read_app_file(x.app_id, x.account_id, x.grants, x.manages, of_page, of_block, of_entry, file) f
$$;
