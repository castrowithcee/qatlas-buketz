-- What becomes of a personal area when its owner leaves the workspace. It stays, closed for everybody, for
-- as long as the workspace says. Then the worker deletes it for good. Only an inspection still leads in.
--
-- Leaving is the end of the row in app.workspace_member, whoever ends it and on whatever way. A locked
-- account, another role and the loss of personal.use are none.

-- One row per area whose owner has left, until they are back or the area is gone.
CREATE TABLE app.personal_departure (
  area_id          uuid        NOT NULL PRIMARY KEY,
  workspace_id     uuid        NOT NULL,
  -- No foreign key: the account may go before the area does.
  member_id        uuid        NOT NULL,
  left_at          timestamptz NOT NULL DEFAULT now(),
  delete_at        timestamptz NOT NULL,
  -- When the owners of the workspace were told of delete_at. Nothing is deleted without that.
  warned_at        timestamptz,
  -- From then on nothing brings it back, see app.purge_area.
  purge_started_at timestamptz,
  FOREIGN KEY (area_id, workspace_id) REFERENCES app.personal (id, workspace_id) ON DELETE CASCADE,
  CHECK (delete_at > left_at),
  CHECK (purge_started_at IS NULL OR warned_at IS NOT NULL)
);
CREATE INDEX personal_departure_member_idx ON app.personal_departure (workspace_id, member_id);

REVOKE INSERT, UPDATE, DELETE ON app.personal_departure FROM buketz_app;
ALTER TABLE app.personal_departure ENABLE ROW LEVEL SECURITY;

-- The workspaces in which the acting account hears of members who left an area behind: as an owner, who
-- decides about the time, or with the right to inspect.
CREATE FUNCTION app.workspaces_with_departures() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT w.id FROM app.workspaces_in_person() w (id)
   WHERE app.has_workspace_permission(w.id, 'places.manage') OR app.has_workspace_permission(w.id, 'personal.inspect')
$$;
CREATE POLICY personal_departure_select ON app.personal_departure FOR SELECT
  USING (workspace_id IN (SELECT app.workspaces_with_departures()));
-- The worker acts for no account. All it reaches are areas whose time is over.
CREATE POLICY personal_departure_over_select ON app.personal_departure FOR SELECT
  USING ((SELECT app.acting_account()) IS NULL
         AND (purge_started_at IS NOT NULL OR (delete_at <= now() AND warned_at IS NOT NULL)));

-- The log -----------------------------------------------------------------------------------------------------

ALTER TABLE app.inspection_event
  -- Whose area it is about, for what happens to one after its owner has left.
  ADD COLUMN member_id uuid,
  DROP CONSTRAINT inspection_event_kind_check,
  ADD CONSTRAINT inspection_event_kind_check CHECK (kind IN ('requested', 'approved', 'declined', 'withdrawn',
    'opened', 'object_opened', 'copied', 'ended', 'rule_changed', 'rule_loosened', 'rule_kept',
    'departed', 'departure_extended', 'deletion_announced', 'returned', 'area_deleted')),
  DROP CONSTRAINT inspection_event_rule_check,
  ADD CONSTRAINT inspection_event_rule_check CHECK ((rule IS NOT NULL) = (kind LIKE 'rule\_%')
    AND (member_id IS NOT NULL) = (kind IN ('departed', 'departure_extended', 'deletion_announced', 'returned', 'area_deleted'))
    AND (inspection_id IS NOT NULL) = (rule IS NULL AND member_id IS NULL));

ALTER POLICY inspection_event_select ON app.inspection_event
  USING (CASE
    WHEN inspection_id IS NOT NULL THEN inspection_id IN (SELECT i.id FROM app.inspection i)
    WHEN member_id IS NOT NULL THEN workspace_id IN (SELECT app.workspaces_with_departures())
      OR (member_id = (SELECT app.acting_account()) AND workspace_id IN (SELECT app.workspaces_in_person()))
    ELSE workspace_id IN (SELECT app.workspaces_in_person()) END);

