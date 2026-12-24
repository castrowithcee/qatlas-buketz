-- How an inspection begins and ends, whom Buketz tells of it, and what the worker does. The functions
-- without SECURITY DEFINER serve the others here: the runtime role gets nowhere with them.

-- Telling --------------------------------------------------------------------------------------------------

ALTER TABLE app.notification
  ADD COLUMN inspection_event_id uuid REFERENCES app.inspection_event (id) ON DELETE CASCADE,
  DROP CONSTRAINT notification_event_check,
  ADD CONSTRAINT notification_event_check CHECK (
    events <@ ARRAY['mention', 'assignment', 'comment', 'status', 'new_task', 'page_change', 'deadline_near',
                    'deadline_overdue', 'automation', 'inspection', 'inspection_rule']
    AND event = ANY (events)),
  ADD CONSTRAINT notification_inspection_check CHECK (
    (inspection_event_id IS NOT NULL) = (event IN ('inspection', 'inspection_rule')));
CREATE INDEX notification_inspection_event_id_idx ON app.notification (inspection_event_id)
  WHERE inspection_event_id IS NOT NULL;

CREATE POLICY notification_inspection_select ON app.notification FOR SELECT
  USING (account_id = (SELECT app.acting_account()) AND inspection_event_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM app.inspection_event e WHERE e.id = inspection_event_id OFFSET 0));
CREATE POLICY notification_inspection_update ON app.notification FOR UPDATE
  USING (account_id = (SELECT app.acting_account()) AND inspection_event_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM app.inspection_event e WHERE e.id = inspection_event_id OFFSET 0));

CREATE OR REPLACE FUNCTION app.notification_default(what text, OUT in_app boolean, OUT on_phone boolean)
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT true, what IN ('mention', 'assignment', 'deadline_near', 'automation', 'inspection')
$$;

-- Nobody turns these two off.
ALTER TABLE app.notification_setting ADD CONSTRAINT notification_setting_choice_check
  CHECK (event NOT IN ('inspection', 'inspection_rule'));

CREATE FUNCTION app.tell_of_inspection(recipients uuid[], of_event uuid) RETURNS void
  LANGUAGE sql
  SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO app.notification (account_id, event, events, workspace_id, inspection_event_id, actor_id)
  SELECT u.id, k.event, ARRAY[k.event], e.workspace_id, e.id,
         -- Whoever is reminded of its own inspection does not read its own name.
         (SELECT a.id FROM app.auth_user a WHERE a.id = e.account_id AND NOT (e.kind = 'opened' AND a.id = u.id))
    FROM app.inspection_event e
   CROSS JOIN LATERAL (SELECT CASE WHEN e.inspection_id IS NULL THEN 'inspection_rule' ELSE 'inspection' END) k (event)
    JOIN app.auth_user u ON u.id = ANY (recipients) AND u.deleted_at IS NULL
   WHERE e.id = of_event
   ORDER BY u.id
$$;

-- Tells the member, once. From then on the log shows it the inspection.
CREATE FUNCTION app.tell_inspected_member(inspection uuid) RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  told uuid;
BEGIN
  UPDATE app.inspection i SET notified_at = clock_timestamp()
   WHERE i.id = inspection AND i.opened_at IS NOT NULL AND i.notified_at IS NULL
  RETURNING i.member_id INTO told;
  IF told IS NOT NULL THEN
    PERFORM app.tell_of_inspection(ARRAY[told],
      (SELECT e.id FROM app.inspection_event e WHERE e.inspection_id = inspection AND e.kind = 'opened'));
    INSERT INTO app.job (type, payload) VALUES ('inspections.mail', jsonb_build_object('inspectionId', inspection));
  END IF;
END;
$$;

-- Everybody who has a personal area or may have one.
CREATE FUNCTION app.tell_of_rule(of_event uuid) RETURNS void
  LANGUAGE sql
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.tell_of_inspection(ARRAY(
    SELECT m.user_id FROM app.workspace_member m
     WHERE m.workspace_id = e.workspace_id
       AND (app.role_has_permission(m.role_id, 'personal.use') OR EXISTS (
         SELECT 1 FROM app.personal pe WHERE pe.workspace_id = m.workspace_id AND pe.owner_id = m.user_id))), e.id)
    FROM app.inspection_event e WHERE e.id = of_event
