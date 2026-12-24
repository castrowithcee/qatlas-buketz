-- Looking into the personal area of a member who is out for long. Nobody gets in without an opened
-- inspection, and no reading goes without an entry in the log: the right in the place below counts only
-- with an entry that is already committed. The runtime role writes none of these tables, only the
-- functions here do, so each limit holds against plain SQL too.

INSERT INTO app.role_permission (role_id, permission)
SELECT r.id, 'personal.inspect' FROM app.role r WHERE r.workspace_id IS NULL AND r.key = 'owner';

-- The rules of a workspace. Without a row the default of app.inspection_rule counts. A loosened one
-- waits in next_value until next_at.
CREATE TABLE app.inspection_setting (
  workspace_id uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  key          text        NOT NULL,
  value        text        NOT NULL,
  next_value   text,
  next_at      timestamptz,
  PRIMARY KEY (workspace_id, key),
  CONSTRAINT inspection_setting_next_check CHECK ((next_value IS NULL) = (next_at IS NULL)),
  CONSTRAINT inspection_setting_value_check CHECK (CASE key
    WHEN 'access' THEN ARRAY[value, COALESCE(next_value, value)] <@ ARRAY['off', 'reason']
    WHEN 'second_person' THEN ARRAY[value, COALESCE(next_value, value)] <@ ARRAY['on', 'off']
    WHEN 'notify' THEN ARRAY[value, COALESCE(next_value, value)] <@ ARRAY['now', 'after_end']
    WHEN 'keep_months' THEN ARRAY[value, COALESCE(next_value, value)] <@ ARRAY['12', '24', '36', 'unlimited']
    WHEN 'notice' THEN char_length(value) <= 2000 AND next_value IS NULL
    ELSE false END)
);

