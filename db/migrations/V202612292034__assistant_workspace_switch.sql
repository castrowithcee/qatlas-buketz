-- A workspace can keep the assistants of a provider out. It holds where the scope of a token is checked: for a connection
-- of that provider the workspace is as if it were not in its scope, until it is allowed again. The connection stays, and so
-- does the consent. Tokens without an assistant are never touched.

-- Keys of src/lib/assistants/catalog.ts. A new provider needs nothing here.
ALTER TABLE app.workspace_setting
  ADD COLUMN blocked_assistants text[] NOT NULL DEFAULT '{}'
    CHECK (cardinality(blocked_assistants) <= 50);

ALTER TABLE app.api_token ADD COLUMN assistant text CHECK (char_length(assistant) <= 40);
UPDATE app.api_token
   SET assistant = CASE WHEN client_id LIKE 'https://claude.ai/%' THEN 'claude' ELSE 'chatgpt' END
 WHERE client_id IS NOT NULL;
ALTER TABLE app.api_token
  ADD CONSTRAINT api_token_assistant_of_connection_check CHECK ((client_id IS NULL) = (assistant IS NULL));

-- Definer: it is asked where the settings of the workspace are not visible, also by their own policy.
CREATE FUNCTION app.is_shut_out(assistant text, ws uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.workspace_setting s
     WHERE s.workspace_id = ws AND is_shut_out.assistant = ANY (s.blocked_assistants))
$$;

-- ------------------------------------------------------------------------------------- where the scope is checked

-- Each as before, and without a connection that the workspace keeps out.

CREATE OR REPLACE FUNCTION app.acting_token_covers(p uuid, ws uuid, perm text)
 RETURNS SETOF boolean
 LANGUAGE sql
 STABLE ROWS 1
AS $$
  SELECT true FROM app.api_token t
   WHERE t.id = (SELECT app.acting_token()) AND t.user_id = (SELECT app.acting_account())
     AND app.token_is_live(t.revoked_at, t.expires_at)
     AND (t.workspace_ids IS NULL OR ws = ANY (t.workspace_ids) OR p = ANY (t.project_ids))
     AND NOT (t.assistant IS NOT NULL AND app.is_shut_out(t.assistant, ws))
     AND EXISTS (
       SELECT 1 FROM app.place pl
        WHERE pl.id = p AND NOT (t.excludes_personal AND (pl.kind = 'personal' OR pl.area_id IS NOT NULL))
          AND CASE app.token_level(t, pl.kind) WHEN 'manage' THEN true WHEN 'none' THEN false
                ELSE app.token_level(t, pl.kind) = ANY (ARRAY(SELECT l.level FROM app.levels_allowing(perm) l (level)))
                  -- What a project keeps to its managers, its editors do not see either.
                  AND NOT (perm = 'project.history' AND EXISTS (
                    SELECT 1 FROM app.project x WHERE x.id = p AND x.history_access = 'managers')) END)
$$;