-- As before, and the member of an entry without an inspection.
CREATE OR REPLACE FUNCTION app.inspection_events_to_log(most integer) RETURNS TABLE (id uuid, entry jsonb)
  LANGUAGE sql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT e.id, jsonb_strip_nulls(jsonb_build_object(
           'eventId', e.id, 'event', e.kind, 'at', e.at, 'workspaceId', e.workspace_id,
           'inspectionId', e.inspection_id, 'accountId', e.account_id,
           'memberId', COALESCE(e.member_id, (SELECT i.member_id FROM app.inspection i WHERE i.id = e.inspection_id)),
           'objectKind', e.object_kind, 'objectId', e.object_id, 'targetId', e.target_id,
           'endReason', e.end_reason, 'rule', e.rule, 'oldValue', e.old_value, 'newValue', e.new_value,
           'appliesAt', e.applies_at))
    FROM app.inspection_event e
   WHERE e.logged_at IS NULL AND app.acting_account() IS NULL
   ORDER BY e.seq LIMIT most FOR UPDATE OF e SKIP LOCKED
$$;

-- Telling the owners -------------------------------------------------------------------------------------------

ALTER TABLE app.notification
  DROP CONSTRAINT notification_event_check,
  ADD CONSTRAINT notification_event_check CHECK (
    events <@ ARRAY['mention', 'assignment', 'comment', 'status', 'new_task', 'page_change', 'deadline_near',
                    'deadline_overdue', 'automation', 'inspection', 'inspection_rule', 'area_deletion']
    AND event = ANY (events)),
  DROP CONSTRAINT notification_inspection_check,
  ADD CONSTRAINT notification_inspection_check CHECK (
    (inspection_event_id IS NOT NULL) = (event IN ('inspection', 'inspection_rule', 'area_deletion')));
ALTER TABLE app.notification_setting
  DROP CONSTRAINT notification_setting_choice_check,
  ADD CONSTRAINT notification_setting_choice_check
    CHECK (event NOT IN ('inspection', 'inspection_rule', 'area_deletion'));

CREATE OR REPLACE FUNCTION app.tell_of_inspection(recipients uuid[], of_event uuid) RETURNS void
  LANGUAGE sql
  SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO app.notification (account_id, event, events, workspace_id, inspection_event_id, actor_id)
  SELECT u.id, k.event, ARRAY[k.event], e.workspace_id, e.id,
         -- Whoever is reminded of its own inspection does not read its own name.
         (SELECT a.id FROM app.auth_user a WHERE a.id = e.account_id AND NOT (e.kind = 'opened' AND a.id = u.id))
    FROM app.inspection_event e
   CROSS JOIN LATERAL (SELECT CASE WHEN e.inspection_id IS NOT NULL THEN 'inspection'
                                   WHEN e.member_id IS NOT NULL THEN 'area_deletion'
                                   ELSE 'inspection_rule' END) k (event)
    JOIN app.auth_user u ON u.id = ANY (recipients) AND u.deleted_at IS NULL
   WHERE e.id = of_event
   ORDER BY u.id
$$;

-- Tells all owners when the area will be deleted, a week before. Told too late, because no worker ran, it
-- stays for a whole week from now on.
CREATE FUNCTION app.announce_deletion(area uuid) RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  told app.personal_departure;
  noted uuid;
BEGIN
  UPDATE app.personal_departure d
     SET warned_at = now(),
         delete_at = CASE WHEN d.delete_at < now() + interval '7 days' - interval '1 hour' THEN now() + interval '7 days' ELSE d.delete_at END
   WHERE d.area_id = area AND d.warned_at IS NULL AND d.purge_started_at IS NULL
  RETURNING * INTO told;
  IF told.area_id IS NULL THEN
    RETURN;
  END IF;
  INSERT INTO app.inspection_event (workspace_id, kind, member_id, applies_at)
  VALUES (told.workspace_id, 'deletion_announced', told.member_id, told.delete_at) RETURNING id INTO noted;
  PERFORM app.tell_of_inspection(ARRAY(
    SELECT m.user_id FROM app.workspace_member m
     WHERE m.workspace_id = told.workspace_id AND app.role_has_permission(m.role_id, 'places.manage')), noted);
END;
$$;

