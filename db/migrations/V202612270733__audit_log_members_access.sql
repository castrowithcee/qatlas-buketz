-- What the audit log hears of members, invitations, roles, groups and access, see app.write_audit.
--
-- A change of one of these is one line. What ends or begins as a consequence of something else is left out: rows that go
-- through a foreign key or a trigger (pg_trigger_depth), the first manager of a new place, a place that is handed to the
-- team, the holders of a role that is deleted, and the list of a page or base that loses its restriction. Without an
-- acting account only the acceptance of an invitation counts.

-- Whom a change concerns: an account, a group with its name of then, or the address of an invitation as long as there
-- is no account for it.
CREATE TYPE app.audit_subject AS (account_id uuid, group_id uuid, group_name text, address text);

ALTER TABLE app.audit_item
  ADD COLUMN subject_account_id uuid, ADD COLUMN subject_group_id uuid, ADD COLUMN subject_name text,
  ADD COLUMN address text;
CREATE INDEX audit_item_subject_idx ON app.audit_item (workspace_id, subject_account_id)
  WHERE subject_account_id IS NOT NULL;
CREATE INDEX audit_item_address_idx ON app.audit_item (address) WHERE address IS NOT NULL;

-- Issued for a share or an app of a personal area, of which the log says nothing.
ALTER TABLE app.invitation ADD COLUMN from_private boolean NOT NULL DEFAULT false;

DROP FUNCTION app.write_audit(text, text, boolean, text, app.audit_object[], jsonb, jsonb, app.audit_move[]);

-- As before, and with whom it concerns.
CREATE FUNCTION app.write_audit(of_action text, of_kind text, final boolean, of_reason text, objects app.audit_object[],
  -- Of all objects of the call, so a source with different values calls once for each.
  of_before jsonb DEFAULT NULL, of_after jsonb DEFAULT NULL,
  -- For what moved. The places of such an object are the one that decides about its line.
  moves app.audit_move[] DEFAULT NULL,
  -- Whom a change of members, groups or access concerns.
  of_subject app.audit_subject DEFAULT NULL)
  RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  account    CONSTANT uuid := app.acting_account();
  token      CONSTANT uuid := app.acting_token();
  automation CONSTANT uuid := CASE WHEN account IS NOT NULL THEN
                                NULLIF(current_setting('buketz.automation', true), '')::uuid END;
  -- A place that is deleted makes a line of its own, apart from what is deleted in it.
  is_place   CONSTANT boolean := of_kind IN ('project', 'teamspace', 'base');
  who        CONSTANT text := CASE WHEN automation IS NOT NULL THEN 'automation'
                                   WHEN account IS NOT NULL AND token IS NOT NULL THEN 'token'
                                   WHEN account IS NOT NULL THEN 'person'
                                   WHEN app.acts_without_account() THEN 'public'
                                   ELSE 'system' END;
  why        CONSTANT text := CASE who WHEN 'system' THEN of_reason END;
  moment     CONSTANT timestamptz := clock_timestamp();
  told       uuid[];
  ending     uuid[];
BEGIN
  IF cardinality(objects) = 0 THEN
    RETURN;
  END IF;
  told := ARRAY(
    SELECT pl.id FROM app.place pl
     WHERE pl.id IN (SELECT p.id FROM unnest(objects) o CROSS JOIN LATERAL unnest(o.place_ids) p (id)
                     UNION SELECT p.id FROM unnest(moves) m CROSS JOIN LATERAL unnest(m.from_ids || m.to_ids || m.more_ids) p (id))
       AND pl.kind <> 'personal' AND pl.area_id IS NULL
       -- Gone when it takes everything along at once.
       AND EXISTS (SELECT 1 FROM app.workspace w WHERE w.id = pl.workspace_id)
       AND NOT EXISTS (SELECT 1 FROM app.deleted_workspace d
                        WHERE d.workspace_id = pl.workspace_id AND d.purge_started_at IS NOT NULL));
  ending := ARRAY(SELECT x.place_id FROM app.trashed_place x WHERE x.place_id = ANY (told) AND x.purge_started_at IS NOT NULL);

  WITH object AS MATERIALIZED (
    SELECT o.workspace_id, o.object_id, o.number, o.title, COALESCE(o.title_id, o.object_id) AS title_id, o.contents,
           o.n, o.place_ids IS NULL AS is_general,
           ARRAY(SELECT p.id FROM unnest(o.place_ids) p (id)
                  WHERE p.id = ANY (told) AND (p.id <> ALL (ending) OR p.id = o.object_id)) AS places
      FROM unnest(objects) WITH ORDINALITY o (workspace_id, place_ids, object_id, number, title, contents, title_id, n)
  ), moved AS MATERIALIZED (
    -- What lies in a personal area is left out of all of these: then a destination is there, and empty.
    SELECT m.object_id, m.before, m.after,
           NULLIF(ARRAY(SELECT p.id FROM unnest(m.from_ids) p (id) WHERE p.id = ANY (told)), '{}') AS from_ids,
           CASE WHEN m.to_ids IS NOT NULL THEN
             ARRAY(SELECT p.id FROM unnest(m.to_ids) p (id) WHERE p.id = ANY (told)) END AS to_ids,
           ARRAY(SELECT p.id FROM unnest(m.from_ids || m.to_ids || m.more_ids) p (id) WHERE p.id = ANY (told)) AS all_ids
      FROM unnest(moves) m
  ), frequent AS MATERIALIZED (
    SELECT p.id, count(*) AS objects FROM object o CROSS JOIN LATERAL unnest(o.places) p (id) GROUP BY p.id
  ), placed AS MATERIALIZED (
    -- Of several projects the one that most of the tasks are in, so that a tree of them makes one line.
    SELECT o.*, (SELECT f.id FROM frequent f WHERE f.id = ANY (o.places) ORDER BY f.objects DESC, f.id LIMIT 1) AS place_id
      FROM object o WHERE o.is_general OR cardinality(o.places) > 0
  ), entry AS (
    INSERT INTO app.audit_entry
      (line_id, line_key, starts_line, workspace_id, action, place_id, actor, account_id, token_id, automation_id,
       channel, reason, object_kind, is_final, objects, at)
    SELECT COALESCE(before.line_id,
             -- Two transactions that begin a line at the same time do not see each other, so both get the same id by the
             -- time. The line before it ended ten minutes ago, hence with an earlier number.
             md5(concat_ws(' ', (SELECT s.salt FROM app.audit_salt s), k.key,
                           floor(extract(epoch FROM moment) / 600)))::uuid),
           k.key, before.line_id IS NULL, g.workspace_id, of_action, g.place_id, who, account, token, automation,
           CASE WHEN token IS NULL THEN 'app' ELSE 'api' END, why, of_kind, final, g.objects, moment
      FROM (SELECT p.workspace_id, p.place_id, count(*) AS objects FROM placed p GROUP BY p.workspace_id, p.place_id) g
     CROSS JOIN LATERAL (
       SELECT md5(jsonb_build_array(g.workspace_id, of_action, g.place_id, is_place, who, account, token,
                                    automation, why)::text)::uuid AS key) k
      LEFT JOIN LATERAL (
       SELECT e.line_id FROM app.audit_entry e
        WHERE e.line_key = k.key AND e.at > moment - interval '10 minutes'
        ORDER BY e.at DESC, e.id DESC LIMIT 1) before ON true
    RETURNING id, workspace_id, place_id
  )
  INSERT INTO app.audit_item
    (entry_id, workspace_id, place_id, other_place_ids, object_id, number, title, title_id, contents, before, after,
     from_place_ids, to_place_ids, subject_account_id, subject_group_id, subject_name, address)
  SELECT e.id, p.workspace_id, p.place_id,
         NULLIF(ARRAY(SELECT DISTINCT x.id FROM unnest(p.places || m.all_ids) x (id) WHERE x.id <> p.place_id), '{}'),
         p.object_id, p.number, left(p.title, 200), p.title_id, p.contents,
         COALESCE(m.before, of_before), COALESCE(m.after, of_after), m.from_ids, m.to_ids,
         (of_subject).account_id, (of_subject).group_id, (of_subject).group_name, (of_subject).address
    FROM placed p JOIN entry e ON e.workspace_id = p.workspace_id AND e.place_id IS NOT DISTINCT FROM p.place_id
    LEFT JOIN moved m ON m.object_id = p.object_id
   ORDER BY p.n;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.write_audit(text, text, boolean, text, app.audit_object[], jsonb, jsonb, app.audit_move[],
  app.audit_subject) FROM PUBLIC;

