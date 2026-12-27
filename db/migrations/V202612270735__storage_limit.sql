-- How much a workspace may store. What it stores is kept up with every change, because counting all of it takes too
-- long for an upload. Every way that stores something goes through app.add_storage, which also refuses it.

-- The sum per workspace is what app.stored_bytes gives. A row per change and no single sum, so that nobody waits for
-- anybody else: what others are just storing counts once they have committed. The worker joins the rows. Without a
-- foreign key, which would lock the workspace behind the files.
CREATE TABLE app.workspace_storage_change (
  workspace_id uuid   NOT NULL,
  bytes        bigint NOT NULL
);
CREATE INDEX workspace_storage_change_workspace_id_idx ON app.workspace_storage_change (workspace_id) INCLUDE (bytes);

-- A workspace without a row has no limit and version 0.
CREATE TABLE app.workspace_storage_limit (
  workspace_id uuid    PRIMARY KEY REFERENCES app.workspace (id) ON DELETE CASCADE,
  -- Null for none.
  max_bytes    bigint  CHECK (max_bytes > 0),
  version      integer NOT NULL DEFAULT 0
);

-- No policy. Nobody reads what is stored: it holds the personal areas exactly.
REVOKE ALL ON app.workspace_storage_change, app.workspace_storage_limit FROM buketz_app;
ALTER TABLE app.workspace_storage_change ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.workspace_storage_limit ENABLE ROW LEVEL SECURITY;

-- ------------------------------------------------------------------------------------- what is stored

-- Refuses what would be more than the limit. The message tells nothing about how much is stored or left.
CREATE FUNCTION app.require_storage(ws uuid, added bigint) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  most bigint;
BEGIN
  SELECT l.max_bytes INTO most FROM app.workspace_storage_limit l WHERE l.workspace_id = ws;
  IF most IS NULL THEN
    RETURN;
  END IF;
  IF added + (SELECT COALESCE(sum(c.bytes), 0) FROM app.workspace_storage_change c WHERE c.workspace_id = ws) > most THEN
    RAISE EXCEPTION 'the workspace takes no more contents' USING ERRCODE = 'BZ002';
  END IF;
END;
$$;

-- Notes what a change has added, or taken away when it is negative. Nothing for a workspace that is just being deleted.
CREATE FUNCTION app.add_storage(ws uuid, added bigint) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF COALESCE(added, 0) = 0 OR NOT EXISTS (SELECT 1 FROM app.workspace w WHERE w.id = ws) THEN
    RETURN;
  END IF;
  INSERT INTO app.workspace_storage_change (workspace_id, bytes) VALUES (ws, added);
  IF added > 0 THEN
    PERFORM app.require_storage(ws, 0);
  END IF;
END;
$$;

-- A content that an import hands over to a file lies there once and counts once.
CREATE FUNCTION app.note_file_storage() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  one record;
BEGIN
  FOR one IN
    SELECT v.workspace_id AS ws, sum(v.size - COALESCE(p.size, b.size, 0))::bigint AS bytes
      FROM changed v
      LEFT JOIN app.page_import_content p ON p.storage_key = v.storage_key
      LEFT JOIN app.base_import_content b ON b.storage_key = v.storage_key
     GROUP BY v.workspace_id
  LOOP
    PERFORM app.add_storage(one.ws, CASE TG_OP WHEN 'INSERT' THEN one.bytes ELSE -one.bytes END);
  END LOOP;
  RETURN NULL;
END;
$$;
CREATE TRIGGER file_version_storage_added AFTER INSERT ON app.file_version REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.note_file_storage();
CREATE TRIGGER file_version_storage_removed AFTER DELETE ON app.file_version REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.note_file_storage();

CREATE FUNCTION app.note_import_storage() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  one record;
BEGIN
  FOR one IN
    SELECT c.workspace_id AS ws, sum(c.size)::bigint AS bytes
      FROM changed c
     WHERE NOT EXISTS (SELECT 1 FROM app.file_version v WHERE v.storage_key = c.storage_key)
     GROUP BY c.workspace_id
  LOOP
    PERFORM app.add_storage(one.ws, CASE TG_OP WHEN 'INSERT' THEN one.bytes ELSE -one.bytes END);
  END LOOP;
  RETURN NULL;