CREATE FUNCTION app.tend_departures() RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ws uuid;
BEGIN
  PERFORM app.only_for_worker();
  FOR ws IN
    SELECT DISTINCT d.workspace_id FROM app.personal_departure d
     WHERE d.warned_at IS NULL AND d.delete_at <= now() + interval '7 days' ORDER BY 1
  LOOP
    -- As in app.tend_inspections.
    CONTINUE WHEN NOT pg_try_advisory_xact_lock(hashtextextended('workspace-members:' || ws::text, 0));
    PERFORM app.announce_deletion(d.area_id)
       FROM (SELECT x.area_id FROM app.personal_departure x
              WHERE x.workspace_id = ws AND x.warned_at IS NULL AND x.delete_at <= now() + interval '7 days'
              ORDER BY x.area_id) d;
  END LOOP;
END;
$$;

-- Leaving --------------------------------------------------------------------------------------------------------

-- As before, but a member who is just being removed gets no area any more, which nobody would ever delete:
-- whoever removes it holds the row and sees no area that is not committed yet.
CREATE OR REPLACE FUNCTION app.open_personal(ws uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  account CONSTANT uuid := app.acting_account();
  area uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.personal pe WHERE pe.workspace_id = ws AND pe.owner_id = account) THEN
    PERFORM 1 FROM app.workspace_member m WHERE m.workspace_id = ws AND m.user_id = account FOR KEY SHARE;
    IF app.has_workspace_permission(ws, 'personal.use')
       AND NOT EXISTS (SELECT 1 FROM app.api_token t WHERE t.id = app.acting_token() AND t.excludes_personal) THEN
      INSERT INTO app.personal (id, workspace_id, owner_id) VALUES (gen_random_uuid(), ws, account)
        ON CONFLICT (workspace_id, owner_id) DO NOTHING
      RETURNING id INTO area;
      IF area IS NOT NULL THEN
        PERFORM app.append_change(ws, area, 'personal', area, 'access_gained', NULL, account);
        RETURN area;
      END IF;
    END IF;
  END IF;
  SELECT pe.id INTO area FROM app.personal pe WHERE pe.workspace_id = ws AND pe.owner_id = account;
  RETURN CASE WHEN app.has_place_permission(area, 'project.view') THEN area END;
END;
$$;

-- What comes first when somebody leaves, before any change is told: the locks of everybody invited into the
-- area and its projects, and the end of the shares of single pages, whose invitations others may hold.
CREATE FUNCTION app.close_area(area uuid, member uuid) RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  account uuid;
BEGIN
  FOR account IN
    SELECT member
    UNION
    SELECT pm.user_id FROM app.place pl JOIN app.place_member pm ON pm.place_id = pl.id
     WHERE pl.id = area OR pl.area_id = area
     ORDER BY 1
  LOOP
    PERFORM app.lock_assignee(account);
  END LOOP;
  DELETE FROM app.page_share s USING app.place pl
   WHERE pl.id = s.place_id AND (pl.id = area OR pl.area_id = area);
END;
$$;

