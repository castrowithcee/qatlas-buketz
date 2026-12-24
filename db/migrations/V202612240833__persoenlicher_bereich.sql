-- Personal areas: the fourth kind of place, for the pages and files of one member of a workspace.
-- Nobody else sees one without an invitation, not even an owner of the workspace: app.owner_reaches
-- does not name the kind. Whatever tells of places without checking the rights in them has to leave
-- personal areas out, because an owner sees everything else and a mere number would tell of one.

ALTER TABLE app.place
  DROP CONSTRAINT place_kind_check,
  ADD CONSTRAINT place_kind_check CHECK (kind IN ('project', 'teamspace', 'base', 'personal')),
  ADD COLUMN personal_id uuid GENERATED ALWAYS AS (CASE WHEN kind = 'personal' THEN id END) STORED;
CREATE INDEX place_personal_id_idx ON app.place (personal_id);

-- The owner has no row in app.place_member: the rights come from owner_id, so neither the
-- administration of members nor the rule about the last manager reaches them. It outlives the
-- membership of the owner in the workspace, and even the account.
CREATE TABLE app.personal (
  id           uuid        NOT NULL PRIMARY KEY,
  workspace_id uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  owner_id     uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, workspace_id),
  UNIQUE (workspace_id, owner_id),
  CONSTRAINT personal_place_fkey FOREIGN KEY (id)
    REFERENCES app.place (id) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX personal_owner_id_idx ON app.personal (owner_id);

-- Also keeps a personal area in its workspace.
ALTER TABLE app.place
  ADD CONSTRAINT place_personal_fkey FOREIGN KEY (personal_id, workspace_id)
    REFERENCES app.personal (id, workspace_id);

CREATE TRIGGER personal_place_added AFTER INSERT ON app.personal
  FOR EACH ROW EXECUTE FUNCTION app.keep_place();
CREATE TRIGGER personal_place_removed BEFORE DELETE ON app.personal
  FOR EACH ROW EXECUTE FUNCTION app.keep_place();
CREATE TRIGGER personal_account BEFORE INSERT ON app.personal
  FOR EACH ROW EXECUTE FUNCTION app.check_account_open('owner_id');

-- Only app.open_personal makes one.
REVOKE INSERT, UPDATE, DELETE ON app.personal FROM buketz_app;
ALTER TABLE app.personal ENABLE ROW LEVEL SECURITY;
CREATE POLICY personal_select ON app.personal FOR SELECT
  USING (id IN (SELECT app.places_with_permission('project.view')));

-- Who has one: every role of a workspace but the predefined one of guests.
INSERT INTO app.role_permission (role_id, permission)
SELECT r.id, 'personal.use' FROM app.role r
 WHERE r.level = 'workspace' AND NOT (r.workspace_id IS NULL AND r.key = 'guest');

-- Rights in a personal area.

-- As before, and the owner of a personal area manages it, without a membership.
CREATE OR REPLACE FUNCTION app.place_roles(account uuid)
  RETURNS TABLE (place_id uuid, workspace_id uuid, role_id uuid, group_id uuid)
  LANGUAGE sql STABLE AS $$
  SELECT pm.place_id, pm.workspace_id, pm.role_id, NULL::uuid
    FROM app.place_member pm WHERE pm.user_id = account
  UNION ALL
  SELECT pg.place_id, pg.workspace_id, pg.role_id, pg.group_id
    FROM app.account_group_member gm JOIN app.place_group pg ON pg.group_id = gm.group_id
   WHERE gm.user_id = account
  UNION ALL
  SELECT pg.place_id, pg.workspace_id, (SELECT app.manager_role()), pg.group_id
    FROM app.account_group_member gm JOIN app.place_group pg ON pg.group_id = gm.group_id
   WHERE gm.user_id = account AND gm.lead AND pg.responsible
  UNION ALL
  SELECT pe.id, pe.workspace_id, (SELECT app.manager_role()), NULL::uuid
    FROM app.personal pe WHERE pe.owner_id = account
$$;

CREATE OR REPLACE FUNCTION app.place_people(p uuid) RETURNS TABLE (user_id uuid, role_id uuid)
  LANGUAGE sql STABLE AS $$
  SELECT pm.user_id, pm.role_id FROM app.place_member pm WHERE pm.place_id = p
  UNION ALL
  SELECT gm.user_id, pg.role_id
    FROM app.place_group pg JOIN app.account_group_member gm ON gm.group_id = pg.group_id
   WHERE pg.place_id = p
  UNION ALL
  SELECT gm.user_id, (SELECT app.manager_role())
    FROM app.place_group pg JOIN app.account_group_member gm ON gm.group_id = pg.group_id
   WHERE pg.place_id = p AND pg.responsible AND gm.lead
  UNION ALL
  SELECT pe.owner_id, (SELECT app.manager_role())
    FROM app.personal pe WHERE pe.id = p AND pe.owner_id IS NOT NULL
$$;

-- The personal areas of the account and those it is invited to whose owner holds no personal.use,
-- having become a guest or left the workspace. For the planner to inline, hence no definer and no
-- search_path.
CREATE FUNCTION app.read_only_personal(account uuid) RETURNS TABLE (place_id uuid)
  LANGUAGE sql STABLE AS $$
  SELECT pe.id
    FROM (SELECT o.id, o.workspace_id, o.owner_id FROM app.personal o WHERE o.owner_id = account
          UNION ALL
          SELECT g.id, g.workspace_id, g.owner_id
            FROM app.place_member pm JOIN app.personal g ON g.id = pm.place_id
           WHERE pm.user_id = account AND pm.kind = 'personal') pe
   WHERE NOT EXISTS (
     SELECT 1 FROM app.workspace_member wm
       JOIN app.role_permission rp ON rp.role_id = wm.role_id AND rp.permission = 'personal.use'
      WHERE wm.workspace_id = pe.workspace_id AND wm.user_id = pe.owner_id)
$$;
REVOKE EXECUTE ON FUNCTION app.read_only_personal(uuid) FROM PUBLIC;

