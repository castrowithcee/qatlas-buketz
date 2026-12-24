-- Notifications about deadlines that come near or have passed. No trigger takes part: the worker asks
-- every minute what is due, app.tell_deadlines, and nobody acts.

-- Where an account is. chosen: set in the app, so that the browser does not replace it any more.
CREATE TABLE app.account_time_zone (
  account_id uuid    NOT NULL PRIMARY KEY REFERENCES app.auth_user (id) ON DELETE CASCADE,
  time_zone  text    NOT NULL,
  chosen     boolean NOT NULL
);
ALTER TABLE app.account_time_zone ENABLE ROW LEVEL SECURITY;
CREATE POLICY account_time_zone_own ON app.account_time_zone FOR ALL
  USING (account_id = (SELECT app.acting_account()));

-- What an account has been told, once for each value of a deadline, also when the notification is
-- long gone. deadline is the date or the instant in seconds.
CREATE TABLE app.deadline_told (
  task_id    uuid NOT NULL REFERENCES app.task (id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES app.auth_user (id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('tomorrow', 'hour', 'overdue')),
  deadline   text NOT NULL,
  PRIMARY KEY (task_id, account_id, kind, deadline)
);
CREATE INDEX deadline_told_account_id_idx ON app.deadline_told (account_id);
REVOKE ALL ON app.deadline_told FROM buketz_app;
ALTER TABLE app.deadline_told ENABLE ROW LEVEL SECURITY;

CREATE INDEX task_deadline_date_idx ON app.task (deadline_date)
  WHERE deadline_date IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX task_deadline_at_idx ON app.task (deadline_at)
  WHERE deadline_at IS NOT NULL AND deleted_at IS NULL;

-- A notification about deadlines belongs to a workspace and names its tasks in app.notification_task.
-- deadline_day is the day of the account on which the morning notification arose, null for the one an
-- hour before.
ALTER TABLE app.notification
  ADD COLUMN workspace_id uuid REFERENCES app.workspace (id) ON DELETE CASCADE,
  ADD COLUMN deadline_day date,
  DROP CONSTRAINT notification_object_check,
  DROP CONSTRAINT notification_event_check,
  ADD CONSTRAINT notification_object_check
    CHECK (num_nonnulls(task_id, page_id, project_id, workspace_id) = 1),
  ADD CONSTRAINT notification_event_check CHECK (
    events <@ ARRAY['mention', 'assignment', 'comment', 'status', 'new_task', 'page_change',
                    'deadline_near', 'deadline_overdue']
    AND event = ANY (events));
-- One unread notification per account, workspace and morning.
CREATE UNIQUE INDEX notification_deadline_idx ON app.notification (account_id, workspace_id, deadline_day)
  WHERE read_at IS NULL AND deadline_day IS NOT NULL;
CREATE INDEX notification_workspace_id_idx ON app.notification (workspace_id) WHERE workspace_id IS NOT NULL;

-- account_id repeats that of the notification: a policy that asked there would recurse.
CREATE TABLE app.notification_task (
  notification_id uuid NOT NULL REFERENCES app.notification (id) ON DELETE CASCADE,
  account_id      uuid NOT NULL,
  task_id         uuid NOT NULL REFERENCES app.task (id) ON DELETE CASCADE,
  kind            text NOT NULL CHECK (kind IN ('tomorrow', 'hour', 'overdue')),
  PRIMARY KEY (notification_id, task_id, kind)
);
CREATE INDEX notification_task_task_id_idx ON app.notification_task (task_id);
REVOKE INSERT, UPDATE, DELETE ON app.notification_task FROM buketz_app;
ALTER TABLE app.notification_task ENABLE ROW LEVEL SECURITY;
CREATE POLICY notification_task_own ON app.notification_task FOR SELECT
  USING (account_id = (SELECT app.acting_account()));

-- Exists only as long as the account sees one of its tasks. The policies of app.task apply inside.
CREATE POLICY notification_deadline_select ON app.notification FOR SELECT
  USING (account_id = (SELECT app.acting_account()) AND workspace_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM app.notification_task nt JOIN app.task t ON t.id = nt.task_id
                 WHERE nt.notification_id = notification.id AND t.deleted_at IS NULL OFFSET 0));
