-- As before, and also the groups that a page is shared with: their end records that their roles are gone before it
-- comes to the shares.
CREATE OR REPLACE FUNCTION app.lock_page_editor_groups(pages uuid[]) RETURNS void
  LANGUAGE sql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH RECURSIVE below (id) AS (
    SELECT unnest(pages)
    UNION
    SELECT c.id FROM below b JOIN app.page c ON c.parent_id = b.id OR c.restore_parent_id = b.id
  )
  SELECT 1 FROM app.account_group g
   WHERE g.id IN (SELECT e.group_id FROM app.page_editor e
                   WHERE e.page_id IN (
                     SELECT p.id FROM below b JOIN app.page p ON p.id = b.id WHERE p.restricted
                     UNION SELECT app.restricting_below(m.id) FROM unnest(pages) AS m (id))
                 UNION SELECT s.group_id FROM app.page_share s WHERE s.page_id IN (SELECT id FROM below))
   ORDER BY g.id FOR KEY SHARE
$$;

-- As before, and what names the account at pages comes before the sequence of a workspace is locked.
CREATE OR REPLACE FUNCTION app.delete_account_outside_bases(target uuid) RETURNS jsonb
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
  -- They end with the memberships, long after the sequence of a workspace is locked, which the end of a page waits for
  -- while it holds them. In the order in which a page takes them along.
  PERFORM 1 FROM app.page_share s WHERE s.user_id = target ORDER BY s.page_id FOR UPDATE;
  PERFORM 1 FROM app.page_editor e WHERE e.user_id = target ORDER BY e.page_id FOR UPDATE;
  PERFORM app.lock_assignee(target);
  PERFORM app.release_area(target, pe.workspace_id, NULL)
     FROM (SELECT p.workspace_id FROM app.personal p WHERE p.owner_id = target ORDER BY p.workspace_id) pe;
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
         OR EXISTS (SELECT 1 FROM app.field_value v WHERE v.task_id = t.id AND v.account_id = target
                       AND NOT app.is_hidden_value(v))));
  INSERT INTO app.task_history (task_id, workspace_id, field, old_value)
  SELECT t.id, t.workspace_id, 'assignee', to_jsonb(target)
    FROM app.task t WHERE t.assignee_id = target ORDER BY t.id;
  INSERT INTO app.task_history (task_id, workspace_id, field, old_value)
  SELECT v.task_id, v.workspace_id, 'customFields.' || v.definition_id, to_jsonb(target)
    FROM app.field_value v WHERE v.account_id = target AND v.task_id IS NOT NULL
     AND NOT app.is_hidden_value(v)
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
             FROM app.task t JOIN app.task_project tp ON tp.task_id = t.id AND tp.grants
            WHERE t.deleted_at IS NULL AND t.id = ANY (changed || released)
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
