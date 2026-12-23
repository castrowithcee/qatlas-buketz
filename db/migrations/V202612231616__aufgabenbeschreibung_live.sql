-- What the service that keeps documents open (src/collab) needs for the descriptions of tasks, as it
-- has it for pages.

-- Tells who holds a description open that it has a new revision, like app.notify_page_change. On a
-- channel of its own, so that nobody takes the id for that of a page.
CREATE FUNCTION app.notify_task_description_change() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM pg_notify('buketz_task_descriptions', NEW.task_id || ' ' || NEW.revision);
  RETURN NULL;
END;
$$;
CREATE TRIGGER task_description_change_notify AFTER INSERT ON app.task_description_change
  FOR EACH ROW EXECUTE FUNCTION app.notify_task_description_change();

-- The ways to lose a right to a task that are not one of its projects, see app.notify_access. A task
-- that is deleted for good leaves its projects as well.
CREATE TRIGGER task_project_access_ended AFTER DELETE ON app.task_project
  FOR EACH ROW EXECUTE FUNCTION app.notify_access('workspace_id');
CREATE TRIGGER task_project_access_moved AFTER UPDATE OF project_id ON app.task_project
  FOR EACH ROW WHEN (OLD.project_id <> NEW.project_id) EXECUTE FUNCTION app.notify_access('workspace_id');
-- Into the trash and back.
CREATE TRIGGER task_access_trashed AFTER UPDATE OF deleted_at ON app.task
  FOR EACH ROW WHEN ((OLD.deleted_at IS NULL) <> (NEW.deleted_at IS NULL))
  EXECUTE FUNCTION app.notify_access('workspace_id');

-- As app.live_access for the connections to descriptions. A task in the trash can still be read by
-- those who have it open, and nothing else: only that lets them go on when it comes back. Whether
-- they may edit and see the history is the answer of app.has_task_permission.
CREATE FUNCTION app.live_task_access(sessions uuid[], accounts uuid[], tasks uuid[])
  RETURNS TABLE (signed_in boolean, workspace_id uuid, may_view boolean, may_edit boolean, may_history boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.auth_session s JOIN app.auth_user u ON u.id = s.user_id
                  WHERE s.id = c.session AND s.user_id = c.account AND s.expires_at > now()
                    AND u.locked_at IS NULL),
         t.workspace_id,
         EXISTS (SELECT 1 FROM app.account_places(c.account, 'project.view') a
                   JOIN app.task_project tp ON tp.project_id = a.place_id WHERE tp.task_id = t.id),
         t.deleted_at IS NULL
           AND EXISTS (SELECT 1 FROM app.account_places(c.account, 'project.edit') a
                         JOIN app.task_project tp ON tp.project_id = a.place_id WHERE tp.task_id = t.id),
         t.deleted_at IS NULL
           AND EXISTS (SELECT 1 FROM app.account_places(c.account, 'project.history') a
                         JOIN app.task_project tp ON tp.project_id = a.place_id WHERE tp.task_id = t.id)
    FROM unnest(sessions, accounts, tasks) WITH ORDINALITY AS c (session, account, task, n)
    LEFT JOIN app.task t ON t.id = c.task
   ORDER BY c.n
$$;

-- The current description for who sees the task: its text as long as it has no checkpoint, otherwise
-- the updates that make it up. Those are the last checkpoint and every change after it, or only the
-- changes after a revision that is not older than the checkpoint. No row without the right to see it.
--
-- Definer: the policies show the log only to who may edit. The service gives everybody the same,
-- which is the state all of it leads to, without the text that is gone.
CREATE FUNCTION app.live_task_description(of_task uuid, after integer)
  RETURNS TABLE (revision integer, format integer, text text, updates bytea[])
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE(h.revision, 0), s.format,
         CASE WHEN s.revision IS NULL THEN COALESCE(h.text, t.description) END,
         CASE WHEN s.revision IS NOT NULL THEN
           CASE WHEN after >= s.revision THEN '{}'::bytea[] ELSE ARRAY[s.state] END
           || ARRAY(SELECT c.yjs_update FROM app.task_description_change c
                     WHERE c.task_id = t.id AND c.revision > GREATEST(after, s.revision)
                     ORDER BY c.revision)
         END
    FROM app.task t
    LEFT JOIN app.task_description_head h ON h.task_id = t.id
    LEFT JOIN app.task_description_state s ON s.task_id = h.task_id AND s.revision = h.state_revision
   WHERE t.id = of_task AND app.has_task_permission(t.id, 'project.view')
$$;

-- As app.live_agent_changes for a description.
CREATE FUNCTION app.live_task_agent_changes(of_task uuid, after integer, up_to integer)
  RETURNS TABLE (blocks text[], token_name text, account_name text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT array_agg(DISTINCT b.id), k.name, u.name
    FROM app.task_description_change c
   CROSS JOIN LATERAL unnest(c.blocks) AS b (id)
    JOIN app.api_token k ON k.id = c.created_by_token
    LEFT JOIN app.auth_user u ON u.id = c.created_by
   WHERE c.task_id = of_task AND c.revision > after AND c.revision <= up_to
   GROUP BY c.created_by_token, k.name, u.name
$$;