-- As before, and for whoever leaves it closes the area first. app.delete_account calls this before it changes
-- anything.
CREATE OR REPLACE FUNCTION app.release_area(owner uuid, ws uuid, role_after uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  projects uuid[];
  account uuid;
BEGIN
  IF app.role_has_permission(role_after, 'personal.use') THEN
    RETURN;
  END IF;
  IF role_after IS NULL THEN
    PERFORM app.close_area(pe.id, owner) FROM app.personal pe WHERE pe.owner_id = owner AND pe.workspace_id = ws;
  END IF;
  projects := ARRAY(
    SELECT pl.id FROM app.personal pe JOIN app.place pl ON pl.area_id = pe.id
     WHERE pe.owner_id = owner AND pe.workspace_id = ws ORDER BY pl.id);
  IF cardinality(projects) = 0 THEN
    RETURN;
  END IF;
  IF role_after IS NULL THEN
    PERFORM 1 FROM app.project p WHERE p.id = ANY (projects) AND p.lead_id = owner ORDER BY p.id FOR NO KEY UPDATE;
    UPDATE app.project p SET lead_id = NULL WHERE p.id = ANY (projects) AND p.lead_id = owner;
  END IF;
  FOR account IN
    SELECT owner UNION SELECT pm.user_id FROM app.place_member pm WHERE pm.place_id = ANY (projects) ORDER BY 1
  LOOP
    PERFORM app.lock_assignee(account);
    PERFORM app.release_place_tasks(account, projects);
  END LOOP;
END;
$$;

-- As before, and for everybody who leaves: what follows for their area waits for whoever deletes, extends or
-- inspects it at the same time.
CREATE OR REPLACE FUNCTION app.lock_inspector() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' OR app.role_has_permission(OLD.role_id, 'personal.inspect') THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('workspace-members:' || OLD.workspace_id::text, 0));
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

-- The time starts, and nobody but whoever inspects gets in any more. The invitations end for good, so nothing
-- of them comes back with the member.
CREATE FUNCTION app.leave_area(area uuid, member uuid) RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  begun app.personal_departure;
BEGIN
  INSERT INTO app.personal_departure (area_id, workspace_id, member_id, delete_at)
  SELECT pe.id, pe.workspace_id, member,
         now() + make_interval(days => app.inspection_rule(pe.workspace_id, 'departure_days')::integer)
    FROM app.personal pe WHERE pe.id = area
  ON CONFLICT (area_id) DO NOTHING
  RETURNING * INTO begun;
  IF begun.area_id IS NULL THEN
    RETURN;
  END IF;
  PERFORM app.close_area(area, member);
  DELETE FROM app.place_member pm USING app.place pl
   WHERE pl.id = pm.place_id AND (pl.id = area OR pl.area_id = area);
  INSERT INTO app.inspection_event (workspace_id, kind, account_id, member_id, applies_at)
  VALUES (begun.workspace_id, 'departed',
          -- Whoever deletes an account for the instance is nobody of the workspace.
          (SELECT m.user_id FROM app.workspace_member m
            WHERE m.workspace_id = begun.workspace_id AND m.user_id = app.acting_account()),
          member, begun.delete_at);
  IF begun.delete_at <= now() + interval '7 days' THEN
    PERFORM app.announce_deletion(area);
  END IF;
END;
$$;

CREATE FUNCTION app.begin_departure() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.workspace w WHERE w.id = OLD.workspace_id) THEN
    IF TG_TABLE_NAME = 'personal' THEN
      PERFORM app.leave_area(OLD.id, OLD.owner_id);
    ELSIF TG_WHEN = 'BEFORE' THEN
      PERFORM app.close_area(pe.id, OLD.user_id) FROM app.personal pe
        WHERE pe.workspace_id = OLD.workspace_id AND pe.owner_id = OLD.user_id;
    ELSE
      PERFORM app.leave_area(pe.id, OLD.user_id) FROM app.personal pe
        WHERE pe.workspace_id = OLD.workspace_id AND pe.owner_id = OLD.user_id;
    END IF;
  END IF;
  RETURN CASE WHEN TG_WHEN = 'BEFORE' THEN OLD END;
END;
$$;
-- By their names after the locks of the workspace and its places, and before what only concerns some roles.
CREATE TRIGGER workspace_member_area_close BEFORE DELETE ON app.workspace_member
  FOR EACH ROW EXECUTE FUNCTION app.begin_departure();
CREATE TRIGGER workspace_member_area_left AFTER DELETE ON app.workspace_member
  FOR EACH ROW EXECUTE FUNCTION app.begin_departure();
-- The row of an account that goes may be taken out of here before its memberships are.
CREATE TRIGGER personal_owner_gone AFTER UPDATE OF owner_id ON app.personal
  FOR EACH ROW WHEN (OLD.owner_id IS NOT NULL AND NEW.owner_id IS NULL) EXECUTE FUNCTION app.begin_departure();

-- Back in the workspace before the deletion has begun, the member has the area again, with the rights of the
-- new role. Whoever begins it holds the row, so one of both finds what the other did.
CREATE FUNCTION app.end_departure() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM app.personal_departure d
   WHERE d.workspace_id = NEW.workspace_id AND d.member_id = NEW.user_id AND d.purge_started_at IS NULL;
  IF FOUND THEN
    INSERT INTO app.inspection_event (workspace_id, kind, member_id) VALUES (NEW.workspace_id, 'returned', NEW.user_id);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER workspace_member_area_back AFTER INSERT ON app.workspace_member
  FOR EACH ROW EXECUTE FUNCTION app.end_departure();

-- The time ----------------------------------------------------------------------------------------------------------

