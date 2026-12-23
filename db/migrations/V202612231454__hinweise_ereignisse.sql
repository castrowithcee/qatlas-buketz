-- Notifications about more than mentions: assignments, comments, changes of the status, new tasks in a
-- project and changes of a page. Whoever is responsible for something or watches it is told.
--
-- Triggers notice what happens and leave a job, nothing else. The worker finds out whom to tell and is
-- the only one to write such a notification. So a change locks no rows of others and costs the same,
-- however many people watch. Mentions still arise with their comment.

-- What an account wants to hear about, or not. Belongs to the account, nobody else learns of it.
CREATE TABLE app.watch (
  account_id uuid        NOT NULL REFERENCES app.auth_user (id) ON DELETE CASCADE,
  task_id    uuid        REFERENCES app.task (id) ON DELETE CASCADE,
  page_id    uuid        REFERENCES app.page (id) ON DELETE CASCADE,
  project_id uuid        REFERENCES app.project (id) ON DELETE CASCADE,
  state      text        NOT NULL CHECK (state IN ('watching', 'muted')),
  -- Nothing that happened before is told.
  since      timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (num_nonnulls(task_id, page_id, project_id) = 1)
);
CREATE UNIQUE INDEX watch_object_idx ON app.watch (account_id, COALESCE(task_id, page_id, project_id));
CREATE INDEX watch_task_id_idx ON app.watch (task_id) WHERE task_id IS NOT NULL;
CREATE INDEX watch_page_id_idx ON app.watch (page_id) WHERE page_id IS NOT NULL;
CREATE INDEX watch_project_id_idx ON app.watch (project_id) WHERE project_id IS NOT NULL;
REVOKE UPDATE ON app.watch FROM buketz_app;
GRANT UPDATE (state, since) ON app.watch TO buketz_app;

ALTER TABLE app.watch ENABLE ROW LEVEL SECURITY;
-- As for the notifications below. Seeing the object is all it takes.
CREATE POLICY watch_own ON app.watch FOR ALL
  USING (account_id = (SELECT app.acting_account())
    AND CASE
      WHEN task_id IS NOT NULL THEN
        EXISTS (SELECT 1 FROM app.task t WHERE t.id = watch.task_id AND t.deleted_at IS NULL OFFSET 0)
      WHEN page_id IS NOT NULL THEN
        EXISTS (SELECT 1 FROM app.page p WHERE p.id = watch.page_id AND p.deleted_at IS NULL OFFSET 0)
      ELSE project_id IN (SELECT app.places_with_permission('project.view')) END);

-- A notification is about one task, page or project. A mention stands for itself. Everything else that
-- happens to the same object is added to the notification about it as long as that is unread: event,
-- actor and created_at are those of the last one, events are all kinds and count is how many.
ALTER TABLE app.notification
  DROP CONSTRAINT notification_event_check,
  ALTER COLUMN task_id DROP NOT NULL,
  ALTER COLUMN comment_id DROP NOT NULL,
  ADD COLUMN page_id        uuid    REFERENCES app.page (id) ON DELETE CASCADE,
  ADD COLUMN project_id     uuid    REFERENCES app.project (id) ON DELETE CASCADE,
  ADD COLUMN events         text[]  NOT NULL DEFAULT '{mention}',
  ADD COLUMN count          integer NOT NULL DEFAULT 1 CHECK (count > 0),
  -- Not for a mention, whose comment tells. The name is a copy, as only its account sees the token.
  ADD COLUMN actor_id       uuid    REFERENCES app.auth_user (id) ON DELETE SET NULL,
  ADD COLUMN actor_token_id uuid    REFERENCES app.api_token (id) ON DELETE SET NULL,
  ADD COLUMN token_name     text,
  ADD CONSTRAINT notification_event_check CHECK (
    events <@ ARRAY['mention', 'assignment', 'comment', 'status', 'new_task', 'page_change']
    AND event = ANY (events)),
  ADD CONSTRAINT notification_object_check CHECK (num_nonnulls(task_id, page_id, project_id) = 1),
  ADD CONSTRAINT notification_mention_check CHECK (
    CASE WHEN comment_id IS NOT NULL THEN events = '{mention}' AND count = 1 AND task_id IS NOT NULL
         ELSE 'mention' <> ALL (events) END);