END;
$$;
CREATE TRIGGER page_import_content_storage_added AFTER INSERT ON app.page_import_content
  REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.note_import_storage();
CREATE TRIGGER page_import_content_storage_removed AFTER DELETE ON app.page_import_content
  REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.note_import_storage();
CREATE TRIGGER base_import_content_storage_added AFTER INSERT ON app.base_import_content
  REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.note_import_storage();
CREATE TRIGGER base_import_content_storage_removed AFTER DELETE ON app.base_import_content
  REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.note_import_storage();

-- An image goes one by one, and its content also when the virus scan discards it. When it goes with its symbol, that
-- is gone already and has taken it into account.
CREATE FUNCTION app.note_symbol_storage() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  bytes bigint := 0;
BEGIN
  IF TG_OP <> 'DELETE' AND NEW.content IS NOT NULL THEN
    bytes := NEW.size;
  END IF;
  IF TG_OP <> 'INSERT' AND OLD.content IS NOT NULL THEN
    bytes := bytes - OLD.size;
  END IF;
  PERFORM app.add_storage(s.workspace_id, bytes) FROM app.symbol s
    WHERE s.id = CASE TG_OP WHEN 'DELETE' THEN OLD.symbol_id ELSE NEW.symbol_id END;
  RETURN NULL;
END;
$$;
CREATE TRIGGER symbol_image_storage AFTER INSERT OR DELETE OR UPDATE OF content ON app.symbol_image
  FOR EACH ROW EXECUTE FUNCTION app.note_symbol_storage();

CREATE FUNCTION app.note_symbol_gone() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.add_storage(OLD.workspace_id, (
    SELECT -sum(i.size) FROM app.symbol_image i WHERE i.symbol_id = OLD.id AND i.content IS NOT NULL));
  RETURN OLD;
END;
$$;
CREATE TRIGGER symbol_storage BEFORE DELETE ON app.symbol
  FOR EACH ROW EXECUTE FUNCTION app.note_symbol_gone();

-- Its name puts it behind the cascades, so that every change that they had to wait for is there by now.
CREATE FUNCTION app.forget_storage() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM app.workspace_storage_change c WHERE c.workspace_id = OLD.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER workspace_storage AFTER DELETE ON app.workspace
  FOR EACH ROW EXECUTE FUNCTION app.forget_storage();

-- Behind the triggers, which hold off everybody who stores something until the end of this migration.
INSERT INTO app.workspace_storage_change (workspace_id, bytes)
  SELECT w.id, sum(s.bytes)::bigint FROM app.workspace w CROSS JOIN LATERAL app.stored_bytes(w.id) s
   GROUP BY w.id HAVING sum(s.bytes) > 0;

-- ---------------------------------------------------------------------------- before a content arrives

-- What the content that is about to arrive will take: 0 when it lies in the storage already and counts there, null
-- when nobody knows.
ALTER TABLE app.file_upload ADD COLUMN expected_size bigint CHECK (expected_size >= 0);

-- Only spares storing it for nothing. What counts is app.add_storage once the content is there.
CREATE FUNCTION app.check_upload_storage() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  one record;
BEGIN
  FOR one IN
    SELECT u.workspace_id AS ws, sum(COALESCE(u.expected_size, 1))::bigint AS bytes
      FROM changed u GROUP BY u.workspace_id
  LOOP
    IF one.bytes > 0 THEN
      PERFORM app.require_storage(one.ws, one.bytes);
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;
CREATE TRIGGER file_upload_storage AFTER INSERT ON app.file_upload REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.check_upload_storage();

-- As before, and with the size, so that a refusal takes nothing of what the guest may still upload.
CREATE OR REPLACE FUNCTION app.begin_guest_image(
  session text, key text, bytes bigint, most_images integer, most_bytes bigint, most_link_bytes bigint
) RETURNS TABLE (status text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  g record;
BEGIN
  SELECT * INTO g FROM app.hold_board_guest(session, true);
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF NOT g.may_draw THEN
    RETURN QUERY SELECT 'view_only';
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.board_guest x JOIN app.board_guest_link l ON l.id = x.link_id
                  WHERE x.id = g.guest_id AND x.images < most_images AND x.image_bytes + bytes <= most_bytes
                    AND l.image_bytes + bytes <= most_link_bytes) THEN
    RETURN QUERY SELECT 'too_many_images';
    RETURN;
  END IF;
  UPDATE app.board_guest_link l SET image_bytes = l.image_bytes + bytes WHERE l.id = g.link_id;
  UPDATE app.board_guest x SET images = x.images + 1, image_bytes = x.image_bytes + bytes WHERE x.id = g.guest_id;
  INSERT INTO app.file_upload (storage_key, workspace_id, project_id, teamspace_id, expected_size)
    SELECT key, p.workspace_id, p.project_id, p.teamspace_id, bytes FROM app.place p WHERE p.id = g.place_id;
  RETURN QUERY SELECT 'begun';
