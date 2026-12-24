-- When pages change their place, the files that only they use go with them. All others stay.
--
-- What decides is the content that stands, which app.page_file_usage follows some seconds later. For
-- the pages that move, the server reads newer content before the transaction and hands over what it
-- found. Every other page counts with all that its newer changes name: one that uses a file must not
-- lose it, and a file that stays without need does no harm.

-- An upload of a new version belongs to a file and follows it. The others have none.
ALTER TABLE app.file_upload
  ADD COLUMN file_id uuid,
  ADD FOREIGN KEY (file_id, workspace_id) REFERENCES app.file (id, workspace_id) ON DELETE CASCADE;
CREATE INDEX file_upload_file_id_idx ON app.file_upload (file_id) WHERE file_id IS NOT NULL;
ALTER POLICY file_upload_insert ON app.file_upload
  WITH CHECK (
    app.has_place_permission(COALESCE(project_id, teamspace_id), 'project.edit')
    AND created_by = app.acting_account()
    AND created_by_token IS NOT DISTINCT FROM app.acting_token()
    AND (file_id IS NULL OR EXISTS (
      SELECT 1 FROM app.file f
       WHERE f.id = file_upload.file_id
         AND app.has_place_permission(COALESCE(f.project_id, f.teamspace_id), 'project.edit')))
  );

-- Every id in a text, or in the bytes of a Yjs update that went through encode(…, 'escape'): Yjs
-- stores an attribute as one piece of UTF-8 behind its length.
CREATE FUNCTION app.ids_in(body text) RETURNS SETOF uuid
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT DISTINCT m[1]::uuid
    FROM regexp_matches(body, '([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})', 'gi') AS m
$$;