-- As before, and in a personal area whose owner may not use one right now only reading is left.
CREATE OR REPLACE FUNCTION app.account_places(account uuid, perm text)
  RETURNS TABLE (place_id uuid, workspace_id uuid)
  LANGUAGE sql STABLE AS $$
  SELECT r.place_id, r.workspace_id FROM app.place_roles(account) r
   WHERE r.workspace_id = ANY (ARRAY(
           SELECT wm.workspace_id FROM app.workspace_member wm WHERE wm.user_id = account))
     AND r.role_id = ANY (ARRAY(
           SELECT x.id FROM app.role x JOIN app.role_permission rp ON rp.role_id = x.id
            WHERE x.level = 'project' AND rp.permission = perm))
     AND (perm <> 'project.history'
       OR r.role_id = ANY (ARRAY(
            SELECT x.id FROM app.role x JOIN app.role_permission rp ON rp.role_id = x.id
             WHERE x.level = 'project' AND rp.permission = 'project.manage'))
       OR NOT (r.place_id = ANY (ARRAY(
            SELECT p.id FROM app.project p
             WHERE p.history_access = 'managers'
               AND p.workspace_id = ANY (ARRAY(
                     SELECT wm.workspace_id FROM app.workspace_member wm WHERE wm.user_id = account))))))
     AND (perm IN ('project.view', 'project.history')
       OR r.place_id <> ALL (ARRAY(SELECT c.place_id FROM app.read_only_personal(account) c)))
  UNION ALL
  SELECT o.place_id, o.workspace_id FROM app.owned_places(account) o
   WHERE EXISTS (
     SELECT 1 FROM app.role_permission m JOIN app.role_permission rp ON rp.role_id = m.role_id
      WHERE m.permission = 'project.manage' AND rp.permission = perm)
$$;

-- As before, but a personal area never counts: it needs no other manager when its owner goes, and
-- nobody may learn of it from a refusal.
CREATE OR REPLACE FUNCTION app.place_has_other_manager(p uuid, account uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.personal WHERE id = p) OR EXISTS (
    SELECT 1 FROM app.place_people(p) pp JOIN app.auth_user u ON u.id = pp.user_id
     WHERE pp.user_id IS DISTINCT FROM account AND u.locked_at IS NULL
       AND app.role_has_permission(pp.role_id, 'project.manage')
  )
$$;

-- As before, but a personal area takes no groups, so managing one offers none to choose from.
CREATE OR REPLACE FUNCTION app.visible_groups() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT g.id FROM app.account_group g
   WHERE g.workspace_id IN (
     SELECT wm.workspace_id
       FROM app.workspace_member wm JOIN app.role_permission rp ON rp.role_id = wm.role_id
      WHERE wm.user_id = app.acting_account() AND app.token_covers_workspace(wm.workspace_id)
        AND (rp.permission = 'members.manage' OR EXISTS (
          SELECT 1 FROM app.account_places(app.acting_account(), 'project.manage') a
           WHERE a.workspace_id = wm.workspace_id
             AND NOT EXISTS (SELECT 1 FROM app.personal pe WHERE pe.id = a.place_id))))
  UNION
  SELECT pg.group_id FROM app.place_group pg
   WHERE pg.place_id IN (SELECT app.places_with_permission('project.view'))
$$;

-- Invitations: people only, never as a manager, never the owner, and by nobody but a person. The
-- policies leave them to who manages the place, which is the owner alone.
ALTER TABLE app.place_group ADD CONSTRAINT place_group_kind_check CHECK (kind <> 'personal');

CREATE FUNCTION app.check_personal_member() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_token() IS NOT NULL OR app.role_has_permission(NEW.role_id, 'project.manage')
     OR EXISTS (SELECT 1 FROM app.personal pe WHERE pe.id = NEW.place_id AND pe.owner_id = NEW.user_id) THEN
    RAISE EXCEPTION 'nobody else manages a personal area'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'personal_member';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER place_member_personal BEFORE INSERT OR UPDATE ON app.place_member
  FOR EACH ROW WHEN (NEW.kind = 'personal') EXECUTE FUNCTION app.check_personal_member();

-- When the owner loses or regains personal.use, those invited lose or regain the right to write.
-- Their clients read the area again, and the service that keeps pages open asks for their rights.
CREATE FUNCTION app.record_personal_use() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  m app.workspace_member := COALESCE(NEW, OLD);
  had boolean := TG_OP <> 'INSERT' AND app.role_has_permission(OLD.role_id, 'personal.use');
  has boolean := TG_OP <> 'DELETE' AND app.role_has_permission(NEW.role_id, 'personal.use');
BEGIN
  IF had = has OR NOT EXISTS (SELECT 1 FROM app.workspace WHERE id = m.workspace_id) THEN
    RETURN NULL;
  END IF;
  IF had THEN
    PERFORM pg_notify('buketz_access', pm.user_id::text)
       FROM app.personal pe JOIN app.place_member pm ON pm.place_id = pe.id
      WHERE pe.workspace_id = m.workspace_id AND pe.owner_id = m.user_id;
  END IF;
  PERFORM app.append_change(pe.workspace_id, pe.id, 'personal', pe.id, 'upsert', NULL, NULL)
     FROM app.personal pe WHERE pe.workspace_id = m.workspace_id AND pe.owner_id = m.user_id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER workspace_member_personal AFTER INSERT OR UPDATE OR DELETE ON app.workspace_member
  FOR EACH ROW EXECUTE FUNCTION app.record_personal_use();

-- A token leaves all personal areas out, the own one and those the account is invited to, also one
-- that arises later. Hence a mark and no list of ids.
ALTER TABLE app.api_token ADD COLUMN excludes_personal boolean NOT NULL DEFAULT false;
DROP TRIGGER api_token_restriction_immutable ON app.api_token;
CREATE TRIGGER api_token_restriction_immutable
  BEFORE UPDATE ON app.api_token
  FOR EACH ROW WHEN (
    (OLD.read_only, OLD.workspace_ids, OLD.project_ids, OLD.excludes_personal,
     OLD.request_limit, OLD.change_limit, OLD.concurrency_limit)
    IS DISTINCT FROM (NEW.read_only, NEW.workspace_ids, NEW.project_ids, NEW.excludes_personal,
     NEW.request_limit, NEW.change_limit, NEW.concurrency_limit)
  )
  EXECUTE FUNCTION app.api_token_keep_restriction();

-- As before, without the personal areas for a token that leaves them out.
CREATE OR REPLACE FUNCTION app.acting_token_covers(p uuid, ws uuid) RETURNS SETOF boolean
  LANGUAGE sql STABLE ROWS 1 AS $$
  SELECT true FROM app.api_token t
   WHERE t.id = (SELECT app.acting_token()) AND t.user_id = (SELECT app.acting_account())
     AND t.revoked_at IS NULL
     AND (t.workspace_ids IS NULL OR ws = ANY (t.workspace_ids) OR p = ANY (t.project_ids))
     AND NOT (t.excludes_personal AND EXISTS (SELECT 1 FROM app.personal pe WHERE pe.id = p))
$$;