END;
$$;

-- ----------------------------------------------------------------------------------------- the worker

-- Joins the changes of a workspace to one, and makes up for a difference to what is really stored. True when there was
-- one, which only two transactions can leave that take the same content from an import and from its file at once.
CREATE FUNCTION app.settle_workspace_storage(ws uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  difference bigint;
BEGIN
  PERFORM app.only_for_worker();
  -- Another worker is at it.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('workspace-storage:' || ws::text, 0)) THEN
    RETURN false;
  END IF;
  -- Both in one statement, so that they see the same changes.
  SELECT COALESCE((SELECT sum(s.bytes) FROM app.stored_bytes(ws) s), 0)
       - COALESCE((SELECT sum(c.bytes) FROM app.workspace_storage_change c WHERE c.workspace_id = ws), 0)
    INTO difference;
  -- Only now, so that nobody waits for the counting.
  PERFORM 1 FROM app.workspace w WHERE w.id = ws FOR KEY SHARE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  WITH joined AS (
    DELETE FROM app.workspace_storage_change c WHERE c.workspace_id = ws RETURNING c.bytes)
  INSERT INTO app.workspace_storage_change (workspace_id, bytes)
    SELECT ws, sum(j.bytes) + difference FROM (SELECT bytes FROM joined UNION ALL SELECT 0) j
    HAVING sum(j.bytes) + difference <> 0;
  RETURN difference <> 0;
END;
$$;

-- ------------------------------------------------------------------------------------------ the limit

-- As before, and a changed limit names its workspace.
ALTER TABLE app.account_event
  DROP CONSTRAINT account_event_action_check,
  ADD CONSTRAINT account_event_action_check CHECK (CASE
    WHEN action IN ('locked', 'unlocked', 'password_reset', 'second_factor_reset', 'deleted', 'second_factor_enabled')
      THEN actor_id IS NOT NULL AND target_id IS NOT NULL AND workspace_id IS NULL
    WHEN action IN ('workspace_deleted', 'workspace_restored')
      THEN actor_id IS NOT NULL AND target_id IS NULL AND workspace_id IS NOT NULL
    WHEN action = 'workspace_purged' THEN actor_id IS NULL AND target_id IS NULL AND workspace_id IS NOT NULL
    -- The target is the first owner.
    WHEN action = 'workspace_created' THEN actor_id IS NOT NULL AND workspace_id IS NOT NULL
    WHEN action = 'account_invited' THEN actor_id IS NOT NULL AND invitation_id IS NOT NULL AND workspace_id IS NULL
    WHEN action = 'setting_changed' THEN actor_id IS NOT NULL AND subject IS NOT NULL AND details IS NOT NULL
      AND target_id IS NULL AND workspace_id IS NULL
    WHEN action = 'storage_limit_changed' THEN actor_id IS NOT NULL AND workspace_id IS NOT NULL AND details IS NOT NULL
      AND target_id IS NULL
    ELSE action = 'version_changed' AND actor_id IS NULL AND details IS NOT NULL
      AND target_id IS NULL AND workspace_id IS NULL END);