$$;

-- Workspaces that exist get the default like a loosened rule: nobody gets in before seven days are over.
INSERT INTO app.inspection_setting (workspace_id, key, value, next_value, next_at)
SELECT w.id, 'access', 'off', 'reason', now() + interval '7 days' FROM app.workspace w;
INSERT INTO app.inspection_event (workspace_id, kind, rule, old_value, new_value, applies_at)
SELECT s.workspace_id, 'rule_loosened', s.key, s.value, s.next_value, s.next_at FROM app.inspection_setting s;
SELECT app.tell_of_rule(e.id) FROM app.inspection_event e;

-- The end ----------------------------------------------------------------------------------------------------

CREATE FUNCTION app.close_inspection(inspection uuid, new_state text, by_account uuid, why text) RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  closed app.inspection;
BEGIN
  UPDATE app.inspection i SET state = new_state, closed_at = clock_timestamp()
   WHERE i.id = inspection AND i.closed_at IS NULL RETURNING * INTO closed;
  IF closed.id IS NULL THEN
    RETURN;
  END IF;
  INSERT INTO app.inspection_event (workspace_id, inspection_id, kind, account_id, end_reason)
  VALUES (closed.workspace_id, closed.id, new_state, by_account, why);
  PERFORM app.tell_inspected_member(closed.id);
END;
$$;

-- Ends for good what somebody lost the right to, in the same transaction as the loss, so that it does not
-- come back with the right.
CREATE FUNCTION app.end_lost_inspections() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.close_inspection(i.id, 'ended', NULL, app.inspection_right_missing(i.account_id, i.workspace_id))
     FROM (SELECT x.* FROM app.inspection x
            WHERE x.closed_at IS NULL AND app.inspection_right_missing(x.account_id, x.workspace_id) IS NOT NULL
              -- Its rows go with a deleted workspace.
              AND EXISTS (SELECT 1 FROM app.workspace w WHERE w.id = x.workspace_id)
            ORDER BY x.id) i;
  RETURN NULL;
END;
$$;
-- Before a loss, so that it waits for an inspection that begins at the same time and then ends it.
CREATE FUNCTION app.lock_inspector() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.role_has_permission(OLD.role_id, 'personal.inspect') THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('workspace-members:' || OLD.workspace_id::text, 0));
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
CREATE TRIGGER workspace_member_0_inspector_lock BEFORE UPDATE OR DELETE ON app.workspace_member
  FOR EACH ROW EXECUTE FUNCTION app.lock_inspector();
CREATE TRIGGER workspace_member_inspections AFTER UPDATE OR DELETE ON app.workspace_member
  FOR EACH STATEMENT EXECUTE FUNCTION app.end_lost_inspections();
CREATE TRIGGER role_inspections AFTER UPDATE ON app.role
  FOR EACH STATEMENT EXECUTE FUNCTION app.end_lost_inspections();
CREATE TRIGGER auth_user_inspections AFTER UPDATE OF locked_at ON app.auth_user
  FOR EACH STATEMENT EXECUTE FUNCTION app.end_lost_inspections();
CREATE TRIGGER instance_admin_inspections AFTER INSERT OR UPDATE ON app.instance_admin
  FOR EACH STATEMENT EXECUTE FUNCTION app.end_lost_inspections();

-- What has lapsed in a workspace. The caller holds its lock.
CREATE FUNCTION app.end_lapsed_inspections(ws uuid) RETURNS void
  LANGUAGE sql
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.close_inspection(i.id, 'ended', NULL, app.inspection_lapsed(i))
    FROM app.inspection i
   WHERE i.workspace_id = ws AND i.closed_at IS NULL AND app.inspection_lapsed(i) IS NOT NULL
   ORDER BY i.id
$$;

-- The rules ------------------------------------------------------------------------------------------------