-- At most one unread notification per account and object. The worker relies on it to add to one.
CREATE UNIQUE INDEX notification_bundle_idx
  ON app.notification (account_id, COALESCE(task_id, page_id, project_id))
  WHERE read_at IS NULL AND comment_id IS NULL;
CREATE INDEX notification_page_id_idx ON app.notification (page_id) WHERE page_id IS NOT NULL;
CREATE INDEX notification_project_id_idx ON app.notification (project_id) WHERE project_id IS NOT NULL;
CREATE INDEX notification_actor_id_idx ON app.notification (actor_id) WHERE actor_id IS NOT NULL;
CREATE INDEX notification_actor_token_id_idx ON app.notification (actor_token_id)
  WHERE actor_token_id IS NOT NULL;

-- As before, for every kind of object.
ALTER POLICY notification_select ON app.notification
  USING (account_id = (SELECT app.acting_account())
    AND CASE
      WHEN task_id IS NOT NULL THEN
        EXISTS (SELECT 1 FROM app.task t WHERE t.id = notification.task_id AND t.deleted_at IS NULL OFFSET 0)
      WHEN page_id IS NOT NULL THEN
        EXISTS (SELECT 1 FROM app.page p WHERE p.id = notification.page_id AND p.deleted_at IS NULL OFFSET 0)
      ELSE project_id IN (SELECT app.places_with_permission('project.view')) END);
ALTER POLICY notification_update ON app.notification
  USING (account_id = (SELECT app.acting_account())
    AND CASE
      WHEN task_id IS NOT NULL THEN
        EXISTS (SELECT 1 FROM app.task t WHERE t.id = notification.task_id AND t.deleted_at IS NULL OFFSET 0)
      WHEN page_id IS NOT NULL THEN
        EXISTS (SELECT 1 FROM app.page p WHERE p.id = notification.page_id AND p.deleted_at IS NULL OFFSET 0)
      ELSE project_id IN (SELECT app.places_with_permission('project.view')) END);

-- Those of one day in UTC go together: the time at which one disappears would tell when something
-- happened to whoever may only know the day.
ALTER POLICY notification_expired_select ON app.notification
  USING ((SELECT app.acting_account()) IS NULL
         AND created_at < date_trunc('day', now(), 'UTC') - interval '90 days');
ALTER POLICY notification_expired_delete ON app.notification
  USING ((SELECT app.acting_account()) IS NULL
         AND created_at < date_trunc('day', now(), 'UTC') - interval '90 days');

-- app.delete_account renames the tokens of the account. The copy of the name here follows.
CREATE FUNCTION app.rename_notification_token() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.notification n SET token_name = NEW.name WHERE n.actor_token_id = NEW.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER api_token_notification_name AFTER UPDATE ON app.api_token
  FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name)
  EXECUTE FUNCTION app.rename_notification_token();

-- As before, and what the account watched goes as well.
CREATE OR REPLACE FUNCTION app.remove_account_notifications() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM app.notification n WHERE n.account_id = NEW.id;
  DELETE FROM app.watch w WHERE w.account_id = NEW.id;
  RETURN NULL;
END;
$$;

-- What the triggers do: a job with who did it and when. Nothing without an acting account and nothing in
-- an import, which takes over what already existed.
CREATE FUNCTION app.queue_notification(what text, about jsonb) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO app.job (type, payload)
  SELECT 'notifications.deliver', about || jsonb_build_object(
           'event', what, 'accountId', app.acting_account(), 'tokenId', app.acting_token(),
           'at', clock_timestamp())
   WHERE app.acting_account() IS NOT NULL
     AND current_setting('buketz.webhooks', true) IS DISTINCT FROM 'off'
