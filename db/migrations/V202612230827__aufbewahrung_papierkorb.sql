-- How long the trash of a workspace keeps something: what the workspace chose, but never longer than
-- the instance allows. The end is computed from the time of the deletion whenever somebody asks and
-- stored nowhere, so a change counts for what is in the trash already.

-- What a workspace decides for itself. Not in app.workspace, which the instance admin reads.
CREATE TABLE app.workspace_setting (
  workspace_id uuid    NOT NULL PRIMARY KEY REFERENCES app.workspace (id) ON DELETE CASCADE,
  -- Null keeps without an end.
  trash_days   integer DEFAULT 30 CHECK (trash_days BETWEEN 1 AND 36500),
  version      integer NOT NULL DEFAULT 1
);
CREATE TRIGGER workspace_setting_version BEFORE UPDATE ON app.workspace_setting
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.count_version();

-- Read only for the runtime role: changes go through app.change_trash_days.
REVOKE INSERT, UPDATE, DELETE ON app.workspace_setting FROM buketz_app;
ALTER TABLE app.workspace_setting ENABLE ROW LEVEL SECURITY;
CREATE POLICY workspace_setting_select ON app.workspace_setting FOR SELECT
  USING (app.is_workspace_member(workspace_id));

CREATE FUNCTION app.create_workspace_setting() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO app.workspace_setting (workspace_id) VALUES (NEW.id);
  RETURN NULL;
END;
$$;
CREATE TRIGGER workspace_settings AFTER INSERT ON app.workspace
  FOR EACH ROW EXECUTE FUNCTION app.create_workspace_setting();
INSERT INTO app.workspace_setting (workspace_id) SELECT id FROM app.workspace;

-- The most a workspace may choose: a number of days or "unlimited".
INSERT INTO app.instance_setting (key, value) VALUES ('trash.max_days', '365');

INSERT INTO app.role_permission (role_id, permission)
SELECT id, 'workspace_settings.manage' FROM app.role
 WHERE workspace_id IS NULL AND key IN ('admin', 'owner');

-- The one rule. Null is without an end, for own as for the result. A limit that is missing or
-- cannot be read ends nothing: rather keep too much than delete. The next two are for the planner to
-- inline, hence no definer and no search_path.
CREATE FUNCTION app.effective_trash_days(own integer, most jsonb) RETURNS integer
  LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN most = '"unlimited"'::jsonb THEN own
              WHEN most::text ~ '^[1-9][0-9]{0,4}$' THEN LEAST(own, most::text::integer) END
$$;
-- infinity instead of null, so that a comparison with now() never takes it for expired.
CREATE FUNCTION app.trash_end(deleted timestamptz, days integer) RETURNS timestamptz
  LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN deleted IS NOT NULL
              THEN COALESCE(deleted + make_interval(days => days), 'infinity'::timestamptz) END
$$;

-- Until when something deleted then stays in the trash of the workspace, infinity without an end.
-- Definer: the worker acts for no account.
CREATE FUNCTION app.trash_until(ws uuid, deleted timestamptz) RETURNS timestamptz
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.trash_end(deleted, (
    SELECT app.effective_trash_days(s.trash_days, i.value)
      FROM app.workspace_setting s LEFT JOIN app.instance_setting i ON i.key = 'trash.max_days'
     WHERE s.workspace_id = ws))
$$;

-- Everything that asked for the fixed 30 days.