CREATE FUNCTION app.loosens_inspection(setting text, before text, after text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE setting
    WHEN 'access' THEN after = 'reason'
    WHEN 'second_person' THEN after = 'off'
    WHEN 'notify' THEN after = 'after_end'
    WHEN 'keep_months' THEN COALESCE(NULLIF(after, 'unlimited')::integer < NULLIF(before, 'unlimited')::integer,
                                     before = 'unlimited')
    ELSE false END
$$;

-- Changes a rule: at once, or in seven days when it gets looser. The value that counts now takes a waiting
-- one back. The second factor is checked by the caller.
CREATE FUNCTION app.change_inspection_rule(ws uuid, setting text, new_value text) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  current_value text;
  waiting text;
  noted uuid;
  told uuid;
  outcome text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('workspace-members:' || ws::text, 0));
  IF app.acting_token() IS NOT NULL OR NOT app.has_workspace_permission(ws, 'places.manage') THEN
    RETURN 'forbidden';
  END IF;
  current_value := app.inspection_rule(ws, setting);
  waiting := (SELECT s.next_value FROM app.inspection_setting s
               WHERE s.workspace_id = ws AND s.key = setting AND s.next_at > statement_timestamp());
  IF COALESCE(waiting, current_value) = new_value THEN
    RETURN 'unchanged';
  ELSIF current_value = new_value THEN
    outcome := 'rule_kept';
  ELSIF app.loosens_inspection(setting, current_value, new_value) THEN
    outcome := 'rule_loosened';
  ELSE
    outcome := 'rule_changed';
  END IF;
  INSERT INTO app.inspection_setting AS s (workspace_id, key, value, next_value, next_at)
  VALUES (ws, setting, CASE outcome WHEN 'rule_loosened' THEN current_value ELSE new_value END,
          CASE outcome WHEN 'rule_loosened' THEN new_value END,
          CASE outcome WHEN 'rule_loosened' THEN now() + interval '7 days' END)
  ON CONFLICT (workspace_id, key) DO UPDATE
     SET value = excluded.value, next_value = excluded.next_value, next_at = excluded.next_at;
  -- The text that the workspace shows is not repeated in the log.
  INSERT INTO app.inspection_event (workspace_id, kind, account_id, rule, old_value, new_value, applies_at)
  VALUES (ws, outcome, app.acting_account(), setting,
          CASE WHEN setting <> 'notice' THEN CASE outcome WHEN 'rule_kept' THEN waiting ELSE current_value END END,
          CASE WHEN setting <> 'notice' THEN new_value END,
          CASE outcome WHEN 'rule_loosened' THEN now() + interval '7 days' END)
  RETURNING id INTO noted;
  IF outcome <> 'rule_changed' THEN
    PERFORM app.tell_of_rule(noted);
  ELSIF setting = 'access' THEN
    PERFORM app.end_lapsed_inspections(ws);
  ELSIF setting = 'notify' THEN
    -- What runs keeps its rules only when they get looser.
    FOR told IN
      UPDATE app.inspection i SET notify = 'now'
       WHERE i.workspace_id = ws AND i.closed_at IS NULL AND i.notify <> 'now' RETURNING i.id
    LOOP
      PERFORM app.tell_inspected_member(told);
    END LOOP;
  END IF;
  RETURN outcome;
END;
$$;

-- The operations ---------------------------------------------------------------------------------------------
-- Each answers with its outcome. A refusal has written nothing.