ALTER TABLE app.inspection_setting
  DROP CONSTRAINT inspection_setting_value_check,
  ADD CONSTRAINT inspection_setting_value_check CHECK (CASE key
    WHEN 'access' THEN ARRAY[value, COALESCE(next_value, value)] <@ ARRAY['off', 'reason']
    WHEN 'second_person' THEN ARRAY[value, COALESCE(next_value, value)] <@ ARRAY['on', 'off']
    WHEN 'notify' THEN ARRAY[value, COALESCE(next_value, value)] <@ ARRAY['now', 'after_end']
    WHEN 'keep_months' THEN ARRAY[value, COALESCE(next_value, value)] <@ ARRAY['12', '24', '36', 'unlimited']
    WHEN 'notice' THEN char_length(value) <= 2000 AND next_value IS NULL
    -- For how long an area stays after its owner has left. Never waits.
    WHEN 'departure_days' THEN value IN ('7', '30', '60', '90') AND next_value IS NULL
    ELSE false END);

CREATE OR REPLACE FUNCTION app.inspection_rule(ws uuid, setting text) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE(
    (SELECT CASE WHEN s.next_at <= statement_timestamp() THEN s.next_value ELSE s.value END
       FROM app.inspection_setting s WHERE s.workspace_id = ws AND s.key = setting),
    CASE setting WHEN 'access' THEN 'reason' WHEN 'second_person' THEN 'off' WHEN 'notify' THEN 'now'
                 WHEN 'keep_months' THEN '24' WHEN 'notice' THEN '' WHEN 'departure_days' THEN '30' END)
$$;

-- As before, and the time for an area whose owner has left. It counts at once and nobody but the owners hears
-- of it.
CREATE OR REPLACE FUNCTION app.change_inspection_rule(ws uuid, setting text, new_value text) RETURNS text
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
  ELSIF setting = 'departure_days' THEN
    -- For whoever has left already the longer time counts. The owners are told again a week before.
    UPDATE app.personal_departure d
       SET delete_at = d.left_at + make_interval(days => new_value::integer), warned_at = NULL
     WHERE d.workspace_id = ws AND d.purge_started_at IS NULL
       AND d.left_at + make_interval(days => new_value::integer) > d.delete_at;
  END IF;
  RETURN outcome;
END;
$$;

-- An owner in person gives a single area more time, counted from when it would have been deleted. The second
-- factor is checked by the caller.
CREATE FUNCTION app.extend_departure(area uuid, days integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ws CONSTANT uuid := (SELECT d.workspace_id FROM app.personal_departure d WHERE d.area_id = area);
  later app.personal_departure;
BEGIN
  IF ws IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('workspace-members:' || ws::text, 0));
  END IF;
  IF ws IS NULL OR app.acting_token() IS NOT NULL OR NOT app.has_workspace_permission(ws, 'places.manage')
     OR NOT EXISTS (SELECT 1 FROM app.personal_departure d WHERE d.area_id = area) THEN
    RETURN jsonb_build_object('status', 'not_found');
  ELSIF days IS NULL OR days NOT IN (7, 30, 60, 90) THEN
    RETURN jsonb_build_object('status', 'invalid');
  END IF;
  UPDATE app.personal_departure d SET delete_at = d.delete_at + make_interval(days => days), warned_at = NULL
   WHERE d.area_id = area AND d.purge_started_at IS NULL
  RETURNING * INTO later;
  IF later.area_id IS NULL THEN
    RETURN jsonb_build_object('status', 'deleting');
  END IF;
  INSERT INTO app.inspection_event (workspace_id, kind, account_id, member_id, applies_at)
  VALUES (ws, 'departure_extended', app.acting_account(), later.member_id, later.delete_at);
  RETURN jsonb_build_object('status', 'extended', 'deletesAt', later.delete_at);
END;
$$;

-- When the area of the member would be deleted if the acting account removed the member now, null when there is
-- none. For a person who may do that, as this alone tells that there is one.
CREATE FUNCTION app.deletion_after_removal(ws uuid, member uuid) RETURNS timestamptz
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT now() + make_interval(days => app.inspection_rule(ws, 'departure_days')::integer)
    FROM app.workspace_member m
    JOIN app.personal pe ON pe.workspace_id = m.workspace_id AND pe.owner_id = m.user_id
   WHERE m.workspace_id = ws AND m.user_id = member
     AND app.acting_token() IS NULL AND app.may_change_holder(ws, m.role_id)
$$;

-- Inspections --------------------------------------------------------------------------------------------------------

