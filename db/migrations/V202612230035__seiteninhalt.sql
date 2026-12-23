-- The content of a page as blocks. What counts is the log of its changes in app.page_change, each a
-- Yjs update. A checkpoint in app.page_state holds the whole state at one revision, so the current
-- content is the last checkpoint with every change after it.
--
-- A page without a checkpoint still has its content as Markdown in its current version. The first
-- change of the content stores the text as the checkpoint of revision 0. From then on the text is
-- only a part of that version, and later versions have none.

ALTER TABLE app.page_version ALTER COLUMN content DROP NOT NULL;

-- One row per page. Its lock orders the changes, which leaves no gap between the revisions. Not a
-- part of app.page, where every change of the content would count as a version.
CREATE TABLE app.page_head (
  page_id        uuid    NOT NULL PRIMARY KEY,
  workspace_id   uuid    NOT NULL,
  revision       integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  -- Revision of the last checkpoint.
  state_revision integer CHECK (state_revision BETWEEN 0 AND revision),
  CHECK (revision = 0 OR state_revision IS NOT NULL),
  -- Highest revision that a version of the content covers. The log up to it may be deleted.
  covered_revision integer CHECK (covered_revision BETWEEN 0 AND revision),
  FOREIGN KEY (page_id, workspace_id) REFERENCES app.page (id, workspace_id) ON DELETE CASCADE
);

