-- How often a file was opened and on which day last, for whoever tidies up. Nobody may learn from it what somebody does:
-- there is no account and no time in it, and what happens today is told only tomorrow.

-- Per place, because whoever sees the file in another one later learns nothing about the time before.
CREATE TABLE app.file_open (
  file_id   uuid    NOT NULL REFERENCES app.file (id) ON DELETE CASCADE,
  place_id  uuid    NOT NULL REFERENCES app.place (id) ON DELETE CASCADE,
  -- Of the last day in UTC with any, which may be today.
  day       date    NOT NULL,
  day_opens integer NOT NULL CHECK (day_opens > 0),
  -- Before that day.
  opens     bigint  NOT NULL DEFAULT 0,
  last_day  date    CHECK (last_day < day),
  PRIMARY KEY (file_id, place_id),
  CHECK ((opens = 0) = (last_day IS NULL))
);
CREATE INDEX file_open_place_id_idx ON app.file_open (place_id);

-- One row: the first day that was counted from its beginning.
CREATE TABLE app.file_open_count (since date NOT NULL);
INSERT INTO app.file_open_count (since) VALUES ((now() AT TIME ZONE 'UTC')::date + 1);

-- No policies: only the functions here and in the next migration read and write them.
REVOKE ALL ON app.file_open, app.file_open_count FROM buketz_app;
ALTER TABLE app.file_open ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.file_open_count ENABLE ROW LEVEL SECURITY;

-- Adds what a process has collected for one day, each file once. first_at: since when, so that what was opened before a
-- move counts for the place it was in. For the app itself, never on behalf of an account.
CREATE FUNCTION app.count_file_opens(on_day date, files uuid[], first_at timestamptz[], numbers integer[]) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  -- Better uncounted than a connection that waits.
  SET lock_timeout = '5s'
AS $$
DECLARE
  places uuid[];
BEGIN
  PERFORM app.only_for_worker();
  places := ARRAY(
    SELECT f.place_id FROM app.file f WHERE f.id = ANY (files)
    UNION
    SELECT d.place_id FROM app.object_departure d WHERE d.object_id = ANY (files));
  -- From the outside in, like the deletion of a workspace or place.
  PERFORM app.lock_places(places);
  PERFORM 1 FROM app.file f WHERE f.id = ANY (files) ORDER BY f.id FOR KEY SHARE;
  INSERT INTO app.file_open AS o (file_id, place_id, day, day_opens)
    SELECT f.id, pl.id, on_day, n.number
      FROM unnest(files, first_at, numbers) AS n (id, at, number)
      JOIN app.file f ON f.id = n.id AND f.deleted_at IS NULL AND f.only_for IS NULL
      LEFT JOIN LATERAL (
        SELECT d.place_id, true AS moved FROM app.object_departure d
         WHERE d.object_id = f.id AND d.left_at > n.at ORDER BY d.left_at LIMIT 1) d ON true
      JOIN app.place pl ON pl.id = CASE WHEN d.moved THEN d.place_id ELSE f.place_id END AND pl.id = ANY (places)
     ORDER BY f.id
    ON CONFLICT (file_id, place_id) DO UPDATE SET
      opens = o.opens + CASE WHEN excluded.day > o.day THEN o.day_opens ELSE 0 END,
      last_day = CASE WHEN excluded.day > o.day THEN o.day ELSE o.last_day END,
      -- What comes late counts for the day after it.
      day_opens = excluded.day_opens + CASE WHEN excluded.day > o.day THEN 0 ELSE o.day_opens END,
      day = GREATEST(o.day, excluded.day);
END;
$$;

REVOKE EXECUTE ON FUNCTION app.count_file_opens(date, uuid[], timestamptz[], integer[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.count_file_opens(date, uuid[], timestamptz[], integer[]) TO buketz_app;
