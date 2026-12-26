-- What lies in the team goes into a personal area only through whoever manages the place it lies in, and what lies in
-- the area of somebody else leaves it only through whoever manages that. Everybody else copies it. Otherwise knowledge
-- of the team is out of reach even for the owners of the workspace, and nobody notices.

-- Whether nothing of that kind keeps the acting account from taking something from the one place to the other. A project
-- or base in a personal area counts as that area. The right to edit in both is asked for elsewhere.
CREATE FUNCTION app.may_take_to(from_place uuid, to_place uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.private_area(from_place) IS NOT DISTINCT FROM app.private_area(to_place)
      OR app.has_place_permission(from_place, 'project.manage')
$$;

-- On the tables, so that no way to another place can leave it out.
CREATE FUNCTION app.check_departure() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.may_take_to(OLD.place_id, NEW.place_id) THEN
    RAISE EXCEPTION 'only who manages the place takes this into or out of a personal area'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'copy_only';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER page_may_leave AFTER UPDATE OF place_id ON app.page
  FOR EACH ROW WHEN (OLD.place_id <> NEW.place_id) EXECUTE FUNCTION app.check_departure();
CREATE TRIGGER board_may_leave AFTER UPDATE OF place_id ON app.board
  FOR EACH ROW WHEN (OLD.place_id <> NEW.place_id) EXECUTE FUNCTION app.check_departure();
-- Its place is made from other columns.
CREATE TRIGGER file_may_leave AFTER UPDATE ON app.file
  FOR EACH ROW WHEN (OLD.place_id <> NEW.place_id) EXECUTE FUNCTION app.check_departure();
CREATE TRIGGER file_folder_may_leave AFTER UPDATE OF place_id ON app.file_folder
  FOR EACH ROW WHEN (OLD.place_id <> NEW.place_id) EXECUTE FUNCTION app.check_departure();

-- As before, into a base as well.
CREATE OR REPLACE FUNCTION app.copy_file(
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
  SELECT p.* INTO target FROM app.place p WHERE p.id = to_place AND p.workspace_id = f.workspace_id;
  IF f.id IS NULL OR v.file_id IS NULL OR target.id IS NULL
     OR NOT app.sees_file(source)
     OR NOT app.has_place_permission(to_place, 'project.edit') THEN
    RAISE EXCEPTION 'may not copy the file' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF f.only_for IS NOT NULL OR f.version <> source_version
     OR v.scan_state NOT IN ('clean', 'unscanned') OR v.sha256 <> checksum THEN
    RAISE EXCEPTION 'not the released content of the file' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO app.file (id, workspace_id, project_id, teamspace_id, personal_id, base_id, name, created_by, created_by_token)
  VALUES (copy, f.workspace_id, target.project_id, target.teamspace_id, target.personal_id, target.base_id,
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