$$;

-- Whether anybody might want to hear what the acting account does to the task. Most tasks have nobody
-- and need no job. The worker looks closer.
CREATE FUNCTION app.task_has_audience(of_task uuid, assignee uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT (assignee IS NOT NULL AND (assignee <> app.acting_account() OR app.acting_token() IS NOT NULL)) IS TRUE
      OR EXISTS (SELECT 1 FROM app.watch w WHERE w.task_id = of_task AND w.state = 'watching')
$$;

CREATE FUNCTION app.tell_task_change() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  -- OLD is null for a new task.
  IF NEW.assignee_id IS NOT NULL AND NEW.assignee_id IS DISTINCT FROM OLD.assignee_id
     AND (NEW.assignee_id <> app.acting_account() OR app.acting_token() IS NOT NULL) THEN
    PERFORM app.queue_notification('assignment',
      jsonb_build_object('taskId', NEW.id, 'assigneeId', NEW.assignee_id));
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.status_id IS DISTINCT FROM OLD.status_id
     AND app.task_has_audience(NEW.id, NEW.assignee_id) THEN
    PERFORM app.queue_notification('status', jsonb_build_object('taskId', NEW.id));
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER task_added_notification AFTER INSERT ON app.task
  FOR EACH ROW WHEN (NEW.assignee_id IS NOT NULL) EXECUTE FUNCTION app.tell_task_change();
CREATE TRIGGER task_changed_notification AFTER UPDATE ON app.task
  FOR EACH ROW WHEN (OLD.assignee_id IS DISTINCT FROM NEW.assignee_id
    OR OLD.status_id IS DISTINCT FROM NEW.status_id)
  EXECUTE FUNCTION app.tell_task_change();

CREATE FUNCTION app.tell_comment() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.task_has_audience(NEW.task_id, (SELECT t.assignee_id FROM app.task t WHERE t.id = NEW.task_id)) THEN
    PERFORM app.queue_notification('comment', jsonb_build_object('taskId', NEW.task_id, 'commentId', NEW.id));
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER task_comment_notification AFTER INSERT ON app.task_comment
  FOR EACH ROW WHEN (NEW.imported_author IS NULL) EXECUTE FUNCTION app.tell_comment();

CREATE FUNCTION app.tell_new_task() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.watch w WHERE w.project_id = NEW.project_id AND w.state = 'watching') THEN
    PERFORM app.queue_notification('new_task',
      jsonb_build_object('taskId', NEW.task_id, 'projectId', NEW.project_id));
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER task_project_notification AFTER INSERT ON app.task_project
  FOR EACH ROW EXECUTE FUNCTION app.tell_new_task();

-- Title and type. The content changes far more often and is followed by a job of its own, see
-- app.notify_page_content.
CREATE FUNCTION app.tell_page_title() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.watch w WHERE w.page_id = NEW.page_id AND w.state = 'watching') THEN
    PERFORM app.queue_notification('page_change', jsonb_build_object('pageId', NEW.page_id));
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER page_version_notification AFTER INSERT ON app.page_version
  FOR EACH ROW WHEN (NEW.reason = 'change' AND NEW.number > 1) EXECUTE FUNCTION app.tell_page_title();

-- The rest is for the worker, which acts for no account. It locks the object first, then accounts and
-- tokens in the order of app.delete_account, which could otherwise miss a name that is copied here, and
-- the notifications last and by account.

