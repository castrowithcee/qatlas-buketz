-- The text of file versions, read by the worker through the reader service. It is derived data: a
-- deleted row is made again. A version without a row is still open.

CREATE TABLE app.file_text (
  file_id   uuid        NOT NULL,
  number    integer     NOT NULL,
  state     text        NOT NULL DEFAULT 'pending'
              CHECK (state IN ('pending', 'read', 'empty', 'unreadable')),
  -- The limit is that of the reader protocol.
  content   text        CHECK (char_length(content) <= 1000000),
  truncated boolean     NOT NULL DEFAULT false,
  reason    text        CHECK (reason IN ('password', 'damaged', 'too-large', 'timeout', 'unsupported', 'crashed')),
  -- How often the reader broke off on this version.
  failures  integer     NOT NULL DEFAULT 0,
  -- When an open version was last queued or tried.
  tried_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (file_id, number),
  FOREIGN KEY (file_id, number) REFERENCES app.file_version (file_id, number) ON DELETE CASCADE,
  CHECK ((state = 'read') = (content IS NOT NULL)),
  CHECK ((state = 'unreadable') = (reason IS NOT NULL)),
  CHECK (state = 'read' OR NOT truncated)
);

-- Only the functions below write, for the worker.
REVOKE INSERT, UPDATE, DELETE ON app.file_text FROM buketz_app;
ALTER TABLE app.file_text ENABLE ROW LEVEL SECURITY;
-- The one place that says which versions are read.
CREATE FUNCTION app.file_version_is_readable(v app.file_version) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT v.scan_state IN ('clean', 'unscanned') $$;

-- The subselect is subject to the policy of app.file_version: whoever sees a version sees its text,
-- unless a later scan has blocked it.
CREATE POLICY file_text_select ON app.file_text FOR SELECT
  USING (EXISTS (SELECT 1 FROM app.file_version v
                  WHERE v.file_id = file_text.file_id AND v.number = file_text.number
                    AND app.file_version_is_readable(v)));

-- The job of a version, in the transaction that releases it. Every version starts pending. The payload is that of
-- src/lib/files/text.ts.
CREATE FUNCTION app.queue_file_read() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO app.job (type, payload)
    VALUES ('files.read', jsonb_build_object('fileId', NEW.file_id, 'version', NEW.number));
  RETURN NULL;
END;
$$;
CREATE TRIGGER file_version_read AFTER UPDATE OF scan_state ON app.file_version
  FOR EACH ROW
  WHEN (app.file_version_is_readable(NEW) AND NOT app.file_version_is_readable(OLD))
  EXECUTE FUNCTION app.queue_file_read();

-- What the worker needs to read a version; no row when there is nothing to do.
CREATE FUNCTION app.file_version_to_read(target uuid, version_number integer)
  RETURNS TABLE (storage_key text, size bigint, name text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT v.storage_key, v.size, v.name FROM app.file_version v
   WHERE v.file_id = target AND v.number = version_number
     AND app.acting_account() IS NULL AND app.file_version_is_readable(v)
     AND NOT EXISTS (SELECT 1 FROM app.file_text t
                      WHERE t.file_id = target AND t.number = version_number AND t.state <> 'pending')
$$;

-- The result for a version. Nothing happens for one that is gone meanwhile.
CREATE FUNCTION app.record_file_text(
  target uuid, version_number integer, result text, found text, cut boolean, why text
) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO app.file_text AS t (file_id, number, state, content, truncated, reason)
    SELECT v.file_id, v.number, result, found, cut, why FROM app.file_version v
     WHERE v.file_id = target AND v.number = version_number
       AND app.acting_account() IS NULL AND app.file_version_is_readable(v)
       FOR KEY SHARE
  ON CONFLICT (file_id, number) DO UPDATE
    SET state = excluded.state, content = excluded.content, truncated = excluded.truncated,
        reason = excluded.reason, tried_at = excluded.tried_at
$$;

-- Counts a break off of the reader on an open version and returns how many there were.
CREATE FUNCTION app.record_file_text_failure(target uuid, version_number integer) RETURNS integer
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO app.file_text AS t (file_id, number, failures)
    SELECT v.file_id, v.number, 1 FROM app.file_version v
     WHERE v.file_id = target AND v.number = version_number AND app.acting_account() IS NULL
       FOR KEY SHARE
  ON CONFLICT (file_id, number) DO UPDATE
    SET failures = t.failures + 1, tried_at = excluded.tried_at
  RETURNING failures
$$;

-- Queues a block of open versions that have no job: those from before this table, and those whose
-- job gave up while the reader was away. Returns how many.
CREATE FUNCTION app.queue_unread_file_versions(batch integer) RETURNS integer
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH due AS (
    SELECT v.file_id, v.number FROM app.file_version v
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