-- Why the acting account may not inspect in the workspace, null when it may.
CREATE FUNCTION app.inspection_refusal(ws uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN NOT app.is_workspace_member(ws) THEN 'not_found'
    WHEN app.acting_token() IS NOT NULL THEN 'forbidden'
    WHEN app.inspection_right_missing(app.acting_account(), ws) = 'instance_admin' THEN 'instance_admin'
    WHEN app.inspection_right_missing(app.acting_account(), ws) IS NOT NULL THEN 'forbidden'
    WHEN NOT EXISTS (SELECT 1 FROM app.auth_user u JOIN app.auth_two_factor f ON f.user_id = u.id
                      WHERE u.id = app.acting_account() AND u.two_factor_enabled AND f.verified) THEN 'totp_required'
  END
$$;

-- Who may agree to an inspection of the member that the account asks for.
CREATE FUNCTION app.possible_approvers(ws uuid, account uuid, member uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT m.user_id FROM app.workspace_member m
   WHERE m.workspace_id = ws AND m.user_id NOT IN (account, member)
     AND app.inspection_right_missing(m.user_id, ws) IS NULL
$$;

CREATE FUNCTION app.inspection_approvers(ws uuid, member uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p FROM app.possible_approvers(ws, app.acting_account(), member) p
   WHERE app.has_workspace_permission(ws, 'personal.inspect')
$$;

-- Keeps everything that decides about the right as it is until commit: appointing an instance admin and
-- locking an account wait for the first, changes of memberships and roles for the second.
CREATE FUNCTION app.hold_inspection_rights(ws uuid) RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  LOCK TABLE app.instance_admin IN SHARE MODE;
  PERFORM pg_advisory_xact_lock(hashtextextended('workspace-members:' || ws::text, 0));
END;
$$;

CREATE FUNCTION app.begin_inspection(inspection uuid) RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  begun app.inspection;
BEGIN
  UPDATE app.inspection i SET state = 'open', opened_at = clock_timestamp() WHERE i.id = inspection
  RETURNING * INTO begun;
  INSERT INTO app.inspection_event (workspace_id, inspection_id, kind, account_id)
  VALUES (begun.workspace_id, begun.id, 'opened', begun.account_id);
  IF begun.notify = 'now' THEN
    PERFORM app.tell_inspected_member(begun.id);
  END IF;
END;
$$;

-- Opens an inspection of the area of a member, or asks for it when the workspace wants a second person.
-- That there is no area is told like that there is no member.
CREATE FUNCTION app.start_inspection(ws uuid, member uuid, why text, until timestamptz, approver uuid)
  RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  account CONSTANT uuid := app.acting_account();
  refusal text;
  area uuid;
  running uuid;
  asks boolean;
  noted uuid;
  started uuid := gen_random_uuid();
BEGIN
  PERFORM app.hold_inspection_rights(ws);
  refusal := app.inspection_refusal(ws);
  IF refusal IS NOT NULL THEN
    RETURN jsonb_build_object('status', refusal);
  ELSIF app.inspection_rule(ws, 'access') <> 'reason' THEN
    RETURN jsonb_build_object('status', 'access_off');
  ELSIF member = account THEN
    RETURN jsonb_build_object('status', 'own_area');
  -- Nor one of characters that nobody sees.
  ELSIF why IS NULL OR char_length(why) > 2000
        OR regexp_replace(why, '[\s\u00a0\u00ad\u200b-\u200f\u2028-\u202f\u2060-\u2064\u3000\ufeff]', '', 'g') = '' THEN
    RETURN jsonb_build_object('status', 'invalid_reason');
  ELSIF until <= statement_timestamp() THEN
    RETURN jsonb_build_object('status', 'invalid_end');
  END IF;
  area := (SELECT pe.id FROM app.personal pe
             JOIN app.workspace_member m ON m.workspace_id = pe.workspace_id AND m.user_id = pe.owner_id
            WHERE pe.workspace_id = ws AND pe.owner_id = member);
  IF area IS NULL THEN
    RETURN jsonb_build_object('status', 'nothing_to_inspect');
  END IF;
  PERFORM app.end_lapsed_inspections(ws);
  running := (SELECT i.id FROM app.inspection i
               WHERE i.area_id = area AND i.account_id = account AND i.closed_at IS NULL);
  IF running IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'already_running', 'id', running);
  END IF;
  asks := app.inspection_rule(ws, 'second_person') = 'on';
  IF asks AND NOT EXISTS (SELECT 1 FROM app.possible_approvers(ws, account, member)) THEN
    RETURN jsonb_build_object('status', 'no_approver');
  ELSIF asks AND approver IS NOT NULL
        AND approver NOT IN (SELECT app.possible_approvers(ws, account, member)) THEN
    RETURN jsonb_build_object('status', 'invalid_approver');
  END IF;
  INSERT INTO app.inspection (id, workspace_id, area_id, member_id, account_id, reason, ends_at, state, approver_id, notify)
  VALUES (started, ws, area, member, account, btrim(why, E' \t\r\n'), until, 'requested',
          CASE WHEN asks THEN approver END, app.inspection_rule(ws, 'notify'));
  IF NOT asks THEN
    PERFORM app.begin_inspection(started);
    RETURN jsonb_build_object('status', 'open', 'id', started);
  END IF;
  INSERT INTO app.inspection_event (workspace_id, inspection_id, kind, account_id)
  VALUES (ws, started, 'requested', account) RETURNING id INTO noted;
  PERFORM app.tell_of_inspection(
    ARRAY(SELECT p FROM app.possible_approvers(ws, account, member) p WHERE approver IS NULL OR p = approver), noted);
  RETURN jsonb_build_object('status', 'requested', 'id', started);
END;
$$;

-- The answer of the second person: neither who asked nor the member, and the named one if there is one.
CREATE FUNCTION app.answer_inspection(inspection uuid, agree boolean) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  account CONSTANT uuid := app.acting_account();
  asked app.inspection;
  refusal text;
  noted uuid;
BEGIN
  SELECT * INTO asked FROM app.inspection i WHERE i.id = inspection;
  IF asked.id IS NULL THEN
    RETURN 'not_found';
  END IF;
  PERFORM app.hold_inspection_rights(asked.workspace_id);
  refusal := app.inspection_refusal(asked.workspace_id);
  IF refusal IS NOT NULL THEN
    -- Whether there is one is only for those who may know.
    RETURN CASE refusal WHEN 'forbidden' THEN 'not_found' ELSE refusal END;
  ELSIF account = asked.member_id AND asked.notified_at IS NULL THEN
    RETURN 'not_found';
  ELSIF account IN (asked.account_id, asked.member_id) OR account <> asked.approver_id THEN
    RETURN 'not_yours';
  END IF;
  PERFORM app.end_lapsed_inspections(asked.workspace_id);
  IF NOT EXISTS (SELECT 1 FROM app.inspection i WHERE i.id = inspection AND i.state = 'requested') THEN
    RETURN 'not_requested';
  END IF;
  UPDATE app.inspection i SET approver_id = account WHERE i.id = inspection;
  IF agree THEN
    INSERT INTO app.inspection_event (workspace_id, inspection_id, kind, account_id)
    VALUES (asked.workspace_id, inspection, 'approved', account) RETURNING id INTO noted;
    PERFORM app.begin_inspection(inspection);
  ELSE
    PERFORM app.close_inspection(inspection, 'declined', account, NULL);
    noted := (SELECT e.id FROM app.inspection_event e WHERE e.inspection_id = inspection AND e.kind = 'declined');
  END IF;
  PERFORM app.tell_of_inspection(ARRAY[asked.account_id], noted);
  RETURN CASE WHEN agree THEN 'open' ELSE 'declined' END;
END;
$$;

-- Ends an open one, for whoever opened it and everybody with the right, or takes back a request, for
-- whoever asked.
CREATE FUNCTION app.end_inspection(inspection uuid) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  account CONSTANT uuid := app.acting_account();
  found app.inspection;
BEGIN
  SELECT * INTO found FROM app.inspection i WHERE i.id = inspection;
  IF found.id IS NULL OR NOT app.has_workspace_permission(found.workspace_id, 'personal.inspect')
     OR (account = found.member_id AND found.notified_at IS NULL) THEN
    RETURN 'not_found';
  END IF;
  PERFORM app.hold_inspection_rights(found.workspace_id);
  PERFORM app.end_lapsed_inspections(found.workspace_id);
  SELECT * INTO found FROM app.inspection i WHERE i.id = inspection FOR UPDATE;
  IF found.closed_at IS NOT NULL THEN
    RETURN 'already_closed';
  ELSIF found.state = 'open' THEN
    PERFORM app.close_inspection(inspection, 'ended', account,
                                 CASE WHEN account = found.account_id THEN 'by_account' ELSE 'by_other' END);
    RETURN 'ended';
  ELSIF account <> found.account_id THEN
    RETURN 'not_yours';
  END IF;
  PERFORM app.close_inspection(inspection, 'withdrawn', account, NULL);
  RETURN 'withdrawn';
END;
$$;

-- For the worker ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.only_for_worker() RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker does this' USING ERRCODE = 'insufficient_privilege';
  END IF;
END;
$$;

-- What time alone brings about: the end of an inspection, telling the member 30 days after the opening at
-- the latest, and reminding of one without an end every 30 days.
CREATE FUNCTION app.tend_inspections() RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ws uuid;
  due app.inspection;
BEGIN
  PERFORM app.only_for_worker();
  FOR ws IN SELECT DISTINCT i.workspace_id FROM app.inspection i WHERE i.closed_at IS NULL ORDER BY 1 LOOP
    -- Not the lock of the operations, which this could wait for behind the one of another workspace.
    CONTINUE WHEN NOT pg_try_advisory_xact_lock(hashtextextended('workspace-members:' || ws::text, 0));
    PERFORM app.end_lapsed_inspections(ws);
    FOR due IN
      SELECT * FROM app.inspection i WHERE i.workspace_id = ws AND i.state = 'open' ORDER BY i.id
    LOOP
      IF due.opened_at <= now() - interval '30 days' THEN
        PERFORM app.tell_inspected_member(due.id);
      END IF;
      IF due.ends_at IS NULL AND COALESCE(due.reminded_at, due.opened_at) <= now() - interval '30 days' THEN
        UPDATE app.inspection i SET reminded_at = now() WHERE i.id = due.id;
        PERFORM app.tell_of_inspection(ARRAY[due.account_id],
          (SELECT e.id FROM app.inspection_event e WHERE e.inspection_id = due.id AND e.kind = 'opened'));
      END IF;
    END LOOP;
  END LOOP;
END;
$$;

-- What the mail to the member says. Nothing once the account is locked or deleted.
CREATE FUNCTION app.inspection_mail(inspection uuid)
  RETURNS TABLE (email text, account text, workspace_id uuid, workspace text, reason text, opened_at timestamptz,
                 ends_at timestamptz, closed_at timestamptz, notice text, time_zone text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT u.email, COALESCE((SELECT a.name FROM app.auth_user a WHERE a.id = i.account_id), 'Gelöschtes Konto'),
         w.id, w.name, i.reason, i.opened_at, i.ends_at, i.closed_at, app.inspection_rule(i.workspace_id, 'notice'),
         (SELECT z.time_zone FROM app.account_time_zone z WHERE z.account_id = u.id)
    FROM app.inspection i
    JOIN app.workspace w ON w.id = i.workspace_id
    JOIN app.auth_user u ON u.id = i.member_id AND u.locked_at IS NULL
   WHERE i.id = inspection AND i.notified_at IS NOT NULL AND app.acting_account() IS NULL
$$;

-- The oldest entries that are not in the log of the worker yet. It writes them there and then says so in
-- the same transaction, so after a crash one may be there twice but none is missing.
CREATE FUNCTION app.inspection_events_to_log(most integer) RETURNS TABLE (id uuid, entry jsonb)
  LANGUAGE sql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT e.id, jsonb_strip_nulls(jsonb_build_object(
           'eventId', e.id, 'event', e.kind, 'at', e.at, 'workspaceId', e.workspace_id,
           'inspectionId', e.inspection_id, 'accountId', e.account_id,
           'memberId', (SELECT i.member_id FROM app.inspection i WHERE i.id = e.inspection_id),
           'objectKind', e.object_kind, 'objectId', e.object_id, 'targetId', e.target_id,
           'endReason', e.end_reason, 'rule', e.rule, 'oldValue', e.old_value, 'newValue', e.new_value,
           'appliesAt', e.applies_at))
    FROM app.inspection_event e
   WHERE e.logged_at IS NULL AND app.acting_account() IS NULL
   ORDER BY e.seq LIMIT most FOR UPDATE OF e SKIP LOCKED
$$;

CREATE FUNCTION app.inspection_events_logged(ids uuid[]) RETURNS void
  LANGUAGE sql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE app.inspection_event e SET logged_at = clock_timestamp()
   WHERE e.id = ANY (ids) AND e.logged_at IS NULL AND app.acting_account() IS NULL
$$;

-- Deletes what the workspace does not keep any longer, a closed inspection only as a whole.
CREATE FUNCTION app.purge_inspections() RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  w record;
BEGIN
  PERFORM app.only_for_worker();
  FOR w IN
    SELECT k.id, now() - make_interval(months => k.months::integer) AS before
      FROM (SELECT x.id, app.inspection_rule(x.id, 'keep_months') AS months
              FROM (SELECT DISTINCT e.workspace_id AS id FROM app.inspection_event e) x) k
     WHERE k.months <> 'unlimited'
  LOOP
    DELETE FROM app.inspection i
     WHERE i.workspace_id = w.id AND i.closed_at < w.before
       AND NOT EXISTS (SELECT 1 FROM app.inspection_event e WHERE e.inspection_id = i.id AND e.logged_at IS NULL);
    DELETE FROM app.inspection_event e
     WHERE e.workspace_id = w.id AND e.inspection_id IS NULL AND e.at < w.before AND e.logged_at IS NOT NULL;
  END LOOP;
END;
$$;
