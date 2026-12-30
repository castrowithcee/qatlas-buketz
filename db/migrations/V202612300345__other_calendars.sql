-- Calendars of others that people show beside their tasks. What somebody entered (other_calendar) is apart from the
-- calendar itself (calendar_source), which is fetched once however many have it. Nobody learns that anybody else has it:
-- what an entry tells of its state is of its own, and neither a token nor an owner nor an instance admin reads any of it.
--
-- The worker acts for no account and reaches one source at a time, the one its transaction names in
-- buketz.calendar_source.

CREATE TABLE app.calendar_source (
  id             uuid    NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  -- With a secret of the server, because a plain hash would tell who guesses an address that it is there.
  address_hash   text    NOT NULL UNIQUE CHECK (address_hash ~ '^[0-9a-f]{64}$'),
  address_sealed bytea   NOT NULL,
  -- Without what the dates do not need, to work out further months. NULL until the first time it was read.
  content        text    CHECK (octet_length(content) <= 11000000),
  -- Counts the changes of content.
  revision       integer NOT NULL DEFAULT 0
);

-- The dates worked out so far. They touch the month or the day before or after it, one may be in several months.
CREATE TABLE app.calendar_source_month (
  source_id  uuid    NOT NULL REFERENCES app.calendar_source (id) ON DELETE CASCADE,
  month      date    NOT NULL CHECK (extract(day FROM month) = 1),
  -- CalendarDate[] of src/lib/reader/calendar.ts.
  dates      jsonb   NOT NULL CHECK (jsonb_typeof(dates) = 'array'),
  incomplete boolean NOT NULL,
  PRIMARY KEY (source_id, month)
);

CREATE TABLE app.other_calendar (
  id            uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  account_id    uuid        NOT NULL REFERENCES app.auth_user (id) ON DELETE CASCADE,
  source_id     uuid        NOT NULL REFERENCES app.calendar_source (id),
  name          text        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  color         text        NOT NULL CHECK (color ~ '^[a-z]+$'),
  shown         boolean     NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  -- Since when the person waits for a comparison it asked for.
  requested_at  timestamptz DEFAULT now(),
  -- NULL: paused, until the person asks for one.
  next_sync_at  timestamptz DEFAULT now(),
  -- The last time that it worked, for this entry. Until then the entry shows nothing, even if others have the calendar.
  synced_at     timestamptz,
  failing_since timestamptz,
  failures      integer     NOT NULL DEFAULT 0,
  error         text        CHECK (error ~ '^[a-z-]+$'),
  UNIQUE (account_id, source_id),
  CHECK ((error IS NULL) = (failing_since IS NULL))
);
CREATE INDEX other_calendar_source_id_idx ON app.other_calendar (source_id);
CREATE INDEX other_calendar_next_sync_at_idx ON app.other_calendar (next_sync_at);
CREATE TRIGGER other_calendar_person BEFORE INSERT OR UPDATE OF account_id ON app.other_calendar
  FOR EACH ROW EXECUTE FUNCTION app.refuse_agent_account('account_id');

-- Months that the person looked at beyond those that are always worked out.
CREATE TABLE app.other_calendar_month (
  calendar_id uuid        NOT NULL REFERENCES app.other_calendar (id) ON DELETE CASCADE,
  month       date        NOT NULL CHECK (extract(day FROM month) = 1),
  ready       boolean     NOT NULL DEFAULT false,
  asked_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (calendar_id, month)
);

REVOKE INSERT, UPDATE, DELETE ON app.calendar_source FROM buketz_app;
GRANT UPDATE (content, revision) ON app.calendar_source TO buketz_app;
REVOKE INSERT, UPDATE ON app.other_calendar FROM buketz_app;
GRANT UPDATE (name, color, shown, requested_at, next_sync_at, synced_at, failing_since, failures, error)
  ON app.other_calendar TO buketz_app;

-- ------------------------------------------------------------------------------------ who reads it

ALTER TABLE app.other_calendar ENABLE ROW LEVEL SECURITY;
CREATE POLICY other_calendar_select ON app.other_calendar FOR SELECT
  USING ((SELECT app.acting_token()) IS NULL AND account_id = (SELECT app.acting_account()));
CREATE POLICY other_calendar_update ON app.other_calendar FOR UPDATE
  USING ((SELECT app.acting_token()) IS NULL AND account_id = (SELECT app.acting_account()))
  WITH CHECK ((SELECT app.acting_token()) IS NULL AND account_id = (SELECT app.acting_account()));
CREATE POLICY other_calendar_delete ON app.other_calendar FOR DELETE
  USING ((SELECT app.acting_token()) IS NULL AND account_id = (SELECT app.acting_account()));
CREATE POLICY other_calendar_worker_select ON app.other_calendar FOR SELECT
  USING ((SELECT app.acting_account()) IS NULL
         AND source_id = NULLIF(current_setting('buketz.calendar_source', true), '')::uuid);
CREATE POLICY other_calendar_worker_update ON app.other_calendar FOR UPDATE
  USING ((SELECT app.acting_account()) IS NULL
         AND source_id = NULLIF(current_setting('buketz.calendar_source', true), '')::uuid)
  WITH CHECK ((SELECT app.acting_account()) IS NULL
              AND source_id = NULLIF(current_setting('buketz.calendar_source', true), '')::uuid);

