-- Accounts across the whole instance: locking, resetting and deleting them, and the log of it.
--
-- A deleted account keeps its row without name, address and everything else that belongs to the
-- person, so that what it wrote keeps its author. It counts as locked, so a check for the lock
-- covers both. Better Auth ignores the extra columns.

ALTER TABLE app.auth_user
  ADD COLUMN locked_at       timestamptz,
  ADD COLUMN deleted_at      timestamptz,
  ADD COLUMN last_sign_in_at timestamptz,
  ADD CONSTRAINT auth_user_deleted_is_locked CHECK (deleted_at IS NULL OR locked_at IS NOT NULL);

UPDATE app.auth_user u SET last_sign_in_at = s.latest
  FROM (SELECT user_id, max(created_at) AS latest FROM app.auth_session GROUP BY user_id) s
 WHERE s.user_id = u.id;

-- Only the functions below lock and delete. Deleting the row would take field values and
-- memberships with it unnoticed.
REVOKE UPDATE, DELETE ON app.auth_user FROM buketz_app;
GRANT UPDATE (name, email, email_verified, image, updated_at, two_factor_enabled, last_sign_in_at)
  ON app.auth_user TO buketz_app;

-- The log. No foreign keys and no names: it shows an account as it is called now.
CREATE TABLE app.account_event (
  id         bigint      NOT NULL GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor_id   uuid        NOT NULL,
  target_id  uuid        NOT NULL,
  action     text        NOT NULL CHECK (action IN (
    'locked', 'unlocked', 'password_reset', 'second_factor_reset', 'deleted'))
);

-- An instance admin in person with a confirmed second factor, never a token.
CREATE FUNCTION app.is_account_admin() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.acting_token() IS NULL AND EXISTS (
    SELECT 1
      FROM app.instance_admin a
      JOIN app.auth_user u ON u.id = a.user_id
      JOIN app.auth_two_factor f ON f.user_id = a.user_id
     WHERE a.user_id = app.acting_account()
       AND u.locked_at IS NULL AND u.two_factor_enabled AND f.verified
  )
$$;

-- Read only for the runtime role: entries arise through the functions below.
REVOKE INSERT, UPDATE, DELETE ON app.account_event FROM buketz_app;
ALTER TABLE app.account_event ENABLE ROW LEVEL SECURITY;
CREATE POLICY account_event_select ON app.account_event FOR SELECT
  USING (app.is_account_admin());