CREATE TABLE app.page_state (
  page_id      uuid        NOT NULL,
  workspace_id uuid        NOT NULL,
  revision     integer     NOT NULL CHECK (revision >= 0),
  -- Of the blocks, see src/lib/pages/format.
  format       integer     NOT NULL CHECK (format > 0),
  state        bytea       NOT NULL CHECK (octet_length(state) > 0),
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (page_id, revision),
  FOREIGN KEY (page_id, workspace_id) REFERENCES app.page (id, workspace_id) ON DELETE CASCADE
);
-- Deferred, because both rows go together with their page.
ALTER TABLE app.page_head ADD CONSTRAINT page_head_state_fkey FOREIGN KEY (page_id, state_revision)
  REFERENCES app.page_state (page_id, revision) DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE app.page_change (
  page_id          uuid        NOT NULL,
  workspace_id     uuid        NOT NULL,
  revision         integer     NOT NULL CHECK (revision > 0),
  yjs_update       bytea       NOT NULL CHECK (octet_length(yjs_update) > 0),
  -- IDs of the blocks it added, changed, moved or removed.
  blocks           text[]      NOT NULL,
  created_by       uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_by_token uuid        REFERENCES app.api_token (id) ON DELETE SET NULL,
  -- Not the start of the transaction, which may have waited for the lock of the page.
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (page_id, revision),
  FOREIGN KEY (page_id, workspace_id) REFERENCES app.page (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX page_change_created_by_idx ON app.page_change (created_by);
CREATE INDEX page_change_created_by_token_idx ON app.page_change (created_by_token);

-- The blocks of a revision as JSON for search and references. Derived, can be built anew any time.
CREATE TABLE app.page_content (
  page_id      uuid    NOT NULL PRIMARY KEY,
  workspace_id uuid    NOT NULL,
  revision     integer NOT NULL CHECK (revision >= 0),
  content      jsonb   NOT NULL,
  FOREIGN KEY (page_id, workspace_id) REFERENCES app.page (id, workspace_id) ON DELETE CASCADE
);

-- Every page has a head. Definer: no other way adds one, so there is no policy for it.
CREATE FUNCTION app.add_page_head() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO app.page_head (page_id, workspace_id) VALUES (NEW.id, NEW.workspace_id);
  RETURN NULL;
END;
$$;
CREATE TRIGGER page_head_added AFTER INSERT ON app.page
  FOR EACH ROW EXECUTE FUNCTION app.add_page_head();

-- Tells who holds a page open that it has a new revision. Only id and number, because every role
-- that may connect can listen. What changed is read with the rights of whoever is told.
CREATE FUNCTION app.notify_page_change() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM pg_notify('buketz_pages', NEW.page_id || ' ' || NEW.revision);
  RETURN NULL;
END;
$$;
CREATE TRIGGER page_change_notify AFTER INSERT ON app.page_change
  FOR EACH ROW EXECUTE FUNCTION app.notify_page_change();

ALTER TABLE app.page_head ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.page_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.page_change ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.page_content ENABLE ROW LEVEL SECURITY;

-- The subselects are subject to the policies of app.page and app.page_head. They follow a page that
-- moves to another place.
CREATE POLICY page_head_select ON app.page_head FOR SELECT
  USING (EXISTS (SELECT 1 FROM app.page p WHERE p.id = page_id));
CREATE POLICY page_head_update ON app.page_head FOR UPDATE
  USING (EXISTS (SELECT 1 FROM app.page p
                  WHERE p.id = page_id AND app.has_place_permission(p.place_id, 'project.edit')))
  WITH CHECK (EXISTS (SELECT 1 FROM app.page p
                       WHERE p.id = page_id AND app.has_place_permission(p.place_id, 'project.edit')));

-- Who may see the page gets what the current content consists of. Everything older is for those who
-- edit, whose changes may be based on it. No update and no delete policy for both tables.
CREATE POLICY page_state_select ON app.page_state FOR SELECT
  USING (
    EXISTS (SELECT 1 FROM app.page_head h
             WHERE h.page_id = page_state.page_id AND h.state_revision = page_state.revision)
    OR EXISTS (SELECT 1 FROM app.page p
                WHERE p.id = page_state.page_id
                  AND p.place_id IN (SELECT app.places_with_permission('project.edit')))
  );
CREATE POLICY page_state_insert ON app.page_state FOR INSERT
  WITH CHECK (EXISTS (SELECT 1 FROM app.page p
                       WHERE p.id = page_id AND app.has_place_permission(p.place_id, 'project.edit')));
CREATE POLICY page_change_select ON app.page_change FOR SELECT
  USING (
    EXISTS (SELECT 1 FROM app.page_head h
             WHERE h.page_id = page_change.page_id AND h.state_revision < page_change.revision)
    OR EXISTS (SELECT 1 FROM app.page p
                WHERE p.id = page_change.page_id
                  AND p.place_id IN (SELECT app.places_with_permission('project.edit')))
  );
CREATE POLICY page_change_insert ON app.page_change FOR INSERT
  WITH CHECK (
    created_by = app.acting_account()
    AND created_by_token IS NOT DISTINCT FROM app.acting_token()
    AND EXISTS (SELECT 1 FROM app.page p
                 WHERE p.id = page_id AND app.has_place_permission(p.place_id, 'project.edit'))
  );

CREATE POLICY page_content_select ON app.page_content FOR SELECT
  USING (EXISTS (SELECT 1 FROM app.page p WHERE p.id = page_id));
CREATE POLICY page_content_insert ON app.page_content FOR INSERT
  WITH CHECK (EXISTS (SELECT 1 FROM app.page p
                       WHERE p.id = page_id AND app.has_place_permission(p.place_id, 'project.edit')));
CREATE POLICY page_content_update ON app.page_content FOR UPDATE
  USING (EXISTS (SELECT 1 FROM app.page p
                  WHERE p.id = page_id AND app.has_place_permission(p.place_id, 'project.edit')))
  WITH CHECK (EXISTS (SELECT 1 FROM app.page p
                       WHERE p.id = page_id AND app.has_place_permission(p.place_id, 'project.edit')));

-- For the job that follows the content, which may have to tell about a page whose last writer may
-- no longer see it. Definer: the caller names a page and nothing else, so all it can say is that
-- this page changed. Requests act for an account and record with their own rights.
CREATE FUNCTION app.record_page_change(page uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  found_page record;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker records this' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Locked before the head of the sequence, so that it does not move in between.
  SELECT p.workspace_id, p.place_id, p.version INTO found_page
    FROM app.page p WHERE p.id = page FOR SHARE;
  IF FOUND THEN
    PERFORM app.append_change(found_page.workspace_id, found_page.place_id, 'page', page,
      'upsert', found_page.version, NULL);
  END IF;
END;
$$;

-- Cleanup by the worker, the only way to delete from the log. Per page everything up to the last
-- checkpoint that a version covers and that no base needs any more goes, at most `batch` rows of
-- each table. An hour more than the day of a base, for a write that is converted at that moment.
CREATE FUNCTION app.delete_covered_page_history(batch integer) RETURNS integer
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH kept AS (
    SELECT h.page_id,
           (SELECT max(s.revision) FROM app.page_state s
             WHERE s.page_id = h.page_id
               AND s.revision <= LEAST(h.state_revision, h.covered_revision,
                     -- The oldest revision that may still be a base.
                     COALESCE((SELECT min(c.revision) - 1 FROM app.page_change c
                                WHERE c.page_id = h.page_id
                                  AND c.created_at > now() - interval '25 hours'), h.revision))
           ) AS revision
      FROM app.page_head h
     WHERE h.covered_revision IS NOT NULL
  ), changes AS (
    DELETE FROM app.page_change d
     WHERE (d.page_id, d.revision) IN (
       SELECT c.page_id, c.revision FROM kept k
         JOIN app.page_change c ON c.page_id = k.page_id AND c.revision <= k.revision
        LIMIT batch)
    RETURNING 1
  ), states AS (
    DELETE FROM app.page_state d
     WHERE (d.page_id, d.revision) IN (
       SELECT s.page_id, s.revision FROM kept k
         JOIN app.page_state s ON s.page_id = k.page_id AND s.revision < k.revision
        LIMIT batch)
    RETURNING 1
  )
  SELECT (SELECT count(*) FROM changes)::integer + (SELECT count(*) FROM states)::integer
$$;

-- Jobs that stand for the same work, such as following the changes of one page. One of them waits
-- at a time, while another one may be running.
ALTER TABLE app.job ADD COLUMN key text;
CREATE UNIQUE INDEX job_waiting_key_idx ON app.job (type, key) WHERE status = 'queued' AND key IS NOT NULL;

-- Last, because the deferred foreign key leaves events that no ALTER TABLE may follow.
INSERT INTO app.page_head (page_id, workspace_id) SELECT id, workspace_id FROM app.page;