-- As before, and the area of a member who has left, also after the end of the account, until its deletion begins.
CREATE OR REPLACE FUNCTION app.start_inspection(ws uuid, member uuid, why text, until timestamptz, approver uuid)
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
            WHERE pe.workspace_id = ws AND pe.owner_id = member
           UNION ALL
           SELECT d.area_id FROM app.personal_departure d
            WHERE d.workspace_id = ws AND d.member_id = member AND d.purge_started_at IS NULL);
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

-- As before, but only a member hears of it: whoever has left does not learn a reason from the workspace. Back
-- again, they are told by app.tend_inspections.
CREATE OR REPLACE FUNCTION app.tell_inspected_member(inspection uuid) RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  told uuid;
BEGIN
  UPDATE app.inspection i SET notified_at = clock_timestamp()
   WHERE i.id = inspection AND i.opened_at IS NOT NULL AND i.notified_at IS NULL
     AND EXISTS (SELECT 1 FROM app.workspace_member m WHERE m.workspace_id = i.workspace_id AND m.user_id = i.member_id)
  RETURNING i.member_id INTO told;
  IF told IS NOT NULL THEN
    PERFORM app.tell_of_inspection(ARRAY[told],
      (SELECT e.id FROM app.inspection_event e WHERE e.inspection_id = inspection AND e.kind = 'opened'));
    INSERT INTO app.job (type, payload) VALUES ('inspections.mail', jsonb_build_object('inspectionId', inspection));
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION app.inspection_mail(inspection uuid)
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
    JOIN app.workspace_member m ON m.workspace_id = i.workspace_id AND m.user_id = i.member_id
    JOIN app.auth_user u ON u.id = i.member_id AND u.locked_at IS NULL
   WHERE i.id = inspection AND i.notified_at IS NOT NULL AND app.acting_account() IS NULL
$$;

-- As before, and tells a member who is back of what was opened or ended while they were gone.
CREATE OR REPLACE FUNCTION app.tend_inspections() RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ws uuid;
  due app.inspection;
BEGIN
  PERFORM app.only_for_worker();
  FOR ws IN
    SELECT i.workspace_id FROM app.inspection i WHERE i.closed_at IS NULL
    UNION
    SELECT i.workspace_id FROM app.inspection i
      JOIN app.workspace_member m ON m.workspace_id = i.workspace_id AND m.user_id = i.member_id
     WHERE i.closed_at IS NOT NULL AND i.opened_at IS NOT NULL AND i.notified_at IS NULL
     ORDER BY 1
  LOOP
    -- Not the lock of the operations, which this could wait for behind the one of another workspace.
    CONTINUE WHEN NOT pg_try_advisory_xact_lock(hashtextextended('workspace-members:' || ws::text, 0));
    PERFORM app.end_lapsed_inspections(ws);
    PERFORM app.tell_inspected_member(u.id)
       FROM (SELECT i.id FROM app.inspection i
              WHERE i.workspace_id = ws AND i.opened_at IS NOT NULL AND i.notified_at IS NULL
                AND (i.closed_at IS NOT NULL OR i.notify = 'now')
              ORDER BY i.id) u;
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

-- Deleting for good -----------------------------------------------------------------------------------------------------

-- Deletes up to so many of the objects in the place and tells whether there were any. deleted_by is who deleted
-- the place, if somebody did. Everything about the locks and about who may do this is up to the callers,
-- app.purge_place and app.purge_area.
CREATE FUNCTION app.purge_place_content(p uuid, ws uuid, deleted_by uuid, most integer) RETURNS boolean
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  batch uuid[];
  shown uuid[];
  assignee record;
  released uuid[] := '{}';