-- The workspaces of any account, for the list of accounts. Their names come from app.workspace.
CREATE FUNCTION app.workspaces_of_account(account uuid) RETURNS uuid[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT ARRAY(SELECT m.workspace_id FROM app.workspace_member m
                WHERE m.user_id = account AND app.is_account_admin())
$$;

-- No session and no token for a locked account, no membership and no field value for a deleted one.
-- The lock on the account lets a row in only before or after locking and deleting it, not beside.
-- The first argument names the column of the account, the second refuses a locked one as well.
CREATE FUNCTION app.check_account_open() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  account uuid := to_jsonb(NEW) ->> TG_ARGV[0];
  state record;
BEGIN
  SELECT u.locked_at, u.deleted_at INTO state FROM app.auth_user u WHERE u.id = account FOR SHARE;
  IF state.deleted_at IS NOT NULL OR (TG_ARGV[1] = 'unlocked' AND state.locked_at IS NOT NULL) THEN
    RAISE EXCEPTION 'the account is locked or deleted'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'account_open';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER auth_session_account BEFORE INSERT ON app.auth_session
  FOR EACH ROW EXECUTE FUNCTION app.check_account_open('user_id', 'unlocked');
CREATE TRIGGER api_token_account BEFORE INSERT ON app.api_token
  FOR EACH ROW EXECUTE FUNCTION app.check_account_open('user_id', 'unlocked');
CREATE TRIGGER field_value_account BEFORE INSERT ON app.field_value
  FOR EACH ROW WHEN (NEW.account_id IS NOT NULL)
  EXECUTE FUNCTION app.check_account_open('account_id');
-- Also a new role, because locking has to know every place and workspace the account manages.
CREATE TRIGGER workspace_member_account BEFORE INSERT OR UPDATE OF role_id ON app.workspace_member
  FOR EACH ROW EXECUTE FUNCTION app.check_account_open('user_id');
CREATE TRIGGER place_member_account BEFORE INSERT OR UPDATE OF role_id ON app.place_member
  FOR EACH ROW EXECUTE FUNCTION app.check_account_open('user_id');

CREATE OR REPLACE FUNCTION app.find_api_token(hash text)
  RETURNS TABLE (user_id uuid, token_id uuid, read_only boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT t.user_id, t.id, t.read_only
    FROM app.api_token t
    JOIN app.auth_user u ON u.id = t.user_id
   WHERE t.token_hash = hash AND t.revoked_at IS NULL AND u.locked_at IS NULL
$$;

CREATE OR REPLACE FUNCTION app.claim_holds(t uuid, account uuid, token uuid, expires timestamptz)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT expires > now()
     AND EXISTS (SELECT 1 FROM app.task x WHERE x.id = t AND x.deleted_at IS NULL)
     AND EXISTS (SELECT 1 FROM app.auth_user u WHERE u.id = account AND u.locked_at IS NULL)
     AND EXISTS (
       SELECT 1
         FROM app.task_project tp
        WHERE tp.task_id = t
          AND app.account_has_place_permission(account, tp.project_id, 'project.edit')
          AND (token IS NULL OR EXISTS (
            SELECT 1 FROM app.api_token a
             WHERE a.id = token AND a.user_id = account AND a.revoked_at IS NULL AND NOT a.read_only
               AND (a.workspace_ids IS NULL
                 OR tp.workspace_id = ANY (a.workspace_ids)
                 OR tp.project_id = ANY (a.project_ids))))
     )
$$;

-- Who is left when an account goes, wherever somebody has to stay. A locked account does not count.
-- Every way that takes the right from somebody asks these, under the lock of the workspace or place.

CREATE FUNCTION app.workspace_has_other_manager(ws uuid, account uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.workspace_member m JOIN app.auth_user u ON u.id = m.user_id
     WHERE m.workspace_id = ws AND m.user_id IS DISTINCT FROM account AND u.locked_at IS NULL
       AND app.role_has_permission(m.role_id, 'members.manage')
  )
$$;

CREATE FUNCTION app.place_has_other_manager(p uuid, account uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.place_member m JOIN app.auth_user u ON u.id = m.user_id
     WHERE m.place_id = p AND m.user_id IS DISTINCT FROM account AND u.locked_at IS NULL
       AND app.role_has_permission(m.role_id, 'project.manage')
  )
$$;
REVOKE EXECUTE ON FUNCTION app.place_has_other_manager(uuid, uuid) FROM PUBLIC;

-- As before, but only managers that are not locked count.
CREATE OR REPLACE FUNCTION app.keep_place_manager() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.role_has_permission(OLD.role_id, 'project.manage')
     AND EXISTS (SELECT 1 FROM app.place WHERE id = OLD.place_id)
     AND EXISTS (SELECT 1 FROM app.workspace WHERE id = OLD.workspace_id) THEN
    IF TG_WHEN = 'BEFORE' THEN
      PERFORM app.lock_place_members(OLD.place_id);
    ELSIF NOT app.place_has_other_manager(OLD.place_id, NULL) THEN
      RAISE EXCEPTION 'the last manager of a place stays'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'place_keeps_manager';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

-- What keeps the account from being locked or deleted, null for nothing. Of places only the number
-- per workspace, because an instance admin must not learn what a workspace contains.
CREATE FUNCTION app.last_holder_of(account uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH held AS (
    SELECT EXISTS (SELECT 1 FROM app.instance_admin WHERE user_id = account)
           AND NOT EXISTS (
             SELECT 1 FROM app.instance_admin a JOIN app.auth_user u ON u.id = a.user_id
              WHERE a.user_id <> account AND u.locked_at IS NULL) AS instance,
           (SELECT jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name) ORDER BY lower(w.name), w.id)
              FROM app.workspace_member m JOIN app.workspace w ON w.id = m.workspace_id
             WHERE m.user_id = account AND app.role_has_permission(m.role_id, 'members.manage')
               AND NOT app.workspace_has_other_manager(m.workspace_id, account)) AS workspaces,
           (SELECT jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name, 'places', l.places)
                             ORDER BY lower(w.name), w.id)
              FROM (SELECT m.workspace_id, count(*) AS places FROM app.place_member m
                     WHERE m.user_id = account AND app.role_has_permission(m.role_id, 'project.manage')
                       AND NOT app.place_has_other_manager(m.place_id, account)
                     GROUP BY m.workspace_id) l
              JOIN app.workspace w ON w.id = l.workspace_id) AS places
  )
  SELECT jsonb_build_object(
           'status', 'last_holder',
           'instanceAdmin', instance,
           'workspaces', COALESCE(workspaces, '[]'),
           'places', COALESCE(places, '[]'))
    FROM held
   WHERE instance OR workspaces IS NOT NULL OR places IS NOT NULL
