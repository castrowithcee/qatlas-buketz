-- Where a file is used: app.task_attachment holds the tasks, app.page_file_usage the pages whose
-- blocks show it. The latter is derived from app.page_content and can be built anew at any time.
--
-- A usage gives no access: a row is only visible to who sees the file and the page, everybody else
-- gets a number (app.count_hidden_file_usages). Rows of a page in the trash stay and come back with it.

CREATE TABLE app.page_file_usage (
  page_id      uuid NOT NULL,
  workspace_id uuid NOT NULL,
  block_id     text NOT NULL,
  file_id      uuid NOT NULL,
  PRIMARY KEY (page_id, block_id, file_id),
  FOREIGN KEY (page_id, workspace_id) REFERENCES app.page (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (file_id, workspace_id) REFERENCES app.file (id, workspace_id) ON DELETE CASCADE
);
-- The order of the list, for both arms.
CREATE INDEX page_file_usage_file_idx ON app.page_file_usage (file_id, page_id);
CREATE INDEX task_attachment_file_task_idx ON app.task_attachment (file_id, task_id);
DROP INDEX app.task_attachment_file_id_idx;

ALTER TABLE app.page_file_usage ENABLE ROW LEVEL SECURITY;

-- The subselects are subject to the policies of the file and the page. No policy for writing: only
-- app.set_page_file_usages does.
CREATE POLICY page_file_usage_select ON app.page_file_usage FOR SELECT
  USING (
    EXISTS (SELECT 1 FROM app.file f WHERE f.id = file_id)
    AND EXISTS (SELECT 1 FROM app.page p WHERE p.id = page_id AND p.deleted_at IS NULL)
  );

-- Replaces the files of a page by those of its content, also of a page in the trash. All files of
-- its workspace count, also ones the last writer may not see: who reads is checked then.
CREATE FUNCTION app.set_page_file_usages(of_page uuid, blocks text[], files uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  found_page record;
BEGIN
  SELECT p.workspace_id, p.place_id INTO found_page FROM app.page p WHERE p.id = of_page;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF app.acting_account() IS NOT NULL
     AND NOT app.has_place_permission(found_page.place_id, 'project.edit') THEN
    RAISE EXCEPTION 'may not edit the page' USING ERRCODE = 'insufficient_privilege';
  END IF;
  DELETE FROM app.page_file_usage u WHERE u.page_id = of_page;
  INSERT INTO app.page_file_usage (page_id, workspace_id, block_id, file_id)
    SELECT DISTINCT of_page, found_page.workspace_id, b.block, f.id
      FROM unnest(blocks, files) AS b (block, file)
      JOIN app.file f ON f.id = b.file AND f.workspace_id = found_page.workspace_id;
END;
$$;

-- Whether the actor sees the file, as the policy of app.file does. Internal.
CREATE FUNCTION app.sees_file(target uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.file f
     WHERE f.id = target
       AND app.has_place_permission(COALESCE(f.project_id, f.teamspace_id), 'project.view')
       AND (f.only_for IS NULL OR f.only_for = app.acting_account()))
$$;
REVOKE EXECUTE ON FUNCTION app.sees_file(uuid) FROM PUBLIC;

-- How many pages and tasks use the file that the actor does not see; 0 when it does not see the
-- file itself. Those in the trash do not count.
CREATE FUNCTION app.count_hidden_file_usages(target uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN app.sees_file(target) THEN (
    (SELECT count(DISTINCT u.page_id)
       FROM app.page_file_usage u JOIN app.page p ON p.id = u.page_id AND p.deleted_at IS NULL
      WHERE u.file_id = target
        AND p.place_id NOT IN (SELECT app.places_with_permission('project.view')))
    + (SELECT count(*)
         FROM app.task_attachment a JOIN app.task t ON t.id = a.task_id AND t.deleted_at IS NULL
        WHERE a.file_id = target
          AND a.project_id NOT IN (SELECT app.places_with_permission('project.view')))
  )::integer ELSE 0 END
$$;

-- Whether each file is used by a task or by a page other than the given ones, also by what the actor
-- does not see and what is in the trash. Answers yes or no, and only for files the actor sees.
CREATE FUNCTION app.files_used_outside(files uuid[], pages uuid[])
  RETURNS TABLE (file_id uuid, used boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT f.id,
         EXISTS (SELECT 1 FROM app.task_attachment a WHERE a.file_id = f.id)
         OR EXISTS (SELECT 1 FROM app.page_file_usage u
                     WHERE u.file_id = f.id AND (u.page_id = ANY (pages)) IS NOT TRUE)
    FROM (SELECT DISTINCT x AS id FROM unnest(files) x) f
   WHERE app.sees_file(f.id)
$$;

-- The next two are for the worker that reads the pages that are there already, and answer nobody who
-- acts for an account. The second one holds off a change of the content until the transaction ends,
-- so that no older content replaces the usages of a newer one.
CREATE FUNCTION app.pages_naming_files(after uuid, batch integer) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT c.page_id FROM app.page_content c
   WHERE app.acting_account() IS NULL AND c.content::text LIKE '%"file"%'
     AND (after IS NULL OR c.page_id > after)
   ORDER BY c.page_id LIMIT batch
$$;
CREATE FUNCTION app.lock_page_content(of_page uuid) RETURNS jsonb
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  -- The page first, like the job that follows the content.
  SELECT 1 FROM app.page p WHERE p.id = of_page AND app.acting_account() IS NULL FOR KEY SHARE;
  SELECT c.content FROM app.page_content c
   WHERE c.page_id = of_page AND app.acting_account() IS NULL FOR NO KEY UPDATE
$$;

-- The worker evaluates the pages in steps. It tries until it succeeds.
INSERT INTO app.job (type, max_attempts) VALUES ('files.usage_backfill', 2147483647);