-- ------------------------------------------------------------------------------------- helpers

-- A workspace that is being deleted for good takes its log along.
CREATE FUNCTION app.audit_closed(ws uuid) RETURNS boolean
  LANGUAGE sql STABLE
AS $$
  SELECT NOT EXISTS (SELECT 1 FROM app.workspace w WHERE w.id = ws)
      OR EXISTS (SELECT 1 FROM app.deleted_workspace d WHERE d.workspace_id = ws AND d.purge_started_at IS NOT NULL)
$$;

CREATE FUNCTION app.audit_role(role_uuid uuid) RETURNS jsonb
  LANGUAGE sql STABLE
AS $$ SELECT jsonb_build_object('id', r.id, 'name', r.name) FROM app.role r WHERE r.id = role_uuid $$;

CREATE FUNCTION app.audit_role_state(role_name text, permissions text[]) RETURNS jsonb
  LANGUAGE sql STABLE
AS $$ SELECT jsonb_build_object('name', role_name, 'permissions', to_jsonb(ARRAY(SELECT unnest(permissions) ORDER BY 1))) $$;

CREATE FUNCTION app.audit_address(of_address text) RETURNS app.audit_subject
  LANGUAGE sql STABLE
AS $$
  SELECT ROW(a.id, NULL, NULL, CASE WHEN a.id IS NULL THEN lower(of_address) END)::app.audit_subject
    FROM (SELECT (SELECT u.id FROM app.auth_user u WHERE lower(u.email) = lower(of_address) LIMIT 1) AS id) a
$$;

-- Of a row that names one of an account, a group or an invitation.
CREATE FUNCTION app.audit_holder(account uuid, of_group uuid, of_invitation uuid) RETURNS app.audit_subject
  LANGUAGE sql STABLE
AS $$
  SELECT CASE
    WHEN of_invitation IS NOT NULL THEN
      app.audit_address((SELECT i.email FROM app.invitation i WHERE i.id = of_invitation))
    ELSE ROW(account, of_group, (SELECT g.name FROM app.account_group g WHERE g.id = of_group), NULL)::app.audit_subject
  END
$$;

-- An address stays only until there is an account for it, and so never outlives that account.
CREATE FUNCTION app.audit_address_taken() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.audit_item SET subject_account_id = NEW.id, address = NULL
   WHERE address IN (lower(NEW.email), lower(CASE WHEN TG_OP = 'UPDATE' THEN OLD.email ELSE NEW.email END));
  RETURN NULL;
END;
$$;
CREATE TRIGGER auth_user_audit_address AFTER INSERT OR UPDATE OF email ON app.auth_user
  FOR EACH ROW EXECUTE FUNCTION app.audit_address_taken();

-- ------------------------------------------------------------------------------------- members and invitations

-- Without an acting account a membership counts if it comes from an invitation, and then it is the member who acts.
CREATE FUNCTION app.audit_member() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  its    CONSTANT app.workspace_member := COALESCE(NEW, OLD);
  joins  boolean := false;
