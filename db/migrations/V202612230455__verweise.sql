-- Links between pages, tasks and projects. app.object_link holds those made by hand,
-- app.page_reference those the text of a page names, app.task_reference those the description of a
-- task links to. The last two are derived and can be built anew at any time.
--
-- A link gives no access: a row is only visible to who sees both of its ends, and everybody else
-- gets a number (app.count_hidden_links). Rows of an end in the trash stay and come back with it.

CREATE TABLE app.object_link (
  workspace_id     uuid        NOT NULL,
  -- Made at the source. At least one end is a page.
  source_page_id   uuid,
  source_task_id   uuid,
  target_page_id   uuid,
  target_task_id   uuid,
  created_by       uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_by_token uuid        REFERENCES app.api_token (id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (source_page_id, workspace_id) REFERENCES app.page (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (source_task_id, workspace_id) REFERENCES app.task (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (target_page_id, workspace_id) REFERENCES app.page (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (target_task_id, workspace_id) REFERENCES app.task (id, workspace_id) ON DELETE CASCADE,
  CHECK (num_nonnulls(source_page_id, source_task_id) = 1),
  CHECK (num_nonnulls(target_page_id, target_task_id) = 1),
  CHECK (num_nonnulls(source_page_id, target_page_id) > 0),
  CHECK (source_page_id <> target_page_id)
);
-- One link per pair, whichever end it was made at.
CREATE UNIQUE INDEX object_link_pair_key ON app.object_link (
  LEAST(COALESCE(source_page_id, source_task_id), COALESCE(target_page_id, target_task_id)),
  GREATEST(COALESCE(source_page_id, source_task_id), COALESCE(target_page_id, target_task_id)));
CREATE INDEX object_link_source_page_idx ON app.object_link (source_page_id) WHERE source_page_id IS NOT NULL;
CREATE INDEX object_link_source_task_idx ON app.object_link (source_task_id) WHERE source_task_id IS NOT NULL;
CREATE INDEX object_link_target_page_idx ON app.object_link (target_page_id) WHERE target_page_id IS NOT NULL;
CREATE INDEX object_link_target_task_idx ON app.object_link (target_task_id) WHERE target_task_id IS NOT NULL;
CREATE INDEX object_link_created_by_idx ON app.object_link (created_by);
CREATE INDEX object_link_created_by_token_idx ON app.object_link (created_by_token);

CREATE TABLE app.page_reference (
  page_id           uuid NOT NULL,
  workspace_id      uuid NOT NULL,
  block_id          text NOT NULL,
  target_page_id    uuid,
  target_task_id    uuid,
  target_project_id uuid,
  FOREIGN KEY (page_id, workspace_id) REFERENCES app.page (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (target_page_id, workspace_id) REFERENCES app.page (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (target_task_id, workspace_id) REFERENCES app.task (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (target_project_id, workspace_id) REFERENCES app.project (id, workspace_id) ON DELETE CASCADE,
  CHECK (num_nonnulls(target_page_id, target_task_id, target_project_id) = 1),
  CHECK (target_page_id <> page_id)
);
CREATE UNIQUE INDEX page_reference_key ON app.page_reference
  (page_id, block_id, COALESCE(target_page_id, target_task_id, target_project_id));
CREATE INDEX page_reference_target_page_idx ON app.page_reference (target_page_id) WHERE target_page_id IS NOT NULL;
CREATE INDEX page_reference_target_task_idx ON app.page_reference (target_task_id) WHERE target_task_id IS NOT NULL;
CREATE INDEX page_reference_target_project_idx ON app.page_reference (target_project_id) WHERE target_project_id IS NOT NULL;

CREATE TABLE app.task_reference (
  task_id           uuid NOT NULL,
  workspace_id      uuid NOT NULL,
  target_page_id    uuid,
  target_task_id    uuid,
  target_project_id uuid,
  FOREIGN KEY (task_id, workspace_id) REFERENCES app.task (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (target_page_id, workspace_id) REFERENCES app.page (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (target_task_id, workspace_id) REFERENCES app.task (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (target_project_id, workspace_id) REFERENCES app.project (id, workspace_id) ON DELETE CASCADE,
  CHECK (num_nonnulls(target_page_id, target_task_id, target_project_id) = 1),
  CHECK (target_task_id <> task_id)
);
CREATE UNIQUE INDEX task_reference_key ON app.task_reference
  (task_id, COALESCE(target_page_id, target_task_id, target_project_id));
CREATE INDEX task_reference_target_page_idx ON app.task_reference (target_page_id) WHERE target_page_id IS NOT NULL;
CREATE INDEX task_reference_target_task_idx ON app.task_reference (target_task_id) WHERE target_task_id IS NOT NULL;
CREATE INDEX task_reference_target_project_idx ON app.task_reference (target_project_id) WHERE target_project_id IS NOT NULL;

-- All three in one shape. Each arm has constant kinds, so a question about one end uses its index.
-- The policies of the tables apply to who reads the view.
CREATE VIEW app.link_end WITH (security_invoker = true) AS
  SELECT 'manual'::text AS origin, 'page'::text AS source_kind, source_page_id AS source_id,
         'page'::text AS target_kind, target_page_id AS target_id
    FROM app.object_link WHERE source_page_id IS NOT NULL AND target_page_id IS NOT NULL
  UNION ALL SELECT 'manual', 'page', source_page_id, 'task', target_task_id
    FROM app.object_link WHERE source_page_id IS NOT NULL AND target_task_id IS NOT NULL
  UNION ALL SELECT 'manual', 'task', source_task_id, 'page', target_page_id
    FROM app.object_link WHERE source_task_id IS NOT NULL AND target_page_id IS NOT NULL
  UNION ALL SELECT 'text', 'page', page_id, 'page', target_page_id
    FROM app.page_reference WHERE target_page_id IS NOT NULL
  UNION ALL SELECT 'text', 'page', page_id, 'task', target_task_id
    FROM app.page_reference WHERE target_task_id IS NOT NULL
  UNION ALL SELECT 'text', 'page', page_id, 'project', target_project_id
    FROM app.page_reference WHERE target_project_id IS NOT NULL
  UNION ALL SELECT 'description', 'task', task_id, 'page', target_page_id
    FROM app.task_reference WHERE target_page_id IS NOT NULL
  UNION ALL SELECT 'description', 'task', task_id, 'task', target_task_id
    FROM app.task_reference WHERE target_task_id IS NOT NULL
  UNION ALL SELECT 'description', 'task', task_id, 'project', target_project_id
    FROM app.task_reference WHERE target_project_id IS NOT NULL;

ALTER TABLE app.object_link ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.page_reference ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.task_reference ENABLE ROW LEVEL SECURITY;

-- The subselects are subject to the policies of the ends, which ask for the set of places.
CREATE POLICY object_link_select ON app.object_link FOR SELECT
  USING (
    (source_page_id IS NULL OR EXISTS (SELECT 1 FROM app.page p WHERE p.id = source_page_id AND p.deleted_at IS NULL))
    AND (source_task_id IS NULL OR EXISTS (SELECT 1 FROM app.task t WHERE t.id = source_task_id AND t.deleted_at IS NULL))
    AND (target_page_id IS NULL OR EXISTS (SELECT 1 FROM app.page p WHERE p.id = target_page_id AND p.deleted_at IS NULL))
    AND (target_task_id IS NULL OR EXISTS (SELECT 1 FROM app.task t WHERE t.id = target_task_id AND t.deleted_at IS NULL))
  );
-- Edit at one end. Sight of both comes from the select policy, which an insert with ON CONFLICT and
-- a delete ask as well, and from the operations in src/lib/links.
CREATE POLICY object_link_insert ON app.object_link FOR INSERT
  WITH CHECK (
    created_by = app.acting_account()
    AND created_by_token IS NOT DISTINCT FROM app.acting_token()
    AND (source_page_id IS NULL OR EXISTS (SELECT 1 FROM app.page p WHERE p.id = source_page_id AND p.deleted_at IS NULL))
    AND (source_task_id IS NULL OR EXISTS (SELECT 1 FROM app.task t WHERE t.id = source_task_id AND t.deleted_at IS NULL))
    AND (target_page_id IS NULL OR EXISTS (SELECT 1 FROM app.page p WHERE p.id = target_page_id AND p.deleted_at IS NULL))
    AND (target_task_id IS NULL OR EXISTS (SELECT 1 FROM app.task t WHERE t.id = target_task_id AND t.deleted_at IS NULL))
    AND (
      EXISTS (SELECT 1 FROM app.page p WHERE p.id IN (source_page_id, target_page_id)
                AND app.has_place_permission(p.place_id, 'project.edit'))
      OR app.has_task_permission(COALESCE(source_task_id, target_task_id), 'project.edit'))
  );
CREATE POLICY object_link_delete ON app.object_link FOR DELETE
  USING (
    EXISTS (SELECT 1 FROM app.page p WHERE p.id IN (source_page_id, target_page_id)
              AND app.has_place_permission(p.place_id, 'project.edit'))
    OR app.has_task_permission(COALESCE(source_task_id, target_task_id), 'project.edit')
  );

-- No policy for writing the derived tables: only the functions below do.
CREATE POLICY page_reference_select ON app.page_reference FOR SELECT
  USING (
    EXISTS (SELECT 1 FROM app.page p WHERE p.id = page_id AND p.deleted_at IS NULL)
    AND (target_page_id IS NULL OR EXISTS (SELECT 1 FROM app.page p WHERE p.id = target_page_id AND p.deleted_at IS NULL))
    AND (target_task_id IS NULL OR EXISTS (SELECT 1 FROM app.task t WHERE t.id = target_task_id AND t.deleted_at IS NULL))
    AND (target_project_id IS NULL OR EXISTS (SELECT 1 FROM app.project pr WHERE pr.id = target_project_id))
  );
CREATE POLICY task_reference_select ON app.task_reference FOR SELECT
  USING (
    EXISTS (SELECT 1 FROM app.task t WHERE t.id = task_id AND t.deleted_at IS NULL)
    AND (target_page_id IS NULL OR EXISTS (SELECT 1 FROM app.page p WHERE p.id = target_page_id AND p.deleted_at IS NULL))
    AND (target_task_id IS NULL OR EXISTS (SELECT 1 FROM app.task t WHERE t.id = target_task_id AND t.deleted_at IS NULL))
    AND (target_project_id IS NULL OR EXISTS (SELECT 1 FROM app.project pr WHERE pr.id = target_project_id))
  );

-- Whether the actor sees the object; null when there is none, also while it is in the trash.
-- Internal, because the difference tells whether a hidden object exists.
CREATE FUNCTION app.sees_link_end(kind text, object uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE kind
    WHEN 'page' THEN (SELECT app.has_place_permission(p.place_id, 'project.view')
                        FROM app.page p WHERE p.id = object AND p.deleted_at IS NULL)
    WHEN 'task' THEN (SELECT app.has_task_permission(t.id, 'project.view')
                        FROM app.task t WHERE t.id = object AND t.deleted_at IS NULL)
    WHEN 'project' THEN (SELECT app.has_place_permission(pr.id, 'project.view')
                           FROM app.project pr WHERE pr.id = object)
  END
$$;
REVOKE EXECUTE ON FUNCTION app.sees_link_end(text, uuid) FROM PUBLIC;

-- How many entries of the links of an object the actor does not see; 0 when it does not see the
-- object itself. An entry is what app.link_end holds, once per direction, origin and other end.
CREATE FUNCTION app.count_hidden_links(kind text, object uuid) RETURNS integer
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
  ) ELSE 0 END
$$;

-- Replaces the references of a page by those of its content. All targets of its workspace count,
-- also ones the last writer may not see: who reads is checked then. Returns the ends that the page
-- names now and did not before, or no longer does.
CREATE FUNCTION app.set_page_references(of_page uuid, blocks text[], kinds text[], targets uuid[])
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
     AND NOT app.has_place_permission(found_page.place_id, 'project.edit') THEN
    RAISE EXCEPTION 'may not edit the page' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT COALESCE(jsonb_agg(DISTINCT jsonb_build_object('block_id', b.block, 'target_page_id', p.id,
           'target_task_id', t.id, 'target_project_id', pr.id)), '[]')
    INTO wanted
    FROM unnest(blocks, kinds, targets) AS b (block, kind, target)
    LEFT JOIN app.page p ON b.kind = 'page' AND p.id = b.target AND p.id <> of_page
      AND p.workspace_id = found_page.workspace_id
    LEFT JOIN app.task t ON b.kind = 'task' AND t.id = b.target AND t.workspace_id = found_page.workspace_id
    LEFT JOIN app.project pr ON b.kind = 'project' AND pr.id = b.target
      AND pr.workspace_id = found_page.workspace_id
   WHERE num_nonnulls(p.id, t.id, pr.id) = 1;
  RETURN QUERY
    WITH old AS (
      SELECT DISTINCT r.target_page_id, r.target_task_id, r.target_project_id
        FROM app.page_reference r WHERE r.page_id = of_page
    ), new AS (
      SELECT DISTINCT w.target_page_id, w.target_task_id, w.target_project_id
        FROM jsonb_to_recordset(wanted)
          AS w (target_page_id uuid, target_task_id uuid, target_project_id uuid)
    )
    SELECT CASE WHEN d.target_page_id IS NOT NULL THEN 'page'
                WHEN d.target_task_id IS NOT NULL THEN 'task' ELSE 'project' END,
           COALESCE(d.target_page_id, d.target_task_id, d.target_project_id)
      FROM ((SELECT * FROM old EXCEPT SELECT * FROM new)
            UNION ALL (SELECT * FROM new EXCEPT SELECT * FROM old)) d;
  DELETE FROM app.page_reference r WHERE r.page_id = of_page;
  INSERT INTO app.page_reference
      (page_id, workspace_id, block_id, target_page_id, target_task_id, target_project_id)
    SELECT of_page, found_page.workspace_id, w.block_id, w.target_page_id, w.target_task_id,
           w.target_project_id
      FROM jsonb_to_recordset(wanted)
        AS w (block_id text, target_page_id uuid, target_task_id uuid, target_project_id uuid);
END;
$$;

-- The same for the description of a task. A target is only added when the writer sees it, so that
-- linking tells nothing about what it does not see; one that is there already stays, whoever saves.
-- Without an account, for the worker that reads old descriptions, every target of the workspace.
CREATE FUNCTION app.set_task_references(of_task uuid, kinds text[], targets uuid[])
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
           'target_task_id', t.id, 'target_project_id', pr.id)), '[]')
    INTO wanted
    FROM unnest(kinds, targets) AS b (kind, target)
    LEFT JOIN app.page p ON b.kind = 'page' AND p.id = b.target AND p.workspace_id = ws
    LEFT JOIN app.task t ON b.kind = 'task' AND t.id = b.target AND t.workspace_id = ws AND t.id <> of_task
    LEFT JOIN app.project pr ON b.kind = 'project' AND pr.id = b.target AND pr.workspace_id = ws
   WHERE num_nonnulls(p.id, t.id, pr.id) = 1
     AND (app.acting_account() IS NULL
       OR app.sees_link_end(b.kind, b.target)
       OR EXISTS (SELECT 1 FROM app.task_reference r WHERE r.task_id = of_task
                    AND COALESCE(r.target_page_id, r.target_task_id, r.target_project_id) = b.target));
  RETURN QUERY
    WITH old AS (
      SELECT r.target_page_id, r.target_task_id, r.target_project_id
        FROM app.task_reference r WHERE r.task_id = of_task
    ), new AS (
      SELECT w.target_page_id, w.target_task_id, w.target_project_id
        FROM jsonb_to_recordset(wanted)
          AS w (target_page_id uuid, target_task_id uuid, target_project_id uuid)
    )
    SELECT CASE WHEN d.target_page_id IS NOT NULL THEN 'page'
                WHEN d.target_task_id IS NOT NULL THEN 'task' ELSE 'project' END,
           COALESCE(d.target_page_id, d.target_task_id, d.target_project_id)
      FROM ((SELECT * FROM old EXCEPT SELECT * FROM new)
            UNION ALL (SELECT * FROM new EXCEPT SELECT * FROM old)) d;
  DELETE FROM app.task_reference r WHERE r.task_id = of_task;
  INSERT INTO app.task_reference (task_id, workspace_id, target_page_id, target_task_id, target_project_id)
    SELECT of_task, ws, w.target_page_id, w.target_task_id, w.target_project_id
      FROM jsonb_to_recordset(wanted)
        AS w (target_page_id uuid, target_task_id uuid, target_project_id uuid);
END;
$$;

-- A change of links is a change of both ends for those who follow them, without a new version. Each
-- entry names its own end only. Like app.record_change, but the caller need not see the object.
CREATE FUNCTION app.record_link_changes(kinds text[], objects uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  o record;
BEGIN
  FOR o IN
    SELECT DISTINCT e.kind, e.id FROM unnest(kinds, objects) AS e (kind, id) ORDER BY e.id
  LOOP
    IF o.kind = 'page' THEN
      PERFORM app.append_change(p.workspace_id, p.place_id, 'page', p.id, 'upsert', p.version, NULL)
         FROM app.page p WHERE p.id = o.id AND p.deleted_at IS NULL
          AND (app.acting_account() IS NULL OR app.is_workspace_member(p.workspace_id));
    ELSIF o.kind = 'task' THEN
      PERFORM app.append_task_change(t.id, 'task', t.id, 'upsert', t.version)
         FROM app.task t WHERE t.id = o.id AND t.deleted_at IS NULL
          AND (app.acting_account() IS NULL OR app.is_workspace_member(t.workspace_id));
    ELSIF o.kind = 'project' THEN
      PERFORM app.append_change(pr.workspace_id, pr.id, 'project', pr.id, 'upsert', pr.version, NULL)
         FROM app.project pr WHERE pr.id = o.id
          AND (app.acting_account() IS NULL OR app.is_workspace_member(pr.workspace_id));
    END IF;
  END LOOP;
END;
$$;

-- The next two are for the worker that reads the descriptions that are there already, and answer
-- nobody who acts for an account. The second one holds off a change of the description until the
-- transaction ends, so that no older text replaces the references of a newer one.
CREATE FUNCTION app.tasks_with_links(after uuid, batch integer) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT t.id FROM app.task t
   WHERE app.acting_account() IS NULL AND t.description LIKE '%/workspaces/%'
     AND (after IS NULL OR t.id > after)
   ORDER BY t.id LIMIT batch
$$;
CREATE FUNCTION app.lock_task_description(task uuid) RETURNS text
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT t.description FROM app.task t
   WHERE t.id = task AND app.acting_account() IS NULL FOR NO KEY UPDATE
$$;

-- The pages that are there already: their derived content holds what they name. A page whose
-- content changed since then has a job that reads it anew. The id of a reference in a text is that
-- of the block around it.
WITH RECURSIVE node (page_id, workspace_id, block_id, value) AS (
  SELECT c.page_id, c.workspace_id, '', c.content FROM app.page_content c
  UNION ALL
  SELECT n.page_id, n.workspace_id, COALESCE(e.value -> 'attrs' ->> 'id', n.block_id), e.value
    FROM node n
   CROSS JOIN LATERAL jsonb_array_elements(
     CASE WHEN jsonb_typeof(n.value -> 'content') = 'array' THEN n.value -> 'content' ELSE '[]' END) e
), named AS (
  SELECT page_id, workspace_id, block_id, value -> 'attrs' ->> 'kind' AS kind,
         CASE WHEN value -> 'attrs' ->> 'target' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              THEN (value -> 'attrs' ->> 'target')::uuid END AS target
    FROM node WHERE value ->> 'type' IN ('reference', 'bookmark')
)
INSERT INTO app.page_reference
    (page_id, workspace_id, block_id, target_page_id, target_task_id, target_project_id)
  SELECT DISTINCT n.page_id, n.workspace_id, n.block_id, p.id, t.id, pr.id
    FROM named n
    LEFT JOIN app.page p ON n.kind = 'page' AND p.id = n.target AND p.id <> n.page_id
      AND p.workspace_id = n.workspace_id
    LEFT JOIN app.task t ON n.kind = 'task' AND t.id = n.target AND t.workspace_id = n.workspace_id
    LEFT JOIN app.project pr ON n.kind = 'project' AND pr.id = n.target AND pr.workspace_id = n.workspace_id
   WHERE num_nonnulls(p.id, t.id, pr.id) = 1;

-- Addresses are only known to the application, so the worker reads the descriptions. It tries until
-- it succeeds.
INSERT INTO app.job (type, max_attempts) VALUES ('links.backfill', 2147483647);