-- Null for no limit. It may be below what is stored: then nothing more comes in, and nothing goes. expected is the
-- version that the change is based on.
CREATE FUNCTION app.set_storage_limit(ws uuid, new_max bigint, expected integer) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  stored app.workspace_storage_limit;
BEGIN
  IF NOT app.is_account_admin() THEN
    RAISE EXCEPTION 'only an instance admin limits the storage' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Ahead of the row, which goes with it.
  PERFORM 1 FROM app.workspace w WHERE w.id = ws FOR KEY SHARE;
  IF NOT FOUND OR app.is_workspace_deleted(ws) THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  -- Two first changes, which have no row to lock yet, run one after the other as well.
  INSERT INTO app.workspace_storage_limit (workspace_id) VALUES (ws) ON CONFLICT DO NOTHING;
  SELECT * INTO stored FROM app.workspace_storage_limit l WHERE l.workspace_id = ws FOR UPDATE;
  IF stored.version IS DISTINCT FROM expected THEN
    RETURN jsonb_build_object('status', 'conflict');
  END IF;
  IF stored.max_bytes IS DISTINCT FROM new_max THEN
    UPDATE app.workspace_storage_limit l SET max_bytes = new_max, version = l.version + 1
     WHERE l.workspace_id = ws RETURNING l.version INTO expected;
    INSERT INTO app.account_event (actor_id, workspace_id, details, action)
    VALUES (app.acting_account(), ws, jsonb_build_object('before', stored.max_bytes, 'after', new_max),
            'storage_limit_changed');
  END IF;
  RETURN jsonb_build_object('status', 'changed', 'version', expected);
END;
$$;

-- Of every workspace. To everybody but an instance admin in person it gives no row.
CREATE FUNCTION app.read_storage_limits() RETURNS TABLE (workspace_id uuid, max_bytes bigint, version integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT w.id, l.max_bytes, COALESCE(l.version, 0)
    FROM app.workspace w LEFT JOIN app.workspace_storage_limit l ON l.workspace_id = w.id
   WHERE app.is_account_admin()
$$;

-- As before, and with the limit as it is now.
CREATE OR REPLACE FUNCTION app.read_workspace_usage(ws uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  u app.workspace_usage;
  seen jsonb;
  seen_bytes bigint;
  deleted_bytes bigint;
BEGIN
  IF NOT app.has_workspace_permission(ws, 'usage.view')
     OR NOT EXISTS (SELECT 1 FROM app.auth_user a JOIN app.auth_two_factor f ON f.user_id = a.id
                     WHERE a.id = app.acting_account()
                       AND a.locked_at IS NULL AND a.two_factor_enabled AND f.verified) THEN
    RAISE EXCEPTION 'may not see the usage' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO u FROM app.workspace_usage x WHERE x.workspace_id = ws;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', p.place_id, 'bytes', p.bytes)) FILTER (WHERE v.id IS NOT NULL), '[]'),
         COALESCE(sum(p.bytes) FILTER (WHERE v.id IS NOT NULL), 0),
         COALESCE(sum(p.bytes) FILTER (WHERE x.place_id IS NOT NULL), 0)
    INTO seen, seen_bytes, deleted_bytes
    FROM app.workspace_usage_place p
    LEFT JOIN app.places_with_permission('project.view') v (id) ON v.id = p.place_id
    LEFT JOIN app.trashed_place x ON x.place_id = p.place_id
   WHERE p.workspace_id = ws;
  RETURN jsonb_build_object(
    'calculatedAt', to_char(u.calculated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'counts', jsonb_build_object(
      'members', u.members, 'guests', u.guests, 'projects', u.projects, 'archivedProjects', u.archived_projects,
      'pages', u.pages),
    'storage', jsonb_build_object(
      'totalBytes', u.total_bytes, 'places', seen,
      'hiddenPlacesBytes', u.places_bytes - seen_bytes - deleted_bytes,
      'trashBytes', u.trash_bytes + deleted_bytes, 'otherBytes', u.other_bytes, 'personalBytes', u.personal_bytes,
      'limitBytes', (SELECT l.max_bytes FROM app.workspace_storage_limit l WHERE l.workspace_id = ws)),
    'activity', jsonb_build_object(
      'calculatedAt', to_char(u.weekly_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'from', u.first_day, 'to', u.last_day, 'activeMembers', u.active_members, 'completedTasks', u.completed_tasks,
      'editedPages', u.edited_pages, 'agentShare', u.agent_share, 'agents', u.agents));
END;
$$;

REVOKE EXECUTE ON FUNCTION app.require_storage(uuid, bigint), app.add_storage(uuid, bigint),
  app.settle_workspace_storage(uuid), app.set_storage_limit(uuid, bigint, integer), app.read_storage_limits()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.settle_workspace_storage(uuid), app.set_storage_limit(uuid, bigint, integer),
  app.read_storage_limits() TO buketz_app;