$$;
REVOKE EXECUTE ON FUNCTION app.last_holder_of(uuid) FROM PUBLIC;

-- The actions run one after the other, so that two instance admins cannot lock each other. The
-- table lock is the one src/lib/auth/bootstrap.ts takes.
CREATE FUNCTION app.begin_account_action() RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  LOCK TABLE app.instance_admin IN EXCLUSIVE MODE;
  IF NOT app.is_account_admin() THEN
    RAISE EXCEPTION 'only an instance admin manages accounts' USING ERRCODE = 'insufficient_privilege';
  END IF;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.begin_account_action() FROM PUBLIC;

-- The locks under which the last holders are counted: workspaces first, then places, each by id,
-- like the end of a workspace membership. The first is that of src/lib/workspaces/members.ts.
-- Returns what is locked.
CREATE FUNCTION app.lock_account_roles(account uuid) RETURNS uuid[]
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  workspaces uuid[] := ARRAY(
    SELECT m.workspace_id FROM app.workspace_member m WHERE m.user_id = account ORDER BY m.workspace_id);
  places uuid[];
  id uuid;
BEGIN
  FOREACH id IN ARRAY workspaces LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('workspace-members:' || id, 0));
  END LOOP;
  places := ARRAY(
    SELECT m.place_id FROM app.place_member m
     WHERE m.user_id = account AND app.role_has_permission(m.role_id, 'project.manage')
     ORDER BY m.place_id);
  FOREACH id IN ARRAY places LOOP
    PERFORM app.lock_place_members(id);
  END LOOP;
  RETURN workspaces || places;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.lock_account_roles(uuid) FROM PUBLIC;

-- Call with the account locked, when no further role can arise: one that did before that is not
-- covered by the locks. The operation then starts again.
CREATE FUNCTION app.check_account_roles(account uuid, locked uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.workspace_member m
              WHERE m.user_id = account AND m.workspace_id <> ALL (locked))
     OR EXISTS (SELECT 1 FROM app.place_member m
                 WHERE m.user_id = account AND app.role_has_permission(m.role_id, 'project.manage')
                   AND m.place_id <> ALL (locked)) THEN
    RAISE EXCEPTION 'could not serialize the change of an account' USING ERRCODE = 'serialization_failure';
  END IF;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.check_account_roles(uuid, uuid[]) FROM PUBLIC;

-- Sessions, reset links and started sign-ins.
CREATE FUNCTION app.end_account_sessions(account uuid) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
  DELETE FROM app.auth_session WHERE user_id = account;
  DELETE FROM app.auth_verification WHERE value = account::text;
$$;
REVOKE EXECUTE ON FUNCTION app.end_account_sessions(uuid) FROM PUBLIC;

-- The actions. Each checks who acts, writes the log and returns { status }.

CREATE FUNCTION app.lock_account(target uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  locked uuid[];
  state record;
  holder jsonb;
BEGIN
  PERFORM app.begin_account_action();
  locked := app.lock_account_roles(target);
  SELECT u.locked_at, u.deleted_at INTO state FROM app.auth_user u WHERE u.id = target FOR NO KEY UPDATE;
  IF NOT FOUND OR state.deleted_at IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'not_found');
  ELSIF state.locked_at IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'already_locked');
  END IF;
  PERFORM app.check_account_roles(target, locked);
  holder := app.last_holder_of(target);
  IF holder IS NOT NULL THEN
    RETURN holder;
  END IF;
  UPDATE app.auth_user SET locked_at = now(), updated_at = now() WHERE id = target;
  PERFORM app.end_account_sessions(target);
  UPDATE app.api_token SET revoked_at = now() WHERE user_id = target AND revoked_at IS NULL;
  INSERT INTO app.account_event (actor_id, target_id, action) VALUES (app.acting_account(), target, 'locked');
  -- Last, because it locks the sequences of the workspaces.
  PERFORM app.end_lapsed_claims();
  RETURN jsonb_build_object('status', 'locked');
