-- Comments on the entries of a base, like those on tasks, with mentions and notifications. Whoever sees
-- the base reads them, writing needs project.comment there. A comment is an object of its own and changes
-- neither the version of the entry nor who changed it last. With an entry in the trash its comments, who
-- watches it and its notifications stay as they are and are back with it.

-- Whether the acting account sees the entry, which nobody does while it, its table or its base is in the
-- trash. The one place that decides it for comments, files, what is watched and notifications, also in the
-- worker, see app.deliver_entry_comment.
CREATE FUNCTION app.sees_base_entry(entry uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.base_entry e
                  WHERE e.id = entry AND app.has_place_permission(e.base_id, 'project.view')
                    AND NOT app.is_base_entry_gone(e.id))
$$;

CREATE TABLE app.base_comment (
  id               uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  entry_id         uuid        NOT NULL REFERENCES app.base_entry_with_trash (id) ON DELETE CASCADE,
  -- Those of the entry, from app.place_base_comment.
  base_id          uuid        NOT NULL,
  workspace_id     uuid        NOT NULL,
  created_by       uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_by_token uuid        REFERENCES app.api_token (id) ON DELETE SET NULL,
  token_name       text,
  body             text        NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  edited_at        timestamptz,
  deleted_at       timestamptz,
  version          integer     NOT NULL DEFAULT 1,
  -- Deleting a comment removes its text.
  CHECK ((deleted_at IS NOT NULL) = (body = ''))
);
CREATE INDEX base_comment_entry_id_idx ON app.base_comment (entry_id, created_at, id);
CREATE INDEX base_comment_created_by_idx ON app.base_comment (created_by);
CREATE INDEX base_comment_created_by_token_idx ON app.base_comment (created_by_token);

-- Whoever writes only names the entry, so a comment never counts for the rights of another base. Empty for
-- an entry that does not exist, which the policy refuses like a hidden one.
CREATE FUNCTION app.place_base_comment() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  SELECT e.base_id, e.workspace_id INTO NEW.base_id, NEW.workspace_id
    FROM app.base_entry e WHERE e.id = NEW.entry_id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER base_comment_actor BEFORE INSERT ON app.base_comment
  FOR EACH ROW EXECUTE FUNCTION app.stamp_actor();
CREATE TRIGGER base_comment_place BEFORE INSERT ON app.base_comment
  FOR EACH ROW EXECUTE FUNCTION app.place_base_comment();