ALTER TABLE app.calendar_source ENABLE ROW LEVEL SECURITY;
CREATE POLICY calendar_source_select ON app.calendar_source FOR SELECT
  USING (id IN (SELECT o.source_id FROM app.other_calendar o
                 WHERE (SELECT app.acting_token()) IS NULL AND o.account_id = (SELECT app.acting_account())));
CREATE POLICY calendar_source_worker_select ON app.calendar_source FOR SELECT
  USING ((SELECT app.acting_account()) IS NULL
         AND id = NULLIF(current_setting('buketz.calendar_source', true), '')::uuid);
CREATE POLICY calendar_source_worker_update ON app.calendar_source FOR UPDATE
  USING ((SELECT app.acting_account()) IS NULL
         AND id = NULLIF(current_setting('buketz.calendar_source', true), '')::uuid)
  WITH CHECK ((SELECT app.acting_account()) IS NULL
              AND id = NULLIF(current_setting('buketz.calendar_source', true), '')::uuid);

ALTER TABLE app.calendar_source_month ENABLE ROW LEVEL SECURITY;
CREATE POLICY calendar_source_month_select ON app.calendar_source_month FOR SELECT
  USING (source_id IN (SELECT o.source_id FROM app.other_calendar o
                        WHERE (SELECT app.acting_token()) IS NULL AND o.account_id = (SELECT app.acting_account())
                          AND o.synced_at IS NOT NULL));
CREATE POLICY calendar_source_month_worker ON app.calendar_source_month FOR ALL
  USING ((SELECT app.acting_account()) IS NULL
         AND source_id = NULLIF(current_setting('buketz.calendar_source', true), '')::uuid)
  WITH CHECK ((SELECT app.acting_account()) IS NULL
              AND source_id = NULLIF(current_setting('buketz.calendar_source', true), '')::uuid);

-- Both by what the policies above show of the entries.
ALTER TABLE app.other_calendar_month ENABLE ROW LEVEL SECURITY;
CREATE POLICY other_calendar_month_all ON app.other_calendar_month FOR ALL
  USING (calendar_id IN (SELECT o.id FROM app.other_calendar o))
  WITH CHECK (calendar_id IN (SELECT o.id FROM app.other_calendar o));

-- ------------------------------------------------------------------------------------ entering and removing

-- The only way in, for a person itself. refusal: limit_reached or exists, and then no calendar.
CREATE FUNCTION app.add_other_calendar(
  hash text, sealed bytea, calendar_name text, calendar_color text, OUT calendar uuid, OUT refusal text
)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  account CONSTANT uuid := app.acting_account();
  source  uuid;
BEGIN
  IF account IS NULL OR app.acting_token() IS NOT NULL THEN
    RAISE EXCEPTION 'only a person enters a calendar' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- One after the other, for the limit.
  PERFORM 1 FROM app.auth_user u WHERE u.id = account FOR NO KEY UPDATE;
  IF EXISTS (SELECT 1 FROM app.other_calendar o JOIN app.calendar_source s ON s.id = o.source_id
              WHERE o.account_id = account AND s.address_hash = hash) THEN
    refusal := 'exists';
    RETURN;
  END IF;
  IF (SELECT count(*) FROM app.other_calendar o WHERE o.account_id = account) >= 10 THEN
    refusal := 'limit_reached';
    RETURN;
  END IF;
  -- Written again also when it is there: that locks it against app.end_calendar_source.
  INSERT INTO app.calendar_source AS s (address_hash, address_sealed) VALUES (hash, sealed)
    ON CONFLICT (address_hash) DO UPDATE SET address_sealed = excluded.address_sealed
    RETURNING s.id INTO source;
  INSERT INTO app.other_calendar AS o (account_id, source_id, name, color)
    VALUES (account, source, calendar_name, calendar_color)
    RETURNING o.id INTO calendar;
END;
$$;

-- With the last entry the calendar goes as well.
CREATE FUNCTION app.end_calendar_source() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  -- First, so that the next statement sees what others have done with it meanwhile.
  PERFORM 1 FROM app.calendar_source s WHERE s.id = OLD.source_id FOR UPDATE;
  DELETE FROM app.calendar_source s
   WHERE s.id = OLD.source_id AND NOT EXISTS (SELECT 1 FROM app.other_calendar o WHERE o.source_id = s.id);
  RETURN NULL;
END;
$$;
CREATE TRIGGER other_calendar_source AFTER DELETE ON app.other_calendar
  FOR EACH ROW EXECUTE FUNCTION app.end_calendar_source();

CREATE FUNCTION app.end_other_calendars() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM app.other_calendar WHERE account_id = NEW.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER account_other_calendars AFTER UPDATE OF deleted_at ON app.auth_user
  FOR EACH ROW WHEN (NEW.deleted_at IS NOT NULL) EXECUTE FUNCTION app.end_other_calendars();

REVOKE EXECUTE ON FUNCTION app.end_calendar_source(), app.end_other_calendars() FROM PUBLIC;

-- What the worker has to fetch now. Of a locked account nothing.
CREATE FUNCTION app.due_calendar_sources() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT DISTINCT o.source_id FROM app.other_calendar o JOIN app.auth_user u ON u.id = o.account_id
   WHERE app.acting_account() IS NULL AND o.next_sync_at <= now() AND u.locked_at IS NULL AND u.deleted_at IS NULL
$$;