END;
$$;

CREATE FUNCTION app.unlock_account(target uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  state record;
BEGIN
  PERFORM app.begin_account_action();
  SELECT u.locked_at, u.deleted_at INTO state FROM app.auth_user u WHERE u.id = target FOR NO KEY UPDATE;
  IF NOT FOUND OR state.deleted_at IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'not_found');
  ELSIF state.locked_at IS NULL THEN
    RETURN jsonb_build_object('status', 'not_locked');
  END IF;
  INSERT INTO app.account_event (actor_id, target_id, action) VALUES (app.acting_account(), target, 'unlocked');
  -- A claim that was being made while the account was locked must not come back to life.
  PERFORM app.end_lapsed_claims();
  UPDATE app.auth_user SET locked_at = NULL, updated_at = now() WHERE id = target;
  RETURN jsonb_build_object('status', 'unlocked');
END;
$$;

-- unusable_hash replaces the password, so that the old one no longer signs in until a new one is
-- set. No password at all would let an old invitation set one.
CREATE FUNCTION app.reset_account_password(target uuid, unusable_hash text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  state record;
BEGIN
  PERFORM app.begin_account_action();
  SELECT u.locked_at, u.deleted_at INTO state FROM app.auth_user u WHERE u.id = target FOR NO KEY UPDATE;
  IF NOT FOUND OR state.deleted_at IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'not_found');
  ELSIF state.locked_at IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'account_locked');
  END IF;
  UPDATE app.auth_account SET password = unusable_hash, updated_at = now()
   WHERE user_id = target AND password IS NOT NULL;
  PERFORM app.end_account_sessions(target);
  INSERT INTO app.account_event (actor_id, target_id, action)
    VALUES (app.acting_account(), target, 'password_reset');
  RETURN jsonb_build_object('status', 'reset');
END;
$$;