BEGIN
  IF app.acting_account() IS NULL THEN
    joins := TG_OP = 'INSERT' AND EXISTS (
      SELECT 1 FROM app.invitation i JOIN app.auth_user u ON u.email = i.email
       WHERE u.id = its.user_id AND i.workspace_id = its.workspace_id);
    IF NOT joins THEN
      RETURN NULL;
    END IF;
  END IF;
  -- The holders of a role that is deleted get another one, which its own line tells.
  IF app.audit_closed(its.workspace_id)
     OR TG_OP = 'UPDATE' AND NOT EXISTS (SELECT 1 FROM app.role r WHERE r.id = OLD.role_id) THEN
    RETURN NULL;
  END IF;
  IF joins THEN
    PERFORM set_config('buketz.acting_account', its.user_id::text, true);
  END IF;
  PERFORM app.write_audit('members', 'member', false, NULL,
    ARRAY[ROW(its.workspace_id, NULL, its.user_id, NULL, NULL, NULL, NULL)::app.audit_object],
    CASE WHEN TG_OP <> 'INSERT' THEN jsonb_build_object('role', app.audit_role(OLD.role_id)) END,
    CASE WHEN TG_OP <> 'DELETE' THEN jsonb_build_object('role', app.audit_role(NEW.role_id)) END,
    NULL, app.audit_holder(its.user_id, NULL, NULL));
  IF joins THEN
    PERFORM set_config('buketz.acting_account', '', true);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER workspace_member_audit AFTER INSERT OR DELETE ON app.workspace_member
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_member();
-- Deferred: whether the former role is gone shows at the end.
CREATE CONSTRAINT TRIGGER workspace_member_audit_changed AFTER UPDATE ON app.workspace_member
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (pg_trigger_depth() = 0 AND OLD.role_id <> NEW.role_id) EXECUTE FUNCTION app.audit_member();

-- Of a workspace. An invitation that ends with its share, with the account it is for or because it is accepted is no
-- withdrawal.
CREATE FUNCTION app.audit_invitation() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  its    CONSTANT app.invitation := COALESCE(NEW, OLD);
  before jsonb;
  after  jsonb;
BEGIN
  IF app.acting_account() IS NULL OR its.workspace_id IS NULL OR app.audit_closed(its.workspace_id) THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.from_private OR OLD.accepted_at IS NOT NULL OR EXISTS (
         SELECT 1 FROM app.account_event e WHERE e.action = 'deleted' AND e.xmin = pg_current_xact_id()::xid) THEN
      RETURN NULL;
    END IF;
    before := jsonb_build_object('role', app.audit_role(OLD.role_id));
  ELSE
    -- Also the invitations of a role that is deleted get another one.
    IF NEW.from_private
       OR TG_OP = 'UPDATE' AND NOT EXISTS (SELECT 1 FROM app.role r WHERE r.id = OLD.role_id) THEN
      RETURN NULL;
    END IF;
    after := jsonb_build_object('role', app.audit_role(NEW.role_id));
    -- An invitation that had expired, or that the log did not know of, begins anew.
    IF TG_OP = 'UPDATE' AND NOT OLD.from_private AND OLD.expires_at > now() THEN
      IF OLD.role_id = NEW.role_id THEN
        RETURN NULL;
      END IF;
      before := jsonb_build_object('role', app.audit_role(OLD.role_id));
    END IF;
  END IF;
  PERFORM app.write_audit('members', 'invitation', false, NULL,
    ARRAY[ROW(its.workspace_id, NULL, its.id, NULL, NULL, NULL, NULL)::app.audit_object],
    before, after, NULL, app.audit_address(its.email));
  RETURN NULL;
END;
$$;
CREATE TRIGGER invitation_audit AFTER INSERT ON app.invitation
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_invitation();
CREATE CONSTRAINT TRIGGER invitation_audit_changed AFTER UPDATE OF role_id, expires_at ON app.invitation
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (pg_trigger_depth() = 0 AND NEW.accepted_at IS NULL) EXECUTE FUNCTION app.audit_invitation();
CREATE CONSTRAINT TRIGGER invitation_audit_removed AFTER DELETE ON app.invitation
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_invitation();

-- ------------------------------------------------------------------------------------- roles

-- app.role and app.role_permission have no other writers than these, which tell of the whole change. As before.
CREATE OR REPLACE FUNCTION app.create_role(ws uuid, role_uuid uuid, role_level text, new_name text, permissions text[])
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  refusal text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('workspace-members:' || ws::text, 0));
  IF NOT app.may_manage_roles(ws) THEN
    RETURN 'forbidden';
  END IF;
  refusal := app.role_refusal(ws, role_level, NULL, new_name, permissions);
  IF refusal IS NOT NULL THEN
    RETURN refusal;
  END IF;
  INSERT INTO app.role (id, workspace_id, level, key, name)
  VALUES (role_uuid, ws, role_level, 'own_' || replace(role_uuid::text, '-', ''), new_name);
  INSERT INTO app.role_permission (role_id, permission) SELECT DISTINCT role_uuid, unnest(permissions);
  PERFORM app.write_audit('roles', 'role', false, NULL,
    ARRAY[ROW(ws, NULL, role_uuid, NULL, new_name, NULL, NULL)::app.audit_object],
    NULL,
    app.audit_role_state(new_name, app.role_permissions(role_uuid)));
  RETURN 'created';
END;
$function$;