-- The personal area of the acting account in the workspace, made the first time. Null when the
-- account has none and may not have one, or its token does not reach it. The conflict waits for
-- whoever makes it at the same time, and the next statement sees what they made.
CREATE FUNCTION app.open_personal(ws uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  account CONSTANT uuid := app.acting_account();
  area uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.personal pe WHERE pe.workspace_id = ws AND pe.owner_id = account)
     AND app.has_workspace_permission(ws, 'personal.use')
     AND NOT EXISTS (SELECT 1 FROM app.api_token t WHERE t.id = app.acting_token() AND t.excludes_personal) THEN
    INSERT INTO app.personal (id, workspace_id, owner_id) VALUES (gen_random_uuid(), ws, account)
      ON CONFLICT (workspace_id, owner_id) DO NOTHING
    RETURNING id INTO area;
    IF area IS NOT NULL THEN
      PERFORM app.append_change(ws, area, 'personal', area, 'access_gained', NULL, account);
      RETURN area;
    END IF;
  END IF;
  SELECT pe.id INTO area FROM app.personal pe WHERE pe.workspace_id = ws AND pe.owner_id = account;
  RETURN CASE WHEN app.has_place_permission(area, 'project.view') THEN area END;
END;
$$;

-- What a personal area is called for whoever sees it, the owner or somebody invited. Not a definer:
-- the policy tells who does. Null for every other place.
CREATE FUNCTION app.personal_name(p uuid) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN pe.owner_id = app.acting_account() THEN 'Persönlicher Bereich'
              ELSE 'Persönlicher Bereich von ' || COALESCE(u.name, 'Gelöschtes Konto') END
    FROM app.personal pe LEFT JOIN app.auth_user u ON u.id = pe.owner_id WHERE pe.id = p
$$;

-- Pages and files.

