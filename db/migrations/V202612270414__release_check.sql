-- The newest release of Buketz as the worker last read it, and when the next question is due: one row. Each instance
-- draws its own time of day, so that not all of them ask GitHub at once.
CREATE TABLE app.release_check (
  only_one     boolean     NOT NULL DEFAULT true PRIMARY KEY CHECK (only_one),
  due_minute   smallint    NOT NULL DEFAULT floor(random() * 1440) CHECK (due_minute BETWEEN 0 AND 1439),
  -- In UTC, whether or not an answer came.
  attempted_on date,
  version      text        CHECK (length(version) <= 40),
  -- One line per entry, plain text from outside.
  notes        text        CHECK (length(notes) <= 2000),
  checked_at   timestamptz
);
INSERT INTO app.release_check DEFAULT VALUES;
REVOKE INSERT, UPDATE, DELETE ON app.release_check FROM buketz_app;

-- True for one call a day, from the due time on.
CREATE FUNCTION app.claim_release_check() RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  utc timestamp := now() AT TIME ZONE 'UTC';
BEGIN
  PERFORM app.only_for_worker();
  UPDATE app.release_check SET attempted_on = utc::date
   WHERE (attempted_on IS NULL OR attempted_on < utc::date)
     AND due_minute <= extract(hour FROM utc) * 60 + extract(minute FROM utc);
  RETURN FOUND;
END;
$$;

CREATE FUNCTION app.store_release(new_version text, new_notes text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.only_for_worker();
  UPDATE app.release_check SET version = new_version, notes = new_notes, checked_at = now();
END;
$$;

REVOKE EXECUTE ON FUNCTION app.claim_release_check(), app.store_release(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.claim_release_check(), app.store_release(text, text) TO buketz_app;