CREATE OR REPLACE FUNCTION app.change_role(ws uuid, role_uuid uuid, expected integer, new_name text, permissions text[])
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  target app.role;
  before text[];
  added text[];
  removed text[];
  refusal text;
  gone record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('workspace-members:' || ws::text, 0));
  IF NOT app.may_manage_roles(ws) THEN
    RETURN 'forbidden';
  END IF;
  SELECT * INTO target FROM app.role r WHERE r.id = role_uuid AND (r.workspace_id IS NULL OR r.workspace_id = ws);
  IF NOT FOUND THEN
    RETURN 'not_found';
  ELSIF target.workspace_id IS NULL THEN
    RETURN 'predefined';
  ELSIF target.version IS DISTINCT FROM expected THEN
    RETURN 'version_conflict';
  END IF;
  PERFORM app.lock_role(role_uuid);
  before := app.role_permissions(role_uuid);
  added := ARRAY(SELECT unnest(permissions) EXCEPT SELECT unnest(before));
  removed := ARRAY(SELECT unnest(before) EXCEPT SELECT unnest(permissions));
  refusal := app.role_refusal(ws, target.level, role_uuid, new_name, permissions);
  IF refusal IS NOT NULL THEN
    RETURN refusal;
  ELSIF target.level = 'workspace' AND NOT app.holds_all(ws, before) THEN
    RETURN 'permission_not_held';
  ELSIF NOT app.may_give_where_used(role_uuid, added) THEN
    RETURN 'permission_not_held_where_used';
  END IF;

  DELETE FROM app.role_permission rp WHERE rp.role_id = role_uuid AND rp.permission = ANY (removed);
  INSERT INTO app.role_permission (role_id, permission) SELECT role_uuid, unnest(added);
  PERFORM app.keep_managers_of_role(role_uuid, ws, removed);
  IF 'project.edit' = ANY (removed) THEN
    FOR gone IN
      SELECT u.user_id, array_agg(u.place_id) AS places
        FROM (SELECT pm.user_id, pm.place_id FROM app.place_member pm WHERE pm.role_id = role_uuid
              UNION
              SELECT gm.user_id, pg.place_id
                FROM app.place_group pg JOIN app.account_group_member gm ON gm.group_id = pg.group_id
               WHERE pg.role_id = role_uuid) u
       -- No group has the id of a role, so none of the other ways is left out.
       WHERE NOT app.edits_place_otherwise(u.user_id, u.place_id, role_uuid)
       GROUP BY u.user_id ORDER BY u.user_id
    LOOP
      PERFORM app.release_place_tasks(gone.user_id, gone.places);
    END LOOP;
  END IF;
  IF 'personal.use' = ANY (removed) THEN
    PERFORM app.release_area(wm.user_id, ws, role_uuid)
       FROM (SELECT m.user_id FROM app.workspace_member m WHERE m.role_id = role_uuid ORDER BY m.user_id) wm;
  END IF;
  UPDATE app.role SET name = new_name, version = version + 1 WHERE id = role_uuid;

  IF cardinality(added) + cardinality(removed) > 0 THEN
    PERFORM pg_notify('buketz_access', ws::text);
    PERFORM app.append_change(ws, NULL, 'workspace_member', m.user_id, 'upsert', NULL, NULL)
       FROM (SELECT wm.user_id FROM app.workspace_member wm WHERE wm.role_id = role_uuid ORDER BY wm.user_id) m;
    PERFORM app.append_change(ws, m.place_id, m.kind || '_member', m.user_id, 'upsert', NULL, NULL)
       FROM (SELECT pm.place_id, pm.kind, pm.user_id FROM app.place_member pm
              WHERE pm.role_id = role_uuid ORDER BY pm.place_id, pm.user_id) m;
    PERFORM app.append_change(ws, g.place_id, g.kind || '_group', g.group_id, 'upsert', g.version, NULL)
       FROM (SELECT pg.place_id, pg.kind, pg.group_id, pg.version FROM app.place_group pg
              WHERE pg.role_id = role_uuid ORDER BY pg.place_id, pg.group_id) g;
  END IF;
  IF 'personal.use' = ANY (added || removed) THEN
    PERFORM app.record_area_use(ws, m.user_id)
       FROM (SELECT wm.user_id FROM app.workspace_member wm WHERE wm.role_id = role_uuid ORDER BY wm.user_id) m;
  END IF;
  IF target.name <> new_name OR cardinality(added) + cardinality(removed) > 0 THEN
    PERFORM app.write_audit('roles', 'role', false, NULL,
      ARRAY[ROW(ws, NULL, role_uuid, NULL, new_name, NULL, NULL)::app.audit_object],
      app.audit_role_state(target.name, before),
      app.audit_role_state(new_name, app.role_permissions(role_uuid)));
  END IF;
  RETURN 'changed';
END;
$function$;

CREATE OR REPLACE FUNCTION app.delete_role(ws uuid, role_uuid uuid, expected integer, replacement uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  target app.role;
  before text[];
  after text[] := app.role_permissions(replacement);
  managed boolean;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('workspace-members:' || ws::text, 0));
  IF NOT app.may_manage_roles(ws) THEN
    RETURN 'forbidden';
  END IF;
  SELECT * INTO target FROM app.role r WHERE r.id = role_uuid AND (r.workspace_id IS NULL OR r.workspace_id = ws);
  IF NOT FOUND THEN
    RETURN 'not_found';
  ELSIF target.workspace_id IS NULL THEN
    RETURN 'predefined';
  ELSIF target.version IS DISTINCT FROM expected THEN
    RETURN 'version_conflict';
  END IF;
  PERFORM app.lock_role(role_uuid);
  before := app.role_permissions(role_uuid);
  IF target.level = 'workspace' AND NOT app.holds_all(ws, before) THEN
    RETURN 'permission_not_held';
  END IF;
  IF replacement IS NULL THEN
    IF EXISTS (SELECT 1 FROM app.workspace_member m WHERE m.role_id = role_uuid)
       OR EXISTS (SELECT 1 FROM app.place_member m WHERE m.role_id = role_uuid)
       OR EXISTS (SELECT 1 FROM app.place_group g WHERE g.role_id = role_uuid)
       OR EXISTS (SELECT 1 FROM app.invitation i WHERE i.role_id = role_uuid AND i.accepted_at IS NULL) THEN
      RETURN 'role_in_use';
    END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM app.role r
                     WHERE r.id = replacement AND r.id <> role_uuid AND r.level = target.level
                       AND (r.workspace_id IS NULL OR r.workspace_id = ws)) THEN
    RETURN 'invalid_replacement';
  ELSIF (target.level = 'workspace' AND NOT app.holds_all(ws, after))
     OR (target.level = 'project' AND NOT app.may_give_where_used(
           role_uuid, ARRAY(SELECT unnest(after) EXCEPT SELECT unnest(before)))) THEN
    RETURN 'replacement_not_assignable';
  END IF;

  managed := 'members.manage' = ANY (before)
         AND EXISTS (SELECT 1 FROM app.workspace_member m WHERE m.role_id = role_uuid);
  -- What is left of the accepted ones serves nobody.
  DELETE FROM app.invitation i WHERE i.role_id = role_uuid AND i.accepted_at IS NOT NULL;
  UPDATE app.invitation SET role_id = replacement WHERE role_id = role_uuid;
  UPDATE app.workspace_member SET role_id = replacement WHERE role_id = role_uuid;
  UPDATE app.place_member SET role_id = replacement WHERE role_id = role_uuid;
  UPDATE app.place_group SET role_id = replacement WHERE role_id = role_uuid;
  IF managed AND NOT app.workspace_has_other_manager(ws, NULL) THEN
    RAISE EXCEPTION 'the last manager of the members stays'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'workspace_keeps_manager';
  END IF;
  DELETE FROM app.role WHERE id = role_uuid;
  PERFORM app.write_audit('roles', 'role', false, NULL,
    ARRAY[ROW(ws, NULL, role_uuid, NULL, target.name, NULL, NULL)::app.audit_object],
    app.audit_role_state(target.name, before),
    CASE WHEN replacement IS NOT NULL THEN jsonb_build_object('replacement', app.audit_role(replacement)) END);
  RETURN 'deleted';