CREATE TRIGGER base_comment_version BEFORE UPDATE ON app.base_comment
  FOR EACH ROW WHEN (OLD.token_name IS NOT DISTINCT FROM NEW.token_name AND OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION app.count_version();

-- No delete: a comment goes with its entry only.
REVOKE UPDATE, DELETE ON app.base_comment FROM buketz_app;
GRANT UPDATE (body, edited_at, deleted_at) ON app.base_comment TO buketz_app;

ALTER TABLE app.base_comment ENABLE ROW LEVEL SECURITY;
CREATE POLICY base_comment_select ON app.base_comment FOR SELECT
  USING (app.sees_base_entry(entry_id));
CREATE POLICY base_comment_insert ON app.base_comment FOR INSERT
  WITH CHECK (
    app.sees_base_entry(entry_id)
    AND app.has_place_permission(base_id, 'project.comment')
    AND created_by IS NOT NULL
    AND deleted_at IS NULL
  );
-- As for the comments of a task: the text changes only through whoever wrote it, be it the account in person
-- or one of its agents. Everybody else who gets this far can only delete.
CREATE POLICY base_comment_update ON app.base_comment FOR UPDATE
  USING (
    app.sees_base_entry(entry_id)
    AND ((created_by = app.acting_account() AND app.has_place_permission(base_id, 'project.comment'))
      OR app.has_place_permission(base_id, 'project.manage'))
  )
  WITH CHECK (
    app.has_place_permission(base_id, 'project.comment')
    AND (deleted_at IS NOT NULL
      OR (created_by = app.acting_account()
        AND created_by_token IS NOT DISTINCT FROM app.acting_token()))
  );

-- Keeps the base of the entry from being archived until the end of the transaction, see app.hold_base_table,
-- and the entry from being deleted. Null when the account may not comment there, false for an archived base.
CREATE FUNCTION app.hold_commented_entry(entry uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  place CONSTANT uuid := (SELECT e.base_id FROM app.base_entry e WHERE e.id = entry);
  archived timestamptz;
BEGIN
  IF NOT (app.sees_base_entry(entry) AND app.has_place_permission(place, 'project.comment')) THEN
    RETURN NULL;
  END IF;
  SELECT b.archived_at INTO archived FROM app.base b WHERE b.id = place FOR SHARE;
  PERFORM 1 FROM app.base_entry e WHERE e.id = entry FOR SHARE;
  -- Again: it may have been deleted meanwhile.
  RETURN CASE WHEN app.sees_base_entry(entry) THEN archived IS NULL END;
END;
$$;

-- app.delete_account renames the tokens of the account. The copy of the name here follows.
CREATE FUNCTION app.rename_base_comment_token() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.base_comment c SET token_name = NEW.name WHERE c.created_by_token = NEW.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER api_token_base_comment_name AFTER UPDATE ON app.api_token
  FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name)
  EXECUTE FUNCTION app.rename_base_comment_token();

-- ---------------------------------------------------------------------------- watching and notifications

-- What concerns an entry has columns, indexes and policies of its own beside those for the other objects.
ALTER TABLE app.watch
  DROP CONSTRAINT watch_check,
  ADD COLUMN base_entry_id uuid REFERENCES app.base_entry_with_trash (id) ON DELETE CASCADE,
  ADD CONSTRAINT watch_object_check CHECK (num_nonnulls(task_id, page_id, project_id, base_entry_id) = 1);
CREATE UNIQUE INDEX watch_base_entry_idx ON app.watch (base_entry_id, account_id) WHERE base_entry_id IS NOT NULL;
CREATE POLICY watch_base_entry ON app.watch FOR ALL
  USING (account_id = (SELECT app.acting_account()) AND base_entry_id IS NOT NULL
         AND app.sees_base_entry(base_entry_id));

ALTER TABLE app.notification
  DROP CONSTRAINT notification_object_check,
  ADD COLUMN base_entry_id   uuid REFERENCES app.base_entry_with_trash (id) ON DELETE CASCADE,
  -- Only of a mention, like comment_id.
  ADD COLUMN base_comment_id uuid REFERENCES app.base_comment (id) ON DELETE CASCADE,
  ADD CONSTRAINT notification_object_check
    CHECK (num_nonnulls(task_id, page_id, project_id, workspace_id, base_entry_id) = 1),
  ADD CONSTRAINT notification_base_comment_check
    CHECK ((base_comment_id IS NOT NULL) = (event = 'mention' AND base_entry_id IS NOT NULL));
-- At most one unread notification per account and entry, and one per mention.
CREATE UNIQUE INDEX notification_base_entry_bundle_idx ON app.notification (account_id, base_entry_id)
  WHERE base_entry_id IS NOT NULL AND read_at IS NULL AND event <> 'mention';
CREATE UNIQUE INDEX notification_base_comment_idx ON app.notification (base_comment_id, account_id)
  WHERE base_comment_id IS NOT NULL;
CREATE INDEX notification_base_entry_id_idx ON app.notification (base_entry_id) WHERE base_entry_id IS NOT NULL;
CREATE POLICY notification_base_entry_select ON app.notification FOR SELECT
  USING (account_id = (SELECT app.acting_account()) AND base_entry_id IS NOT NULL
         AND app.sees_base_entry(base_entry_id));
CREATE POLICY notification_base_entry_update ON app.notification FOR UPDATE
  USING (account_id = (SELECT app.acting_account()) AND base_entry_id IS NOT NULL
         AND app.sees_base_entry(base_entry_id));

-- Whom the acting account may mention at an entry: everybody with access to its base. Empty when it does not
-- see the entry.
CREATE FUNCTION app.mentionable_at_base_entry(entry uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT u.id FROM app.auth_user u
   WHERE u.locked_at IS NULL AND app.sees_base_entry(entry)
     AND u.id IN (
       SELECT a.id FROM app.base_entry e
        CROSS JOIN LATERAL app.accounts_with_permission(e.base_id, 'project.view') AS a (id)
        WHERE e.id = entry)
$$;

-- app.notify_mentions for a comment on an entry.
CREATE FUNCTION app.notify_entry_mentions(written uuid, accounts uuid[]) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO app.notification (account_id, event, base_entry_id, base_comment_id)
  SELECT m.id, 'mention', c.entry_id, c.id
    FROM app.base_comment c
   CROSS JOIN (SELECT a.id, min(a.place) AS place
                 FROM unnest(accounts) WITH ORDINALITY AS a (id, place) GROUP BY a.id) m
   WHERE c.id = written AND c.deleted_at IS NULL
     AND c.created_by = app.acting_account()
     AND c.created_by_token IS NOT DISTINCT FROM app.acting_token()
     AND (m.id <> c.created_by OR c.created_by_token IS NOT NULL)
     AND m.id IN (SELECT app.mentionable_at_base_entry(c.entry_id))
   ORDER BY m.place
   -- A comment reaches at most 50 accounts, however often it changes.
   LIMIT greatest(0, 50 - (SELECT count(*) FROM app.notification n WHERE n.base_comment_id = written))
  ON CONFLICT DO NOTHING
$$;

-- Whoever deletes the comment does not see the notifications of others.
CREATE FUNCTION app.remove_base_comment_notifications() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM app.notification n WHERE n.base_comment_id = NEW.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER base_comment_notifications AFTER UPDATE OF deleted_at ON app.base_comment
  FOR EACH ROW WHEN (NEW.deleted_at IS NOT NULL) EXECUTE FUNCTION app.remove_base_comment_notifications();

-- Who might want to hear of a comment: whoever watches the entry, or commented on it in person before.
-- Internal.
CREATE FUNCTION app.entry_comment_audience(c app.base_comment) RETURNS SETOF uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT w.account_id FROM app.watch w
   WHERE w.base_entry_id = c.entry_id AND w.state = 'watching' AND w.since <= c.created_at
  UNION
  SELECT o.created_by FROM app.base_comment o
   WHERE o.entry_id = c.entry_id AND o.created_at < c.created_at AND o.deleted_at IS NULL
     AND o.created_by IS NOT NULL AND o.token_name IS NULL
$$;
REVOKE EXECUTE ON FUNCTION app.entry_comment_audience(app.base_comment) FROM PUBLIC;

-- Leaves a job for the worker, as for a task. Most entries have nobody and need none.
CREATE FUNCTION app.tell_base_comment() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.entry_comment_audience(NEW) a (id)
              WHERE a.id <> app.acting_account() OR app.acting_token() IS NOT NULL) THEN
    PERFORM app.queue_notification('comment',
      jsonb_build_object('baseEntryId', NEW.entry_id, 'commentId', NEW.id));
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER base_comment_notification AFTER INSERT ON app.base_comment
  FOR EACH ROW EXECUTE FUNCTION app.tell_base_comment();

-- app.deliver_notification for a comment on an entry, for the worker. The same order of locks: the entry,
-- accounts, tokens and at last the notifications by account. Adds to the unread notification about the entry
-- or makes a new one, see app.add_notification.
CREATE FUNCTION app.deliver_entry_comment(happened jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor       CONSTANT uuid := (happened ->> 'accountId')::uuid;
  token       CONSTANT uuid := (happened ->> 'tokenId')::uuid;
  happened_at CONSTANT timestamptz := (happened ->> 'at')::timestamptz;
  written     app.base_comment;
  candidates  uuid[];
  recipient   uuid;
  seen        boolean;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker tells of this' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM 1 FROM app.base_entry e WHERE e.id = (happened ->> 'baseEntryId')::uuid FOR KEY SHARE;
  SELECT c.* INTO written FROM app.base_comment c
   WHERE c.id = (happened ->> 'commentId')::uuid AND c.entry_id = (happened ->> 'baseEntryId')::uuid
     AND c.deleted_at IS NULL;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  candidates := ARRAY(SELECT app.entry_comment_audience(written));
  PERFORM 1 FROM app.auth_user u WHERE u.id = ANY (candidates || actor) ORDER BY u.id FOR KEY SHARE;
  PERFORM 1 FROM app.api_token a WHERE a.id = token FOR KEY SHARE;

  FOR recipient IN
    SELECT u.id FROM app.auth_user u
     WHERE u.id = ANY (candidates) AND u.locked_at IS NULL AND u.deleted_at IS NULL
       AND (u.id <> actor OR token IS NOT NULL)
       AND EXISTS (SELECT 1 FROM app.auth_user a WHERE a.id = actor)
       AND NOT EXISTS (SELECT 1 FROM app.watch m
                        WHERE m.account_id = u.id AND m.base_entry_id = written.entry_id AND m.state = 'muted')
       -- Whoever is mentioned in the comment knows already.
       AND NOT EXISTS (SELECT 1 FROM app.notification n
                        WHERE n.base_comment_id = written.id AND n.account_id = u.id)
     ORDER BY u.id
  LOOP
    PERFORM set_config('buketz.acting_account', recipient::text, true);
    seen := app.sees_base_entry(written.entry_id);
    PERFORM set_config('buketz.acting_account', '', true);
    CONTINUE WHEN NOT seen;
    INSERT INTO app.notification AS n (account_id, event, events, base_entry_id,
                                       actor_id, actor_token_id, token_name, created_at)
    SELECT recipient, 'comment', ARRAY['comment'], written.entry_id, actor, token,
           (SELECT a.name FROM app.api_token a WHERE a.id = token), happened_at
     WHERE NOT EXISTS (
       SELECT 1 FROM app.notification d
        WHERE d.account_id = recipient AND d.base_entry_id = written.entry_id
          AND d.created_at = happened_at AND d.event = 'comment')
    ON CONFLICT (account_id, base_entry_id)
      WHERE base_entry_id IS NOT NULL AND read_at IS NULL AND event <> 'mention'
    DO UPDATE SET
      count = n.count + 1,
      actor_id = CASE WHEN excluded.created_at >= n.created_at THEN excluded.actor_id ELSE n.actor_id END,
      actor_token_id = CASE WHEN excluded.created_at >= n.created_at THEN excluded.actor_token_id
                            ELSE n.actor_token_id END,
      token_name = CASE WHEN excluded.created_at >= n.created_at THEN excluded.token_name ELSE n.token_name END,
      created_at = GREATEST(n.created_at, excluded.created_at);
  END LOOP;
END;
$$;