CREATE FUNCTION app.reset_account_second_factor(target uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  state record;
BEGIN
  PERFORM app.begin_account_action();
  SELECT u.two_factor_enabled, u.deleted_at INTO state FROM app.auth_user u WHERE u.id = target FOR NO KEY UPDATE;
  IF NOT FOUND OR state.deleted_at IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  DELETE FROM app.auth_two_factor WHERE user_id = target;
  IF NOT FOUND AND NOT COALESCE(state.two_factor_enabled, false) THEN
    RETURN jsonb_build_object('status', 'no_second_factor');
  END IF;
  UPDATE app.auth_user SET two_factor_enabled = false, updated_at = now() WHERE id = target;
  PERFORM app.end_account_sessions(target);
  INSERT INTO app.account_event (actor_id, target_id, action)
    VALUES (app.acting_account(), target, 'second_factor_reset');
  RETURN jsonb_build_object('status', 'reset');
END;
$$;

-- The name of a token goes with its account without being a change of the comment.
DROP TRIGGER task_comment_version ON app.task_comment;
CREATE TRIGGER task_comment_version BEFORE UPDATE ON app.task_comment
  FOR EACH ROW WHEN (OLD.token_name IS NOT DISTINCT FROM NEW.token_name AND OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION app.count_version();

-- The order of the locks is that of the other operations: workspaces, places, memberships,
-- app.lock_assignee, tasks, projects, the account and at last the sequences of the workspaces.
-- What appears between two of them is found once the account is locked, then the operation starts
-- again.
CREATE FUNCTION app.delete_account(target uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  gone_account CONSTANT text := 'Gelöschtes Konto';
  gone_token CONSTANT text := 'Gelöschtes Token';
  locked uuid[];
  person record;
  holder jsonb;
  tasks uuid[];
  projects uuid[];
  changed uuid[];
  released uuid[];
  workspaces uuid[];
  token_names text[];
  token_name_json text;
  stored record;
  answer text;
BEGIN
  PERFORM app.begin_account_action();
  SELECT u.name, u.email INTO person FROM app.auth_user u WHERE u.id = target AND u.deleted_at IS NULL;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  locked := app.lock_account_roles(target);
  holder := app.last_holder_of(target);
  IF holder IS NOT NULL THEN
    RETURN holder;
  END IF;
  PERFORM 1 FROM app.workspace_member m WHERE m.user_id = target ORDER BY m.workspace_id FOR UPDATE;
  PERFORM 1 FROM app.place_member m WHERE m.user_id = target ORDER BY m.place_id FOR UPDATE;
  PERFORM app.lock_assignee(target);
  tasks := ARRAY(
    SELECT t.id FROM app.task t
     WHERE t.id IN (SELECT a.id FROM app.task a WHERE a.assignee_id = target
                    UNION SELECT v.task_id FROM app.field_value v WHERE v.account_id = target
                    UNION SELECT d.id FROM app.task d
                           WHERE d.deleted_by = target AND d.deleted_token_name IS NOT NULL)
     ORDER BY t.id FOR NO KEY UPDATE OF t);
  projects := ARRAY(
    SELECT p.id FROM app.project p
     WHERE p.id IN (SELECT v.project_id FROM app.field_value v WHERE v.account_id = target)
     ORDER BY p.id FOR NO KEY UPDATE OF p);
  -- The lock of acceptInvitation in src/lib/invitations, which takes the account afterwards.
  PERFORM pg_advisory_xact_lock(hashtextextended('invitation:' || person.email, 0));
  PERFORM 1 FROM app.auth_user u WHERE u.id = target FOR UPDATE;
  PERFORM app.check_account_roles(target, locked);
  IF EXISTS (SELECT 1 FROM app.task t
              WHERE (t.assignee_id = target OR (t.deleted_by = target AND t.deleted_token_name IS NOT NULL))
                AND t.id <> ALL (tasks))
     OR EXISTS (SELECT 1 FROM app.field_value v
                 WHERE v.account_id = target
                   AND (v.task_id <> ALL (tasks) OR v.project_id <> ALL (projects))) THEN
    RAISE EXCEPTION 'could not serialize the change of an account' USING ERRCODE = 'serialization_failure';
  END IF;

  -- The way in.
  PERFORM app.end_account_sessions(target);
  DELETE FROM app.auth_account WHERE user_id = target;
  DELETE FROM app.auth_two_factor WHERE user_id = target;
  DELETE FROM app.instance_admin WHERE user_id = target;
  DELETE FROM app.invitation WHERE email = person.email;

  -- Answers that are kept for a repeated request: its own go, others name it.
  DELETE FROM app.idempotency_key WHERE account_id = target;
  token_names := ARRAY(SELECT DISTINCT to_json(a.name)::text FROM app.api_token a WHERE a.user_id = target);
  FOR stored IN
    SELECT k.account_id, k.token_id, k.key, k.response_body FROM app.idempotency_key k
     WHERE k.response_body LIKE '%' || target || '%'
     ORDER BY k.account_id, k.token_id, k.key FOR UPDATE
  LOOP
    answer := replace(stored.response_body,
      '"name":' || to_json(person.name)::text, '"name":' || to_json(gone_account)::text);
    FOREACH token_name_json IN ARRAY token_names LOOP
      answer := replace(answer,
        '"tokenName":' || token_name_json, '"tokenName":' || to_json(gone_token)::text);
    END LOOP;
    UPDATE app.idempotency_key k SET response_body = answer
     WHERE k.account_id = stored.account_id AND k.token_id IS NOT DISTINCT FROM stored.token_id
       AND k.key = stored.key;
  END LOOP;

  -- The rows of the tokens stay without their secret and name, and so do the entries that carry a
  -- copy of the name: only a name there tells that an agent acted and not the person.
  UPDATE app.api_token
     SET name = gone_token, token_hash = 'deleted:' || id, prefix = '', last_used_at = NULL,
         revoked_at = COALESCE(revoked_at, now())
   WHERE user_id = target;
  UPDATE app.task_comment SET token_name = gone_token WHERE created_by = target AND token_name IS NOT NULL;
  UPDATE app.task_history SET token_name = gone_token WHERE created_by = target AND token_name IS NOT NULL;
  UPDATE app.task_version SET token_name = gone_token WHERE created_by = target AND token_name IS NOT NULL;
  UPDATE app.task SET deleted_token_name = gone_token WHERE deleted_by = target AND deleted_token_name IS NOT NULL;

  -- What the account is named in: assigned tasks and fields, in the trash and in archived projects
  -- too. A project has no history.
  WITH gone AS (DELETE FROM app.task_claim c WHERE c.created_by = target RETURNING c.task_id)
  SELECT COALESCE(array_agg(g.task_id), '{}') INTO released FROM gone g;
  changed := ARRAY(
    SELECT t.id FROM app.task t
     WHERE t.id = ANY (tasks)
       AND (t.assignee_id = target
         OR EXISTS (SELECT 1 FROM app.field_value v WHERE v.task_id = t.id AND v.account_id = target)));
  INSERT INTO app.task_history (task_id, workspace_id, field, old_value)
  SELECT t.id, t.workspace_id, 'assignee', to_jsonb(target)
    FROM app.task t WHERE t.assignee_id = target ORDER BY t.id;
  INSERT INTO app.task_history (task_id, workspace_id, field, old_value)
  SELECT v.task_id, v.workspace_id, 'customFields.' || v.definition_id, to_jsonb(target)
    FROM app.field_value v WHERE v.account_id = target AND v.task_id IS NOT NULL
   ORDER BY v.task_id, v.definition_id;
  DELETE FROM app.field_value WHERE account_id = target;
  -- The new time also counts the version of a task that only lost a value.
  UPDATE app.task
     SET assignee_id = CASE WHEN assignee_id = target THEN NULL ELSE assignee_id END,
         updated_at = clock_timestamp()
   WHERE id = ANY (changed);
  UPDATE app.project SET version = version + 1 WHERE id = ANY (projects);

  -- Nothing waits for a lock from here on.
  workspaces := ARRAY(
    SELECT m.workspace_id FROM app.workspace_member m WHERE m.user_id = target
    UNION SELECT t.workspace_id FROM app.task t WHERE t.id = ANY (changed || released)
    UNION SELECT p.workspace_id FROM app.project p WHERE p.id = ANY (projects));
  PERFORM 1 FROM app.workspace w WHERE w.id = ANY (workspaces) ORDER BY w.id FOR KEY SHARE;
  INSERT INTO app.change_head AS h (workspace_id, last_seq)
  SELECT w.id, 0 FROM app.workspace w WHERE w.id = ANY (workspaces) ORDER BY w.id
  ON CONFLICT (workspace_id) DO UPDATE SET last_seq = h.last_seq;

  PERFORM app.append_change(e.workspace_id, e.project_id, 'task', e.id, 'upsert', e.version, NULL)
     FROM (SELECT t.workspace_id, tp.project_id, t.id, t.version
             FROM app.task t JOIN app.task_project tp ON tp.task_id = t.id
            WHERE t.id = ANY (changed || released) AND t.deleted_at IS NULL
            ORDER BY t.workspace_id, t.id, tp.project_id) e;
  PERFORM app.append_change(e.workspace_id, e.id, 'project', e.id, 'upsert', e.version, NULL)
     FROM (SELECT p.workspace_id, p.id, p.version FROM app.project p
            WHERE p.id = ANY (projects) ORDER BY p.workspace_id, p.id) e;
  -- Takes the memberships in the places with it. Triggers record both.
  DELETE FROM app.workspace_member WHERE user_id = target;

  -- No address, so nobody can invite or look up this one, and the former one is free again.
  UPDATE app.auth_user
     SET name = gone_account, email = 'deleted:' || id, email_verified = false, image = NULL,
         two_factor_enabled = false, last_sign_in_at = NULL, updated_at = now(),
         locked_at = COALESCE(locked_at, now()), deleted_at = now()
   WHERE id = target;
  INSERT INTO app.account_event (actor_id, target_id, action) VALUES (app.acting_account(), target, 'deleted');
  RETURN jsonb_build_object('status', 'deleted');
END;
$$;