CREATE OR REPLACE FUNCTION app.has_task_trash_permission(t uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT current_setting('buketz.task_trash', true) = 'on'
     AND app.has_task_project_permission(t, 'project.edit')
     AND EXISTS (SELECT 1 FROM app.task x
                  WHERE x.id = t AND app.trash_until(x.workspace_id, x.deleted_at) > now())
$$;
CREATE OR REPLACE FUNCTION app.is_expired_for_worker(t uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_account() IS NULL AND EXISTS (
    SELECT 1 FROM app.task x
     WHERE x.id = t AND app.trash_until(x.workspace_id, x.deleted_at) <= now())
$$;
CREATE OR REPLACE FUNCTION app.detach_expired_subpages(page uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE app.page c SET parent_id = NULL
    FROM app.page p
   WHERE p.id = page AND c.parent_id = p.id
     AND app.acting_account() IS NULL AND app.trash_until(p.workspace_id, p.deleted_at) <= now()
$$;

ALTER POLICY task_trash_select ON app.task
  USING ((SELECT COALESCE(current_setting('buketz.task_trash', true), '') = 'on')
         AND CASE WHEN deleted_at IS NULL THEN app.has_task_trash_permission(id)
                  ELSE app.trash_until(workspace_id, deleted_at) > now() AND EXISTS (
                    SELECT 1 FROM app.task_project tp
                     WHERE tp.task_id = task.id
                       AND (tp.project_id IN (SELECT app.places_with_permission('project.edit'))) IS TRUE
                     OFFSET 0) END);
ALTER POLICY task_expired_select ON app.task
  USING ((SELECT app.acting_account()) IS NULL AND app.trash_until(workspace_id, deleted_at) <= now());
ALTER POLICY task_expired_delete ON app.task
  USING ((SELECT app.acting_account()) IS NULL AND app.trash_until(workspace_id, deleted_at) <= now());
ALTER POLICY page_trash_select ON app.page
  USING (
    (SELECT current_setting('buketz.page_trash', true)) = 'on'
    AND app.trash_until(workspace_id, deleted_at) > now()
    AND place_id IN (SELECT app.places_with_permission('project.edit'))
  );
ALTER POLICY page_expired_select ON app.page
  USING ((SELECT app.acting_account()) IS NULL AND app.trash_until(workspace_id, deleted_at) <= now());
ALTER POLICY page_expired_delete ON app.page
  USING ((SELECT app.acting_account()) IS NULL AND app.trash_until(workspace_id, deleted_at) <= now());
DROP FUNCTION app.trash_until(timestamptz);

-- How many entries a change would end at once, when that still has to be confirmed; null when it may
-- go ahead. Every deleted task and every deleted page is one entry, also those that went along with
-- another one, because the worker deletes each on its own. What has expired already does not count.
-- ws null asks for all workspaces with the limit most, otherwise for one with own days. Internal.
CREATE FUNCTION app.unconfirmed_trash_loss(
  ws uuid, own integer, most jsonb, shorter boolean, confirmed integer
) RETURNS integer
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT lost.entries
    FROM (SELECT count(*)::integer AS entries
            FROM (SELECT workspace_id, deleted_at FROM app.task WHERE deleted_at IS NOT NULL
                  UNION ALL
                  SELECT workspace_id, deleted_at FROM app.page WHERE deleted_at IS NOT NULL) e
            JOIN app.workspace_setting s ON s.workspace_id = e.workspace_id
           WHERE (ws IS NULL OR e.workspace_id = ws)
             AND app.trash_end(e.deleted_at, app.effective_trash_days(
                   CASE WHEN ws IS NULL THEN s.trash_days ELSE own END, most)) <= now()
             AND app.trash_until(e.workspace_id, e.deleted_at) > now()) lost
   WHERE (shorter OR lost.entries > 0) AND confirmed IS DISTINCT FROM lost.entries
$$;
REVOKE EXECUTE ON FUNCTION app.unconfirmed_trash_loss(uuid, integer, jsonb, boolean, integer) FROM PUBLIC;

-- Changes how long the workspace keeps, days null for without an end. confirmed is the number of
-- entries somebody agreed to lose, null when nobody was asked. Only in person with a confirmed
-- second factor, never for a token.
CREATE FUNCTION app.change_trash_days(ws uuid, days integer, expected integer, confirmed integer)
  RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  most jsonb;
  stored app.workspace_setting;
  current_days integer;
  lost integer;
BEGIN
  IF app.acting_token() IS NOT NULL
     OR NOT app.has_workspace_permission(ws, 'workspace_settings.manage')
     OR NOT EXISTS (SELECT 1 FROM app.auth_user u JOIN app.auth_two_factor f ON f.user_id = u.id
                     WHERE u.id = app.acting_account()
                       AND u.locked_at IS NULL AND u.two_factor_enabled AND f.verified) THEN
    RAISE EXCEPTION 'only an admin of the workspace changes its settings'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The limit stays as it is meanwhile, see app.change_instance_setting.
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('instance-setting:trash.max_days', 0));
  SELECT i.value INTO most FROM app.instance_setting i WHERE i.key = 'trash.max_days';
  SELECT * INTO stored FROM app.workspace_setting s WHERE s.workspace_id = ws FOR UPDATE;
  IF stored.version IS DISTINCT FROM expected THEN
    RETURN jsonb_build_object('status', 'version_conflict', 'currentVersion', stored.version);
  END IF;
  IF app.effective_trash_days(days, most) IS DISTINCT FROM days THEN
    RETURN jsonb_build_object('status', 'above_limit', 'maxDays', most);
  END IF;
  current_days := app.effective_trash_days(stored.trash_days, most);
  lost := app.unconfirmed_trash_loss(ws, days, most,
    days IS NOT NULL AND (current_days IS NULL OR days < current_days), confirmed);
  IF lost IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'confirmation_required', 'entries', lost);
  END IF;
  UPDATE app.workspace_setting s SET trash_days = days WHERE s.workspace_id = ws;
  RETURN jsonb_build_object('status', 'changed');
END;
$$;

-- As before, but the limit of the trash is lowered only with a confirmation, on every way.
DROP FUNCTION app.change_instance_setting(text, jsonb, timestamptz);
CREATE FUNCTION app.change_instance_setting(
  setting text, new_value jsonb, expected timestamptz, confirmed integer DEFAULT NULL
) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  stored app.instance_setting;
  most integer := app.effective_trash_days(NULL, new_value);
  current_most integer;
  lost integer;
BEGIN
  IF NOT app.is_account_admin() THEN
    RAISE EXCEPTION 'only an instance admin changes settings' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Also two first changes of a key, which has no row to lock yet, run one after the other.
  PERFORM pg_advisory_xact_lock(hashtextextended('instance-setting:' || setting, 0));
  SELECT * INTO stored FROM app.instance_setting s WHERE s.key = setting;
  IF stored.updated_at IS DISTINCT FROM expected THEN
    RETURN jsonb_build_object('status', 'conflict');
  END IF;
  IF setting = 'trash.max_days' THEN
    current_most := app.effective_trash_days(NULL, stored.value);
    lost := app.unconfirmed_trash_loss(NULL, NULL, new_value,
      most IS NOT NULL AND (current_most IS NULL OR most < current_most), confirmed);
    IF lost IS NOT NULL THEN
      RETURN jsonb_build_object('status', 'confirmation_required', 'entries', lost);
    END IF;
  END IF;
  INSERT INTO app.instance_setting (key, value) VALUES (setting, new_value)
    ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = clock_timestamp();
  RETURN jsonb_build_object('status', 'changed');
END;
$$;
