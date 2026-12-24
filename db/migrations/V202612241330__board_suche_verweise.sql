-- Boards in the search, in the links between objects and in the usages of files. All three are derived
-- from the content by the job that follows it and can be built anew at any time. Name, place and trash
-- of a board count at once.
--
-- The files that move with pages and boards follow one rule for both, so what the functions for them
-- need of a page and of a board has one shape, app.content.
--
-- A board also gets a symbol, by the rules of that of a page.

-- What the elements of a board say, from back to front.
CREATE TABLE app.board_content (
  board_id     uuid    NOT NULL PRIMARY KEY,
  workspace_id uuid    NOT NULL,
  -- Of the content it was derived from.
  revision     integer NOT NULL CHECK (revision >= 0),
  body         text    NOT NULL,
  FOREIGN KEY (board_id, workspace_id) REFERENCES app.board (id, workspace_id) ON DELETE CASCADE
);

-- What the links of elements lead to, but for files.
CREATE TABLE app.board_reference (
  board_id            uuid NOT NULL,
  workspace_id        uuid NOT NULL,
  element_id          text NOT NULL,
  target_page_id      uuid,
  target_task_id      uuid,
  target_project_id   uuid,
  target_teamspace_id uuid,
  target_board_id     uuid,
  FOREIGN KEY (board_id, workspace_id) REFERENCES app.board (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (target_page_id, workspace_id) REFERENCES app.page (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (target_task_id, workspace_id) REFERENCES app.task (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (target_project_id, workspace_id) REFERENCES app.project (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (target_teamspace_id, workspace_id) REFERENCES app.teamspace (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (target_board_id, workspace_id) REFERENCES app.board (id, workspace_id) ON DELETE CASCADE,
  CHECK (num_nonnulls(target_page_id, target_task_id, target_project_id, target_teamspace_id, target_board_id) = 1),
  CHECK (target_board_id <> board_id)
);
CREATE UNIQUE INDEX board_reference_key ON app.board_reference (board_id, element_id,
  COALESCE(target_page_id, target_task_id, target_project_id, target_teamspace_id, target_board_id));
CREATE INDEX board_reference_target_page_idx ON app.board_reference (target_page_id) WHERE target_page_id IS NOT NULL;
CREATE INDEX board_reference_target_task_idx ON app.board_reference (target_task_id) WHERE target_task_id IS NOT NULL;
CREATE INDEX board_reference_target_project_idx ON app.board_reference (target_project_id) WHERE target_project_id IS NOT NULL;
CREATE INDEX board_reference_target_teamspace_idx ON app.board_reference (target_teamspace_id) WHERE target_teamspace_id IS NOT NULL;
CREATE INDEX board_reference_target_board_idx ON app.board_reference (target_board_id) WHERE target_board_id IS NOT NULL;

CREATE TABLE app.board_file_usage (
  board_id     uuid    NOT NULL,
  workspace_id uuid    NOT NULL,
  element_id   text    NOT NULL,
  file_id      uuid    NOT NULL,
  -- An image does, a link to the file does not. Only what a board shows moves with it.
  shows        boolean NOT NULL,
  PRIMARY KEY (board_id, element_id, file_id),
  FOREIGN KEY (board_id, workspace_id) REFERENCES app.board (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (file_id, workspace_id) REFERENCES app.file (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX board_file_usage_file_idx ON app.board_file_usage (file_id, board_id);

-- The other way round: what a text or somebody by hand links to a board.
ALTER TABLE app.page_reference
  ADD COLUMN target_board_id uuid,
  ADD FOREIGN KEY (target_board_id, workspace_id) REFERENCES app.board (id, workspace_id) ON DELETE CASCADE,
  DROP CONSTRAINT page_reference_check,
  ADD CONSTRAINT page_reference_target_check
    CHECK (num_nonnulls(target_page_id, target_task_id, target_project_id, target_board_id) = 1);
DROP INDEX app.page_reference_key;
CREATE UNIQUE INDEX page_reference_key ON app.page_reference
  (page_id, block_id, COALESCE(target_page_id, target_task_id, target_project_id, target_board_id));
CREATE INDEX page_reference_target_board_idx ON app.page_reference (target_board_id) WHERE target_board_id IS NOT NULL;

ALTER TABLE app.task_reference
  ADD COLUMN target_board_id uuid,
  ADD FOREIGN KEY (target_board_id, workspace_id) REFERENCES app.board (id, workspace_id) ON DELETE CASCADE,
  DROP CONSTRAINT task_reference_check,
  ADD CONSTRAINT task_reference_target_check
    CHECK (num_nonnulls(target_page_id, target_task_id, target_project_id, target_board_id) = 1);
DROP INDEX app.task_reference_key;
CREATE UNIQUE INDEX task_reference_key ON app.task_reference
  (task_id, COALESCE(target_page_id, target_task_id, target_project_id, target_board_id));
CREATE INDEX task_reference_target_board_idx ON app.task_reference (target_board_id) WHERE target_board_id IS NOT NULL;

ALTER TABLE app.object_link
  ADD COLUMN source_board_id uuid,
  ADD COLUMN target_board_id uuid,
  ADD FOREIGN KEY (source_board_id, workspace_id) REFERENCES app.board (id, workspace_id) ON DELETE CASCADE,
  ADD FOREIGN KEY (target_board_id, workspace_id) REFERENCES app.board (id, workspace_id) ON DELETE CASCADE,
  DROP CONSTRAINT object_link_check,
  DROP CONSTRAINT object_link_check1,
  DROP CONSTRAINT object_link_check2,
  ADD CONSTRAINT object_link_source_check CHECK (num_nonnulls(source_page_id, source_task_id, source_board_id) = 1),
  ADD CONSTRAINT object_link_target_check CHECK (num_nonnulls(target_page_id, target_task_id, target_board_id) = 1),
  -- Two tasks have links of their own.
  ADD CONSTRAINT object_link_tasks_check CHECK (num_nonnulls(source_task_id, target_task_id) < 2),
  ADD CONSTRAINT object_link_boards_check CHECK (source_board_id <> target_board_id);
DROP INDEX app.object_link_pair_key;
CREATE UNIQUE INDEX object_link_pair_key ON app.object_link (
  LEAST(COALESCE(source_page_id, source_task_id, source_board_id), COALESCE(target_page_id, target_task_id, target_board_id)),
  GREATEST(COALESCE(source_page_id, source_task_id, source_board_id), COALESCE(target_page_id, target_task_id, target_board_id)));
CREATE INDEX object_link_source_board_idx ON app.object_link (source_board_id) WHERE source_board_id IS NOT NULL;
CREATE INDEX object_link_target_board_idx ON app.object_link (target_board_id) WHERE target_board_id IS NOT NULL;

-- As before, also for boards. The link of an element is one of a text.
CREATE OR REPLACE VIEW app.link_end WITH (security_invoker = true) AS
  SELECT 'manual'::text AS origin, 'page'::text AS source_kind, source_page_id AS source_id, 'page'::text AS target_kind, target_page_id AS target_id
    FROM app.object_link WHERE source_page_id IS NOT NULL AND target_page_id IS NOT NULL
  UNION ALL
  SELECT 'manual'::text AS origin, 'page'::text AS source_kind, source_page_id AS source_id, 'task'::text AS target_kind, target_task_id AS target_id
    FROM app.object_link WHERE source_page_id IS NOT NULL AND target_task_id IS NOT NULL
  UNION ALL
  SELECT 'manual'::text AS origin, 'page'::text AS source_kind, source_page_id AS source_id, 'board'::text AS target_kind, target_board_id AS target_id
    FROM app.object_link WHERE source_page_id IS NOT NULL AND target_board_id IS NOT NULL
  UNION ALL
  SELECT 'manual'::text AS origin, 'task'::text AS source_kind, source_task_id AS source_id, 'page'::text AS target_kind, target_page_id AS target_id
    FROM app.object_link WHERE source_task_id IS NOT NULL AND target_page_id IS NOT NULL
  UNION ALL
  SELECT 'manual'::text AS origin, 'task'::text AS source_kind, source_task_id AS source_id, 'board'::text AS target_kind, target_board_id AS target_id
    FROM app.object_link WHERE source_task_id IS NOT NULL AND target_board_id IS NOT NULL
  UNION ALL
  SELECT 'manual'::text AS origin, 'board'::text AS source_kind, source_board_id AS source_id, 'page'::text AS target_kind, target_page_id AS target_id
    FROM app.object_link WHERE source_board_id IS NOT NULL AND target_page_id IS NOT NULL
  UNION ALL
  SELECT 'manual'::text AS origin, 'board'::text AS source_kind, source_board_id AS source_id, 'task'::text AS target_kind, target_task_id AS target_id
    FROM app.object_link WHERE source_board_id IS NOT NULL AND target_task_id IS NOT NULL
  UNION ALL
  SELECT 'manual'::text AS origin, 'board'::text AS source_kind, source_board_id AS source_id, 'board'::text AS target_kind, target_board_id AS target_id
    FROM app.object_link WHERE source_board_id IS NOT NULL AND target_board_id IS NOT NULL
  UNION ALL
  SELECT 'text'::text AS origin, 'page'::text AS source_kind, page_id AS source_id, 'page'::text AS target_kind, target_page_id AS target_id
    FROM app.page_reference WHERE target_page_id IS NOT NULL
  UNION ALL
  SELECT 'text'::text AS origin, 'page'::text AS source_kind, page_id AS source_id, 'task'::text AS target_kind, target_task_id AS target_id
    FROM app.page_reference WHERE target_task_id IS NOT NULL
  UNION ALL
  SELECT 'text'::text AS origin, 'page'::text AS source_kind, page_id AS source_id, 'project'::text AS target_kind, target_project_id AS target_id
    FROM app.page_reference WHERE target_project_id IS NOT NULL
  UNION ALL
  SELECT 'text'::text AS origin, 'page'::text AS source_kind, page_id AS source_id, 'board'::text AS target_kind, target_board_id AS target_id
    FROM app.page_reference WHERE target_board_id IS NOT NULL
  UNION ALL
  SELECT 'description'::text AS origin, 'task'::text AS source_kind, task_id AS source_id, 'page'::text AS target_kind, target_page_id AS target_id
    FROM app.task_reference WHERE target_page_id IS NOT NULL
  UNION ALL
  SELECT 'description'::text AS origin, 'task'::text AS source_kind, task_id AS source_id, 'task'::text AS target_kind, target_task_id AS target_id
    FROM app.task_reference WHERE target_task_id IS NOT NULL
  UNION ALL
  SELECT 'description'::text AS origin, 'task'::text AS source_kind, task_id AS source_id, 'project'::text AS target_kind, target_project_id AS target_id
    FROM app.task_reference WHERE target_project_id IS NOT NULL
  UNION ALL
  SELECT 'description'::text AS origin, 'task'::text AS source_kind, task_id AS source_id, 'board'::text AS target_kind, target_board_id AS target_id
    FROM app.task_reference WHERE target_board_id IS NOT NULL
  UNION ALL
  SELECT 'text'::text AS origin, 'board'::text AS source_kind, board_id AS source_id, 'page'::text AS target_kind, target_page_id AS target_id
    FROM app.board_reference WHERE target_page_id IS NOT NULL
  UNION ALL
  SELECT 'text'::text AS origin, 'board'::text AS source_kind, board_id AS source_id, 'task'::text AS target_kind, target_task_id AS target_id
    FROM app.board_reference WHERE target_task_id IS NOT NULL
  UNION ALL
  SELECT 'text'::text AS origin, 'board'::text AS source_kind, board_id AS source_id, 'project'::text AS target_kind, target_project_id AS target_id
    FROM app.board_reference WHERE target_project_id IS NOT NULL
  UNION ALL
  SELECT 'text'::text AS origin, 'board'::text AS source_kind, board_id AS source_id, 'teamspace'::text AS target_kind, target_teamspace_id AS target_id
    FROM app.board_reference WHERE target_teamspace_id IS NOT NULL
  UNION ALL
  SELECT 'text'::text AS origin, 'board'::text AS source_kind, board_id AS source_id, 'board'::text AS target_kind, target_board_id AS target_id
    FROM app.board_reference WHERE target_board_id IS NOT NULL;

ALTER TABLE app.board_content ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.board_reference ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.board_file_usage ENABLE ROW LEVEL SECURITY;

-- The subselects are subject to the policies of the ends. No policy for writing any of the three: only
-- app.follow_board_content does.
CREATE POLICY board_content_select ON app.board_content FOR SELECT
  USING (EXISTS (SELECT 1 FROM app.board b WHERE b.id = board_id));
CREATE POLICY board_reference_select ON app.board_reference FOR SELECT
  USING (
    EXISTS (SELECT 1 FROM app.board b WHERE b.id = board_id AND b.deleted_at IS NULL)
    AND (target_page_id IS NULL OR EXISTS (SELECT 1 FROM app.page p WHERE p.id = target_page_id AND p.deleted_at IS NULL))
    AND (target_task_id IS NULL OR EXISTS (SELECT 1 FROM app.task t WHERE t.id = target_task_id AND t.deleted_at IS NULL))
    AND (target_project_id IS NULL OR EXISTS (SELECT 1 FROM app.project pr WHERE pr.id = target_project_id))
    AND (target_teamspace_id IS NULL OR EXISTS (SELECT 1 FROM app.teamspace ts WHERE ts.id = target_teamspace_id))
    AND (target_board_id IS NULL OR EXISTS (SELECT 1 FROM app.board b WHERE b.id = target_board_id AND b.deleted_at IS NULL))
  );
CREATE POLICY board_reference_not_shared ON app.board_reference AS RESTRICTIVE
  USING ((SELECT current_setting('buketz.shared_pages', true)) IS DISTINCT FROM 'on');
CREATE POLICY board_file_usage_select ON app.board_file_usage FOR SELECT
  USING (
    EXISTS (SELECT 1 FROM app.file f WHERE f.id = file_id)
    AND EXISTS (SELECT 1 FROM app.board b WHERE b.id = board_id AND b.deleted_at IS NULL)
  );

-- As before, also for boards.
ALTER POLICY page_reference_select ON app.page_reference
  USING (
    EXISTS (SELECT 1 FROM app.page p WHERE p.id = page_id AND p.deleted_at IS NULL)
    AND (target_page_id IS NULL OR EXISTS (SELECT 1 FROM app.page p WHERE p.id = target_page_id AND p.deleted_at IS NULL))
    AND (target_task_id IS NULL OR EXISTS (SELECT 1 FROM app.task t WHERE t.id = target_task_id AND t.deleted_at IS NULL))
    AND (target_project_id IS NULL OR EXISTS (SELECT 1 FROM app.project pr WHERE pr.id = target_project_id))
    AND (target_board_id IS NULL OR EXISTS (SELECT 1 FROM app.board b WHERE b.id = target_board_id AND b.deleted_at IS NULL))
  );
ALTER POLICY task_reference_select ON app.task_reference
  USING (
    EXISTS (SELECT 1 FROM app.task t WHERE t.id = task_id AND t.deleted_at IS NULL)
    AND (target_page_id IS NULL OR EXISTS (SELECT 1 FROM app.page p WHERE p.id = target_page_id AND p.deleted_at IS NULL))
    AND (target_task_id IS NULL OR EXISTS (SELECT 1 FROM app.task t WHERE t.id = target_task_id AND t.deleted_at IS NULL))
    AND (target_project_id IS NULL OR EXISTS (SELECT 1 FROM app.project pr WHERE pr.id = target_project_id))
    AND (target_board_id IS NULL OR EXISTS (SELECT 1 FROM app.board b WHERE b.id = target_board_id AND b.deleted_at IS NULL))
  );
ALTER POLICY object_link_select ON app.object_link
  USING (
    (source_page_id IS NULL OR EXISTS (SELECT 1 FROM app.page p WHERE p.id = source_page_id AND p.deleted_at IS NULL))
    AND (source_task_id IS NULL OR EXISTS (SELECT 1 FROM app.task t WHERE t.id = source_task_id AND t.deleted_at IS NULL))
    AND (source_board_id IS NULL OR EXISTS (SELECT 1 FROM app.board b WHERE b.id = source_board_id AND b.deleted_at IS NULL))
    AND (target_page_id IS NULL OR EXISTS (SELECT 1 FROM app.page p WHERE p.id = target_page_id AND p.deleted_at IS NULL))
    AND (target_task_id IS NULL OR EXISTS (SELECT 1 FROM app.task t WHERE t.id = target_task_id AND t.deleted_at IS NULL))
    AND (target_board_id IS NULL OR EXISTS (SELECT 1 FROM app.board b WHERE b.id = target_board_id AND b.deleted_at IS NULL))
  );
ALTER POLICY object_link_insert ON app.object_link
  WITH CHECK (
    created_by = app.acting_account()
    AND created_by_token IS NOT DISTINCT FROM app.acting_token()
    AND (source_page_id IS NULL OR EXISTS (SELECT 1 FROM app.page p WHERE p.id = source_page_id AND p.deleted_at IS NULL))
    AND (source_task_id IS NULL OR EXISTS (SELECT 1 FROM app.task t WHERE t.id = source_task_id AND t.deleted_at IS NULL))
    AND (source_board_id IS NULL OR EXISTS (SELECT 1 FROM app.board b WHERE b.id = source_board_id AND b.deleted_at IS NULL))
    AND (target_page_id IS NULL OR EXISTS (SELECT 1 FROM app.page p WHERE p.id = target_page_id AND p.deleted_at IS NULL))
    AND (target_task_id IS NULL OR EXISTS (SELECT 1 FROM app.task t WHERE t.id = target_task_id AND t.deleted_at IS NULL))
    AND (target_board_id IS NULL OR EXISTS (SELECT 1 FROM app.board b WHERE b.id = target_board_id AND b.deleted_at IS NULL))
    AND (
      EXISTS (SELECT 1 FROM app.page p WHERE p.id IN (source_page_id, target_page_id)
              AND app.has_place_permission(p.place_id, 'project.edit'))
      OR EXISTS (SELECT 1 FROM app.board b WHERE b.id IN (source_board_id, target_board_id)
                 AND app.has_place_permission(b.place_id, 'project.edit'))
      OR app.has_task_permission(COALESCE(source_task_id, target_task_id), 'project.edit'))
  );
ALTER POLICY object_link_delete ON app.object_link
  USING (
      EXISTS (SELECT 1 FROM app.page p WHERE p.id IN (source_page_id, target_page_id)
              AND app.has_place_permission(p.place_id, 'project.edit'))
      OR EXISTS (SELECT 1 FROM app.board b WHERE b.id IN (source_board_id, target_board_id)
                 AND app.has_place_permission(b.place_id, 'project.edit'))
      OR app.has_task_permission(COALESCE(source_task_id, target_task_id), 'project.edit')
  );

-- As before, also for boards and teamspaces.
CREATE OR REPLACE FUNCTION app.sees_link_end(kind text, object uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE kind
    WHEN 'page' THEN (SELECT CASE WHEN p.deleted_at IS NULL AND NOT app.is_place_trashed(p.place_id)
                                    THEN app.has_place_permission(p.place_id, 'project.view')
                                  WHEN app.is_concealed(p.place_id) THEN false END
                        FROM app.page p WHERE p.id = object)
    WHEN 'task' THEN (SELECT CASE WHEN t.deleted_at IS NULL AND NOT app.is_task_away(t.id)
                                    THEN app.has_task_permission(t.id, 'project.view')
                                  WHEN app.is_concealed_task(t.id) THEN false END
                        FROM app.task t WHERE t.id = object)
    WHEN 'project' THEN (SELECT CASE WHEN NOT app.is_place_trashed(pr.id)
                                       THEN app.has_place_permission(pr.id, 'project.view')
                                     WHEN app.is_concealed(pr.id) THEN false END
                           FROM app.project pr WHERE pr.id = object)
    WHEN 'board' THEN (SELECT CASE WHEN b.deleted_at IS NULL AND NOT app.is_place_trashed(b.place_id)
                                     THEN app.has_place_permission(b.place_id, 'project.view')
                                   WHEN app.is_concealed(b.place_id) THEN false END
                         FROM app.board b WHERE b.id = object)
    WHEN 'teamspace' THEN (SELECT CASE WHEN NOT app.is_place_trashed(ts.id)
                                         THEN app.has_place_permission(ts.id, 'project.view') END
                             FROM app.teamspace ts WHERE ts.id = object)
  END
$$;

-- As before, also for boards.
CREATE OR REPLACE FUNCTION app.count_hidden_links(kind text, object uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN app.sees_link_end(kind, object) THEN (
    SELECT count(*)::integer FROM (
      SELECT 'outgoing' AS direction, l.origin, l.target_kind AS other_kind, l.target_id AS other_id
        FROM app.link_end l WHERE l.source_kind = count_hidden_links.kind AND l.source_id = object
      UNION
      SELECT 'incoming', l.origin, l.source_kind, l.source_id
        FROM app.link_end l WHERE l.target_kind = count_hidden_links.kind AND l.target_id = object
    ) e WHERE app.sees_link_end(e.other_kind, e.other_id) IS FALSE
       AND NOT (e.direction = 'incoming' AND CASE e.other_kind
         WHEN 'page' THEN app.is_private_place((SELECT p.place_id FROM app.page p WHERE p.id = e.other_id))
         WHEN 'board' THEN app.is_private_place((SELECT b.place_id FROM app.board b WHERE b.id = e.other_id))
         WHEN 'task' THEN app.is_concealed_task(e.other_id) ELSE false END)
  ) ELSE 0 END
$$;

-- As before, also for boards and teamspaces.
CREATE OR REPLACE FUNCTION app.record_link_changes(kinds text[], objects uuid[], source_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  o record;
  hidden CONSTANT boolean := app.is_private_task(source_id) OR EXISTS (
    SELECT 1 FROM app.page p WHERE p.id = source_id AND app.is_private_place(p.place_id)) OR EXISTS (
    SELECT 1 FROM app.board b WHERE b.id = source_id AND app.is_private_place(b.place_id));
BEGIN
  FOR o IN
    SELECT DISTINCT e.kind, e.id FROM unnest(kinds, objects) AS e (kind, id) ORDER BY e.id
  LOOP
    IF o.kind = 'page' THEN
      PERFORM app.append_change(p.workspace_id, p.place_id, 'page', p.id, 'upsert', p.version, NULL)
         FROM app.page p WHERE p.id = o.id AND p.deleted_at IS NULL
          AND (NOT hidden OR app.is_private_place(p.place_id))
          AND (app.acting_account() IS NULL OR app.is_workspace_member(p.workspace_id));
    ELSIF o.kind = 'task' THEN
      PERFORM app.append_task_change(t.id, 'task', t.id, 'upsert', t.version)
         FROM app.task t WHERE t.id = o.id AND t.deleted_at IS NULL
          AND (NOT hidden OR app.is_private_task(t.id))
          AND (app.acting_account() IS NULL OR app.is_workspace_member(t.workspace_id));
    ELSIF o.kind = 'board' THEN
      PERFORM app.append_change(b.workspace_id, b.place_id, 'board', b.id, 'upsert', b.version, NULL)
         FROM app.board b WHERE b.id = o.id AND b.deleted_at IS NULL
          AND (NOT hidden OR app.is_private_place(b.place_id))
          AND (app.acting_account() IS NULL OR app.is_workspace_member(b.workspace_id));
    ELSIF o.kind = 'teamspace' THEN
      -- Never part of a personal area.
      PERFORM app.append_change(ts.workspace_id, ts.id, 'teamspace', ts.id, 'upsert', ts.version, NULL)
         FROM app.teamspace ts WHERE ts.id = o.id AND NOT hidden
          AND (app.acting_account() IS NULL OR app.is_workspace_member(ts.workspace_id));
    ELSIF o.kind = 'project' THEN
      PERFORM app.append_change(pr.workspace_id, pr.id, 'project', pr.id, 'upsert', pr.version, NULL)
         FROM app.project pr WHERE pr.id = o.id
          AND (NOT hidden OR app.is_private_place(pr.id))
          AND (app.acting_account() IS NULL OR app.is_workspace_member(pr.workspace_id));
    END IF;
  END LOOP;
END;
$$;

-- Pages and boards in one shape, for what follows from the content of either. Each arm asks by the id
-- of its own table. Internal, like the three after it.
CREATE VIEW app.content WITH (security_invoker = true) AS
  SELECT p.id, p.workspace_id, p.place_id, p.created_by, p.created_by_token, h.revision,
         -- The revision that everything derived stands at, null when nothing was.
         c.revision AS followed,
         -- Of a page that is not a document yet.
         CASE WHEN h.state_revision IS NULL THEN (
           SELECT v.content FROM app.page_version v WHERE v.page_id = p.id AND v.number = p.title_version) END AS markdown
    FROM app.page p JOIN app.page_head h ON h.page_id = p.id LEFT JOIN app.page_content c ON c.page_id = p.id
  UNION ALL
  SELECT b.id, b.workspace_id, b.place_id, b.created_by, b.created_by_token, h.revision, c.revision, NULL
    FROM app.board b JOIN app.board_head h ON h.board_id = b.id LEFT JOIN app.board_content c ON c.board_id = b.id;
-- parts: the blocks or elements that the change concerns.
CREATE VIEW app.content_change WITH (security_invoker = true) AS
  SELECT page_id AS content_id, revision, blocks AS parts, yjs_update, created_by, created_by_token FROM app.page_change
  UNION ALL
  SELECT board_id, revision, elements, yjs_update, created_by, created_by_token FROM app.board_change;
CREATE VIEW app.content_checkpoint WITH (security_invoker = true) AS
  SELECT page_id AS content_id, revision, state FROM app.page_state
  UNION ALL
  SELECT board_id, revision, state FROM app.board_state;
CREATE VIEW app.content_file WITH (security_invoker = true) AS
  SELECT page_id AS content_id, block_id AS part, file_id, true AS shows FROM app.page_file_usage
  UNION ALL
  SELECT board_id, element_id, file_id, shows FROM app.board_file_usage;
REVOKE ALL ON app.content, app.content_change, app.content_checkpoint, app.content_file FROM buketz_app;

-- Whether whoever last changed the part of a page or board sees what it names now. An address is
-- typed freely, and a number of hidden links would tell its author that an id exists.
CREATE FUNCTION app.author_sees(of_content uuid, of_part text, kind text, target uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  author record;
  seen boolean;
BEGIN
  IF app.acting_account() IS NULL THEN
    SELECT x.created_by, x.created_by_token INTO author FROM (
      (SELECT 1 AS n, g.created_by, g.created_by_token FROM app.content_change g
        WHERE g.content_id = of_content AND of_part = ANY (g.parts) ORDER BY g.revision DESC LIMIT 1)
      UNION ALL
      -- Not in the log, or not any more.
      SELECT 2, c.created_by, c.created_by_token FROM app.content c WHERE c.id = of_content) x
      ORDER BY x.n LIMIT 1;
    IF author.created_by IS NULL THEN
      RETURN false;
    END IF;
    PERFORM set_config('buketz.acting_account', author.created_by::text, true),
            set_config('buketz.acting_token', COALESCE(author.created_by_token::text, ''), true);
    seen := CASE WHEN kind = 'file' THEN app.sees_file(target) ELSE app.sees_link_end(kind, target) END;
    PERFORM set_config('buketz.acting_account', '', true), set_config('buketz.acting_token', '', true);
  ELSE
    seen := CASE WHEN kind = 'file' THEN app.sees_file(target) ELSE app.sees_link_end(kind, target) END;
  END IF;
  RETURN COALESCE(seen, false);
END;
$$;
REVOKE EXECUTE ON FUNCTION app.author_sees(uuid, text, text, uuid) FROM PUBLIC;

-- As before, also for boards, which only an address names: what its author does not see stays out,
-- unless the page has named it before.
CREATE OR REPLACE FUNCTION app.set_page_references(of_page uuid, blocks text[], kinds text[], targets uuid[])
  RETURNS TABLE (end_kind text, end_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  found_page record;
  wanted jsonb;
BEGIN
  SELECT p.workspace_id, p.place_id INTO found_page
    FROM app.page p WHERE p.id = of_page AND p.deleted_at IS NULL;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF app.acting_account() IS NOT NULL
     AND NOT app.may_write_page(of_page, found_page.place_id) THEN
    RAISE EXCEPTION 'may not edit the page' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT COALESCE(jsonb_agg(DISTINCT jsonb_build_object('block_id', b.block, 'target_page_id', p.id,
           'target_task_id', t.id, 'target_project_id', pr.id, 'target_board_id', bo.id)), '[]')
    INTO wanted
    FROM unnest(blocks, kinds, targets) AS b (block, kind, target)
    LEFT JOIN app.page p ON b.kind = 'page' AND p.id = b.target AND p.id <> of_page
      AND p.workspace_id = found_page.workspace_id
    LEFT JOIN app.task t ON b.kind = 'task' AND t.id = b.target AND t.workspace_id = found_page.workspace_id
    LEFT JOIN app.project pr ON b.kind = 'project' AND pr.id = b.target
      AND pr.workspace_id = found_page.workspace_id
    LEFT JOIN app.board bo ON b.kind = 'board' AND bo.id = b.target AND bo.workspace_id = found_page.workspace_id
   WHERE num_nonnulls(p.id, t.id, pr.id, bo.id) = 1
     AND CASE WHEN b.kind <> 'board' OR EXISTS (SELECT 1 FROM app.page_reference r
                 WHERE r.page_id = of_page AND r.target_board_id = b.target) THEN true
              ELSE app.author_sees(of_page, b.block, b.kind, b.target) END;
  RETURN QUERY
    WITH old AS (
      SELECT DISTINCT r.target_page_id, r.target_task_id, r.target_project_id, r.target_board_id
        FROM app.page_reference r WHERE r.page_id = of_page
    ), new AS (
      SELECT DISTINCT w.target_page_id, w.target_task_id, w.target_project_id, w.target_board_id
        FROM jsonb_to_recordset(wanted)
          AS w (target_page_id uuid, target_task_id uuid, target_project_id uuid, target_board_id uuid)
    )
    SELECT CASE WHEN d.target_page_id IS NOT NULL THEN 'page'
                WHEN d.target_task_id IS NOT NULL THEN 'task'
                WHEN d.target_board_id IS NOT NULL THEN 'board' ELSE 'project' END,
           COALESCE(d.target_page_id, d.target_task_id, d.target_project_id, d.target_board_id)
      FROM ((SELECT * FROM old EXCEPT SELECT * FROM new)
            UNION ALL (SELECT * FROM new EXCEPT SELECT * FROM old)) d;
  DELETE FROM app.page_reference r WHERE r.page_id = of_page;
  INSERT INTO app.page_reference
      (page_id, workspace_id, block_id, target_page_id, target_task_id, target_project_id, target_board_id)
    SELECT of_page, found_page.workspace_id, w.block_id, w.target_page_id, w.target_task_id,
           w.target_project_id, w.target_board_id
      FROM jsonb_to_recordset(wanted)
        AS w (block_id text, target_page_id uuid, target_task_id uuid, target_project_id uuid, target_board_id uuid);
END;
$$;

-- As before, also for boards.
CREATE OR REPLACE FUNCTION app.set_task_references(of_task uuid, kinds text[], targets uuid[])
  RETURNS TABLE (end_kind text, end_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ws uuid;
  wanted jsonb;
BEGIN
  SELECT x.workspace_id INTO ws FROM app.task x WHERE x.id = of_task;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF app.acting_account() IS NOT NULL AND NOT app.has_task_permission(of_task, 'project.edit') THEN
    RAISE EXCEPTION 'may not edit the task' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT COALESCE(jsonb_agg(DISTINCT jsonb_build_object('target_page_id', p.id,
           'target_task_id', t.id, 'target_project_id', pr.id, 'target_board_id', bo.id)), '[]')
    INTO wanted
    FROM unnest(kinds, targets) AS b (kind, target)
    LEFT JOIN app.page p ON b.kind = 'page' AND p.id = b.target AND p.workspace_id = ws
    LEFT JOIN app.task t ON b.kind = 'task' AND t.id = b.target AND t.workspace_id = ws AND t.id <> of_task
    LEFT JOIN app.project pr ON b.kind = 'project' AND pr.id = b.target AND pr.workspace_id = ws
    LEFT JOIN app.board bo ON b.kind = 'board' AND bo.id = b.target AND bo.workspace_id = ws
   WHERE num_nonnulls(p.id, t.id, pr.id, bo.id) = 1
     AND (app.acting_account() IS NULL
       OR app.sees_link_end(b.kind, b.target)
       OR EXISTS (SELECT 1 FROM app.task_reference r WHERE r.task_id = of_task
                    AND COALESCE(r.target_page_id, r.target_task_id, r.target_project_id, r.target_board_id) = b.target));
  RETURN QUERY
    WITH old AS (
      SELECT r.target_page_id, r.target_task_id, r.target_project_id, r.target_board_id
        FROM app.task_reference r WHERE r.task_id = of_task
    ), new AS (
      SELECT w.target_page_id, w.target_task_id, w.target_project_id, w.target_board_id
        FROM jsonb_to_recordset(wanted)
          AS w (target_page_id uuid, target_task_id uuid, target_project_id uuid, target_board_id uuid)
    )
    SELECT CASE WHEN d.target_page_id IS NOT NULL THEN 'page'
                WHEN d.target_task_id IS NOT NULL THEN 'task'
                WHEN d.target_board_id IS NOT NULL THEN 'board' ELSE 'project' END,
           COALESCE(d.target_page_id, d.target_task_id, d.target_project_id, d.target_board_id)
      FROM ((SELECT * FROM old EXCEPT SELECT * FROM new)
            UNION ALL (SELECT * FROM new EXCEPT SELECT * FROM old)) d;
  DELETE FROM app.task_reference r WHERE r.task_id = of_task;
  INSERT INTO app.task_reference (task_id, workspace_id, target_page_id, target_task_id, target_project_id, target_board_id)
    SELECT of_task, ws, w.target_page_id, w.target_task_id, w.target_project_id, w.target_board_id
      FROM jsonb_to_recordset(wanted)
        AS w (target_page_id uuid, target_task_id uuid, target_project_id uuid, target_board_id uuid);
END;
$$;

-- As app.followed_page and its policy.
CREATE FUNCTION app.followed_board() RETURNS uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NULLIF(current_setting('buketz.followed_board', true), '')::uuid WHERE app.acting_account() IS NULL
$$;
CREATE POLICY board_followed_select ON app.board FOR SELECT
  USING (deleted_at IS NULL AND id = (SELECT app.followed_board()));

-- Replaces everything that is derived from a board by what a revision of its content holds, unless
-- a newer one was faster. Each element gives one row per target: kind is that of a link, or image for
-- the file that an image shows. Whoever put that there was asked for it then, so only links are
-- checked. Returns the other ends whose links have changed. For the worker, without an account.
CREATE FUNCTION app.follow_board_content(
  of_board uuid, of_revision integer, words text, elements text[], kinds text[], targets uuid[]
) RETURNS TABLE (end_kind text, end_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ws uuid;
  wanted jsonb;
  files jsonb;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker follows a board' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- From the outside in, like the deletion of a workspace.
  PERFORM app.lock_places(ARRAY(SELECT b.place_id FROM app.board b WHERE b.id = of_board));
  -- Before the row in the search, which whoever changes the board takes after this one.
  SELECT b.workspace_id INTO ws FROM app.board b
   WHERE b.id = of_board AND b.deleted_at IS NULL FOR KEY SHARE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  INSERT INTO app.board_content AS c (board_id, workspace_id, revision, body)
    VALUES (of_board, ws, of_revision, words)
  ON CONFLICT (board_id) DO UPDATE SET revision = excluded.revision, body = excluded.body
    WHERE c.revision <= excluded.revision;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('element', x.element, 'file', x.target, 'shows', x.shows)), '[]')
    INTO files
    FROM (SELECT e.element, e.target, bool_or(e.kind = 'image') AS shows
            FROM unnest(elements, kinds, targets) AS e (element, kind, target)
            JOIN app.file f ON f.id = e.target AND f.workspace_id = ws
           WHERE e.kind IN ('image', 'file') GROUP BY e.element, e.target) x
   WHERE CASE WHEN x.shows OR EXISTS (SELECT 1 FROM app.board_file_usage u
                 WHERE u.board_id = of_board AND u.file_id = x.target) THEN true
              ELSE app.author_sees(of_board, x.element, 'file', x.target) END;
  DELETE FROM app.board_file_usage u WHERE u.board_id = of_board;
  INSERT INTO app.board_file_usage (board_id, workspace_id, element_id, file_id, shows)
    SELECT of_board, ws, f.element, f.file, f.shows
      FROM jsonb_to_recordset(files) AS f (element text, file uuid, shows boolean);

  SELECT COALESCE(jsonb_agg(DISTINCT jsonb_build_object('element', e.element, 'kind', e.kind, 'target', e.target)), '[]')
    INTO wanted
    FROM unnest(elements, kinds, targets) AS e (element, kind, target)
   WHERE CASE e.kind
           WHEN 'page' THEN EXISTS (SELECT 1 FROM app.page x WHERE x.id = e.target AND x.workspace_id = ws)
           WHEN 'task' THEN EXISTS (SELECT 1 FROM app.task x WHERE x.id = e.target AND x.workspace_id = ws)
           WHEN 'project' THEN EXISTS (SELECT 1 FROM app.project x WHERE x.id = e.target AND x.workspace_id = ws)
           WHEN 'teamspace' THEN EXISTS (SELECT 1 FROM app.teamspace x WHERE x.id = e.target AND x.workspace_id = ws)
           WHEN 'board' THEN e.target <> of_board
             AND EXISTS (SELECT 1 FROM app.board x WHERE x.id = e.target AND x.workspace_id = ws)
           ELSE false END
     AND CASE WHEN EXISTS (SELECT 1 FROM app.board_reference r WHERE r.board_id = of_board
                 AND COALESCE(r.target_page_id, r.target_task_id, r.target_project_id, r.target_teamspace_id,
                              r.target_board_id) = e.target) THEN true
              ELSE app.author_sees(of_board, e.element, e.kind, e.target) END;
  RETURN QUERY
    WITH old AS (
      SELECT DISTINCT l.target_kind, l.target_id FROM app.link_end l
       WHERE l.origin = 'text' AND l.source_kind = 'board' AND l.source_id = of_board
    ), new AS (
      SELECT DISTINCT w.kind, w.target FROM jsonb_to_recordset(wanted) AS w (kind text, target uuid)
    )
    (SELECT * FROM old EXCEPT SELECT * FROM new)
    UNION ALL (SELECT * FROM new EXCEPT SELECT * FROM old);
  DELETE FROM app.board_reference r WHERE r.board_id = of_board;
  INSERT INTO app.board_reference (board_id, workspace_id, element_id, target_page_id, target_task_id,
                                   target_project_id, target_teamspace_id, target_board_id)
    SELECT of_board, ws, w.element, CASE WHEN w.kind = 'page' THEN w.target END,
           CASE WHEN w.kind = 'task' THEN w.target END, CASE WHEN w.kind = 'project' THEN w.target END,
           CASE WHEN w.kind = 'teamspace' THEN w.target END, CASE WHEN w.kind = 'board' THEN w.target END
      FROM jsonb_to_recordset(wanted) AS w (element text, kind text, target uuid);
END;
$$;

-- As before, also for boards.
CREATE OR REPLACE FUNCTION app.count_hidden_usages(files uuid[]) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH visible AS MATERIALIZED (
    SELECT app.places_with_permission('project.view') AS id
  ), seen AS MATERIALIZED (
    SELECT f.id FROM app.file f
     WHERE f.id = ANY (files) AND f.place_id IN (SELECT v.id FROM visible v)
       AND (f.only_for IS NULL OR f.only_for = app.acting_account())
       AND (f.deleted_at IS NULL OR app.may_restore_file(f))
  )
  SELECT (
    (SELECT count(DISTINCT u.page_id)
       FROM app.page_file_usage u JOIN app.page p ON p.id = u.page_id AND p.deleted_at IS NULL
      WHERE u.file_id IN (SELECT s.id FROM seen s)
        AND p.place_id NOT IN (SELECT v.id FROM visible v)
        AND NOT app.is_private_place(p.place_id) AND NOT app.is_place_trashed(p.place_id))
    + (SELECT count(DISTINCT a.task_id)
         FROM app.task_attachment a JOIN app.task t ON t.id = a.task_id AND t.deleted_at IS NULL
        WHERE a.file_id IN (SELECT s.id FROM seen s)
          AND a.project_id NOT IN (SELECT v.id FROM visible v)
          AND NOT app.is_private_place(a.project_id) AND NOT app.is_place_trashed(a.project_id))
    + (SELECT count(DISTINCT u.board_id)
         FROM app.board_file_usage u JOIN app.board b ON b.id = u.board_id AND b.deleted_at IS NULL
        WHERE u.file_id IN (SELECT s.id FROM seen s)
          AND b.place_id NOT IN (SELECT v.id FROM visible v)
          AND NOT app.is_private_place(b.place_id) AND NOT app.is_place_trashed(b.place_id))
  )::integer
$$;

-- As before, also for boards, whose ids stand among those of the pages in all of them.
CREATE OR REPLACE FUNCTION app.files_used_outside(files uuid[], pages uuid[])
  RETURNS TABLE (file_id uuid, used boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT f.id,
         EXISTS (SELECT 1 FROM app.task_attachment a WHERE a.file_id = f.id)
         OR EXISTS (SELECT 1 FROM app.content_file u
                     WHERE u.file_id = f.id AND (u.content_id = ANY (pages)) IS NOT TRUE)
    FROM (SELECT DISTINCT x AS id FROM unnest(files) x) f
   WHERE app.sees_file(f.id)
$$;
CREATE OR REPLACE FUNCTION app.files_shown(pages uuid[], from_place uuid, read_now jsonb) RETURNS SETOF uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH r AS (
    SELECT * FROM jsonb_to_recordset(read_now) AS x (page uuid, files uuid[])
  )
  SELECT f.id FROM app.file f
   WHERE f.place_id = from_place
     AND f.deleted_at IS NULL
     AND f.id IN (
       SELECT u.file_id FROM app.content_file u
        WHERE u.content_id = ANY (pages) AND u.shows AND NOT EXISTS (SELECT 1 FROM r WHERE r.page = u.content_id)
       UNION
       SELECT unnest(r.files) FROM r WHERE r.page = ANY (pages))
$$;
CREATE OR REPLACE FUNCTION app.files_of_pages(pages uuid[], from_place uuid, read_now jsonb)
  RETURNS TABLE (file_id uuid, stays boolean)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  shown CONSTANT uuid[] := ARRAY(SELECT app.files_shown(pages, from_place, read_now));
  ws CONSTANT uuid := (SELECT p.workspace_id FROM app.place p WHERE p.id = from_place);
  hidden CONSTANT uuid[] := ARRAY(
    SELECT pl.id FROM app.place pl
     WHERE pl.workspace_id = ws AND (pl.kind = 'personal' OR pl.area_id IS NOT NULL)
       AND app.is_concealed(pl.id));
  named uuid[];
BEGIN
  IF cardinality(shown) = 0 THEN
    RETURN;
  END IF;
  named := ARRAY(
    SELECT i.id
      FROM app.content p
     CROSS JOIN LATERAL (
       SELECT encode(g.yjs_update, 'escape') AS body FROM app.content_change g
        WHERE g.content_id = p.id AND g.revision > COALESCE(p.followed, -1)
       UNION ALL
       SELECT encode(s.state, 'escape') FROM app.content_checkpoint s
        WHERE s.content_id = p.id AND s.revision > COALESCE(p.followed, -1)
       UNION ALL
       SELECT p.markdown
     ) x
     CROSS JOIN LATERAL app.ids_in(x.body) AS i (id)
     WHERE p.workspace_id = ws AND p.id <> ALL (pages) AND p.place_id <> ALL (hidden) AND i.id = ANY (shown)
       AND (p.followed IS NULL OR p.followed < p.revision)
    UNION
    SELECT i.id
      FROM (SELECT COALESCE(d.text, t.description) AS body
              FROM app.task t LEFT JOIN app.task_description_head d ON d.task_id = t.id
             WHERE t.workspace_id = ws AND (cardinality(hidden) = 0 OR NOT app.is_concealed_task(t.id))
            UNION ALL
            SELECT c.body FROM app.task_comment c
             WHERE c.workspace_id = ws AND (cardinality(hidden) = 0 OR NOT app.is_concealed_task(c.task_id))) x
     CROSS JOIN LATERAL app.ids_in(x.body) AS i (id)
     WHERE x.body LIKE '%file=%' AND i.id = ANY (shown));
  RETURN QUERY
    SELECT s.id,
           s.id = ANY (named)
           OR EXISTS (SELECT 1 FROM app.task_attachment a WHERE a.file_id = s.id)
           OR EXISTS (SELECT 1 FROM app.content_file u JOIN app.content p ON p.id = u.content_id
                       WHERE u.file_id = s.id AND u.content_id <> ALL (pages) AND p.place_id <> ALL (hidden))
           OR EXISTS (SELECT 1 FROM app.page_import_origin o
                        JOIN app.page_import m ON m.place_id = o.place_id AND m.source = o.source
                        JOIN app.page_import_item t ON t.import_id = m.id AND t.step = 'content'
                       WHERE o.file_id = s.id)
           -- The usages of older pages are not complete until this is done.
           OR EXISTS (SELECT 1 FROM app.job j
                       WHERE j.type = 'files.usage_backfill' AND j.status IN ('queued', 'running'))
      FROM unnest(shown) AS s (id);
END;
$$;
CREATE OR REPLACE FUNCTION app.page_files(pages uuid[], from_place uuid, read_now jsonb)
  RETURNS TABLE (id uuid, name text, moves boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.has_place_permission(from_place, 'project.edit')
     OR EXISTS (SELECT 1 FROM app.content p WHERE p.id = ANY (pages) AND p.place_id <> from_place) THEN
    RAISE EXCEPTION 'may not move the pages' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    SELECT f.id, CASE WHEN app.sees_file(f.id) THEN f.name END, NOT x.stays
      FROM app.files_of_pages(pages, from_place, read_now) x JOIN app.file f ON f.id = x.file_id;
END;
$$;
CREATE OR REPLACE FUNCTION app.move_page_files(
  pages uuid[], from_place uuid, to_place uuid, read_now jsonb, chosen uuid[]
) RETURNS TABLE (id uuid, name text, moves boolean, folder uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  found_files uuid[];
  moving uuid[];
  left_folders uuid[];
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.place p JOIN app.place q
                     ON q.id = from_place AND q.workspace_id = p.workspace_id
                  WHERE p.id = to_place AND p.kind IN ('project', 'teamspace', 'personal'))
     OR NOT app.has_place_permission(from_place, 'project.edit')
     OR NOT app.has_place_permission(to_place, 'project.edit')
     OR EXISTS (SELECT 1 FROM app.content p WHERE p.id = ANY (pages) AND p.place_id <> from_place) THEN
    RAISE EXCEPTION 'may not move the pages' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Whoever attaches a file, adds a version or makes something else name it holds its row. What they
  -- did is seen by the next statement.
  PERFORM 1 FROM app.file f
    WHERE f.id IN (SELECT app.files_shown(pages, from_place, read_now))
    ORDER BY f.id FOR UPDATE;
  SELECT COALESCE(array_agg(x.file_id), '{}'),
         COALESCE(array_agg(x.file_id ORDER BY x.file_id) FILTER (
           WHERE NOT x.stays AND (chosen IS NULL OR x.file_id = ANY (chosen))), '{}')
    INTO found_files, moving
    FROM app.files_of_pages(pages, from_place, read_now) x;
  left_folders := ARRAY(SELECT f.folder_id FROM app.file f WHERE f.id = ANY (moving) ORDER BY f.id);
  PERFORM app.put_files(moving, '{}', to_place);
  RETURN QUERY
    SELECT f.id, CASE WHEN app.sees_file(f.id) THEN f.name END, f.id = ANY (moving), l.folder
      FROM app.file f LEFT JOIN unnest(moving, left_folders) AS l (id, folder) ON l.id = f.id
     WHERE f.id = ANY (found_files);
END;
$$;
CREATE OR REPLACE FUNCTION app.pages_showing(pages uuid[], files uuid[], read_now jsonb) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p.id
    FROM app.content p
    LEFT JOIN jsonb_to_recordset(read_now) AS r (page uuid, files uuid[]) ON r.page = p.id
   WHERE p.id = ANY (pages)
     AND app.has_place_permission(p.place_id, 'project.edit')
     AND CASE WHEN r.page IS NOT NULL THEN r.files && $2
              ELSE EXISTS (SELECT 1 FROM app.content_file u
                            WHERE u.content_id = p.id AND u.shows AND u.file_id = ANY ($2)) END
   ORDER BY p.id
$$;
CREATE OR REPLACE FUNCTION app.pages_to_read(pages uuid[], read_now jsonb) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p.id
    FROM app.content p
    LEFT JOIN jsonb_to_recordset(read_now) AS r (page uuid, revision integer, blocks text[]) ON r.page = p.id
   CROSS JOIN LATERAL (
     SELECT COALESCE(r.revision, p.followed) AS revision,
            CASE WHEN r.page IS NOT NULL THEN r.blocks
                 ELSE ARRAY(SELECT u.part FROM app.content_file u WHERE u.content_id = p.id) END AS blocks) k
   WHERE p.id = ANY (pages)
     AND app.has_place_permission(p.place_id, 'project.edit')
     AND (k.revision IS NULL OR k.revision < p.revision)
     AND (
       EXISTS (SELECT 1 FROM app.content_change g
                WHERE g.content_id = p.id AND g.revision > COALESCE(k.revision, 0)
                  AND (g.parts && k.blocks
                    OR EXISTS (SELECT 1 FROM app.ids_in(encode(g.yjs_update, 'escape')))))
       -- A part of the log is gone.
       OR (SELECT count(*) FROM app.content_change g
            WHERE g.content_id = p.id AND g.revision > COALESCE(k.revision, 0))
          < p.revision - COALESCE(k.revision, 0)
       OR (k.revision IS NULL AND (
         EXISTS (SELECT 1 FROM app.content_checkpoint s
                  WHERE s.content_id = p.id AND EXISTS (SELECT 1 FROM app.ids_in(encode(s.state, 'escape'))))
         OR EXISTS (SELECT 1 FROM app.ids_in(p.markdown)))))
   ORDER BY p.id
$$;

CREATE FUNCTION app.search_source_board(ids uuid[]) RETURNS TABLE (
    object_id uuid, workspace_id uuid, place_ids uuid[], parent_kind text, parent_id uuid, title text, body text,
    person_id uuid, token_name text, is_open boolean, changed_at timestamptz, status_id uuid, label_ids uuid[],
    archived boolean)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT b.id, b.workspace_id, ARRAY[b.place_id], NULL, NULL::uuid, b.name, coalesce(c.body, ''),
         last.created_by, (SELECT a.name FROM app.api_token a WHERE a.id = last.created_by_token),
         false, last.created_at, NULL::uuid, '{}'::uuid[], false
    FROM app.board b
    LEFT JOIN app.board_content c ON c.board_id = b.id
   CROSS JOIN LATERAL (
     SELECT x.created_at, x.created_by, x.created_by_token FROM (
       (SELECT g.created_at, g.created_by, g.created_by_token FROM app.board_change g
         WHERE g.board_id = b.id AND g.revision <= c.revision ORDER BY g.revision DESC LIMIT 1)
       UNION ALL
       SELECT b.updated_at, b.updated_by, b.updated_by_token) x
     ORDER BY x.created_at DESC LIMIT 1) last
   WHERE b.deleted_at IS NULL AND (ids IS NULL OR b.id = ANY (ids))
$$;
CREATE FUNCTION app.search_trash_source_board(ids uuid[]) RETURNS SETOF app.search_trash_source
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT b.id, b.workspace_id, ARRAY[b.place_id], b.name, coalesce(c.body, ''), NULL::uuid, '{}'::uuid[],
         NULL::uuid, b.deleted_at, b.deleted_by, b.deleted_token_name, NULL::uuid, b.version
    FROM app.board b LEFT JOIN app.board_content c ON c.board_id = b.id
   WHERE b.deleted_at IS NOT NULL AND (ids IS NULL OR b.id = ANY (ids))
$$;
INSERT INTO app.search_kind (kind, object_table) VALUES ('board', 'board');
UPDATE app.search_kind SET has_trash = true WHERE kind IN ('board');

CREATE TRIGGER board_search_added AFTER INSERT ON app.board REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('board', 'id');
CREATE TRIGGER board_search_changed AFTER UPDATE ON app.board REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('board', 'id');
CREATE TRIGGER board_search_removed AFTER DELETE ON app.board REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('board', 'id');
CREATE TRIGGER board_content_search_added AFTER INSERT ON app.board_content REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('board', 'board_id');
CREATE TRIGGER board_content_search_changed AFTER UPDATE ON app.board_content REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('board', 'board_id');
CREATE TRIGGER board_content_search_removed AFTER DELETE ON app.board_content REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('board', 'board_id');
-- Only changes when an account or a token is deleted.
CREATE TRIGGER board_change_search_changed AFTER UPDATE ON app.board_change REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('board', 'board_id');

-- As app.search_page_token_renamed.
CREATE FUNCTION app.search_board_token_renamed() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ids uuid[];
BEGIN
  SELECT array_agg(e.object_id) INTO ids FROM app.search_entry e
   WHERE e.kind = 'board' AND e.token_name = OLD.name
     AND e.object_id IN (SELECT b.id FROM app.board b WHERE b.updated_by_token = NEW.id
                         UNION SELECT g.board_id FROM app.board_change g WHERE g.created_by_token = NEW.id);
  IF ids IS NOT NULL THEN
    PERFORM app.search_index('board', ids);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER api_token_board_search_renamed AFTER UPDATE OF name ON app.api_token
  FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name)
  EXECUTE FUNCTION app.search_board_token_renamed();

-- The symbol of a board, chosen by whoever renames it.
ALTER TABLE app.symbol
  ADD COLUMN board_id uuid,
  ADD FOREIGN KEY (board_id, workspace_id) REFERENCES app.board (id, workspace_id) ON DELETE CASCADE,
  DROP CONSTRAINT symbol_check,
  ADD CONSTRAINT symbol_object_check
    CHECK (num_nonnulls(project_id, teamspace_id, base_id, page_id, board_id) <= 1);
ALTER TABLE app.symbol ALTER COLUMN id
  SET EXPRESSION AS (COALESCE(project_id, teamspace_id, base_id, page_id, board_id, workspace_id));
CREATE INDEX symbol_board_id_idx ON app.symbol (board_id) WHERE board_id IS NOT NULL;

-- As the one before, also for boards.
CREATE FUNCTION app.can_choose_symbol(ws uuid, project uuid, teamspace uuid, base uuid, page uuid, board uuid)
  RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN page IS NOT NULL THEN EXISTS (
      SELECT 1 FROM app.page p WHERE p.id = page AND app.has_place_permission(p.place_id, 'project.edit'))
    WHEN board IS NOT NULL THEN EXISTS (
      SELECT 1 FROM app.board b WHERE b.id = board AND app.has_place_permission(b.place_id, 'project.edit'))
    WHEN COALESCE(project, teamspace, base) IS NOT NULL
      THEN app.has_place_permission(COALESCE(project, teamspace, base), 'project.manage')
    ELSE app.has_workspace_permission(ws, 'places.manage') AND app.acting_token() IS NULL END
$$;
ALTER POLICY symbol_select ON app.symbol
  USING (CASE
    WHEN page_id IS NOT NULL THEN EXISTS (SELECT 1 FROM app.page x WHERE x.id = page_id)
    WHEN board_id IS NOT NULL THEN EXISTS (SELECT 1 FROM app.board x WHERE x.id = board_id)
    WHEN project_id IS NOT NULL THEN EXISTS (SELECT 1 FROM app.project x WHERE x.id = project_id)
    WHEN teamspace_id IS NOT NULL THEN EXISTS (SELECT 1 FROM app.teamspace x WHERE x.id = teamspace_id)
    WHEN base_id IS NOT NULL THEN EXISTS (SELECT 1 FROM app.base x WHERE x.id = base_id)
    ELSE app.is_workspace_member(workspace_id) END);
ALTER POLICY symbol_insert ON app.symbol
  WITH CHECK (app.can_choose_symbol(workspace_id, project_id, teamspace_id, base_id, page_id, board_id));
ALTER POLICY symbol_update ON app.symbol
  USING (app.can_choose_symbol(workspace_id, project_id, teamspace_id, base_id, page_id, board_id))
  WITH CHECK (app.can_choose_symbol(workspace_id, project_id, teamspace_id, base_id, page_id, board_id));
ALTER POLICY symbol_image_insert ON app.symbol_image
  WITH CHECK (
    scan_state IN ('pending', 'unscanned')
    AND created_by = app.acting_account()
    AND EXISTS (
      SELECT 1 FROM app.symbol s
       WHERE s.id = symbol_id
         AND app.can_choose_symbol(s.workspace_id, s.project_id, s.teamspace_id, s.base_id, s.page_id, s.board_id)));
DROP FUNCTION app.can_choose_symbol(uuid, uuid, uuid, uuid, uuid);

-- As before, also for boards.
CREATE OR REPLACE FUNCTION app.record_symbol_scan(image uuid, result text, found_threat text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  sender uuid;
  s app.symbol;
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker records a scan' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT x.* INTO s FROM app.symbol x JOIN app.symbol_image i ON i.symbol_id = x.id WHERE i.id = image;
  -- From the outside in, like the deletion of a workspace and like a change of the symbol.
  PERFORM 1 FROM app.workspace x WHERE x.id = s.workspace_id FOR KEY SHARE;
  PERFORM 1 FROM app.project x WHERE x.id = s.project_id FOR KEY SHARE;
  PERFORM 1 FROM app.teamspace x WHERE x.id = s.teamspace_id FOR KEY SHARE;
  PERFORM 1 FROM app.base x WHERE x.id = s.base_id FOR KEY SHARE;
  PERFORM 1 FROM app.page x WHERE x.id = s.page_id FOR KEY SHARE;
  PERFORM 1 FROM app.board x WHERE x.id = s.board_id FOR KEY SHARE;
  SELECT x.* INTO s FROM app.symbol x WHERE x.id = s.id AND x.pending_image_id = image FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  UPDATE app.symbol_image i
     SET scan_state = result, threat = found_threat,
         content = CASE WHEN result <> 'blocked' THEN i.content END
   WHERE i.id = image AND i.scan_state = 'pending'
  RETURNING i.created_by INTO sender;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF result = 'blocked' THEN
    INSERT INTO app.file_finding (workspace_id, account_id, threat)
      VALUES (s.workspace_id, sender, found_threat);
    RETURN;
  END IF;
  UPDATE app.symbol x
     SET image_id = image, pending_image_id = NULL, shows_image = x.shows_pending, shows_pending = false
   WHERE x.id = s.id
  RETURNING x.* INTO s;
  -- The sequence of the workspace at last, nothing waits for a lock from here on.
  PERFORM app.append_change(s.workspace_id,
    COALESCE(s.project_id, s.teamspace_id, s.base_id, (SELECT p.place_id FROM app.page p WHERE p.id = s.page_id),
             (SELECT b.place_id FROM app.board b WHERE b.id = s.board_id)),
    'symbol', s.id, 'upsert', s.version, NULL);
END;
$$;

-- The boards that are there already: their names are for the rebuild, their content for the job that
-- would follow a change of it. Until then a file they may name stays where it is.
SELECT app.request_search_rebuild('board');
INSERT INTO app.job (type, key, payload, max_attempts)
  SELECT 'board_content', b.id, jsonb_build_object('boardId', b.id), 2147483647
    FROM app.board b JOIN app.board_head h ON h.board_id = b.id
   WHERE h.revision > 0
  ON CONFLICT DO NOTHING;