END;
$function$;

-- ------------------------------------------------------------------------------------- groups

CREATE FUNCTION app.audit_group() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  its CONSTANT app.account_group := COALESCE(NEW, OLD);
BEGIN
  IF app.acting_account() IS NULL OR app.audit_closed(its.workspace_id) THEN
    RETURN NULL;
  END IF;
  PERFORM app.write_audit('groups', 'group', false, NULL,
    ARRAY[ROW(its.workspace_id, NULL, its.id, NULL, its.name, NULL, NULL)::app.audit_object],
    CASE WHEN TG_OP <> 'INSERT' THEN jsonb_build_object('name', OLD.name) END,
    CASE WHEN TG_OP <> 'DELETE' THEN jsonb_build_object('name', NEW.name) END);
  RETURN NULL;
END;
$$;
CREATE TRIGGER account_group_audit AFTER INSERT OR DELETE ON app.account_group
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_group();
CREATE TRIGGER account_group_audit_renamed AFTER UPDATE OF name ON app.account_group
  FOR EACH ROW WHEN (pg_trigger_depth() = 0 AND OLD.name <> NEW.name) EXECUTE FUNCTION app.audit_group();

CREATE FUNCTION app.audit_group_member() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  its CONSTANT app.account_group_member := COALESCE(NEW, OLD);
BEGIN
  IF app.acting_account() IS NULL OR app.audit_closed(its.workspace_id) THEN
    RETURN NULL;
  END IF;
  PERFORM app.write_audit('groups', 'group', false, NULL,
    ARRAY[ROW(its.workspace_id, NULL, its.group_id, NULL,
              (SELECT g.name FROM app.account_group g WHERE g.id = its.group_id), NULL, NULL)::app.audit_object],
    CASE WHEN TG_OP <> 'INSERT' THEN jsonb_build_object('lead', OLD.lead) END,
    CASE WHEN TG_OP <> 'DELETE' THEN jsonb_build_object('lead', NEW.lead) END,
    NULL, app.audit_holder(its.user_id, NULL, NULL));
  RETURN NULL;
END;
$$;
CREATE TRIGGER account_group_member_audit AFTER INSERT OR DELETE ON app.account_group_member
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_group_member();
CREATE TRIGGER account_group_member_audit_lead AFTER UPDATE OF lead ON app.account_group_member
  FOR EACH ROW WHEN (pg_trigger_depth() = 0 AND OLD.lead <> NEW.lead) EXECUTE FUNCTION app.audit_group_member();

-- ------------------------------------------------------------------------------------- access

-- The role of a person or group in a place. A new place has its first members as part of being created, as has one that
-- is handed to the team, see app.place_is_new.
CREATE FUNCTION app.audit_place_access() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  old_row CONSTANT jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
  new_row CONSTANT jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
  its     CONSTANT jsonb := COALESCE(new_row, old_row);
  place   CONSTANT uuid := its ->> 'place_id';
  ws      CONSTANT uuid := its ->> 'workspace_id';
  states  jsonb[] := ARRAY[]::jsonb[];
  state   jsonb;
BEGIN
  IF app.acting_account() IS NULL OR app.audit_closed(ws) OR app.place_is_new(place)
     OR TG_OP = 'UPDATE' AND NOT EXISTS (SELECT 1 FROM app.role r WHERE r.id = (old_row ->> 'role_id')::uuid) THEN
    RETURN NULL;
  END IF;
  FOREACH state IN ARRAY ARRAY[old_row, new_row] LOOP
    states := states || CASE WHEN state IS NOT NULL THEN
      jsonb_build_object('role', app.audit_role((state ->> 'role_id')::uuid))
        || CASE WHEN state ? 'responsible' THEN jsonb_build_object('responsible', state -> 'responsible') ELSE '{}' END
    END;
  END LOOP;
  PERFORM app.write_audit('access', its ->> 'kind', false, NULL,
    ARRAY[ROW(ws, ARRAY[place], place, NULL,
              (SELECT COALESCE(p.name, t.name, b.name) FROM app.place pl
                 LEFT JOIN app.project p ON p.id = pl.id
                 LEFT JOIN app.teamspace t ON t.id = pl.id
                 LEFT JOIN app.base b ON b.id = pl.id
                WHERE pl.id = place), NULL, NULL)::app.audit_object],
    states[1], states[2], NULL,
    app.audit_holder((its ->> 'user_id')::uuid, (its ->> 'group_id')::uuid, NULL));
  RETURN NULL;