CREATE OR REPLACE FUNCTION app.token_covered_place(p uuid, lost_kind text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_token() IS NULL OR EXISTS (
    SELECT 1 FROM app.api_token t LEFT JOIN app.place pl ON pl.id = p
     WHERE t.id = app.acting_token() AND t.user_id = app.acting_account()
       AND app.token_is_live(t.revoked_at, t.expires_at)
       AND (t.workspace_ids IS NULL OR pl.workspace_id = ANY (t.workspace_ids) OR p = ANY (t.project_ids))
       AND NOT (t.assistant IS NOT NULL AND app.is_shut_out(t.assistant, pl.workspace_id))
       AND NOT (t.excludes_personal AND (pl.kind = 'personal' OR pl.area_id IS NOT NULL) IS TRUE)
       AND app.token_level(t, COALESCE(pl.kind, lost_kind)) <> 'none')
$$;

CREATE OR REPLACE FUNCTION app.token_covers_workspace(ws uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_token() IS NULL OR EXISTS (
    SELECT 1 FROM app.api_token t
    WHERE t.id = app.acting_token() AND t.user_id = app.acting_account()
      AND app.token_is_live(t.revoked_at, t.expires_at)
      AND (t.workspace_ids IS NULL OR ws = ANY (t.workspace_ids))
      AND NOT (t.assistant IS NOT NULL AND app.is_shut_out(t.assistant, ws))
  )
$$;

CREATE OR REPLACE FUNCTION app.token_reaches_workspace(ws uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.token_covers_workspace(ws) OR EXISTS (
    SELECT 1
    FROM app.api_token t
    JOIN app.place pl ON pl.id = ANY (t.project_ids)
    WHERE t.id = app.acting_token() AND t.user_id = app.acting_account()
      AND app.token_is_live(t.revoked_at, t.expires_at)
      AND NOT (t.assistant IS NOT NULL AND app.is_shut_out(t.assistant, ws))
      AND pl.workspace_id = ws AND app.token_level(t, pl.kind) <> 'none'
  )
$$;

CREATE OR REPLACE FUNCTION app.token_leaves(ws uuid, perm text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_token() IS NULL OR EXISTS (
    SELECT 1 FROM app.api_token t
     WHERE t.id = app.acting_token() AND t.user_id = app.acting_account()
       AND app.token_is_live(t.revoked_at, t.expires_at)
       AND (t.workspace_ids IS NULL OR ws = ANY (t.workspace_ids))
       AND NOT (t.assistant IS NOT NULL AND app.is_shut_out(t.assistant, ws))
       AND CASE perm
             WHEN 'projects.create' THEN app.token_level(t, 'project') = 'manage'
             WHEN 'teamspaces.create' THEN app.token_level(t, 'teamspace') = 'manage'
             WHEN 'bases.create' THEN app.token_level(t, 'base') = 'manage'
             WHEN 'personal.use' THEN app.token_level(t, 'personal') = 'manage'
             ELSE t.projects_level = 'manage' AND t.knowledge_level = 'manage' AND t.bases_level = 'manage' END)
$$;

CREATE OR REPLACE FUNCTION app.token_is_unscoped()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_token() IS NULL OR EXISTS (
    SELECT 1 FROM app.api_token t
    WHERE t.id = app.acting_token() AND t.user_id = app.acting_account()
      AND app.token_is_live(t.revoked_at, t.expires_at) AND t.workspace_ids IS NULL
      AND t.projects_level = 'manage' AND t.knowledge_level = 'manage' AND t.bases_level = 'manage'
      -- One that is kept out of any workspace does not go beyond all of them.
      AND NOT EXISTS (SELECT 1 FROM app.workspace_setting s WHERE t.assistant = ANY (s.blocked_assistants))
  )
$$;

CREATE OR REPLACE FUNCTION app.shared_pages(perm text)
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER COST 1 ROWS 10
 SET search_path = pg_catalog, pg_temp
AS $$
  SELECT s.page_id FROM app.account_shared_pages(app.acting_account(), perm) s
   WHERE (SELECT app.acting_token()) IS NULL
      OR EXISTS (
        SELECT 1 FROM app.api_token t JOIN app.place pl ON pl.id = s.place_id
         WHERE t.id = (SELECT app.acting_token()) AND t.user_id = (SELECT app.acting_account())
           AND app.token_is_live(t.revoked_at, t.expires_at) AND NOT t.excludes_personal
           AND (t.workspace_ids IS NULL OR s.workspace_id = ANY (t.workspace_ids))
           AND NOT (t.assistant IS NOT NULL AND app.is_shut_out(t.assistant, s.workspace_id))
           AND (perm = 'project.view' OR NOT t.read_only)
           AND CASE app.token_level(t, pl.kind) WHEN 'manage' THEN true WHEN 'none' THEN false
                 ELSE app.token_level(t, pl.kind) = ANY (
                   ARRAY(SELECT l.level FROM app.levels_allowing(perm) l (level))) END)
$$;

CREATE OR REPLACE FUNCTION app.app_access(of_app uuid)
 RETURNS TABLE(app_id uuid, workspace_id uuid, base_id uuid, account_id uuid, level text, grants uuid[], manages boolean)
 LANGUAGE sql
 STABLE
 SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.id, a.workspace_id, a.base_id, app.acting_account(),
         -- An archived or protected base and the area of an owner who may not use one right now leave only reading.
         CASE WHEN g.edits AND b.archived_at IS NULL AND app.base_refusal(b.id) IS NULL
                AND NOT EXISTS (
                  SELECT 1 FROM app.api_token t
                   WHERE t.id = app.acting_token() AND (t.read_only OR app.token_level(t, 'base') NOT IN ('edit', 'manage')))
                AND NOT EXISTS (
                  SELECT 1 FROM app.personal pe
                   WHERE pe.id = app.private_area(a.base_id) AND NOT EXISTS (
                     SELECT 1 FROM app.workspace_member wm
                      WHERE wm.workspace_id = pe.workspace_id AND wm.user_id = pe.owner_id
                        AND app.role_has_permission(wm.role_id, 'personal.use')))
              THEN 'edit' ELSE 'view' END,
         COALESCE(g.ids, '{}'), app.has_place_permission(a.base_id, 'project.manage')
    FROM app.base_app a JOIN app.base b ON b.id = a.base_id
   CROSS JOIN LATERAL (
     SELECT array_agg(x.id ORDER BY x.id) AS ids, bool_or(x.level = 'edit') AS edits
       FROM app.base_app_access x
      WHERE x.app_id = a.id
        AND (x.user_id = app.acting_account() OR x.group_id IN (
          SELECT gm.group_id FROM app.account_group_member gm WHERE gm.user_id = app.acting_account()))
        -- A token restricted to places reaches no app this way, as in app.shared_pages.
        AND (app.acting_token() IS NULL OR EXISTS (
          SELECT 1 FROM app.api_token t
           WHERE t.id = app.acting_token() AND t.user_id = app.acting_account()
             AND app.token_is_live(t.revoked_at, t.expires_at) AND NOT t.excludes_personal
             AND app.token_level(t, 'base') <> 'none'
             AND (t.workspace_ids IS NULL OR a.workspace_id = ANY (t.workspace_ids))
             AND NOT (t.assistant IS NOT NULL AND app.is_shut_out(t.assistant, a.workspace_id))))) g
   WHERE a.id = of_app AND a.deleted_at IS NULL AND NOT app.is_place_trashed(a.base_id)
     AND EXISTS (SELECT 1 FROM app.base_app_version v WHERE v.app_id = a.id)
     AND (g.ids IS NOT NULL OR app.has_place_permission(a.base_id, 'project.view'))
$$;

CREATE OR REPLACE FUNCTION app.may_create_own(ws uuid, kind text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.workspace_member m
     WHERE m.workspace_id = ws AND m.user_id = app.acting_account() AND app.role_has_permission(m.role_id, 'personal.use'))
    AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d WHERE d.workspace_id = ws)
    AND (app.acting_token() IS NULL OR EXISTS (
      SELECT 1 FROM app.api_token t
       WHERE t.id = app.acting_token() AND t.user_id = app.acting_account()
         AND app.token_is_live(t.revoked_at, t.expires_at) AND NOT t.read_only AND NOT t.excludes_personal
         AND (t.workspace_ids IS NULL OR ws = ANY (t.workspace_ids))
         AND NOT (t.assistant IS NOT NULL AND app.is_shut_out(t.assistant, ws))
         AND app.token_level(t, may_create_own.kind) = 'manage'
         AND CASE app.token_level(t, 'personal') WHEN 'manage' THEN true WHEN 'none' THEN false
               ELSE EXISTS (SELECT 1 FROM app.personal pe
                             WHERE pe.workspace_id = ws AND pe.owner_id = app.acting_account()) END))
$$;

CREATE OR REPLACE FUNCTION app.claim_holds(t uuid, account uuid, token uuid, expires timestamp with time zone)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = pg_catalog, pg_temp
AS $$
  SELECT expires > now()
     AND EXISTS (SELECT 1 FROM app.task x WHERE x.id = t AND x.deleted_at IS NULL)
     AND EXISTS (SELECT 1 FROM app.auth_user u WHERE u.id = account AND u.locked_at IS NULL)
     AND EXISTS (
       SELECT 1
         FROM app.task_project tp
        WHERE tp.task_id = t AND tp.grants
          AND app.account_has_place_permission(account, tp.project_id, 'project.edit')
          AND (token IS NULL OR EXISTS (
            SELECT 1 FROM app.api_token a
             WHERE a.id = token AND a.user_id = account
               AND app.token_is_live(a.revoked_at, a.expires_at) AND NOT a.read_only
               AND app.token_level(a, 'project') IN ('edit', 'manage')
               AND (a.workspace_ids IS NULL
                 OR tp.workspace_id = ANY (a.workspace_ids)
                 OR tp.project_id = ANY (a.project_ids))
               AND NOT (a.assistant IS NOT NULL AND app.is_shut_out(a.assistant, tp.workspace_id))
               AND NOT (a.excludes_personal AND app.is_private_place(tp.project_id))))
     )
$$;

CREATE OR REPLACE FUNCTION app.may_mention(writer uuid, token uuid, account uuid, of_task uuid, of_page uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM (SELECT tp.project_id AS id, tp.workspace_id FROM app.task_project tp
             WHERE tp.task_id = of_task AND tp.grants
            UNION ALL
            SELECT p.place_id, p.workspace_id FROM app.page p WHERE p.id = of_page) o
     WHERE (token IS NULL OR EXISTS (
             SELECT 1 FROM app.api_token t
              WHERE t.id = token AND (t.workspace_ids IS NULL OR o.workspace_id = ANY (t.workspace_ids)
                OR o.id = ANY (t.project_ids))
                AND NOT (t.assistant IS NOT NULL AND app.is_shut_out(t.assistant, o.workspace_id))
                AND app.token_level(t, (SELECT pl.kind FROM app.place pl WHERE pl.id = o.id)) <> 'none'
                AND NOT (t.excludes_personal AND app.is_private_place(o.id))))
       AND app.account_has_place_permission(writer, o.id, 'project.view')
       AND app.account_has_place_permission(account, o.id, 'project.view'))
$$;

CREATE OR REPLACE FUNCTION app.may_mention_at_base_entry(writer uuid, token uuid, account uuid, entry uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.base_entry e
     WHERE e.id = entry
       AND (token IS NULL OR EXISTS (
             SELECT 1 FROM app.api_token t
              WHERE t.id = token AND (t.workspace_ids IS NULL OR e.workspace_id = ANY (t.workspace_ids)
                OR e.base_id = ANY (t.project_ids))
                AND NOT (t.assistant IS NOT NULL AND app.is_shut_out(t.assistant, e.workspace_id))
                AND app.token_level(t, 'base') <> 'none'
                AND NOT (t.excludes_personal AND app.is_private_place(e.base_id))))
       AND app.account_has_place_permission(writer, e.base_id, 'project.view')
       AND app.account_has_place_permission(account, e.base_id, 'project.view'))
$$;

CREATE OR REPLACE FUNCTION app.agent_covers(of_agent uuid, p uuid, ws uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.api_token k
     WHERE k.agent_id = of_agent AND app.token_is_live(k.revoked_at, k.expires_at) AND NOT k.read_only
       AND k.projects_level IN ('edit', 'manage')
       AND (k.workspace_ids IS NULL OR ws = ANY (k.workspace_ids) OR p = ANY (k.project_ids))
       AND NOT (k.assistant IS NOT NULL AND app.is_shut_out(k.assistant, ws))
       AND NOT (k.excludes_personal AND app.is_private_place(p)))
    OR NOT EXISTS (
      SELECT 1 FROM app.api_token k WHERE k.agent_id = of_agent AND app.token_is_live(k.revoked_at, k.expires_at))
$$;

CREATE OR REPLACE FUNCTION app.member_agents(ws uuid)
 RETURNS TABLE(agent_id uuid, name text, account_id uuid, account_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.id, a.name, u.id, u.name
    FROM app.workspace_member m
    JOIN app.auth_user u ON u.id = m.user_id AND NOT u.is_agent AND u.locked_at IS NULL
    JOIN app.agent a ON a.user_id = u.id AND a.workspace_id IS NULL AND a.deleted_at IS NULL
   WHERE m.workspace_id = ws AND app.may_manage_agents(ws)
     AND EXISTS (
       SELECT 1 FROM app.api_token t
        WHERE t.agent_id = a.id AND app.token_is_live(t.revoked_at, t.expires_at)
          AND (t.workspace_ids IS NULL OR ws = ANY (t.workspace_ids))
          AND NOT (t.assistant IS NOT NULL AND app.is_shut_out(t.assistant, ws))
             AND EXISTS (SELECT 1 FROM app.role_permission rp WHERE rp.role_id = m.role_id)
        OR t.agent_id = a.id AND app.token_is_live(t.revoked_at, t.expires_at) AND EXISTS (
          SELECT 1 FROM app.place pl
           WHERE pl.workspace_id = ws AND NOT app.is_private_place(pl.id) AND NOT app.is_place_trashed(pl.id)
             AND (t.workspace_ids IS NULL OR ws = ANY (t.workspace_ids) OR pl.id = ANY (t.project_ids))
             AND NOT (t.assistant IS NOT NULL AND app.is_shut_out(t.assistant, ws))
             AND app.account_has_place_permission(u.id, pl.id, 'project.view')))
$$;

-- ------------------------------------------------------------------------------------- the switch

-- As app.change_public_apps, by the same people. Setting what already is changes nothing.
CREATE FUNCTION app.change_assistant_access(ws uuid, provider text, allowed boolean) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_token() IS NOT NULL
     OR NOT app.has_workspace_permission(ws, 'places.manage')
     OR NOT EXISTS (SELECT 1 FROM app.auth_user u JOIN app.auth_two_factor f ON f.user_id = u.id
                     WHERE u.id = app.acting_account()
                       AND u.locked_at IS NULL AND u.two_factor_enabled AND f.verified) THEN
    RAISE EXCEPTION 'only an owner of the workspace decides about assistants'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE app.workspace_setting s
     SET blocked_assistants = CASE WHEN allowed THEN array_remove(s.blocked_assistants, provider)
                                   ELSE array_append(s.blocked_assistants, provider) END
   WHERE s.workspace_id = ws AND (provider = ANY (s.blocked_assistants)) = allowed;
END;
$$;

-- ------------------------------------------------------------------------------------- the audit log

-- As before, and of the assistants that are kept out.
DROP TRIGGER workspace_setting_audit_setting ON app.workspace_setting;
CREATE TRIGGER workspace_setting_audit_setting
  AFTER UPDATE OF trash_days, history_days, public_shares, public_apps, board_guests, blocked_assistants
  ON app.workspace_setting
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_setting();