-- As before, and a personal area, which cannot be archived.
CREATE OR REPLACE FUNCTION app.place_is_open(p uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  archived timestamptz;
BEGIN
  SELECT archived_at INTO archived FROM app.project WHERE id = p FOR SHARE;
  IF NOT FOUND THEN
    SELECT archived_at INTO archived FROM app.teamspace WHERE id = p FOR SHARE;
  END IF;
  IF NOT FOUND THEN
    SELECT NULL::timestamptz INTO archived FROM app.personal WHERE id = p FOR SHARE;
  END IF;
  RETURN FOUND AND archived IS NULL;
END;
$$;

ALTER TABLE app.file
  ADD COLUMN personal_id uuid,
  DROP CONSTRAINT file_place_check,
  ADD CONSTRAINT file_place_check CHECK (num_nonnulls(project_id, teamspace_id, personal_id) = 1),
  ADD FOREIGN KEY (personal_id, workspace_id)
    REFERENCES app.personal (id, workspace_id) ON DELETE CASCADE;
-- The policies for reading, the trash and the folders ask this column.
ALTER TABLE app.file ALTER COLUMN place_id SET EXPRESSION AS (COALESCE(project_id, teamspace_id, personal_id));
CREATE INDEX file_personal_name_idx ON app.file (personal_id, lower(left(name, 60)), id);

ALTER TABLE app.file_upload
  ADD COLUMN personal_id uuid,
  DROP CONSTRAINT file_upload_place_check,
  ADD CONSTRAINT file_upload_place_check CHECK (num_nonnulls(project_id, teamspace_id, personal_id) = 1),
  ADD FOREIGN KEY (personal_id, workspace_id)
    REFERENCES app.personal (id, workspace_id) ON DELETE CASCADE;
CREATE INDEX file_upload_personal_id_idx ON app.file_upload (personal_id);

ALTER POLICY file_insert ON app.file
  WITH CHECK (
    app.has_place_permission(COALESCE(project_id, teamspace_id, personal_id), 'project.edit')
    AND created_by = app.acting_account()
    AND created_by_token IS NOT DISTINCT FROM app.acting_token()
    AND only_for = app.acting_account()
  );
ALTER POLICY file_update ON app.file
  USING (app.has_place_permission(COALESCE(project_id, teamspace_id, personal_id), 'project.edit'))
  WITH CHECK (app.has_place_permission(COALESCE(project_id, teamspace_id, personal_id), 'project.edit'));

ALTER POLICY file_version_select ON app.file_version
  USING (EXISTS (
    SELECT 1 FROM app.file f
     WHERE f.id = file_id
       AND (f.version = number
         OR (scan_state IN ('clean', 'unscanned')
             AND COALESCE(f.project_id, f.teamspace_id, f.personal_id)
                 IN (SELECT app.places_with_permission('project.edit')))
         OR (scan_state IN ('pending', 'blocked')
             AND file_version.created_by = (SELECT app.acting_account())))));
ALTER POLICY file_version_insert ON app.file_version
  WITH CHECK (
    scan_state = 'pending'
    AND created_by = app.acting_account()
    AND created_by_token IS NOT DISTINCT FROM app.acting_token()
    AND EXISTS (SELECT 1 FROM app.file f
                 WHERE f.id = file_id
                   AND app.has_place_permission(COALESCE(f.project_id, f.teamspace_id, f.personal_id), 'project.edit'))
    AND EXISTS (SELECT 1 FROM app.file_upload u WHERE u.storage_key = file_version.storage_key)
  );

ALTER POLICY file_upload_insert ON app.file_upload
  WITH CHECK (
    app.has_place_permission(COALESCE(project_id, teamspace_id, personal_id), 'project.edit')
    AND created_by = app.acting_account()
    AND created_by_token IS NOT DISTINCT FROM app.acting_token()
    AND (file_id IS NULL OR EXISTS (
      SELECT 1 FROM app.file f
       WHERE f.id = file_upload.file_id
         AND app.has_place_permission(COALESCE(f.project_id, f.teamspace_id, f.personal_id), 'project.edit')))
  );

-- As before, for a file in a personal area as well.

CREATE OR REPLACE FUNCTION app.record_file_change(
  target uuid, of_version integer, attachment uuid, change_kind text
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  f app.file;
BEGIN
  SELECT * INTO f FROM app.file WHERE id = target;
  IF NOT FOUND OR NOT app.has_place_permission(COALESCE(f.project_id, f.teamspace_id, f.personal_id), 'project.edit') THEN
    RAISE EXCEPTION 'no access to the file' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF change_kind NOT IN ('upsert', 'delete') THEN
    RAISE EXCEPTION 'access entries arise from the membership only' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM app.append_change(f.workspace_id, COALESCE(f.project_id, f.teamspace_id, f.personal_id),
    CASE WHEN attachment IS NULL THEN 'file' ELSE 'task_attachment' END,
    COALESCE(attachment, target), change_kind, of_version,
    CASE WHEN f.only_for IS NOT NULL OR of_version <> f.version THEN app.acting_account() END);
END;
$$;

CREATE OR REPLACE FUNCTION app.next_file_version(target uuid) RETURNS integer
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT max(v.number) + 1
    FROM app.file f JOIN app.file_version v ON v.file_id = f.id
   WHERE f.id = target AND f.deleted_at IS NULL
     AND app.has_place_permission(f.place_id, 'project.edit')
$$;

CREATE OR REPLACE FUNCTION app.sees_file(target uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.file f
     WHERE f.id = target AND f.deleted_at IS NULL
       AND app.has_place_permission(f.place_id, 'project.view')
       AND (f.only_for IS NULL OR f.only_for = app.acting_account()))
$$;

CREATE OR REPLACE FUNCTION app.lock_file_in_order(target uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  f app.file;
BEGIN
  SELECT * INTO f FROM app.file x WHERE x.id = target;
  PERFORM 1 FROM app.workspace w WHERE w.id = f.workspace_id FOR KEY SHARE;
  PERFORM 1 FROM app.project p WHERE p.id = f.project_id FOR KEY SHARE;
  PERFORM 1 FROM app.teamspace t WHERE t.id = f.teamspace_id FOR KEY SHARE;
  PERFORM 1 FROM app.personal pe WHERE pe.id = f.personal_id FOR KEY SHARE;
  PERFORM 1 FROM app.file x WHERE x.id = target FOR KEY SHARE;
END;
$$;

CREATE OR REPLACE FUNCTION app.finish_file_scan(
  target uuid, version_number integer, result text, found_threat text, scanned timestamptz
) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  before app.file;
  now_is app.file;
  v app.file_version;
  attached record;
  appears boolean;
  vanishes boolean;
BEGIN
  SELECT * INTO before FROM app.file f WHERE f.id = target;
  -- From the outside in, like the deletion of a workspace, project or teamspace.
  PERFORM 1 FROM app.workspace w WHERE w.id = before.workspace_id FOR KEY SHARE;
  PERFORM 1 FROM app.project p WHERE p.id = before.project_id FOR KEY SHARE;
  PERFORM 1 FROM app.teamspace t WHERE t.id = before.teamspace_id FOR KEY SHARE;
  PERFORM 1 FROM app.personal pe WHERE pe.id = before.personal_id FOR KEY SHARE;
  SELECT * INTO before FROM app.file f WHERE f.id = target FOR NO KEY UPDATE;
  SELECT * INTO v FROM app.file_version x WHERE x.file_id = target AND x.number = version_number;
  -- Without a scan only what still waits is released.
  IF NOT FOUND OR (scanned IS NULL AND v.scan_state <> 'pending') THEN
    RETURN;
  END IF;
  UPDATE app.file_version x SET scan_state = result, scanned_at = scanned, threat = found_threat
   WHERE x.file_id = target AND x.number = version_number;
  IF result = v.scan_state THEN
    RETURN;
  END IF;
  IF result = 'blocked' THEN
    INSERT INTO app.file_finding (workspace_id, account_id, threat)
      VALUES (v.workspace_id, v.created_by, found_threat);
  END IF;
  PERFORM app.settle_file(target);
  SELECT * INTO now_is FROM app.file f WHERE f.id = target;
  appears := before.only_for IS NOT NULL AND now_is.only_for IS NULL;
  vanishes := before.only_for IS NULL AND now_is.only_for IS NOT NULL;

  -- The history of the tasks learns of an attachment only now, from whoever made it: the trigger
  -- app.stamp_actor takes the actor from the settings.
  IF appears THEN
    FOR attached IN
      SELECT a.* FROM app.task_attachment a
       WHERE a.file_id = target
         AND NOT EXISTS (SELECT 1 FROM app.task_history h
                          WHERE h.task_id = a.task_id AND h.field = 'attachments'
                            AND h.new_value ->> 'file' = target::text)
       ORDER BY a.created_at, a.id
    LOOP
      PERFORM set_config('buketz.acting_account', COALESCE(attached.created_by::text, ''), true),
              set_config('buketz.acting_token', COALESCE(attached.created_by_token::text, ''), true);
      INSERT INTO app.task_history (task_id, workspace_id, project_id, field, new_value)
        VALUES (attached.task_id, attached.workspace_id, attached.project_id, 'attachments',
                jsonb_build_object('file', target, 'name', now_is.name));
    END LOOP;
    PERFORM set_config('buketz.acting_account', '', true), set_config('buketz.acting_token', '', true);
  END IF;

  -- Nobody sees it in the trash. When it comes back, everybody is told what it is by then.
  IF now_is.deleted_at IS NOT NULL THEN
    RETURN;
  END IF;

  -- The sequence of the workspace at last, nothing waits for a lock from here on.
  IF vanishes THEN
    PERFORM app.append_change(now_is.workspace_id, now_is.place_id, 'file', target, 'delete', NULL, NULL);
  END IF;
  IF now_is.only_for IS NULL AND (appears OR before.version <> now_is.version OR now_is.version = version_number) THEN
    PERFORM app.append_change(now_is.workspace_id, now_is.place_id, 'file', target, 'upsert', now_is.version, NULL);
  ELSIF v.created_by IS NOT NULL THEN
    PERFORM app.append_change(now_is.workspace_id, now_is.place_id, 'file', target, 'upsert', now_is.version, v.created_by);
  END IF;
  IF appears OR vanishes THEN
    FOR attached IN
      SELECT a.id FROM app.task_attachment a JOIN app.task t ON t.id = a.task_id
       WHERE a.file_id = target AND t.deleted_at IS NULL ORDER BY a.created_at, a.id
    LOOP
      PERFORM app.append_change(now_is.workspace_id, now_is.project_id, 'task_attachment', attached.id,
        CASE WHEN appears THEN 'upsert' ELSE 'delete' END, NULL, NULL);
      IF vanishes AND v.created_by IS NOT NULL THEN
        PERFORM app.append_change(now_is.workspace_id, now_is.project_id, 'task_attachment', attached.id,
          'upsert', NULL, v.created_by);
      END IF;
    END LOOP;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION app.search_source_file(ids uuid[]) RETURNS TABLE (
    object_id uuid, workspace_id uuid, place_ids uuid[], parent_kind text, parent_id uuid, title text, body text,
    person_id uuid, token_name text, is_open boolean, changed_at timestamptz, status_id uuid, label_ids uuid[],
    archived boolean, meta text, starts integer[], headings text[])
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT f.id, f.workspace_id, ARRAY[f.place_id], NULL, NULL::uuid, f.name,
         coalesce(x.text || E'\n', '') || v.content_type, v.created_by,
         (SELECT a.name FROM app.api_token a WHERE a.id = v.created_by_token),
         false, v.created_at, NULL::uuid, '{}'::uuid[], false, v.content_type,
         CASE WHEN x.text IS NULL THEN '{1}' ELSE coalesce(s.found_at, '{1}') || (length(x.text) + 2) END,
         CASE WHEN x.text IS NULL THEN ARRAY[NULL::text]
              ELSE coalesce(s.found_ids, ARRAY[NULL::text]) || NULL::text END
    FROM app.file f JOIN app.file_version v ON v.file_id = f.id AND v.number = f.version
    LEFT JOIN app.file_text t ON t.file_id = v.file_id AND t.number = v.number
                             AND app.file_version_is_readable(v)
   -- Cut here, so that the content type is within what app.search_index takes.
   CROSS JOIN LATERAL (
     SELECT normalize(left(t.content, 99999 - length(v.content_type)), NFC) AS text OFFSET 0) x
   CROSS JOIN LATERAL (
     SELECT array_agg(u.start ORDER BY u.n) AS found_at, array_agg(u.id ORDER BY u.n) AS found_ids
       FROM unnest(t.section_starts, t.section_ids) WITH ORDINALITY u (start, id, n)
      WHERE u.start <= length(x.text)) s
   -- Until a version is released, only whoever uploaded it knows of the file.
   WHERE f.only_for IS NULL AND f.deleted_at IS NULL AND (ids IS NULL OR f.id = ANY (ids))
$$;

-- Files that move, come back from the trash or are copied, as before, into and out of a personal area as well.

CREATE OR REPLACE FUNCTION app.lock_places(places uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM 1 FROM app.workspace w
    WHERE w.id IN (SELECT p.workspace_id FROM app.place p WHERE p.id = ANY (places))
    ORDER BY w.id FOR KEY SHARE;
  PERFORM 1 FROM app.project p WHERE p.id = ANY (places) ORDER BY p.id FOR KEY SHARE;
  PERFORM 1 FROM app.teamspace t WHERE t.id = ANY (places) ORDER BY t.id FOR KEY SHARE;
  PERFORM 1 FROM app.personal pe WHERE pe.id = ANY (places) ORDER BY pe.id FOR KEY SHARE;
END;
$$;

CREATE OR REPLACE FUNCTION app.files_shown(pages uuid[], from_place uuid, read_now jsonb) RETURNS SETOF uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH r AS (
    SELECT * FROM jsonb_to_recordset(read_now) AS x (page uuid, files uuid[])
  )
  SELECT f.id FROM app.file f
   WHERE f.place_id = from_place
     AND f.deleted_at IS NULL
     AND f.id IN (
       SELECT u.file_id FROM app.page_file_usage u
        WHERE u.page_id = ANY (pages) AND NOT EXISTS (SELECT 1 FROM r WHERE r.page = u.page_id)
       UNION
       SELECT unnest(r.files) FROM r WHERE r.page = ANY (pages))
$$;

CREATE OR REPLACE FUNCTION app.put_files(files uuid[], folders uuid[], to_place uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target app.place;
  leaving CONSTANT uuid[] := ARRAY(
    SELECT f.id FROM app.file f WHERE f.id = ANY (files) AND f.place_id <> to_place);
BEGIN
  SELECT p.* INTO STRICT target FROM app.place p WHERE p.id = to_place;
  SET CONSTRAINTS app.task_attachment_file_id_project_id_fkey DEFERRED;
  UPDATE app.file f
     SET project_id = target.project_id, teamspace_id = target.teamspace_id, personal_id = target.personal_id,
         folder_id = x.folder
    FROM unnest(files, folders) AS x (id, folder)
   WHERE f.id = x.id;
  UPDATE app.task_attachment a SET project_id = target.project_id WHERE a.file_id = ANY (leaving);
  SET CONSTRAINTS app.task_attachment_file_id_project_id_fkey IMMEDIATE;
  UPDATE app.file_upload u
     SET project_id = target.project_id, teamspace_id = target.teamspace_id, personal_id = target.personal_id
   WHERE u.file_id = ANY (leaving);
  -- Where it was imported from counts within one place, as for a page.
  DELETE FROM app.page_import_origin o WHERE o.file_id = ANY (leaving);
END;
$$;

CREATE OR REPLACE FUNCTION app.move_files(files uuid[], folders uuid[], to_place uuid, to_folder uuid)
  RETURNS TABLE (id uuid, from_place uuid, now_place uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target app.place;
  below CONSTANT uuid[] := ARRAY(SELECT app.folders_below(folders));
  going CONSTANT uuid[] := ARRAY(SELECT app.files_going(files, folders));
  staying uuid[];
  changing uuid[];
  origins uuid[];
  into_folders uuid[];
BEGIN
  SELECT p.* INTO target FROM app.place p WHERE p.id = to_place AND p.kind IN ('project', 'teamspace', 'personal');
  IF NOT FOUND
     OR NOT app.has_place_permission(to_place, 'project.edit')
     OR (to_folder IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM app.file_folder d WHERE d.id = to_folder AND d.place_id = to_place))
     OR EXISTS (SELECT 1 FROM app.file f
                 WHERE f.id = ANY (files)
                   AND (f.workspace_id <> target.workspace_id OR NOT app.sees_file(f.id)
                     OR NOT app.has_place_permission(f.place_id, 'project.edit')))
     OR EXISTS (SELECT 1 FROM app.file_folder d
                 WHERE d.id = ANY (folders)
                   AND (d.workspace_id <> target.workspace_id
                     OR NOT app.has_place_permission(d.place_id, 'project.edit'))) THEN
    RAISE EXCEPTION 'may not move the files' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF to_folder = ANY (below) THEN
    RAISE EXCEPTION 'the folder would be below itself' USING ERRCODE = 'check_violation';
  END IF;
  IF (EXISTS (SELECT 1 FROM app.file f WHERE f.id = ANY (going) AND f.place_id <> to_place)
      OR EXISTS (SELECT 1 FROM app.file_folder d WHERE d.id = ANY (below) AND d.place_id <> to_place))
     AND NOT app.place_is_open(to_place) THEN
    RAISE EXCEPTION 'an archived place takes no file' USING ERRCODE = 'check_violation';
  END IF;
  staying := ARRAY(SELECT DISTINCT x.file_id FROM app.attachments_ending(going, to_place) x);
  IF EXISTS (SELECT 1 FROM unnest(staying) AS s (id) WHERE app.sees_file(s.id)) THEN
    RAISE EXCEPTION 'a task would lose its attachment' USING ERRCODE = 'check_violation';
  END IF;
  SELECT array_agg(f.id ORDER BY f.id), array_agg(f.place_id ORDER BY f.id),
         array_agg(CASE WHEN f.id = ANY (files) THEN to_folder ELSE f.folder_id END ORDER BY f.id)
    INTO changing, origins, into_folders
    FROM app.file f
   WHERE f.id = ANY (going) AND f.id <> ALL (staying)
     AND (f.place_id <> to_place
       OR (f.id = ANY (files) AND f.folder_id IS DISTINCT FROM to_folder));

  PERFORM app.note_moved_attachments(changing, to_place);
  -- What is in the trash stays there, at the top of its place.
  UPDATE app.file f SET folder_id = NULL
    FROM app.file_folder d
   WHERE d.id = ANY (below) AND d.place_id <> to_place
     AND f.place_id = d.place_id AND f.folder_id = d.id AND f.deleted_at IS NOT NULL;
  -- One statement: parent and subfolders are compared when all rows have their new place.
  UPDATE app.file_folder d
     SET place_id = to_place,
         parent_id = CASE WHEN d.id = ANY (folders) THEN to_folder ELSE d.parent_id END
   WHERE d.id = ANY (below)
     AND (d.place_id <> to_place
       OR (d.id = ANY (folders) AND d.parent_id IS DISTINCT FROM to_folder));
  UPDATE app.file f SET folder_id = NULL WHERE f.id = ANY (staying);
  IF changing IS NOT NULL THEN
    PERFORM app.put_files(changing, into_folders, to_place);
  END IF;
  RETURN QUERY
    SELECT c.id, c.origin, to_place FROM unnest(changing, origins) AS c (id, origin)
    UNION ALL
    SELECT f.id, f.place_id, f.place_id FROM app.file f WHERE f.id = ANY (staying);
END;
$$;

CREATE OR REPLACE FUNCTION app.restore_files(files uuid[], to_place uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target app.place;
BEGIN
  SELECT p.* INTO target FROM app.place p WHERE p.id = to_place AND p.kind IN ('project', 'teamspace', 'personal');
  IF NOT FOUND
     OR NOT app.has_place_permission(to_place, 'project.edit')
     OR EXISTS (SELECT 1 FROM unnest(files) AS x (id)
                 WHERE NOT EXISTS (SELECT 1 FROM app.file f
                                    WHERE f.id = x.id AND f.workspace_id = target.workspace_id
                                      AND app.may_restore_file(f))) THEN
    RAISE EXCEPTION 'may not restore the files' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT app.place_is_open(to_place) THEN
    RAISE EXCEPTION 'an archived place takes no file' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM app.attachments_ending(files, to_place)) THEN
    RAISE EXCEPTION 'a task would lose its attachment' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM app.note_moved_attachments(files, to_place);
  UPDATE app.file f SET deleted_at = NULL WHERE f.id = ANY (files);
  PERFORM app.put_files(files, '{}', to_place);
END;
$$;

CREATE OR REPLACE FUNCTION app.move_page_files(
  pages uuid[], from_place uuid, to_place uuid, read_now jsonb, chosen uuid[]
) RETURNS TABLE (id uuid, name text, moves boolean, folder uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  found_files uuid[];
  moving uuid[];
  left_folders uuid[];
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.place p JOIN app.place q
                     ON q.id = from_place AND q.workspace_id = p.workspace_id
                  WHERE p.id = to_place AND p.kind IN ('project', 'teamspace', 'personal'))
     OR NOT app.has_place_permission(from_place, 'project.edit')
     OR NOT app.has_place_permission(to_place, 'project.edit')
     OR EXISTS (SELECT 1 FROM app.page p WHERE p.id = ANY (pages) AND p.place_id <> from_place) THEN
    RAISE EXCEPTION 'may not move the pages' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Whoever attaches a file, adds a version or makes something else name it holds its row. What they
  -- did is seen by the next statement.
  PERFORM 1 FROM app.file f
    WHERE f.id IN (SELECT app.files_shown(pages, from_place, read_now))
    ORDER BY f.id FOR UPDATE;
  SELECT COALESCE(array_agg(x.file_id), '{}'),
         COALESCE(array_agg(x.file_id ORDER BY x.file_id) FILTER (
           WHERE NOT x.stays AND (chosen IS NULL OR x.file_id = ANY (chosen))), '{}')
    INTO found_files, moving
    FROM app.files_of_pages(pages, from_place, read_now) x;
  left_folders := ARRAY(SELECT f.folder_id FROM app.file f WHERE f.id = ANY (moving) ORDER BY f.id);
  PERFORM app.put_files(moving, '{}', to_place);
  RETURN QUERY
    SELECT f.id, CASE WHEN app.sees_file(f.id) THEN f.name END, f.id = ANY (moving), l.folder
      FROM app.file f LEFT JOIN unnest(moving, left_folders) AS l (id, folder) ON l.id = f.id
     WHERE f.id = ANY (found_files);
END;
$$;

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
  SELECT p.* INTO target FROM app.place p
   WHERE p.id = to_place AND p.workspace_id = f.workspace_id AND p.kind IN ('project', 'teamspace', 'personal');
  IF f.id IS NULL OR v.file_id IS NULL OR target.id IS NULL
     OR NOT app.sees_file(source)
     OR NOT app.has_place_permission(to_place, 'project.edit') THEN
    RAISE EXCEPTION 'may not copy the file' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF f.only_for IS NOT NULL OR f.version <> source_version
     OR v.scan_state NOT IN ('clean', 'unscanned') OR v.sha256 <> checksum THEN
    RAISE EXCEPTION 'not the released content of the file' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO app.file (id, workspace_id, project_id, teamspace_id, personal_id, name, created_by, created_by_token)
  VALUES (copy, f.workspace_id,
          CASE WHEN target.kind = 'project' THEN target.id END,
          CASE WHEN target.kind = 'teamspace' THEN target.id END,
          CASE WHEN target.kind = 'personal' THEN target.id END,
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

-- What would tell others that a personal area exists.

-- As before, but a page in a hidden personal area holds no file back: that it stays, without any
-- visible reason, would tell of the page. It may lose the file, like one that is made private.
CREATE OR REPLACE FUNCTION app.files_of_pages(pages uuid[], from_place uuid, read_now jsonb)
  RETURNS TABLE (file_id uuid, stays boolean)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  shown CONSTANT uuid[] := ARRAY(SELECT app.files_shown(pages, from_place, read_now));
  ws CONSTANT uuid := (SELECT p.workspace_id FROM app.place p WHERE p.id = from_place);
  hidden CONSTANT uuid[] := ARRAY(
    SELECT pe.id FROM app.personal pe
     WHERE pe.workspace_id = ws AND pe.id NOT IN (SELECT app.places_with_permission('project.view')));
  named uuid[];
BEGIN
  IF cardinality(shown) = 0 THEN
    RETURN;
  END IF;
  named := ARRAY(
    SELECT i.id
      FROM app.page p
      JOIN app.page_head h ON h.page_id = p.id
      LEFT JOIN app.page_content c ON c.page_id = p.id
     CROSS JOIN LATERAL (
       SELECT encode(g.yjs_update, 'escape') AS body FROM app.page_change g
        WHERE g.page_id = p.id AND g.revision > COALESCE(c.revision, -1)
       UNION ALL
       SELECT encode(s.state, 'escape') FROM app.page_state s
        WHERE s.page_id = p.id AND s.revision > COALESCE(c.revision, -1)
       UNION ALL
       SELECT v.content FROM app.page_version v
        WHERE v.page_id = p.id AND v.number = p.title_version AND h.state_revision IS NULL
     ) x
     CROSS JOIN LATERAL app.ids_in(x.body) AS i (id)
     WHERE p.workspace_id = ws AND p.id <> ALL (pages) AND p.place_id <> ALL (hidden) AND i.id = ANY (shown)
       AND (c.revision IS NULL OR c.revision < h.revision)
    UNION
    SELECT i.id
      FROM (SELECT COALESCE(d.text, t.description) AS body
              FROM app.task t LEFT JOIN app.task_description_head d ON d.task_id = t.id
             WHERE t.workspace_id = ws
            UNION ALL
            SELECT c.body FROM app.task_comment c WHERE c.workspace_id = ws) x
     CROSS JOIN LATERAL app.ids_in(x.body) AS i (id)
     WHERE x.body LIKE '%file=%' AND i.id = ANY (shown));
  RETURN QUERY
    SELECT s.id,
           s.id = ANY (named)
           OR EXISTS (SELECT 1 FROM app.task_attachment a WHERE a.file_id = s.id)
           OR EXISTS (SELECT 1 FROM app.page_file_usage u JOIN app.page p ON p.id = u.page_id
                       WHERE u.file_id = s.id AND u.page_id <> ALL (pages) AND p.place_id <> ALL (hidden))
           OR EXISTS (SELECT 1 FROM app.page_import_origin o
                        JOIN app.page_import m ON m.place_id = o.place_id AND m.source = o.source
                        JOIN app.page_import_item t ON t.import_id = m.id AND t.step = 'content'
                       WHERE o.file_id = s.id)
           -- The usages of older pages are not complete until this is done.
           OR EXISTS (SELECT 1 FROM app.job j
                       WHERE j.type = 'files.usage_backfill' AND j.status IN ('queued', 'running'))
      FROM unnest(shown) AS s (id);
END;
$$;


-- A page or file of a personal area that is gone for good was never there for anybody else.
ALTER TABLE app.purged ADD COLUMN personal_id uuid;
ALTER POLICY purged_select ON app.purged
  USING (app.is_workspace_member(workspace_id)
         AND (personal_id IS NULL OR personal_id IN (SELECT app.places_with_permission('project.view'))));

CREATE OR REPLACE FUNCTION app.note_purged() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  area uuid;
BEGIN
  -- Nothing to keep when the whole workspace goes.
  IF EXISTS (SELECT 1 FROM app.workspace w WHERE w.id = OLD.workspace_id) THEN
    IF TG_TABLE_NAME = 'page' THEN
      SELECT pe.id INTO area FROM app.personal pe WHERE pe.id = OLD.place_id;
    ELSIF TG_TABLE_NAME = 'file' THEN
      area := OLD.personal_id;
    END IF;
    INSERT INTO app.purged (id, workspace_id, personal_id) VALUES (OLD.id, OLD.workspace_id, area)
      ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END;
$$;

-- As before, but a page in a hidden personal area is hidden in the trash as well. Whoever may see one
-- of its links would else learn from the number of hidden ends when it is deleted and restored.
CREATE OR REPLACE FUNCTION app.sees_link_end(kind text, object uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE kind
    WHEN 'page' THEN (SELECT CASE WHEN p.deleted_at IS NULL THEN v.sees
                                  WHEN NOT v.sees AND EXISTS (SELECT 1 FROM app.personal pe WHERE pe.id = p.place_id)
                                    THEN false END
                        FROM app.page p
                       CROSS JOIN LATERAL (SELECT app.has_place_permission(p.place_id, 'project.view') AS sees) v
                       WHERE p.id = object)
    WHEN 'task' THEN (SELECT app.has_task_permission(t.id, 'project.view')
                        FROM app.task t WHERE t.id = object AND t.deleted_at IS NULL)
    WHEN 'project' THEN (SELECT app.has_place_permission(pr.id, 'project.view')
                           FROM app.project pr WHERE pr.id = object)
  END
$$;

-- The same for the links of entries of a base.
CREATE OR REPLACE FUNCTION app.base_link_targets(ws uuid, kind text, ids uuid[])
  RETURNS TABLE (id uuid, name text, visible boolean)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
  -- Whatever the reader of the entries sets for its own statement.
  SET enable_nestloop = on
AS $$
  WITH places AS MATERIALIZED (SELECT v.id FROM app.places_with_permission('project.view') v(id))
  SELECT t.id, t.title, EXISTS (SELECT 1 FROM app.task_project tp
                                 WHERE tp.task_id = t.id AND tp.project_id IN (SELECT v.id FROM places v))
    FROM app.task t WHERE kind = 'task' AND t.id = ANY (ids) AND t.workspace_id = ws AND t.deleted_at IS NULL
  UNION ALL
  SELECT p.id, p.name, p.id IN (SELECT v.id FROM places v)
    FROM app.project p WHERE kind = 'project' AND p.id = ANY (ids) AND p.workspace_id = ws
  UNION ALL
  SELECT p.id, p.title, p.place_id IN (SELECT v.id FROM places v)
    FROM app.page p WHERE kind = 'page' AND p.id = ANY (ids) AND p.workspace_id = ws
     AND (p.deleted_at IS NULL
       OR p.place_id NOT IN (SELECT v.id FROM places v)
          AND EXISTS (SELECT 1 FROM app.personal pe WHERE pe.id = p.place_id))
$$;

-- As before, but a page in a hidden personal area that names the object does not count: the object
-- itself tells nothing of it. A hidden page there that the object names still counts like any other.
CREATE OR REPLACE FUNCTION app.count_hidden_links(kind text, object uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN app.sees_link_end(kind, object) THEN (
    SELECT count(*)::integer FROM (
      SELECT 'outgoing' AS direction, l.origin, l.target_kind AS other_kind, l.target_id AS other_id
        FROM app.link_end l WHERE l.source_kind = count_hidden_links.kind AND l.source_id = object
      UNION
      SELECT 'incoming', l.origin, l.source_kind, l.source_id
        FROM app.link_end l WHERE l.target_kind = count_hidden_links.kind AND l.target_id = object
    ) e WHERE app.sees_link_end(e.other_kind, e.other_id) IS FALSE
       AND NOT (e.direction = 'incoming' AND e.other_kind = 'page' AND EXISTS (
         SELECT 1 FROM app.page p JOIN app.personal pe ON pe.id = p.place_id WHERE p.id = e.other_id))
  ) ELSE 0 END
$$;

-- As before, without the pages in personal areas.
CREATE OR REPLACE FUNCTION app.count_hidden_usages(files uuid[]) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH visible AS MATERIALIZED (
    SELECT app.places_with_permission('project.view') AS id
  ), seen AS MATERIALIZED (
    SELECT f.id FROM app.file f
     WHERE f.id = ANY (files) AND f.place_id IN (SELECT v.id FROM visible v)
       AND (f.only_for IS NULL OR f.only_for = app.acting_account())
       AND (f.deleted_at IS NULL OR app.may_restore_file(f))
  )
  SELECT (
    (SELECT count(DISTINCT u.page_id)
       FROM app.page_file_usage u JOIN app.page p ON p.id = u.page_id AND p.deleted_at IS NULL
      WHERE u.file_id IN (SELECT s.id FROM seen s)
        AND p.place_id NOT IN (SELECT v.id FROM visible v)
        AND NOT EXISTS (SELECT 1 FROM app.personal pe WHERE pe.id = p.place_id))
    + (SELECT count(DISTINCT a.task_id)
         FROM app.task_attachment a JOIN app.task t ON t.id = a.task_id AND t.deleted_at IS NULL
        WHERE a.file_id IN (SELECT s.id FROM seen s)
          AND a.project_id NOT IN (SELECT v.id FROM visible v))
  )::integer
$$;

-- As before, but of the change of a page in a personal area only the ends in personal areas are told.
-- An entry about any other object would have no visible cause. source_page: the page whose links
-- changed, null for another kind of object.
DROP FUNCTION app.record_link_changes(text[], uuid[]);
CREATE FUNCTION app.record_link_changes(kinds text[], objects uuid[], source_page uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  o record;
  hidden CONSTANT boolean := EXISTS (
    SELECT 1 FROM app.page p JOIN app.personal pe ON pe.id = p.place_id WHERE p.id = source_page);
BEGIN
  FOR o IN
    SELECT DISTINCT e.kind, e.id FROM unnest(kinds, objects) AS e (kind, id) ORDER BY e.id
  LOOP
    IF o.kind = 'page' THEN
      PERFORM app.append_change(p.workspace_id, p.place_id, 'page', p.id, 'upsert', p.version, NULL)
         FROM app.page p WHERE p.id = o.id AND p.deleted_at IS NULL
          AND (NOT hidden OR EXISTS (SELECT 1 FROM app.personal pe WHERE pe.id = p.place_id))
          AND (app.acting_account() IS NULL OR app.is_workspace_member(p.workspace_id));
    ELSIF hidden THEN
      NULL;
    ELSIF o.kind = 'task' THEN
      PERFORM app.append_task_change(t.id, 'task', t.id, 'upsert', t.version)
         FROM app.task t WHERE t.id = o.id AND t.deleted_at IS NULL
          AND (app.acting_account() IS NULL OR app.is_workspace_member(t.workspace_id));
    ELSIF o.kind = 'project' THEN
      PERFORM app.append_change(pr.workspace_id, pr.id, 'project', pr.id, 'upsert', pr.version, NULL)
         FROM app.project pr WHERE pr.id = o.id
          AND (app.acting_account() IS NULL OR app.is_workspace_member(pr.workspace_id));
    END IF;
  END LOOP;
END;
$$;

-- As before, but pages and files of personal areas do not count, neither for one workspace nor for all.
CREATE OR REPLACE FUNCTION app.unconfirmed_trash_loss(
  ws uuid, own integer, most jsonb, shorter boolean, confirmed integer
) RETURNS integer
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT lost.entries
    FROM (SELECT count(*)::integer AS entries
            FROM (SELECT workspace_id, deleted_at FROM app.task WHERE deleted_at IS NOT NULL
                  UNION ALL
                  SELECT p.workspace_id, p.deleted_at FROM app.page p
                   WHERE p.deleted_at IS NOT NULL
                     AND NOT EXISTS (SELECT 1 FROM app.personal pe WHERE pe.id = p.place_id)
                  UNION ALL
                  SELECT workspace_id, deleted_at FROM app.file
                   WHERE deleted_at IS NOT NULL AND personal_id IS NULL) e
            JOIN app.workspace_setting s ON s.workspace_id = e.workspace_id
           WHERE (ws IS NULL OR e.workspace_id = ws)
             AND app.trash_end(e.deleted_at, app.effective_trash_days(
                   CASE WHEN ws IS NULL THEN s.trash_days ELSE own END, most)) <= now()
             AND app.trash_until(e.workspace_id, e.deleted_at) > now()) lost
   WHERE (shorter OR lost.entries > 0) AND confirmed IS DISTINCT FROM lost.entries
$$;

-- The search shows the place of a hit through the entry of the place. The name is the one of
-- app.personal_name for the owner, everybody else is told the longer one with the hit.
INSERT INTO app.search_kind (kind, object_table) VALUES ('personal', 'personal');

CREATE FUNCTION app.search_source_personal(ids uuid[]) RETURNS SETOF app.search_source
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT pe.id, pe.workspace_id, ARRAY[pe.id], NULL, NULL::uuid, 'Persönlicher Bereich', '', NULL::uuid, NULL,
         false, pe.created_at, NULL::uuid, '{}'::uuid[], false
    FROM app.personal pe WHERE ids IS NULL OR pe.id = ANY (ids)
$$;

CREATE TRIGGER personal_search_added AFTER INSERT ON app.personal REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('personal', 'id');
CREATE TRIGGER personal_search_changed AFTER UPDATE ON app.personal REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('personal', 'id');
CREATE TRIGGER personal_search_removed AFTER DELETE ON app.personal REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('personal', 'id');