END;
$$;
CREATE TRIGGER place_member_audit AFTER INSERT OR DELETE ON app.place_member
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_place_access();
CREATE CONSTRAINT TRIGGER place_member_audit_changed AFTER UPDATE ON app.place_member
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (pg_trigger_depth() = 0 AND OLD.role_id <> NEW.role_id)
  EXECUTE FUNCTION app.audit_place_access();
CREATE TRIGGER place_group_audit AFTER INSERT OR DELETE ON app.place_group
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_place_access();
-- Also the group that stops being responsible because another one becomes it, which a trigger does.
CREATE CONSTRAINT TRIGGER place_group_audit_changed AFTER UPDATE ON app.place_group
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (OLD.responsible AND NOT NEW.responsible
    OR pg_trigger_depth() = 0 AND (OLD.role_id, OLD.responsible) IS DISTINCT FROM (NEW.role_id, NEW.responsible))
  EXECUTE FUNCTION app.audit_place_access();

-- A single page that is shared, and who uses an app. Accepting an invitation only turns it into the account.
CREATE FUNCTION app.audit_given() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  old_row CONSTANT jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
  new_row CONSTANT jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
  its     CONSTANT jsonb := COALESCE(new_row, old_row);
  of_page CONSTANT boolean := TG_TABLE_NAME = 'page_share';
  place   CONSTANT uuid := its ->> CASE WHEN of_page THEN 'place_id' ELSE 'base_id' END;
  object  CONSTANT uuid := its ->> CASE WHEN of_page THEN 'page_id' ELSE 'app_id' END;
  ws      CONSTANT uuid := its ->> 'workspace_id';
  states  jsonb[] := ARRAY[]::jsonb[];
  state   jsonb;
BEGIN
  IF app.acting_account() IS NULL OR app.audit_closed(ws) OR app.place_is_new(place) THEN
    RETURN NULL;
  END IF;
  FOREACH state IN ARRAY ARRAY[old_row, new_row] LOOP
    states := states || CASE WHEN state IS NOT NULL THEN CASE WHEN of_page THEN
      jsonb_build_object('role', app.audit_role((state ->> 'role_id')::uuid), 'subpages', state -> 'subpages')
      ELSE jsonb_build_object('level', state -> 'level') END END;
  END LOOP;
  PERFORM app.write_audit('access', CASE WHEN of_page THEN 'page' ELSE 'app' END, false, NULL,
    ARRAY[ROW(ws, ARRAY[place], object, NULL,
              CASE WHEN of_page THEN (SELECT p.title FROM app.page p WHERE p.id = object)
                   ELSE (SELECT a.name FROM app.base_app a WHERE a.id = object) END,
              NULL, NULL)::app.audit_object],
    states[1], states[2], NULL,
    app.audit_holder((its ->> 'user_id')::uuid, (its ->> 'group_id')::uuid, (its ->> 'invitation_id')::uuid));
  RETURN NULL;
END;
$$;
CREATE TRIGGER page_share_audit AFTER INSERT OR DELETE ON app.page_share
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_given();
CREATE TRIGGER page_share_audit_changed AFTER UPDATE ON app.page_share
  FOR EACH ROW WHEN (pg_trigger_depth() = 0 AND (OLD.role_id, OLD.subpages) IS DISTINCT FROM (NEW.role_id, NEW.subpages))
  EXECUTE FUNCTION app.audit_given();
CREATE TRIGGER base_app_access_audit AFTER INSERT OR DELETE ON app.base_app_access
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_given();
CREATE TRIGGER base_app_access_audit_changed AFTER UPDATE ON app.base_app_access
  FOR EACH ROW WHEN (pg_trigger_depth() = 0 AND OLD.level <> NEW.level) EXECUTE FUNCTION app.audit_given();

-- Who may edit a restricted page or base. Deferred: that a list ends because the restriction does shows at the end, and
-- so does that the page or base is new and brings its list along.
CREATE FUNCTION app.audit_editor() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  its     CONSTANT jsonb := to_jsonb(COALESCE(NEW, OLD));
  of_page CONSTANT boolean := TG_TABLE_NAME = 'page_editor';
  object  CONSTANT uuid := its ->> CASE WHEN of_page THEN 'page_id' ELSE 'base_id' END;
  ws      CONSTANT uuid := its ->> 'workspace_id';
  place   uuid;
  title   text;
BEGIN
  IF app.acting_account() IS NULL OR app.audit_closed(ws) THEN
    RETURN NULL;
  END IF;
  IF of_page THEN
    SELECT p.place_id, p.title INTO place, title FROM app.page p
     WHERE p.id = object AND p.restricted AND p.created_at < transaction_timestamp();
  ELSE
    SELECT b.id, b.name INTO place, title FROM app.base b
     WHERE b.id = object AND b.restricted AND NOT app.place_is_new(b.id);
  END IF;
  IF place IS NULL THEN
    RETURN NULL;
  END IF;
  PERFORM app.write_audit('access', CASE WHEN of_page THEN 'page' ELSE 'base' END, false, NULL,
    ARRAY[ROW(ws, ARRAY[place], object, NULL, title, NULL, NULL)::app.audit_object],
    CASE WHEN TG_OP = 'DELETE' THEN '{"editor": true}'::jsonb END,
    CASE WHEN TG_OP = 'INSERT' THEN '{"editor": true}'::jsonb END,
    NULL, app.audit_holder((its ->> 'user_id')::uuid, (its ->> 'group_id')::uuid, NULL));
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER page_editor_audit AFTER INSERT OR DELETE ON app.page_editor
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_editor();
CREATE CONSTRAINT TRIGGER base_editor_audit AFTER INSERT OR DELETE ON app.base_editor
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION app.audit_editor();

-- ------------------------------------------------------------------------------------- reading

