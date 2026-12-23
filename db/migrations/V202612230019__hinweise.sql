-- Notifications: what happened that an account should know. They belong to the account and not to a
-- workspace, and only as long as it sees the task. So far the only event is a mention in a comment;
-- who acted is told by the comment.

CREATE TABLE app.notification (
  id         uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  account_id uuid        NOT NULL REFERENCES app.auth_user (id) ON DELETE CASCADE,
  event      text        NOT NULL CHECK (event IN ('mention')),
  task_id    uuid        NOT NULL REFERENCES app.task (id) ON DELETE CASCADE,
  comment_id uuid        NOT NULL REFERENCES app.task_comment (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  read_at    timestamptz,
  UNIQUE (comment_id, account_id)
);
CREATE INDEX notification_account_id_idx ON app.notification (account_id, created_at DESC, id DESC);
CREATE INDEX notification_unread_idx ON app.notification (account_id, created_at DESC, id DESC)
  WHERE read_at IS NULL;
CREATE INDEX notification_task_id_idx ON app.notification (task_id);
CREATE INDEX notification_created_at_idx ON app.notification (created_at);

-- They only arise in app.notify_mentions, and all that changes is whether they are read.
REVOKE INSERT, UPDATE ON app.notification FROM buketz_app;
GRANT UPDATE (read_at) ON app.notification TO buketz_app;

ALTER TABLE app.notification ENABLE ROW LEVEL SECURITY;
-- The subselect is subject to the policies of app.task, which know the places of the acting account
-- and token as a set. OFFSET 0 keeps it a lookup per notification, as in the policy of app.task.
CREATE POLICY notification_select ON app.notification FOR SELECT
  USING (account_id = (SELECT app.acting_account())
         AND EXISTS (SELECT 1 FROM app.task t WHERE t.id = task_id AND t.deleted_at IS NULL OFFSET 0));
CREATE POLICY notification_update ON app.notification FOR UPDATE
  USING (account_id = (SELECT app.acting_account())
         AND EXISTS (SELECT 1 FROM app.task t WHERE t.id = task_id AND t.deleted_at IS NULL OFFSET 0));

-- The worker acts for no account when it cleans up. All it reaches are notifications whose time is
-- over, read or not.
CREATE POLICY notification_expired_select ON app.notification FOR SELECT
  USING ((SELECT app.acting_account()) IS NULL AND created_at <= now() - interval '90 days');
CREATE POLICY notification_expired_delete ON app.notification FOR DELETE
  USING ((SELECT app.acting_account()) IS NULL AND created_at <= now() - interval '90 days');

-- Whom the acting account may mention at a task: everybody with access to one of the projects in
-- which it sees the task itself. Somebody who only has access through another project is left out,
-- because naming them would tell of that access. Empty when it does not see the task.
CREATE FUNCTION app.mentionable_accounts(t uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT u.id FROM app.auth_user u
   WHERE u.locked_at IS NULL
     AND EXISTS (SELECT 1 FROM app.task x WHERE x.id = t AND x.deleted_at IS NULL)
     AND u.id IN (
       SELECT a.id FROM app.task_project tp
        CROSS JOIN LATERAL app.accounts_with_permission(tp.project_id, 'project.view') AS a (id)
        WHERE tp.task_id = t)
$$;

-- The only way to a notification: for a comment that the acting account wrote with the acting token,
-- to accounts it may mention there. Leaves out all others without a word, and the account that
-- mentions itself in person. Definer, because nobody may write or see what belongs to others.
CREATE FUNCTION app.notify_mentions(written uuid, accounts uuid[]) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO app.notification (account_id, event, task_id, comment_id)
  SELECT m.id, 'mention', c.task_id, c.id
    FROM app.task_comment c
   CROSS JOIN (SELECT a.id, min(a.place) AS place
                 FROM unnest(accounts) WITH ORDINALITY AS a (id, place) GROUP BY a.id) m
   WHERE c.id = written AND c.deleted_at IS NULL
     AND c.created_by = app.acting_account()
     AND c.created_by_token IS NOT DISTINCT FROM app.acting_token()
     AND (m.id <> c.created_by OR c.created_by_token IS NOT NULL)
     AND m.id IN (SELECT app.mentionable_accounts(c.task_id))
   ORDER BY m.place
   -- A comment reaches at most 50 accounts, however often it changes.
   LIMIT greatest(0, 50 - (SELECT count(*) FROM app.notification n WHERE n.comment_id = written))
  ON CONFLICT DO NOTHING
$$;

-- Whoever deletes the comment does not see the notifications of others.
CREATE FUNCTION app.remove_comment_notifications() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM app.notification n WHERE n.comment_id = NEW.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER task_comment_notifications AFTER UPDATE OF deleted_at ON app.task_comment
  FOR EACH ROW WHEN (NEW.deleted_at IS NOT NULL) EXECUTE FUNCTION app.remove_comment_notifications();

-- The row of a deleted account stays, only its deleted_at tells.
CREATE FUNCTION app.remove_account_notifications() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM app.notification n WHERE n.account_id = NEW.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER auth_user_notifications AFTER UPDATE OF deleted_at ON app.auth_user
  FOR EACH ROW WHEN (NEW.deleted_at IS NOT NULL) EXECUTE FUNCTION app.remove_account_notifications();