-- Tells an account of an event. It either adds to the unread notification about the object or makes a
-- new one. The conflict is what holds when two workers are at it, or when the account reads the
-- notification at this moment: then it is no longer in the index and a new one arises. An event that
-- comes late counts, but does not take the place of a newer one. A repeated job finds what it did.
--
-- Somebody who changes many tasks at once floods nobody: from the 21st task within ten minutes on, the
-- events go to the notification about one of its projects.
CREATE FUNCTION app.add_notification(
  recipient uuid, what text, of_task uuid, of_page uuid, of_project uuid, actor uuid, token uuid,
  happened_at timestamptz
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF of_task IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM app.notification n
        WHERE n.account_id = recipient AND n.task_id = of_task AND n.read_at IS NULL AND n.comment_id IS NULL)
     AND (SELECT count(*) FROM app.notification n
           WHERE n.account_id = recipient AND n.task_id IS NOT NULL AND n.read_at IS NULL
             AND n.comment_id IS NULL AND n.created_at > happened_at - interval '10 minutes') >= 20 THEN
    of_project := (
      SELECT tp.project_id FROM app.task_project tp
       WHERE tp.task_id = of_task AND app.account_has_place_permission(recipient, tp.project_id, 'project.view')
       ORDER BY EXISTS (SELECT 1 FROM app.watch m
                         WHERE m.account_id = recipient AND m.project_id = tp.project_id AND m.state = 'muted'),
                tp.project_id
       LIMIT 1);
    of_task := CASE WHEN of_project IS NULL THEN of_task END;
  END IF;

  INSERT INTO app.notification AS n (account_id, event, events, task_id, page_id, project_id,
                                     actor_id, actor_token_id, token_name, created_at)
  SELECT recipient, what, ARRAY[what], of_task, of_page, of_project, actor, token,
         (SELECT a.name FROM app.api_token a WHERE a.id = token), happened_at
   WHERE NOT EXISTS (
     SELECT 1 FROM app.notification d
      WHERE d.account_id = recipient AND d.created_at = happened_at AND d.event = what
        AND COALESCE(d.task_id, d.page_id, d.project_id) = COALESCE(of_task, of_page, of_project))
  ON CONFLICT (account_id, COALESCE(task_id, page_id, project_id)) WHERE read_at IS NULL AND comment_id IS NULL
  DO UPDATE SET
    count = n.count + 1,
    events = CASE WHEN excluded.event = ANY (n.events) THEN n.events ELSE n.events || excluded.event END,
    event = CASE WHEN excluded.created_at >= n.created_at THEN excluded.event ELSE n.event END,
    actor_id = CASE WHEN excluded.created_at >= n.created_at THEN excluded.actor_id ELSE n.actor_id END,
    actor_token_id = CASE WHEN excluded.created_at >= n.created_at THEN excluded.actor_token_id
                          ELSE n.actor_token_id END,
    token_name = CASE WHEN excluded.created_at >= n.created_at THEN excluded.token_name ELSE n.token_name END,
    created_at = GREATEST(n.created_at, excluded.created_at);
END;
$$;