-- A deleted account is still named as such, a group keeps its name of then. An address is only for who may see the
-- invitations of the workspace, in person.
CREATE FUNCTION app.audit_subject_of(i app.audit_item) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET plan_cache_mode = auto
AS $$
BEGIN
  IF i.subject_account_id IS NOT NULL THEN
    RETURN COALESCE((
      SELECT jsonb_build_object('type', 'account', 'id', u.id, 'name', u.name, 'deleted', u.deleted_at IS NOT NULL)
        FROM app.auth_user u WHERE u.id = i.subject_account_id),
      jsonb_build_object('type', 'account', 'id', i.subject_account_id, 'name', 'Gelöschtes Konto', 'deleted', true));
  ELSIF i.subject_group_id IS NOT NULL THEN
    RETURN jsonb_build_object('type', 'group', 'id', i.subject_group_id, 'name', i.subject_name,
      'deleted', NOT EXISTS (SELECT 1 FROM app.account_group g WHERE g.id = i.subject_group_id));
  ELSIF i.address IS NOT NULL THEN
    RETURN jsonb_build_object('type', 'invitation', 'id', NULL, 'deleted', false, 'name',
      CASE WHEN app.acting_token() IS NULL AND app.has_workspace_permission(i.workspace_id, 'members.manage')
           THEN i.address END);
  END IF;
  RETURN NULL;
END;
$$;

