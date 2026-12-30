-- A template can have files of other places than its original. It keeps the kinds of those places, and a token sees the
-- template only with access to all places of these kinds. See V202612300401 and V202612300746 for the rest.

ALTER TABLE app.template
  -- And 'private' for a personal area and whatever is in one.
  ADD COLUMN file_kinds text[] NOT NULL DEFAULT '{}'
    CONSTRAINT template_file_kinds_check CHECK (file_kinds <@ ARRAY['project', 'teamspace', 'personal', 'base', 'private']);
-- Where the files of those from before came from, nobody knows any more. Saving one anew finds out.
UPDATE app.template t SET file_kinds = '{base,personal,private,project,teamspace}'
 WHERE EXISTS (SELECT 1 FROM app.file f WHERE f.template_id = t.id);
-- Only app.copy_template_file and app.empty_template write it.
REVOKE INSERT ON app.template FROM buketz_app;
GRANT INSERT (id, workspace_id, kind, name, description, format, source_id, with_subpages, leaves_out, with_entries,
              created_by, created_by_token) ON app.template TO buketz_app;

CREATE FUNCTION app.file_place_kinds(place uuid) RETURNS text[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT ARRAY[p.kind] || CASE WHEN p.kind = 'personal' OR p.area_id IS NOT NULL THEN ARRAY['private'] ELSE '{}' END
    FROM app.place p WHERE p.id = place
$$;
-- Whether the token reads the files of all these places. As app.acting_token_covers decides for each of them.
CREATE FUNCTION app.token_covers_files(ws uuid, kinds text[]) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.token_covers_workspace(ws, array_remove(kinds, 'private')) AND NOT ('private' = ANY (kinds) AND EXISTS (
    SELECT 1 FROM app.api_token t WHERE t.id = app.acting_token() AND t.excludes_personal))
$$;

CREATE POLICY template_file_kinds ON app.template AS RESTRICTIVE
  USING (file_kinds = '{}' OR app.token_covers_files(workspace_id, file_kinds));

-- As before, and the template keeps the kinds of the place that the file comes from.
CREATE OR REPLACE FUNCTION app.copy_template_file(
  source uuid, source_version integer, copy uuid, to_template uuid, to_place uuid, content_key text, checksum text
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  f app.file;
  v app.file_version;
  target app.place;
  may boolean;
  -- Null when the source is from the place of the original.
  kinds text[];
BEGIN
  -- Until the end of the transaction no scan blocks the version, it finds the copy only later.
  SELECT x.* INTO f FROM app.file x WHERE x.id = source FOR SHARE;
  SELECT x.* INTO v FROM app.file_version x WHERE x.file_id = source AND x.number = source_version;
  SELECT p.* INTO target FROM app.place p WHERE p.id = to_place AND p.workspace_id = f.workspace_id;
  IF to_place IS NULL THEN
    SELECT app.file_place_kinds(f.place_id) INTO kinds FROM app.template t
     WHERE t.id = to_template
       AND f.place_id IS DISTINCT FROM CASE t.kind
             WHEN 'page' THEN (SELECT p.place_id FROM app.page p WHERE p.id = t.source_id)
             WHEN 'board' THEN (SELECT b.place_id FROM app.board b WHERE b.id = t.source_id)
             ELSE t.source_id END;
    may := app.sees_file(source) AND EXISTS (
      SELECT 1 FROM app.template t
       WHERE t.id = to_template AND t.workspace_id = f.workspace_id
         AND app.may_change_template(t.workspace_id, t.kind, t.created_by));
  ELSE
    may := to_template IS NULL AND target.id IS NOT NULL AND app.has_place_permission(to_place, 'project.edit')
      AND EXISTS (SELECT 1 FROM app.template t WHERE t.id = f.template_id AND app.sees_template(t.workspace_id, t.kind)
                     AND app.token_covers_files(t.workspace_id, t.file_kinds));
  END IF;
  IF may IS NOT TRUE OR v.file_id IS NULL THEN
    RAISE EXCEPTION 'may not copy the file' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF f.only_for IS NOT NULL OR f.version <> source_version
     OR v.scan_state NOT IN ('clean', 'unscanned') OR v.sha256 <> checksum THEN
    RAISE EXCEPTION 'not the released content of the file' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO app.file (id, workspace_id, project_id, teamspace_id, personal_id, base_id, template_id, name,
                        created_by, created_by_token)
  VALUES (copy, f.workspace_id, target.project_id, target.teamspace_id, target.personal_id, target.base_id, to_template,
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
  UPDATE app.template t SET file_kinds = ARRAY(SELECT DISTINCT k FROM unnest(t.file_kinds || kinds) k ORDER BY k)
   WHERE t.id = to_template AND NOT t.file_kinds @> kinds;
END;
$$;

-- As before, and nothing is left of where its files came from.
CREATE OR REPLACE FUNCTION app.empty_template(of_template uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM 1 FROM app.template t
    WHERE t.id = of_template AND app.may_change_template(t.workspace_id, t.kind, t.created_by) FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'may not change the template' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- In the order in which everybody else locks files.
  PERFORM 1 FROM app.file f WHERE f.template_id = of_template ORDER BY f.id FOR UPDATE;
  DELETE FROM app.file f WHERE f.template_id = of_template;
  DELETE FROM app.template_part p WHERE p.template_id = of_template;
  UPDATE app.template t SET file_kinds = '{}' WHERE t.id = of_template;
END;
$$;