-- Who watches the page and is told of its changes: whoever sees it and has not muted its project.
CREATE FUNCTION app.page_watchers(of_page uuid) RETURNS TABLE (account_id uuid, since timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT w.account_id, w.since
    FROM app.watch w
    JOIN app.page p ON p.id = w.page_id AND p.deleted_at IS NULL
    JOIN app.auth_user u ON u.id = w.account_id AND u.locked_at IS NULL AND u.deleted_at IS NULL
   WHERE w.page_id = of_page AND w.state = 'watching'
     AND app.account_has_place_permission(w.account_id, p.place_id, 'project.view')
     AND NOT EXISTS (SELECT 1 FROM app.watch m
                      WHERE m.account_id = w.account_id AND m.project_id = p.place_id AND m.state = 'muted')
$$;

-- Whether the account sees the task and wants to hear of it. Muted is the task itself, or every
-- project in which the account sees it.
CREATE FUNCTION app.hears_of_task(account uuid, of_task uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NOT EXISTS (SELECT 1 FROM app.watch m
                      WHERE m.account_id = account AND m.task_id = of_task AND m.state = 'muted')
     AND EXISTS (
       SELECT 1 FROM app.task_project tp
        WHERE tp.task_id = of_task AND app.account_has_place_permission(account, tp.project_id, 'project.view')
          AND NOT EXISTS (SELECT 1 FROM app.watch m
                           WHERE m.account_id = account AND m.project_id = tp.project_id AND m.state = 'muted'))
$$;
REVOKE EXECUTE ON FUNCTION
  app.queue_notification(text, jsonb), app.task_has_audience(uuid, uuid),
  app.add_notification(uuid, text, uuid, uuid, uuid, uuid, uuid, timestamptz),
  app.page_watchers(uuid), app.hears_of_task(uuid, uuid)
  FROM PUBLIC;

-- Tells of what a job of app.queue_notification names. What counts is how things are now: a task that
-- was passed on, a deleted comment and lost access tell nobody any more.
CREATE FUNCTION app.deliver_notification(happened jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  what        CONSTANT text := happened ->> 'event';
  of_task     CONSTANT uuid := (happened ->> 'taskId')::uuid;
  of_page     CONSTANT uuid := (happened ->> 'pageId')::uuid;
  of_project  CONSTANT uuid := (happened ->> 'projectId')::uuid;
  written     CONSTANT uuid := (happened ->> 'commentId')::uuid;
  actor       CONSTANT uuid := (happened ->> 'accountId')::uuid;
  token       CONSTANT uuid := (happened ->> 'tokenId')::uuid;
  happened_at CONSTANT timestamptz := (happened ->> 'at')::timestamptz;
  candidates  uuid[];
  recipient   uuid;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker tells of this' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF of_page IS NOT NULL THEN
    PERFORM 1 FROM app.page p WHERE p.id = of_page AND p.deleted_at IS NULL FOR KEY SHARE;
  ELSE
    PERFORM 1 FROM app.task t WHERE t.id = of_task AND t.deleted_at IS NULL FOR KEY SHARE;
  END IF;
  IF NOT FOUND
     OR (what = 'comment' AND NOT EXISTS (
       SELECT 1 FROM app.task_comment c WHERE c.id = written AND c.deleted_at IS NULL))
     OR (what = 'new_task' AND NOT EXISTS (
       SELECT 1 FROM app.task_project tp WHERE tp.task_id = of_task AND tp.project_id = of_project)) THEN
    RETURN;
  END IF;

  candidates := CASE what
    WHEN 'assignment' THEN ARRAY[(happened ->> 'assigneeId')::uuid]
    WHEN 'new_task' THEN ARRAY(
      SELECT w.account_id FROM app.watch w
       WHERE w.project_id = of_project AND w.state = 'watching' AND w.since <= happened_at)
    WHEN 'page_change' THEN ARRAY(
      SELECT w.account_id FROM app.page_watchers(of_page) w WHERE w.since <= happened_at)
    ELSE ARRAY(
      SELECT t.assignee_id FROM app.task t WHERE t.id = of_task AND t.assignee_id IS NOT NULL
      UNION
      SELECT w.account_id FROM app.watch w
       WHERE w.task_id = of_task AND w.state = 'watching' AND w.since <= happened_at) END;
  PERFORM 1 FROM app.auth_user u WHERE u.id = ANY (candidates || actor) ORDER BY u.id FOR KEY SHARE;
  PERFORM 1 FROM app.api_token a WHERE a.id = token FOR KEY SHARE;

  FOR recipient IN
    SELECT u.id FROM app.auth_user u
     WHERE u.id = ANY (candidates) AND u.locked_at IS NULL AND u.deleted_at IS NULL
       -- Nobody needs to hear what they did themselves, but what their agent did.
       AND (u.id <> actor OR token IS NOT NULL)
       AND EXISTS (SELECT 1 FROM app.auth_user a WHERE a.id = actor)
       AND CASE what
         WHEN 'page_change' THEN true
         WHEN 'new_task' THEN app.account_has_place_permission(u.id, of_project, 'project.view')
         WHEN 'assignment' THEN app.account_has_task_permission(u.id, of_task, 'project.view', NULL)
           AND EXISTS (SELECT 1 FROM app.task t WHERE t.id = of_task AND t.assignee_id = u.id)
         ELSE app.hears_of_task(u.id, of_task)
           -- Whoever is mentioned in the comment knows already.
           AND NOT EXISTS (SELECT 1 FROM app.notification n WHERE n.comment_id = written AND n.account_id = u.id)
         END
     ORDER BY u.id
  LOOP
    PERFORM app.add_notification(recipient, what, CASE WHEN what <> 'new_task' THEN of_task END, of_page, of_project,
                                 actor, token, happened_at);
  END LOOP;
END;
$$;

-- Up to which revision of its content the watchers of a page have been told. Only for pages that
-- somebody watches, and only for the function below. Not in app.page_head, whose lock writers need.
CREATE TABLE app.page_notified (
  page_id  uuid    NOT NULL PRIMARY KEY REFERENCES app.page (id) ON DELETE CASCADE,
  revision integer NOT NULL DEFAULT 0
);
REVOKE ALL ON app.page_notified FROM buketz_app;
ALTER TABLE app.page_notified ENABLE ROW LEVEL SECURITY;

-- For the job that follows the content of a page: many small changes are told as one event. Every
-- watcher hears of the last change that is not their own, so two people who write at the same time
-- hear of each other.
CREATE FUNCTION app.notify_page_content(of_page uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  told integer;
  latest integer;
  found_change record;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker tells of this' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM 1 FROM app.page p WHERE p.id = of_page AND p.deleted_at IS NULL FOR KEY SHARE;
  IF NOT FOUND
     OR NOT EXISTS (SELECT 1 FROM app.watch w WHERE w.page_id = of_page AND w.state = 'watching') THEN
    RETURN;
  END IF;
  INSERT INTO app.page_notified (page_id) VALUES (of_page) ON CONFLICT DO NOTHING;
  SELECT d.revision INTO told FROM app.page_notified d WHERE d.page_id = of_page FOR UPDATE;
  SELECT h.revision INTO latest FROM app.page_head h WHERE h.page_id = of_page;
  IF told >= latest THEN
    RETURN;
  END IF;
  UPDATE app.page_notified d SET revision = latest WHERE d.page_id = of_page;

  PERFORM 1 FROM app.auth_user u
    WHERE u.id IN (SELECT w.account_id FROM app.watch w WHERE w.page_id = of_page
                   UNION SELECT c.created_by FROM app.page_change c
                          WHERE c.page_id = of_page AND c.revision > told AND c.revision <= latest)
    ORDER BY u.id FOR KEY SHARE;
  PERFORM 1 FROM app.api_token a
    WHERE a.id IN (SELECT c.created_by_token FROM app.page_change c
                    WHERE c.page_id = of_page AND c.revision > told AND c.revision <= latest)
    ORDER BY a.id FOR KEY SHARE;

  FOR found_change IN
    SELECT w.account_id, l.created_by, l.created_by_token, l.created_at
      FROM app.page_watchers(of_page) w
     CROSS JOIN LATERAL (
       SELECT c.created_by, c.created_by_token, c.created_at FROM app.page_change c
        WHERE c.page_id = of_page AND c.revision > told AND c.revision <= latest AND c.created_at >= w.since
          AND (c.created_by <> w.account_id OR c.created_by_token IS NOT NULL)
        ORDER BY c.revision DESC LIMIT 1) l
     ORDER BY w.account_id
  LOOP
    PERFORM app.add_notification(found_change.account_id, 'page_change', NULL, of_page, NULL,
                                 found_change.created_by, found_change.created_by_token, found_change.created_at);
  END LOOP;
END;
$$;
