-- What the worker writes about a file locks from the outside in, like the deletion of a
-- workspace, project or teamspace. Otherwise each could wait for the other: the search takes new words
-- up only while the workspace is there, and by then the version was locked already.

-- Waits for a deletion that has begun. Internal, see app.finish_file_scan for the same order.
CREATE FUNCTION app.lock_file_in_order(target uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  f app.file;
BEGIN
  SELECT * INTO f FROM app.file x WHERE x.id = target;
  PERFORM 1 FROM app.workspace w WHERE w.id = f.workspace_id FOR KEY SHARE;
  PERFORM 1 FROM app.project p WHERE p.id = f.project_id FOR KEY SHARE;
  PERFORM 1 FROM app.teamspace t WHERE t.id = f.teamspace_id FOR KEY SHARE;
  PERFORM 1 FROM app.file x WHERE x.id = target FOR KEY SHARE;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.lock_file_in_order(uuid) FROM PUBLIC;

-- As before, with the locks first. A file that is gone by then has no version left to record.
CREATE OR REPLACE FUNCTION app.record_file_text(
  target uuid, version_number integer, result text, found text, cut boolean, why text,
  starts integer[] DEFAULT NULL, ids text[] DEFAULT NULL
) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.lock_file_in_order(target);
  INSERT INTO app.file_text AS t (file_id, number, state, content, truncated, reason, section_starts, section_ids)
    SELECT v.file_id, v.number, result, found, cut, why, starts, ids FROM app.file_version v
     WHERE v.file_id = target AND v.number = version_number
       AND app.acting_account() IS NULL AND app.file_version_is_readable(v)
       FOR KEY SHARE
  ON CONFLICT (file_id, number) DO UPDATE
    SET state = excluded.state, content = excluded.content, truncated = excluded.truncated,
        reason = excluded.reason, tried_at = excluded.tried_at,
        section_starts = excluded.section_starts, section_ids = excluded.section_ids
$$;

CREATE OR REPLACE FUNCTION app.record_file_text_failure(target uuid, version_number integer) RETURNS integer
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.lock_file_in_order(target);
  INSERT INTO app.file_text AS t (file_id, number, failures)
    SELECT v.file_id, v.number, 1 FROM app.file_version v
     WHERE v.file_id = target AND v.number = version_number AND app.acting_account() IS NULL
       FOR KEY SHARE
  ON CONFLICT (file_id, number) DO UPDATE
    SET failures = t.failures + 1, tried_at = excluded.tried_at
  RETURNING failures
$$;

-- As before, but a version that is being deleted is left out. To wait for one while holding others
-- would stop a deletion that needs those next.
CREATE OR REPLACE FUNCTION app.queue_unread_file_versions(batch integer) RETURNS integer
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH due AS MATERIALIZED (
    SELECT v.file_id, v.number FROM app.file_version v
      JOIN app.workspace w ON w.id = v.workspace_id
      LEFT JOIN app.file_text t ON t.file_id = v.file_id AND t.number = v.number
     WHERE app.acting_account() IS NULL AND app.file_version_is_readable(v)
       AND (t.file_id IS NULL
         OR (t.state = 'pending' AND t.tried_at < clock_timestamp() - interval '10 minutes'))
       AND NOT EXISTS (
         SELECT 1 FROM app.job j
          WHERE j.type = 'files.read' AND j.status IN ('queued', 'running')
            AND j.payload ->> 'fileId' = v.file_id::text
            AND j.payload ->> 'version' = v.number::text)
     -- Never tried first, the newest of them before the rest.
     ORDER BY t.tried_at NULLS FIRST, v.created_at DESC
     LIMIT batch
     FOR KEY SHARE OF w, v SKIP LOCKED
  ), taken AS (
    INSERT INTO app.file_text (file_id, number)
      SELECT file_id, number FROM due
    ON CONFLICT (file_id, number) DO UPDATE SET tried_at = excluded.tried_at
    RETURNING file_id, number
  ), queued AS (
    INSERT INTO app.job (type, payload)
      SELECT 'files.read', jsonb_build_object('fileId', file_id, 'version', number) FROM taken
    RETURNING 1
  )
  SELECT count(*)::integer FROM queued
$$;

-- The two that take versions up for a scan. As before, without those of a workspace being deleted: the
-- update goes on to the search as well.
CREATE OR REPLACE FUNCTION app.requeue_pending_scans(batch integer) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH due AS MATERIALIZED (
    SELECT v.file_id, v.number FROM app.file_version v
      JOIN app.workspace w ON w.id = v.workspace_id
     WHERE v.scan_state = 'pending' AND app.acting_account() IS NULL
       AND (v.scan_tried_at IS NULL OR v.scan_tried_at < clock_timestamp() - interval '10 minutes')
       AND NOT EXISTS (
         SELECT 1 FROM app.job j
          WHERE j.type = 'files.scan' AND j.status IN ('queued', 'running')
            AND j.payload ->> 'fileId' = v.file_id::text
            AND j.payload ->> 'version' = v.number::text)
     ORDER BY v.created_at
     LIMIT batch
     FOR KEY SHARE OF w SKIP LOCKED
     FOR NO KEY UPDATE OF v SKIP LOCKED
  ), taken AS (
    UPDATE app.file_version v SET scan_tried_at = clock_timestamp()
      FROM due WHERE v.file_id = due.file_id AND v.number = due.number
    RETURNING v.file_id, v.number
  )
  INSERT INTO app.job (type, payload)
    SELECT 'files.scan', jsonb_build_object('fileId', file_id, 'version', number) FROM taken
$$;

CREATE OR REPLACE FUNCTION app.claim_rescan()
  RETURNS TABLE (file_id uuid, number integer)
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  -- Materialized: a join may read a subquery again for every row, and each time take up another one.
  WITH due AS MATERIALIZED (
    SELECT x.file_id, x.number FROM app.file_version x
      JOIN app.workspace w ON w.id = x.workspace_id
     WHERE x.scan_state IN ('clean', 'unscanned') AND app.acting_account() IS NULL
       AND (x.scanned_at IS NULL OR x.scanned_at < clock_timestamp() - interval '7 days')
       AND (x.scan_tried_at IS NULL OR x.scan_tried_at < clock_timestamp() - interval '1 day')
       AND NOT EXISTS (SELECT 1 FROM app.job j
                        WHERE j.status = 'queued' AND j.run_at <= now()
                          AND j.attempts < j.max_attempts)
     ORDER BY x.scanned_at NULLS FIRST
     LIMIT 1
     FOR KEY SHARE OF w SKIP LOCKED
     FOR NO KEY UPDATE OF x SKIP LOCKED
  )
  UPDATE app.file_version v SET scan_tried_at = clock_timestamp()
    FROM due WHERE v.file_id = due.file_id AND v.number = due.number
  RETURNING v.file_id, v.number
$$;