-- Neither the area nor the accounts are foreign keys: what is written here outlives both.
CREATE TABLE app.inspection (
  id           uuid        NOT NULL PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  area_id      uuid        NOT NULL,
  member_id    uuid        NOT NULL,
  account_id   uuid        NOT NULL,
  reason       text        NOT NULL CHECK (btrim(reason) <> '' AND char_length(reason) <= 2000),
  -- Null: until it is ended.
  ends_at      timestamptz,
  state        text        NOT NULL CHECK (state IN ('requested', 'open', 'declined', 'withdrawn', 'ended')),
  -- Who is asked, null for anybody who may. After the answer who gave it.
  approver_id  uuid,
  -- When the member hears of it. Kept from the beginning, a stricter rule still applies.
  notify       text        NOT NULL CHECK (notify IN ('now', 'after_end')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  opened_at    timestamptz,
  closed_at    timestamptz,
  notified_at  timestamptz,
  reminded_at  timestamptz,
  CONSTRAINT inspection_closed_check CHECK ((closed_at IS NULL) = (state IN ('requested', 'open'))),
  CONSTRAINT inspection_opened_check CHECK (CASE state WHEN 'open' THEN opened_at IS NOT NULL
    WHEN 'ended' THEN true ELSE opened_at IS NULL END),
  CONSTRAINT inspection_other_check CHECK (account_id <> member_id AND approver_id <> ALL (ARRAY[account_id, member_id]))
);
CREATE UNIQUE INDEX inspection_running_idx ON app.inspection (area_id, account_id) WHERE closed_at IS NULL;
CREATE INDEX inspection_workspace_id_idx ON app.inspection (workspace_id, created_at DESC);
CREATE INDEX inspection_member_id_idx ON app.inspection (member_id);

CREATE TABLE app.inspection_event (
  id            uuid        NOT NULL PRIMARY KEY DEFAULT gen_random_uuid(),
  seq           bigint      NOT NULL GENERATED ALWAYS AS IDENTITY,
  at            timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- The transaction that wrote it, which could still take it back.
  written_in    xid8        NOT NULL DEFAULT pg_current_xact_id(),
  workspace_id  uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  -- Null for a changed rule.
  inspection_id uuid        REFERENCES app.inspection (id) ON DELETE CASCADE,
  kind          text        NOT NULL CHECK (kind IN ('requested', 'approved', 'declined', 'withdrawn', 'opened',
    'object_opened', 'copied', 'ended', 'rule_changed', 'rule_loosened', 'rule_kept')),
  -- Null for what happened by itself.
  account_id    uuid,
  object_kind   text        CHECK (object_kind IN ('area', 'project', 'page', 'task', 'board', 'file')),
  object_id     uuid,
  -- The place of the team that a copy went to.
  target_id     uuid,
  end_reason    text        CHECK (end_reason IN ('by_account', 'by_other', 'expired', 'setting_off', 'area_gone',
    'membership_ended', 'right_lost', 'instance_admin', 'account_locked')),
  rule          text,
  old_value     text,
  new_value     text,
  applies_at    timestamptz,
  -- When the worker wrote it to its log.
  logged_at     timestamptz,
  CONSTRAINT inspection_event_rule_check CHECK ((inspection_id IS NULL) = (kind LIKE 'rule\_%')
    AND (rule IS NULL) = (kind NOT LIKE 'rule\_%')),
  CONSTRAINT inspection_event_object_check CHECK ((kind IN ('object_opened', 'copied')) = (object_id IS NOT NULL)
    AND (object_id IS NULL) = (object_kind IS NULL) AND (kind = 'copied') = (target_id IS NOT NULL)),
  CONSTRAINT inspection_event_end_check CHECK ((kind = 'ended') = (end_reason IS NOT NULL))
);
CREATE INDEX inspection_event_workspace_id_idx ON app.inspection_event (workspace_id, seq DESC);
CREATE INDEX inspection_event_inspection_id_idx ON app.inspection_event (inspection_id, seq DESC);
CREATE INDEX inspection_event_unlogged_idx ON app.inspection_event (seq) WHERE logged_at IS NULL;

REVOKE INSERT, UPDATE, DELETE ON app.inspection_setting, app.inspection, app.inspection_event FROM buketz_app;
ALTER TABLE app.inspection_setting ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.inspection ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.inspection_event ENABLE ROW LEVEL SECURITY;

-- The right ------------------------------------------------------------------------------------------------

-- Why the account does not have the right in the workspace, null when it has. 'instance_admin' comes last:
-- nothing else stands in the way then.
CREATE FUNCTION app.inspection_right_missing(account uuid, ws uuid) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN NOT EXISTS (SELECT 1 FROM app.workspace_member m WHERE m.workspace_id = ws AND m.user_id = account)
      THEN 'membership_ended'
    WHEN NOT EXISTS (SELECT 1 FROM app.workspace_member m JOIN app.role_permission rp ON rp.role_id = m.role_id
                      WHERE m.workspace_id = ws AND m.user_id = account AND rp.permission = 'personal.inspect')
      THEN 'right_lost'
    WHEN EXISTS (SELECT 1 FROM app.auth_user u WHERE u.id = account AND u.locked_at IS NOT NULL)
      THEN 'account_locked'
    WHEN EXISTS (SELECT 1 FROM app.instance_admin a WHERE a.user_id = account) THEN 'instance_admin'
  END
$$;

-- As before, but nobody who runs the instance and no token holds personal.inspect.
CREATE OR REPLACE FUNCTION app.has_workspace_permission(ws uuid, perm text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM app.workspace_member m
    JOIN app.role_permission rp ON rp.role_id = m.role_id
    WHERE m.workspace_id = ws
      AND m.user_id = NULLIF(current_setting('buketz.acting_account', true), '')::uuid
      AND rp.permission = perm
  ) AND app.token_covers_workspace(ws)
    AND (perm <> 'personal.inspect' OR (app.acting_token() IS NULL
      AND app.inspection_right_missing(app.acting_account(), ws) IS NULL))
$$;

-- An owner who is an instance admin does not hold personal.inspect, but still makes others owners.
CREATE OR REPLACE FUNCTION app.may_assign_role(ws uuid, role_uuid uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.has_workspace_permission(ws, 'members.manage') AND NOT EXISTS (
    SELECT 1 FROM app.role_permission rp
     WHERE rp.role_id = role_uuid AND NOT app.has_workspace_permission(ws, rp.permission)
       AND NOT (rp.permission = 'personal.inspect' AND app.is_owner_role(role_uuid)))
$$;

-- As before with the same exception for a role that replaces another one: only the one of the owners has
-- places.manage.
CREATE OR REPLACE FUNCTION app.holds_all(ws uuid, permissions text[]) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM unnest(permissions) p
     WHERE NOT app.has_workspace_permission(ws, p)
       AND NOT (p = 'personal.inspect' AND 'places.manage' = ANY (permissions)))
$$;

-- The workspaces in which the acting account may look into personal areas.
CREATE FUNCTION app.workspaces_to_inspect() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT m.workspace_id FROM app.workspace_member m
   WHERE m.user_id = app.acting_account() AND app.acting_token() IS NULL
     AND app.inspection_right_missing(m.user_id, m.workspace_id) IS NULL
$$;

CREATE FUNCTION app.workspaces_in_person() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT m.workspace_id FROM app.workspace_member m
   WHERE m.user_id = app.acting_account() AND app.acting_token() IS NULL
$$;

CREATE POLICY inspection_setting_select ON app.inspection_setting FOR SELECT
  USING (workspace_id IN (SELECT app.workspaces_in_person()));
-- The member finds out when told, also one who has the right itself.
CREATE POLICY inspection_select ON app.inspection FOR SELECT
  USING (CASE WHEN member_id = (SELECT app.acting_account())
    THEN notified_at IS NOT NULL AND workspace_id IN (SELECT app.workspaces_in_person())
    ELSE workspace_id IN (SELECT app.workspaces_to_inspect()) END);
CREATE POLICY inspection_event_select ON app.inspection_event FOR SELECT
  USING (CASE WHEN inspection_id IS NULL THEN workspace_id IN (SELECT app.workspaces_in_person())
    ELSE inspection_id IN (SELECT i.id FROM app.inspection i) END);

-- The rules ------------------------------------------------------------------------------------------------

-- What counts at this moment.
CREATE FUNCTION app.inspection_rule(ws uuid, setting text) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE(
    (SELECT CASE WHEN s.next_at <= statement_timestamp() THEN s.next_value ELSE s.value END
       FROM app.inspection_setting s WHERE s.workspace_id = ws AND s.key = setting),
    CASE setting WHEN 'access' THEN 'reason' WHEN 'second_person' THEN 'off' WHEN 'notify' THEN 'now'
                 WHEN 'keep_months' THEN '24' WHEN 'notice' THEN '' END)
$$;

-- Access -----------------------------------------------------------------------------------------------------

-- Why an inspection is over although nobody has ended it, null while it goes on.
CREATE FUNCTION app.inspection_lapsed(i app.inspection) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN i.ends_at <= statement_timestamp() THEN 'expired'
    WHEN app.inspection_rule(i.workspace_id, 'access') <> 'reason' THEN 'setting_off'
    WHEN NOT EXISTS (SELECT 1 FROM app.personal pe WHERE pe.id = i.area_id) THEN 'area_gone'
    ELSE app.inspection_right_missing(i.account_id, i.workspace_id)
  END
$$;

-- The area and the projects in it that are not in the trash.
CREATE FUNCTION app.places_of_area(area uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT pl.id FROM app.place pl
   WHERE (pl.id = area OR pl.area_id = area) AND NOT app.is_place_trashed(pl.id)
$$;

-- What the acting account may read because of the entry in the log that the transaction names in
-- buketz.inspection_access (app.open_inspected_object). An entry of its own does not count, it would go
-- with a rollback. A transaction that can write gets nothing, so nothing changes in the area. An entry of
-- a single object reaches no further than the place that this is in.
CREATE FUNCTION app.inspected_places() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p.id
    FROM app.inspection_event e
    JOIN app.inspection i ON i.id = e.inspection_id
   CROSS JOIN LATERAL app.places_of_area(i.area_id) p (id)
   WHERE e.id = NULLIF(current_setting('buketz.inspection_access', true), '')::uuid
     AND current_setting('transaction_read_only') = 'on'
     AND app.acting_token() IS NULL
     AND e.kind = 'object_opened' AND e.at > statement_timestamp() - interval '10 minutes'
     AND e.written_in IS DISTINCT FROM pg_current_xact_id_if_assigned()
     AND e.account_id = app.acting_account() AND i.account_id = e.account_id
     AND i.state = 'open' AND app.inspection_lapsed(i) IS NULL
     AND CASE e.object_kind
           WHEN 'area' THEN true
           WHEN 'project' THEN p.id = e.object_id
           WHEN 'page' THEN p.id = (SELECT x.place_id FROM app.page x WHERE x.id = e.object_id)
           WHEN 'board' THEN p.id = (SELECT x.place_id FROM app.board x WHERE x.id = e.object_id)
           WHEN 'file' THEN p.id = (SELECT x.place_id FROM app.file x WHERE x.id = e.object_id)
           WHEN 'task' THEN EXISTS (SELECT 1 FROM app.task_project tp
                                     WHERE tp.task_id = e.object_id AND tp.project_id = p.id AND tp.grants)
           ELSE false END
     -- Whoever is invited there has the place already.
     AND NOT app.account_has_place_permission(e.account_id, p.id, 'project.view')
$$;

-- The three functions that every check of the acting account goes through. app.account_places stays as it
-- is: to everybody else, whoever inspects has no access to the area. Without the setting the second branch
-- is a filter that never runs.
CREATE OR REPLACE FUNCTION app.places_with_permission(perm text) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p.place_id
    FROM (SELECT DISTINCT a.place_id, a.workspace_id
            FROM app.account_places(app.acting_account(), perm) a) p
   WHERE (SELECT app.acting_token()) IS NULL
      OR EXISTS (SELECT 1 FROM app.acting_token_covers(p.place_id, p.workspace_id))
  UNION ALL
  SELECT i.id FROM app.inspected_places() i (id)
   WHERE perm = 'project.view' AND NULLIF(current_setting('buketz.inspection_access', true), '') IS NOT NULL
$$;

CREATE OR REPLACE FUNCTION app.has_place_permission(p uuid, perm text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.account_places(app.acting_account(), perm) a
     WHERE a.place_id = p
       AND ((SELECT app.acting_token()) IS NULL
         OR EXISTS (SELECT 1 FROM app.acting_token_covers(a.place_id, a.workspace_id))))
    OR (perm = 'project.view' AND NULLIF(current_setting('buketz.inspection_access', true), '') IS NOT NULL
      AND p IN (SELECT app.inspected_places()))
$$;

CREATE OR REPLACE FUNCTION app.has_place_permission_with_trash(p uuid, perm text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.account_places_with_trash(app.acting_account(), perm) a
     WHERE a.place_id = p
       AND ((SELECT app.acting_token()) IS NULL
         OR EXISTS (SELECT 1 FROM app.acting_token_covers(a.place_id, a.workspace_id))))
    -- Never one in the trash.
    OR (perm = 'project.view' AND NULLIF(current_setting('buketz.inspection_access', true), '') IS NOT NULL
      AND p IN (SELECT app.inspected_places()))
$$;

CREATE FUNCTION app.is_in_area(area uuid, what text, object uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE what
    WHEN 'area' THEN object = area
    WHEN 'project' THEN object <> area AND object IN (SELECT app.places_of_area(area))
    WHEN 'page' THEN EXISTS (SELECT 1 FROM app.page p WHERE p.id = object AND p.deleted_at IS NULL
                                AND p.place_id IN (SELECT app.places_of_area(area)))
    WHEN 'board' THEN EXISTS (SELECT 1 FROM app.board b WHERE b.id = object AND b.deleted_at IS NULL
                                AND b.place_id IN (SELECT app.places_of_area(area)))
    WHEN 'file' THEN EXISTS (SELECT 1 FROM app.file f WHERE f.id = object AND f.deleted_at IS NULL
                                AND f.place_id IN (SELECT app.places_of_area(area)))
    -- One of the team that an own project only shows is none of the area.
    WHEN 'task' THEN EXISTS (SELECT 1 FROM app.task t JOIN app.task_project tp ON tp.task_id = t.id AND tp.grants
                              WHERE t.id = object AND t.deleted_at IS NULL
                                AND tp.project_id IN (SELECT app.places_of_area(area)))
    ELSE false END
$$;

-- Writes the entry that lets the acting account read an object of the area, once it is committed. Null
-- without a running inspection of its own or when there is no such object. Opening the same one again
-- within five minutes gives the same entry, which then still lasts for five more.
CREATE FUNCTION app.open_inspected_object(inspection uuid, what text, object uuid) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  i app.inspection;
  entry uuid;
BEGIN
  SELECT * INTO i FROM app.inspection x
   WHERE x.id = inspection AND x.account_id = app.acting_account() AND x.state = 'open';
  IF i.id IS NULL OR app.acting_token() IS NOT NULL OR app.inspection_lapsed(i) IS NOT NULL
     OR app.is_in_area(i.area_id, what, object) IS NOT TRUE THEN
    RETURN NULL;
  END IF;
  SELECT e.id INTO entry FROM app.inspection_event e
   WHERE e.inspection_id = i.id AND e.kind = 'object_opened' AND e.object_kind = what AND e.object_id = object
     AND e.at > statement_timestamp() - interval '5 minutes'
   ORDER BY e.seq DESC LIMIT 1;
  IF entry IS NULL THEN
    INSERT INTO app.inspection_event (workspace_id, inspection_id, kind, account_id, object_kind, object_id)
    VALUES (i.workspace_id, i.id, 'object_opened', i.account_id, what, object) RETURNING id INTO entry;
  END IF;
  RETURN entry;
END;
$$;

-- Notes that the object of an entry was copied into a place of the team, in the transaction that writes
-- the copy. False when the acting account may not do that now.
CREATE FUNCTION app.record_inspected_copy(entry uuid, target uuid) RETURNS boolean
  LANGUAGE sql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH noted AS (
    INSERT INTO app.inspection_event (workspace_id, inspection_id, kind, account_id, object_kind, object_id, target_id)
    SELECT i.workspace_id, i.id, 'copied', i.account_id, e.object_kind, e.object_id, pl.id
      FROM app.inspection_event e
      JOIN app.inspection i ON i.id = e.inspection_id
      JOIN app.place pl ON pl.id = target AND pl.workspace_id = i.workspace_id
     WHERE e.id = entry AND e.kind = 'object_opened' AND e.at > statement_timestamp() - interval '10 minutes'
       AND i.account_id = app.acting_account() AND app.acting_token() IS NULL
       AND i.state = 'open' AND app.inspection_lapsed(i) IS NULL
       AND NOT app.is_private_place(pl.id) AND app.has_place_permission(pl.id, 'project.edit')
    RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM noted)
$$;
