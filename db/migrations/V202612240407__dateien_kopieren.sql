-- Files that stay behind when pages change their place can be copied for the new one, where the
-- blocks of the pages then show the copies.

-- Those of the pages that show one of the files, with read_now as in app.pages_to_read.
CREATE FUNCTION app.pages_showing(pages uuid[], files uuid[], read_now jsonb) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p.id
    FROM app.page p
    LEFT JOIN jsonb_to_recordset(read_now) AS r (page uuid, files uuid[]) ON r.page = p.id
   WHERE p.id = ANY (pages)
     AND app.has_place_permission(p.place_id, 'project.edit')
     AND CASE WHEN r.page IS NOT NULL THEN r.files && $2
              ELSE EXISTS (SELECT 1 FROM app.page_file_usage u
                            WHERE u.page_id = p.id AND u.file_id = ANY ($2)) END
   ORDER BY p.id
$$;

-- Turns a pending upload of the actor into the first version of a new file, which holds the same
-- content as the current version of the source. checksum is that of what was written, so the result
-- of the virus scan and the text belong to it as well. Definer: every other way starts a new scan.
CREATE FUNCTION app.copy_file(
  source uuid, source_version integer, copy uuid, to_place uuid, content_key text, checksum text
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  f app.file;
  v app.file_version;
  target app.place;
BEGIN
  -- Until the end of the transaction no scan blocks the version, it finds the copy only later.
  SELECT x.* INTO f FROM app.file x WHERE x.id = source FOR SHARE;
  SELECT x.* INTO v FROM app.file_version x WHERE x.file_id = source AND x.number = source_version;
  SELECT p.* INTO target FROM app.place p
   WHERE p.id = to_place AND p.workspace_id = f.workspace_id AND p.kind IN ('project', 'teamspace');
  IF f.id IS NULL OR v.file_id IS NULL OR target.id IS NULL
     OR NOT app.sees_file(source)
     OR NOT app.has_place_permission(to_place, 'project.edit') THEN
    RAISE EXCEPTION 'may not copy the file' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF f.only_for IS NOT NULL OR f.version <> source_version
     OR v.scan_state NOT IN ('clean', 'unscanned') OR v.sha256 <> checksum THEN
    RAISE EXCEPTION 'not the released content of the file' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO app.file (id, workspace_id, project_id, teamspace_id, name, created_by, created_by_token)
  VALUES (copy, f.workspace_id,
          CASE WHEN target.kind = 'project' THEN target.id END,
          CASE WHEN target.kind = 'teamspace' THEN target.id END,
          v.name, app.acting_account(), app.acting_token());
  INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key,
                                created_by, created_by_token, scan_state, scanned_at)
  VALUES (copy, f.workspace_id, 1, v.name, v.content_type, v.size, v.sha256, content_key,
          app.acting_account(), app.acting_token(), v.scan_state, v.scanned_at);
  -- After the version, which tells the trigger that the content stays.
  DELETE FROM app.file_upload u
   WHERE u.storage_key = content_key AND u.created_by = app.acting_account()
     AND u.created_by_token IS NOT DISTINCT FROM app.acting_token();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the upload is no longer pending' USING ERRCODE = 'check_violation';
  END IF;
  -- Without one the worker reads the copy like every version that has none.
  INSERT INTO app.file_text (file_id, number, state, content, truncated, reason, section_starts, section_ids)
    SELECT copy, 1, t.state, t.content, t.truncated, t.reason, t.section_starts, t.section_ids
      FROM app.file_text t
     WHERE t.file_id = source AND t.number = source_version AND t.state <> 'pending';
END;
$$;