CREATE POLICY notification_deadline_update ON app.notification FOR UPDATE
  USING (account_id = (SELECT app.acting_account()) AND workspace_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM app.notification_task nt JOIN app.task t ON t.id = nt.task_id
                 WHERE nt.notification_id = notification.id AND t.deleted_at IS NULL OFFSET 0));

-- The row of a deleted account stays, so no cascade removes these.
CREATE FUNCTION app.remove_account_deadlines() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM app.deadline_told d WHERE d.account_id = NEW.id;
  DELETE FROM app.account_time_zone z WHERE z.account_id = NEW.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER auth_user_deadlines AFTER UPDATE OF deleted_at ON app.auth_user
  FOR EACH ROW WHEN (NEW.deleted_at IS NOT NULL) EXECUTE FUNCTION app.remove_account_deadlines();

-- A stored name that the database no longer knows must not stop everybody's notifications.
CREATE FUNCTION app.zone_or_default(zone text) RETURNS text
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF zone IS NOT NULL THEN
    PERFORM now() AT TIME ZONE zone;
    RETURN zone;
  END IF;
  RETURN 'Europe/Berlin';
EXCEPTION WHEN invalid_parameter_value THEN
  RETURN 'Europe/Berlin';
END;
$$;

-- Tells of every deadline that is due at this moment and has not been told, to whoever is responsible
-- for the task or watches it. The morning is 8 o'clock of the recipient:
--   tomorrow  from the morning of the day before, until that day ends
--   hour      from an hour before a deadline with a time, until it passes
--   overdue   from the first morning after the deadline, for three days
-- app.deadline_told decides between calls at the same time: only who inserts there notifies.
CREATE FUNCTION app.tell_deadlines(moment timestamptz) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  due   record;
  note  uuid;
  what  text;
  today CONSTANT date := (moment AT TIME ZONE 'UTC')::date;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker tells of this' USING ERRCODE = 'insufficient_privilege';
  END IF;

  FOR due IN
    -- The bounds only narrow by the indexes. They are wider than any time zone needs.
    WITH candidate AS (
      SELECT t.id, t.workspace_id, t.status_id, t.assignee_id, t.deadline_date, t.deadline_at
        FROM app.task t
       WHERE t.deadline_date BETWEEN today - 5 AND today + 2 AND t.deleted_at IS NULL
      UNION ALL
      SELECT t.id, t.workspace_id, t.status_id, t.assignee_id, t.deadline_date, t.deadline_at
        FROM app.task t
       WHERE t.deadline_at BETWEEN moment - interval '5 days' AND moment + interval '3 days'
         AND t.deleted_at IS NULL
    ), pending AS (
      SELECT c.* FROM candidate c
        JOIN app.task_status s ON s.id = c.status_id AND s.category = 'open'
    ), person AS (
      SELECT o.*, o.assignee_id AS account_id FROM pending o WHERE o.assignee_id IS NOT NULL
      UNION
      SELECT o.*, w.account_id FROM pending o
        JOIN app.watch w ON w.task_id = o.id AND w.state = 'watching'
    ), zoned AS (
      SELECT p.*, app.zone_or_default(z.time_zone) AS zone
        FROM person p LEFT JOIN app.account_time_zone z ON z.account_id = p.account_id
    ), wall AS (
      SELECT z.*, moment AT TIME ZONE z.zone AS now_there, z.deadline_at AT TIME ZONE z.zone AS due_there
        FROM zoned z
    ), timed AS (
      SELECT w.*,
             COALESCE(w.deadline_date, w.due_there::date) AS due_day,
             (CASE WHEN w.deadline_at IS NOT NULL AND w.due_there::time < time '08:00' THEN w.due_there::date
                   ELSE COALESCE(w.deadline_date, w.due_there::date) + 1 END + time '08:00')
               AT TIME ZONE w.zone AS overdue_from
        FROM wall w
    )
    SELECT t.id AS task_id, t.workspace_id, t.account_id, k.kind, t.now_there::date AS day,
           COALESCE(to_char(t.deadline_date, 'YYYY-MM-DD'), extract(epoch FROM t.deadline_at)::text)
             AS deadline
      FROM timed t
     CROSS JOIN LATERAL (VALUES
       ('tomorrow', t.now_there::date = t.due_day - 1 AND t.now_there::time >= time '08:00'),
       ('hour', t.deadline_at - interval '1 hour' <= moment AND moment < t.deadline_at),
       ('overdue', t.overdue_from <= moment AND moment < t.overdue_from + interval '3 days')
     ) AS k (kind, holds)
     WHERE k.holds
       AND NOT EXISTS (
         SELECT 1 FROM app.deadline_told d
          WHERE d.task_id = t.id AND d.account_id = t.account_id AND d.kind = k.kind
            AND d.deadline = COALESCE(to_char(t.deadline_date, 'YYYY-MM-DD'),
                                      extract(epoch FROM t.deadline_at)::text))
       AND EXISTS (SELECT 1 FROM app.auth_user u
                    WHERE u.id = t.account_id AND u.locked_at IS NULL AND u.deleted_at IS NULL)
       AND NOT EXISTS (SELECT 1 FROM app.watch m
                        WHERE m.account_id = t.account_id AND m.task_id = t.id AND m.state = 'muted')
       -- Seen in a project that is neither archived nor muted.
       AND EXISTS (
         SELECT 1 FROM app.task_project tp
           JOIN app.project g ON g.id = tp.project_id AND g.archived_at IS NULL
          WHERE tp.task_id = t.id
            AND app.account_has_place_permission(t.account_id, tp.project_id, 'project.view')
            AND NOT EXISTS (SELECT 1 FROM app.watch m
                             WHERE m.account_id = t.account_id AND m.project_id = tp.project_id
                               AND m.state = 'muted'))
     -- The same order in every call, so that two of them cannot deadlock.
     ORDER BY t.account_id, t.id, k.kind
  LOOP
    INSERT INTO app.deadline_told (task_id, account_id, kind, deadline)
    VALUES (due.task_id, due.account_id, due.kind, due.deadline)
    ON CONFLICT DO NOTHING;
    CONTINUE WHEN NOT FOUND;

    what := CASE WHEN due.kind = 'overdue' THEN 'deadline_overdue' ELSE 'deadline_near' END;
    -- A null day never conflicts, so the hour before stands for itself.
    INSERT INTO app.notification AS n
      (account_id, event, events, workspace_id, deadline_day, created_at)
    VALUES (due.account_id, what, ARRAY[what], due.workspace_id,
            CASE WHEN due.kind <> 'hour' THEN due.day END, moment)
    ON CONFLICT (account_id, workspace_id, deadline_day) WHERE read_at IS NULL AND deadline_day IS NOT NULL
    DO UPDATE SET
      count = n.count + 1,
      events = CASE WHEN excluded.event = ANY (n.events) THEN n.events ELSE n.events || excluded.event END,
      event = excluded.event,
      created_at = GREATEST(n.created_at, excluded.created_at)
    RETURNING n.id INTO note;
    INSERT INTO app.notification_task (notification_id, account_id, task_id, kind)
    VALUES (note, due.account_id, due.task_id, due.kind)
    ON CONFLICT DO NOTHING;
  END LOOP;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.zone_or_default(text), app.tell_deadlines(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.tell_deadlines(timestamptz) TO buketz_app;