BEGIN
  batch := ARRAY(SELECT tp.task_id FROM app.task_project tp WHERE tp.project_id = p LIMIT most);
  IF cardinality(batch) > 0 THEN
    -- Another project of a task may be deleted for good, or lose the task, at the same time: the last
    -- one takes the task along.
    PERFORM 1 FROM app.task t WHERE t.id = ANY (batch) ORDER BY t.id FOR UPDATE;
    DELETE FROM app.task t
     WHERE t.id = ANY (batch) AND NOT EXISTS (
       SELECT 1 FROM app.task_project o WHERE o.task_id = t.id AND o.project_id <> p);
    shown := ARRAY(SELECT DISTINCT tp.task_id FROM app.task_project tp
                    WHERE tp.task_id = ANY (batch) AND NOT tp.grants);
    -- As if whoever deleted the project took the tasks out of it: where it was the last one of the team, those in
    -- personal areas that this person does not see end with it, see app.set_task_grants.
    PERFORM set_config('buketz.acting_account', COALESCE(deleted_by::text, ''), true);
    DELETE FROM app.task_project tp WHERE tp.project_id = p AND tp.task_id = ANY (batch);
    PERFORM set_config('buketz.acting_account', '', true);
    DELETE FROM app.task t
     WHERE t.id = ANY (batch) AND NOT EXISTS (SELECT 1 FROM app.task_project o WHERE o.task_id = t.id);

    -- Nobody holds a task that they can edit nowhere any more.
    FOR assignee IN
      SELECT t.assignee_id AS id, array_agg(t.id ORDER BY t.id) AS tasks FROM app.task t
       WHERE t.id = ANY (batch) AND t.assignee_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM app.account_places_with_trash(t.assignee_id, 'project.edit') a
           JOIN app.task_project tp ON tp.project_id = a.place_id WHERE tp.task_id = t.id AND tp.grants)
       GROUP BY t.assignee_id ORDER BY t.assignee_id
    LOOP
      PERFORM app.release_tasks(assignee.id, assignee.tasks);
      released := released || assignee.tasks;
    END LOOP;
    PERFORM set_config('buketz.released_tasks', '', true);
    -- In a personal area alone now, so they are back there, and what they block or are part of notices it.
    shown := ARRAY(SELECT DISTINCT tp.task_id FROM app.task_project tp
                    WHERE tp.task_id = ANY (shown) AND tp.grants AND app.is_private_place(tp.project_id));
    PERFORM app.append_task_change(t.id, 'task', t.id, 'upsert', t.version)
       FROM (SELECT x.id, x.version FROM app.task x
              WHERE x.deleted_at IS NULL AND x.id IN (
                SELECT unnest(released || shown)
                UNION SELECT blocker_id FROM app.task_dependency WHERE task_id = ANY (shown)
                UNION SELECT task_id FROM app.task_dependency WHERE blocker_id = ANY (shown)
                UNION SELECT parent_id FROM app.task_parent WHERE task_id = ANY (shown)
                UNION SELECT task_id FROM app.task_parent WHERE parent_id = ANY (shown))
              ORDER BY x.id) t;
    RETURN true;
  END IF;

  IF EXISTS (SELECT 1 FROM app.page g WHERE g.place_id = p) THEN
    PERFORM app.lock_page_tree(ws);
    -- Those without a page below, so that every call finds some.
    DELETE FROM app.page g WHERE g.id IN (
      SELECT l.id FROM app.page l
       WHERE l.place_id = p AND NOT EXISTS (SELECT 1 FROM app.page c WHERE c.parent_id = l.id)
       LIMIT most);
    RETURN true;
  END IF;

  DELETE FROM app.board b WHERE b.id IN (SELECT x.id FROM app.board x WHERE x.place_id = p LIMIT most);
  IF FOUND THEN
    RETURN true;
  END IF;

  batch := ARRAY(SELECT f.id FROM app.file f WHERE f.place_id = p LIMIT most);
  IF cardinality(batch) > 0 THEN
    PERFORM 1 FROM app.file f WHERE f.id = ANY (batch) ORDER BY f.id FOR UPDATE;
    DELETE FROM app.file f WHERE f.id = ANY (batch);
    RETURN true;
  END IF;

  DELETE FROM app.base_entry b WHERE b.id IN (SELECT e.id FROM app.base_entry e WHERE e.base_id = p LIMIT most);
  IF FOUND THEN
    RETURN true;
  END IF;

  -- What only a project in a personal area knew of a task of the team, see app.is_hidden_value.
  DELETE FROM app.field_value v WHERE v.private_in IS NOT NULL AND v.private_in = ARRAY[p];
  UPDATE app.field_value v SET private_in = array_remove(v.private_in, p)
   WHERE v.private_in IS NOT NULL AND p = ANY (v.private_in);
  RETURN false;
END;
$$;