-- As before, with whom it concerns.
CREATE OR REPLACE FUNCTION app.audit_content(e app.audit_entry, i app.audit_item, is_owner boolean, places uuid[]) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET plan_cache_mode = auto
AS $$
BEGIN
  RETURN (SELECT jsonb_build_object(
           'kind', e.object_kind, 'final', e.is_final,
           'at', to_char(e.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
           'hidden', NOT s.title,
           'gone', s.title AND (i.is_gone
             OR i.place_id IS NOT NULL AND NOT jsonb_path_exists(w.places, '$[*] ? (@.state != "gone")')),
           'id', CASE WHEN s.title THEN i.object_id END,
           'titleId', CASE WHEN s.title THEN i.title_id END,
           'title', CASE WHEN s.title THEN i.title END,
           'version', CASE WHEN s.title THEN i.number END,
           'contents', CASE WHEN s.title THEN i.contents END,
           'before', CASE WHEN s.title THEN app.audit_state(i.before, is_owner, audit_content.places) END,
           'after', CASE WHEN s.title THEN app.audit_state(i.after, is_owner, audit_content.places) END,
           'places', w.places,
           'subject', CASE WHEN s.title THEN app.audit_subject_of(i) END,
           'from', CASE WHEN e.action = 'moved' THEN app.audit_side(i.from_place_ids, is_owner, audit_content.places) END,
           'to', CASE WHEN e.action = 'moved' THEN app.audit_side(i.to_place_ids, is_owner, audit_content.places) END)
    FROM (SELECT app.audit_shows(is_owner, places, i.place_id, i.other_place_ids, i.is_gone) IS TRUE AS title) s
   CROSS JOIN LATERAL (
     -- Those that are hidden are left out without a word: one may be personal.
     SELECT COALESCE(jsonb_agg(app.audit_place(p.id, true) ORDER BY p.n), '[]') AS places
       FROM unnest(array_prepend(i.place_id, array_remove(i.other_place_ids, i.place_id))) WITH ORDINALITY p (id, n)
      WHERE p.id IS NOT NULL AND app.audit_shows(is_owner, places, p.id, NULL, false)) w);
END;
$$;

-- As before, and finds by the name of whom it concerns.
CREATE OR REPLACE FUNCTION app.read_audit_lines(
  ws uuid, of_actions text[], of_accounts uuid[], of_tokens uuid[], of_places uuid[], of_channels text[],
  since timestamptz, until timestamptz, search text, before_at timestamptz, before_id bigint, most integer
) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  -- By what is asked for: most conditions fall away.
  SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  pattern   CONSTANT text := app.audit_pattern(search);
  reader    record;
  -- Lines that go on into the time asked for, those with a task that is at one of the places as well, by filter and by
  -- name, and those with a title that is found.
  carried   uuid[];
  start     timestamptz := COALESCE(since, '-infinity');
  placed    uuid[];
  named     uuid[];
  hits      uuid[] := '{}';
  -- The titles are searched from the newest on, in steps that grow, until the lines with a hit fill the answer.
  step      integer := 2000;
  last_item bigint := 9223372036854775807;
  entries   bigint[];
  items     integer;
  -- No line that begins later has a hit that is not known yet.
  known_from timestamptz := '-infinity';
  chosen    bigint[];
  named_accounts uuid[];
  named_tokens   uuid[];
  named_places   uuid[];
  -- Lines that concern one of the accounts found by name.
  concerned      uuid[];
BEGIN
  IF NOT app.may_read_audit(ws) THEN
    RAISE EXCEPTION 'may not read the audit log' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO reader FROM app.audit_reader(ws);

  IF since IS NOT NULL THEN
    -- A line has something at least every ten minutes.
    carried := ARRAY(SELECT DISTINCT e.line_id FROM app.audit_entry e
                      WHERE e.workspace_id = ws AND e.at >= since AND e.at < since + interval '10 minutes'
                        AND e.at < COALESCE(until, 'infinity') AND NOT e.starts_line);
    start := LEAST(since, (SELECT min(e.at) FROM app.audit_entry e WHERE e.line_id = ANY (carried) AND e.starts_line));
  END IF;

  IF of_places IS NOT NULL THEN
    -- A hidden one is as good as one that does not exist.
    of_places := ARRAY(SELECT p.id FROM unnest(of_places) p (id)
                        WHERE app.audit_shows(reader.is_owner, reader.places, p.id, NULL, false));
    placed := ARRAY(SELECT DISTINCT e.line_id FROM app.audit_item i JOIN app.audit_entry e ON e.id = i.entry_id
                     WHERE i.workspace_id = ws AND i.other_place_ids && of_places);
  END IF;

  IF search IS NOT NULL THEN
    named_accounts := ARRAY(SELECT u.id FROM app.auth_user u WHERE lower(u.name) LIKE pattern);
    named_tokens := ARRAY(SELECT t.id FROM app.api_token t WHERE lower(t.name) LIKE pattern);
    named_places := ARRAY(
      SELECT n.id FROM (SELECT p.id, p.name FROM app.project p WHERE p.workspace_id = ws
                        UNION ALL SELECT t.id, t.name FROM app.teamspace t WHERE t.workspace_id = ws
                        UNION ALL SELECT b.id, b.name FROM app.base b WHERE b.workspace_id = ws) n
       WHERE lower(n.name) LIKE pattern AND app.audit_shows(reader.is_owner, reader.places, n.id, NULL, false)
         AND NOT EXISTS (SELECT 1 FROM app.trashed_place x WHERE x.place_id = n.id AND x.purge_started_at IS NOT NULL));
    named := ARRAY(SELECT DISTINCT e.line_id FROM app.audit_item i JOIN app.audit_entry e ON e.id = i.entry_id
                    WHERE i.workspace_id = ws AND i.other_place_ids && named_places);
    concerned := ARRAY(SELECT DISTINCT e.line_id FROM app.audit_item i JOIN app.audit_entry e ON e.id = i.entry_id
                        WHERE i.workspace_id = ws AND i.subject_account_id = ANY (named_accounts)
                          AND app.audit_shows(reader.is_owner, reader.places, i.place_id, i.other_place_ids, i.is_gone));
  END IF;

  LOOP
    IF search IS NOT NULL THEN
      SELECT array_agg(DISTINCT x.entry_id), min(x.id), count(*) INTO entries, last_item, items
        FROM (SELECT i.id, i.entry_id FROM app.audit_item i
               WHERE i.workspace_id = ws AND i.id < last_item AND i.search_title LIKE pattern
                 AND app.audit_shows(reader.is_owner, reader.places, i.place_id, i.other_place_ids, i.is_gone)
               ORDER BY i.id DESC LIMIT step) x;
      hits := hits || ARRAY(SELECT DISTINCT e.line_id FROM app.audit_entry e WHERE e.id = ANY (entries));
      -- Statements at the same time do not get their numbers in the order of their times.
      known_from := CASE WHEN items < step THEN '-infinity' ELSE (
        SELECT e.at + interval '1 minute' FROM app.audit_item i JOIN app.audit_entry e ON e.id = i.entry_id
         WHERE i.id = last_item) END;
      step := step * 10;
    END IF;
    chosen := ARRAY(
      SELECT h.id FROM app.audit_entry h
       WHERE h.workspace_id = ws AND h.starts_line
         AND h.at >= GREATEST(start, known_from) AND h.at < COALESCE(until, 'infinity')
         AND (h.at, h.id) < (COALESCE(before_at, 'infinity'), COALESCE(before_id, 0))
         AND (since IS NULL OR h.at >= since OR h.line_id = ANY (carried))
         AND (of_actions IS NULL OR h.action = ANY (of_actions))
         AND (of_channels IS NULL OR h.channel = ANY (of_channels))
         AND (num_nonnulls(of_accounts, of_tokens) = 0 OR h.account_id = ANY (of_accounts) OR h.token_id = ANY (of_tokens))
         AND (of_places IS NULL OR h.place_id = ANY (of_places) OR h.line_id = ANY (placed))
         AND (search IS NULL OR h.account_id = ANY (named_accounts) OR h.token_id = ANY (named_tokens)
           OR h.place_id = ANY (named_places) OR h.line_id = ANY (named) OR h.line_id = ANY (hits)
           OR h.line_id = ANY (concerned))
         AND h.id = (SELECT x.id FROM app.audit_entry x WHERE x.line_id = h.line_id ORDER BY x.id LIMIT 1)
       ORDER BY h.at DESC, h.id DESC LIMIT most);
    EXIT WHEN known_from = '-infinity' OR cardinality(chosen) = most;
  END LOOP;

  RETURN (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'cursor', jsonb_build_object('at', ((extract(epoch FROM h.at) * 1000000)::bigint)::text, 'id', h.id::text),
             'item', jsonb_build_object(
               'id', h.line_id, 'action', h.action, 'actor', app.audit_actor(h.entry, reader.is_owner, reader.places),
               'channel', h.channel, 'reason', h.reason,
               'place', app.audit_place(h.place_id,
                                        app.audit_shows(reader.is_owner, reader.places, h.place_id, NULL, false)),
               'startedAt', to_char(h.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'endedAt', to_char(n.ended_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'count', n.objects, 'kinds', n.kinds,
               'content', CASE WHEN n.objects = 1 THEN (
                 SELECT app.audit_content(h.entry, i, reader.is_owner, reader.places)
                   FROM app.audit_item i WHERE i.entry_id = h.id LIMIT 1) END))
             ORDER BY h.at DESC, h.id DESC), '[]')
      FROM (SELECT x.*, x AS entry FROM app.audit_entry x WHERE x.id = ANY (chosen)) h
     CROSS JOIN LATERAL (
       SELECT sum(k.objects) AS objects, max(k.ended_at) AS ended_at,
              jsonb_agg(jsonb_build_object('kind', k.object_kind, 'final', k.is_final, 'count', k.objects)
                        ORDER BY k.objects DESC, k.object_kind, k.is_final) AS kinds
         FROM (SELECT x.object_kind, x.is_final, sum(x.objects) AS objects, max(x.at) AS ended_at
                 FROM app.audit_entry x WHERE x.line_id = h.line_id GROUP BY x.object_kind, x.is_final) k) n);
END;
$$;

-- Not even for a table of one's own.
REVOKE EXECUTE ON FUNCTION app.audit_closed(uuid), app.audit_role(uuid), app.audit_role_state(text, text[]),
  app.audit_address(text), app.audit_holder(uuid, uuid, uuid), app.audit_address_taken(), app.audit_member(),
  app.audit_invitation(), app.audit_group(), app.audit_group_member(), app.audit_place_access(), app.audit_given(),
  app.audit_editor(), app.audit_subject_of(app.audit_item) FROM PUBLIC;