-- From the outside in, like app.lock_file_in_order: whoever moves pages with their files calls it
-- before the lock of any page.
CREATE FUNCTION app.lock_places(places uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM 1 FROM app.workspace w
    WHERE w.id IN (SELECT p.workspace_id FROM app.place p WHERE p.id = ANY (places))
    ORDER BY w.id FOR KEY SHARE;
  PERFORM 1 FROM app.project p WHERE p.id = ANY (places) ORDER BY p.id FOR KEY SHARE;
  PERFORM 1 FROM app.teamspace t WHERE t.id = ANY (places) ORDER BY t.id FOR KEY SHARE;
END;
$$;

-- For whoever makes a page or description name files: until the end of the transaction none of them
-- changes its place. Definer: the lock of a row would need the right to change it.
CREATE FUNCTION app.hold_files(files uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM 1 FROM app.file f
    WHERE f.id = ANY (files) AND app.sees_file(f.id)
    ORDER BY f.id FOR KEY SHARE;
END;
$$;

-- Those of the pages whose files are not known yet: something newer than app.page_content, or than
-- what the server has read, changed a block with a file or names an object. read_now holds page,
-- revision, blocks and files of what was read.
CREATE FUNCTION app.pages_to_read(pages uuid[], read_now jsonb) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p.id
    FROM app.page p
    JOIN app.page_head h ON h.page_id = p.id
    LEFT JOIN app.page_content c ON c.page_id = p.id
    LEFT JOIN jsonb_to_recordset(read_now) AS r (page uuid, revision integer, blocks text[]) ON r.page = p.id
   CROSS JOIN LATERAL (
     SELECT COALESCE(r.revision, c.revision) AS revision,
            CASE WHEN r.page IS NOT NULL THEN r.blocks
                 ELSE ARRAY(SELECT u.block_id FROM app.page_file_usage u WHERE u.page_id = p.id) END AS blocks) k
   WHERE p.id = ANY (pages)
     AND app.has_place_permission(p.place_id, 'project.edit')
     AND (k.revision IS NULL OR k.revision < h.revision)
     AND (
       EXISTS (SELECT 1 FROM app.page_change g
                WHERE g.page_id = p.id AND g.revision > COALESCE(k.revision, 0)
                  AND (g.blocks && k.blocks
                    OR EXISTS (SELECT 1 FROM app.ids_in(encode(g.yjs_update, 'escape')))))
       -- A part of the log is gone.
       OR (SELECT count(*) FROM app.page_change g
            WHERE g.page_id = p.id AND g.revision > COALESCE(k.revision, 0))
          < h.revision - COALESCE(k.revision, 0)
       OR (k.revision IS NULL AND (
         EXISTS (SELECT 1 FROM app.page_state s
                  WHERE s.page_id = p.id AND EXISTS (SELECT 1 FROM app.ids_in(encode(s.state, 'escape'))))
         -- Still Markdown.
         OR (h.state_revision IS NULL AND EXISTS (
           SELECT 1 FROM app.page_version v
            WHERE v.page_id = p.id AND v.number = p.title_version
              AND EXISTS (SELECT 1 FROM app.ids_in(v.content)))))))
   ORDER BY p.id
$$;

-- The files in the place that the pages show. Internal.
CREATE FUNCTION app.files_shown(pages uuid[], from_place uuid, read_now jsonb) RETURNS SETOF uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH r AS (
    SELECT * FROM jsonb_to_recordset(read_now) AS x (page uuid, files uuid[])
  )
  SELECT f.id FROM app.file f
   WHERE COALESCE(f.project_id, f.teamspace_id) = from_place
     AND f.id IN (
       SELECT u.file_id FROM app.page_file_usage u
        WHERE u.page_id = ANY (pages) AND NOT EXISTS (SELECT 1 FROM r WHERE r.page = u.page_id)
       UNION
       SELECT unnest(r.files) FROM r WHERE r.page = ANY (pages))
$$;

-- The same files, and which of them something else uses: a page also in the trash or hidden from the
-- actor, a task as an attachment or in its texts, or an import that still has contents to write.
-- Internal.
-- shortcut: reads the descriptions and comments of the whole workspace, derive which files they name
-- when moving a page takes noticeably long in a large one.
CREATE FUNCTION app.files_of_pages(pages uuid[], from_place uuid, read_now jsonb)
  RETURNS TABLE (file_id uuid, stays boolean)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  shown CONSTANT uuid[] := ARRAY(SELECT app.files_shown(pages, from_place, read_now));
  ws CONSTANT uuid := (SELECT p.workspace_id FROM app.place p WHERE p.id = from_place);
  named uuid[];
BEGIN
  IF cardinality(shown) = 0 THEN
    RETURN;
  END IF;
  named := ARRAY(
    SELECT i.id
      FROM app.page p
      JOIN app.page_head h ON h.page_id = p.id
      LEFT JOIN app.page_content c ON c.page_id = p.id
     CROSS JOIN LATERAL (
       SELECT encode(g.yjs_update, 'escape') AS body FROM app.page_change g
        WHERE g.page_id = p.id AND g.revision > COALESCE(c.revision, -1)
       UNION ALL
       SELECT encode(s.state, 'escape') FROM app.page_state s
        WHERE s.page_id = p.id AND s.revision > COALESCE(c.revision, -1)
       UNION ALL
       SELECT v.content FROM app.page_version v
        WHERE v.page_id = p.id AND v.number = p.title_version AND h.state_revision IS NULL
     ) x
     CROSS JOIN LATERAL app.ids_in(x.body) AS i (id)
     WHERE p.workspace_id = ws AND p.id <> ALL (pages) AND i.id = ANY (shown)
       AND (c.revision IS NULL OR c.revision < h.revision)
    UNION
    SELECT i.id
      FROM (SELECT COALESCE(d.text, t.description) AS body
              FROM app.task t LEFT JOIN app.task_description_head d ON d.task_id = t.id
             WHERE t.workspace_id = ws
            UNION ALL
            SELECT c.body FROM app.task_comment c WHERE c.workspace_id = ws) x
     CROSS JOIN LATERAL app.ids_in(x.body) AS i (id)
     WHERE x.body LIKE '%file=%' AND i.id = ANY (shown));
  RETURN QUERY
    SELECT s.id,
           s.id = ANY (named)
           OR EXISTS (SELECT 1 FROM app.task_attachment a WHERE a.file_id = s.id)
           OR EXISTS (SELECT 1 FROM app.page_file_usage u WHERE u.file_id = s.id AND u.page_id <> ALL (pages))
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
REVOKE EXECUTE ON FUNCTION app.files_shown(uuid[], uuid, jsonb),
  app.files_of_pages(uuid[], uuid, jsonb) FROM PUBLIC;

-- The files that the pages show in their place, and which of them would move with them. The name is
-- NULL for a file that the actor does not see. The caller has made sure with app.pages_to_read that
-- the files are known.
CREATE FUNCTION app.page_files(pages uuid[], from_place uuid, read_now jsonb)
  RETURNS TABLE (id uuid, name text, moves boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.has_place_permission(from_place, 'project.edit')
     OR EXISTS (SELECT 1 FROM app.page p WHERE p.id = ANY (pages) AND p.place_id <> from_place) THEN
    RAISE EXCEPTION 'may not move the pages' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    SELECT f.id, CASE WHEN app.sees_file(f.id) THEN f.name END, NOT x.stays
      FROM app.files_of_pages(pages, from_place, read_now) x JOIN app.file f ON f.id = x.file_id;
END;
$$;

-- Moves the files that go with the pages, with all their versions, and answers like app.page_files.
-- With chosen only those of them. Definer: nobody changes the place of a file otherwise, and those
-- that wait for the virus scan of somebody else go along. The caller holds the locks of
-- app.lock_page_tree, app.lock_places and the pages, and moves the pages afterwards.
CREATE FUNCTION app.move_page_files(
  pages uuid[], from_place uuid, to_place uuid, read_now jsonb, chosen uuid[]
) RETURNS TABLE (id uuid, name text, moves boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target app.place;
  found_files uuid[];
  moving uuid[];
BEGIN
  SELECT p.* INTO target
    FROM app.place p JOIN app.place q ON q.id = from_place AND q.workspace_id = p.workspace_id
   WHERE p.id = to_place AND p.kind IN ('project', 'teamspace');
  IF NOT FOUND
     OR NOT app.has_place_permission(from_place, 'project.edit')
     OR NOT app.has_place_permission(to_place, 'project.edit')
     OR EXISTS (SELECT 1 FROM app.page p WHERE p.id = ANY (pages) AND p.place_id <> from_place) THEN
    RAISE EXCEPTION 'may not move the pages' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Whoever attaches a file, adds a version or makes something else name it holds its row. What they
  -- did is seen by the next statement.
  PERFORM 1 FROM app.file f
    WHERE f.id IN (SELECT app.files_shown(pages, from_place, read_now))
    ORDER BY f.id FOR UPDATE;
  SELECT COALESCE(array_agg(x.file_id), '{}'),
         COALESCE(array_agg(x.file_id) FILTER (
           WHERE NOT x.stays AND (chosen IS NULL OR x.file_id = ANY (chosen))), '{}')
    INTO found_files, moving
    FROM app.files_of_pages(pages, from_place, read_now) x;
  UPDATE app.file f
     SET project_id = CASE WHEN target.kind = 'project' THEN target.id END,
         teamspace_id = CASE WHEN target.kind = 'teamspace' THEN target.id END
   WHERE f.id = ANY (moving);
  UPDATE app.file_upload u
     SET project_id = CASE WHEN target.kind = 'project' THEN target.id END,
         teamspace_id = CASE WHEN target.kind = 'teamspace' THEN target.id END
   WHERE u.file_id = ANY (moving);
  -- Where it was imported from counts within one place, as for a page.
  DELETE FROM app.page_import_origin o WHERE o.file_id = ANY (moving);
  RETURN QUERY
    SELECT f.id, CASE WHEN app.sees_file(f.id) THEN f.name END, f.id = ANY (moving)
      FROM app.file f WHERE f.id = ANY (found_files);
END;
$$;

-- For src/lib/pages/move-files.ts at the end of the transaction: gone at the old place and new at the
-- other. One that waits for the virus scan is only told to whoever uploaded it.
CREATE FUNCTION app.record_moved_files(files uuid[], from_place uuid, to_place uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ws CONSTANT uuid := (SELECT p.workspace_id FROM app.place p WHERE p.id = from_place);
  released uuid[];
  versions integer[];
  f record;
BEGIN
  IF NOT app.has_place_permission(from_place, 'project.edit')
     OR NOT app.has_place_permission(to_place, 'project.edit')
     OR EXISTS (SELECT 1 FROM app.file x WHERE x.id = ANY (files) AND x.workspace_id <> ws) THEN
    RAISE EXCEPTION 'may not move the files' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT array_agg(x.id ORDER BY x.id), array_agg(x.version ORDER BY x.id) INTO released, versions
    FROM app.file x WHERE x.id = ANY (files) AND x.only_for IS NULL;
  IF released IS NOT NULL THEN
    PERFORM app.append_changes(ws, from_place, 'file', 'delete', released,
      array_fill(NULL::integer, ARRAY[cardinality(released)]));
    PERFORM app.append_changes(ws, to_place, 'file', 'upsert', released, versions);
  END IF;
  FOR f IN SELECT x.id, x.version, x.only_for FROM app.file x
            WHERE x.id = ANY (files) AND x.only_for IS NOT NULL ORDER BY x.id
  LOOP
    PERFORM app.append_change(ws, from_place, 'file', f.id, 'delete', NULL, f.only_for);
    PERFORM app.append_change(ws, to_place, 'file', f.id, 'upsert', f.version, f.only_for);
  END LOOP;
END;
$$;
