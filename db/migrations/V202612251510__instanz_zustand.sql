-- What the administration of the instance sees of its state. An instance admin sees no content, no place and nothing
-- that tells of a single person: of a workspace only its name and the sum that app.workspace_usage tells its owners.

-- When the service "backup" was done the last time, no row before the first time. A dump holds the time of the backup
-- before it, so that is what a restored instance shows.
CREATE TABLE app.instance_backup (
  only_one    boolean     NOT NULL DEFAULT true PRIMARY KEY CHECK (only_one),
  finished_at timestamptz NOT NULL
);
REVOKE INSERT, UPDATE, DELETE ON app.instance_backup FROM buketz_app;

-- Only for the owner of the schema, which is who makes the backup.
CREATE FUNCTION app.record_backup() RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO app.instance_backup AS b (finished_at) VALUES (now())
    ON CONFLICT (only_one) DO UPDATE SET finished_at = excluded.finished_at
$$;
REVOKE EXECUTE ON FUNCTION app.record_backup() FROM PUBLIC;

-- What only the worker reaches, as it last found it.
CREATE TABLE app.service_check (
  service    text        NOT NULL PRIMARY KEY CHECK (service IN ('reader', 'fetcher')),
  reachable  boolean     NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT now()
);

-- Images of link previews. No workspace counts them, because nobody knows whether they come from a personal area. In
-- steps of 10 MB, so that they do not tell which link somebody has just used.
CREATE TABLE app.instance_storage (
  only_one      boolean     NOT NULL DEFAULT true PRIMARY KEY CHECK (only_one),
  calculated_at timestamptz NOT NULL,
  preview_bytes bigint      NOT NULL CHECK (preview_bytes >= 0 AND preview_bytes % 10485760 = 0)
);
-- No policy: app.read_instance_overview decides who sees it.
REVOKE ALL ON app.instance_storage FROM buketz_app;
ALTER TABLE app.instance_storage ENABLE ROW LEVEL SECURITY;

-- Does nothing before an hour has gone by.
CREATE FUNCTION app.refresh_instance_storage() RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.only_for_worker();
  IF EXISTS (SELECT 1 FROM app.instance_storage s WHERE s.calculated_at > now() - interval '1 hour') THEN
    RETURN;
  END IF;
  INSERT INTO app.instance_storage AS s (calculated_at, preview_bytes)
    SELECT now(), round(COALESCE(sum(COALESCE(p.image_size, 0) + COALESCE(p.icon_size, 0)), 0) / 10485760) * 10485760
      FROM app.link_preview p
    ON CONFLICT (only_one) DO UPDATE SET calculated_at = excluded.calculated_at, preview_bytes = excluded.preview_bytes;
END;
$$;

-- For an instance admin in person with a second factor. The total is the sum of what is shown and nothing else: the
-- difference to what is really stored would tell of the personal areas that app.workspace_usage leaves out.
CREATE FUNCTION app.read_instance_overview() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT app.is_account_admin() THEN
    RAISE EXCEPTION 'only an instance admin sees the overview' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN (
    WITH spaces AS (
      SELECT w.id, w.name, u.total_bytes, u.calculated_at
        FROM app.workspace w LEFT JOIN app.workspace_usage u ON u.workspace_id = w.id
    ), previews AS (
      SELECT s.preview_bytes, s.calculated_at FROM app.instance_storage s
    ), people AS (
      -- A guest is a guest in every workspace it belongs to.
      SELECT a.locked_at IS NOT NULL AS locked, COALESCE(g.everywhere, false) AS guest
        FROM app.auth_user a
        LEFT JOIN (
          SELECT m.user_id, bool_and(r.key IS NOT DISTINCT FROM 'guest') AS everywhere
            FROM app.workspace_member m LEFT JOIN app.role r ON r.id = m.role_id AND r.workspace_id IS NULL
           GROUP BY m.user_id) g ON g.user_id = a.id
       WHERE a.deleted_at IS NULL)
    SELECT jsonb_build_object(
      'accounts', (
        SELECT jsonb_build_object('total', count(*), 'locked', count(*) FILTER (WHERE p.locked),
                                  'guests', count(*) FILTER (WHERE p.guest AND NOT p.locked))
          FROM people p),
      'storage', jsonb_build_object(
        'calculatedAt', (
          SELECT to_char(min(t.calculated_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
            FROM (SELECT calculated_at FROM spaces UNION ALL SELECT calculated_at FROM previews) t),
        'totalBytes', (SELECT COALESCE(sum(s.total_bytes), 0) FROM spaces s)
                      + COALESCE((SELECT p.preview_bytes FROM previews p), 0),
        'previewBytes', COALESCE((SELECT p.preview_bytes FROM previews p), 0),
        'workspaces', (
          SELECT COALESCE(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'bytes', s.total_bytes)
                                    ORDER BY s.total_bytes DESC NULLS LAST, lower(s.name), s.id), '[]')
            FROM spaces s))));
END;
$$;

REVOKE EXECUTE ON FUNCTION app.refresh_instance_storage(), app.read_instance_overview() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.refresh_instance_storage(), app.read_instance_overview() TO buketz_app;