-- As before, with the contents deleted by the function above.
CREATE OR REPLACE FUNCTION app.purge_place(p uuid, most integer) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target app.trashed_place;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker deletes for good' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Whoever restores the place holds it too. Every statement below sees what they did.
  PERFORM app.lock_place_members(p);
  -- From the outside in, like app.lock_file_in_order.
  PERFORM app.lock_places(ARRAY[p]);
  SELECT x.* INTO target FROM app.trashed_place x
   WHERE x.place_id = p
     AND (x.purge_started_at IS NOT NULL OR app.trash_until(x.workspace_id, x.deleted_at) <= now());
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF target.purge_started_at IS NULL THEN
    UPDATE app.trashed_place x SET purge_started_at = now() WHERE x.place_id = p;
  END IF;

  IF app.purge_place_content(p, target.workspace_id, target.deleted_by, most) THEN
    RETURN true;
  END IF;
  EXECUTE format('DELETE FROM app.%I x WHERE x.id = $1', target.kind) USING p;
  RETURN false;
END;
$$;

-- The next step in deleting an area whose time is over: its projects one after the other, also those in the
-- trash, then what is in the area, at last itself. Tells whether there is more to do. The first step only takes
-- the area from its owner, who gets a new one from then on, and ends the inspections.
CREATE FUNCTION app.purge_area(area uuid, most integer) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ws CONSTANT uuid := (SELECT d.workspace_id FROM app.personal_departure d WHERE d.area_id = area);
  target app.personal_departure;
  project uuid;
BEGIN
  PERFORM app.only_for_worker();
  IF ws IS NULL THEN
    RETURN false;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('workspace-members:' || ws::text, 0));
  SELECT * INTO target FROM app.personal_departure d WHERE d.area_id = area FOR UPDATE;
  IF target.area_id IS NULL THEN
    RETURN false;
  END IF;
  IF target.purge_started_at IS NULL THEN
    IF target.delete_at > now() OR target.warned_at IS NULL OR EXISTS (
         SELECT 1 FROM app.workspace_member m JOIN app.personal pe ON pe.id = area
          WHERE m.workspace_id = ws AND m.user_id IN (target.member_id, pe.owner_id)) THEN
      RETURN false;
    -- Long over, although the worker looks every hour: none ran, or this is a backup that knows nothing of a
    -- return or of more time since. So the owners get the whole week again.
    ELSIF target.delete_at < now() - interval '6 hours' THEN
      UPDATE app.personal_departure d SET warned_at = NULL WHERE d.area_id = area;
      PERFORM app.announce_deletion(area);
      RETURN false;
    END IF;
    UPDATE app.personal_departure d SET purge_started_at = now() WHERE d.area_id = area;
    UPDATE app.personal pe SET owner_id = NULL WHERE pe.id = area;
    PERFORM app.close_inspection(i.id, 'ended', NULL, 'area_gone')
       FROM (SELECT x.id FROM app.inspection x WHERE x.area_id = area AND x.closed_at IS NULL ORDER BY x.id) i;
    RETURN true;
  END IF;

  project := (SELECT pl.id FROM app.place pl WHERE pl.area_id = area ORDER BY pl.id LIMIT 1);
  -- As in app.purge_place.
  PERFORM app.lock_place_members(COALESCE(project, area));
  PERFORM app.lock_places(ARRAY[COALESCE(project, area)]);
  IF app.purge_place_content(COALESCE(project, area), ws, NULL, most) THEN
    RETURN true;
  ELSIF project IS NOT NULL THEN
    DELETE FROM app.project p WHERE p.id = project;
    RETURN true;
  END IF;
  DELETE FROM app.personal pe WHERE pe.id = area;
  INSERT INTO app.inspection_event (workspace_id, kind, member_id) VALUES (ws, 'area_deleted', target.member_id);
  RETURN false;
END;
$$;

REVOKE EXECUTE ON FUNCTION app.announce_deletion(uuid), app.close_area(uuid, uuid), app.leave_area(uuid, uuid),
  app.purge_place_content(uuid, uuid, uuid, integer) FROM PUBLIC;

-- Areas whose owner has left before get the whole time from now on. An id that nobody has stands for an account
-- that is gone without a trace.
SELECT app.leave_area(pe.id, COALESCE(pe.owner_id, gen_random_uuid()))
  FROM app.personal pe
 WHERE NOT EXISTS (SELECT 1 FROM app.workspace_member m WHERE m.workspace_id = pe.workspace_id AND m.user_id = pe.owner_id)
 ORDER BY pe.id;
