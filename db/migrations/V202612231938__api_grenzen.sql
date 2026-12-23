-- Counting of requests and changes against their limits, shared by all processes of the app.
--
-- A counter is a token bucket: it holds at most its capacity, a request takes its cost out and the
-- database clock fills it up again steadily. Both tables hold nothing worth keeping: unlogged, so
-- that counting writes no WAL, and empty after a crash of the database. Like auth_rate_limit they
-- carry no row level security, their keys name an account or a token by its id at most and go with
-- app.delete_unused_rate_limits.
CREATE UNLOGGED TABLE app.rate_limit_counter (
  key        text             NOT NULL PRIMARY KEY,
  available  double precision NOT NULL,
  updated_at timestamptz      NOT NULL
) WITH (fillfactor = 50);

-- A request that is running now. It ends by itself, so that a crashed process holds nothing for long;
-- the process of a longer request extends it.
CREATE UNLOGGED TABLE app.rate_limit_place (
  key        text        NOT NULL,
  id         uuid        NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (key, id)
);

-- Takes the costs out of all counters and one place under each of place_keys, or nothing at all.
-- Counters are full after their window in seconds, at most an hour, see the deletion below. A cost
-- above the capacity counts as the capacity. No key may appear twice. available is what is left per
-- counter, taken how many places were in use before, both in the order given.
--
-- Call it in a transaction of its own: the locks last until its end and hold up every other request
-- of the same account.
CREATE FUNCTION app.consume_rate_limits(
  counter_keys text[], capacities integer[], windows integer[], costs integer[],
  place uuid, place_keys text[], place_maxima integer[], place_seconds integer
)
  RETURNS TABLE (allowed boolean, available double precision[], taken integer[])
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  moment timestamptz;
  levels double precision[];
  used integer[];
  granted boolean;
BEGIN
  -- Always in the same order, places before counters, so that two calls never wait for each other.
  PERFORM pg_advisory_xact_lock(hashtextextended('rate-limit-place:' || k.key, 0))
     FROM (SELECT p.key FROM unnest(place_keys) AS p(key) ORDER BY p.key) k;
  INSERT INTO app.rate_limit_counter (key, available, updated_at)
    SELECT c.key, c.capacity, clock_timestamp()
      FROM unnest(counter_keys, capacities) AS c(key, capacity) ORDER BY c.key
    ON CONFLICT DO NOTHING;
  PERFORM 1 FROM app.rate_limit_counter r WHERE r.key = ANY (counter_keys) ORDER BY r.key FOR UPDATE;
  -- After the locks: the time spent waiting for them must not look like a clock that went back.
  moment := clock_timestamp();

  SELECT array_agg(
           LEAST(c.capacity, COALESCE(
             r.available + c.capacity::double precision / c.period
               * GREATEST(0, EXTRACT(epoch FROM moment - r.updated_at)::double precision),
             c.capacity)) ORDER BY c.nr)
    INTO levels
    FROM unnest(counter_keys, capacities, windows) WITH ORDINALITY AS c(key, capacity, period, nr)
    LEFT JOIN app.rate_limit_counter r ON r.key = c.key;
  -- A place that ends too late was taken before the clock went back and would last until then.
  SELECT array_agg((
           SELECT count(*)::integer FROM app.rate_limit_place p
            WHERE p.key = k.key AND p.expires_at > moment
              AND p.expires_at <= moment + make_interval(secs => 2 * place_seconds)) ORDER BY k.nr)
    INTO used
    FROM unnest(place_keys) WITH ORDINALITY AS k(key, nr);

  -- The tolerance is for what rounding loses when a counter fills up in fractions.
  granted := NOT EXISTS (
      SELECT 1 FROM unnest(levels, capacities, costs) AS c(level, capacity, cost)
       WHERE c.level + 1e-6 < LEAST(c.cost, c.capacity))
    AND NOT EXISTS (
      SELECT 1 FROM unnest(used, place_maxima) AS p(in_use, maximum) WHERE p.in_use >= p.maximum);
  IF granted THEN
    SELECT array_agg(GREATEST(0, c.level - LEAST(c.cost, c.capacity)) ORDER BY c.nr)
      INTO levels
      FROM unnest(levels, capacities, costs) WITH ORDINALITY AS c(level, capacity, cost, nr);
    INSERT INTO app.rate_limit_place (key, id, expires_at)
      SELECT k.key, place, moment + make_interval(secs => place_seconds)
        FROM unnest(place_keys) AS k(key);
  END IF;
  -- A counter from before the clock went back would not fill up until that time comes again.
  UPDATE app.rate_limit_counter r SET available = c.level, updated_at = moment
    FROM unnest(counter_keys, levels, costs) AS c(key, level, cost)
   WHERE r.key = c.key AND ((granted AND c.cost > 0) OR r.updated_at > moment);

  allowed := granted;
  available := levels;
  taken := used;
  RETURN NEXT;
END;
$$;

-- Removes what counts as absent anyway: counters that are full again and places that have ended.
CREATE FUNCTION app.delete_unused_rate_limits() RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
  DELETE FROM app.rate_limit_counter WHERE key IN (
    SELECT key FROM app.rate_limit_counter
     WHERE updated_at < clock_timestamp() - interval '1 hour' FOR UPDATE SKIP LOCKED);
  DELETE FROM app.rate_limit_place
   WHERE expires_at < clock_timestamp() OR expires_at > clock_timestamp() + interval '1 hour';
$$;

-- Tighter limits of a token, null for those of the instance. Fixed from its creation on like the rest
-- of what restricts it.
ALTER TABLE app.api_token
  ADD COLUMN request_limit     integer CHECK (request_limit > 0),
  ADD COLUMN change_limit      integer CHECK (change_limit > 0),
  ADD COLUMN concurrency_limit integer CHECK (concurrency_limit > 0);

DROP TRIGGER api_token_restriction_immutable ON app.api_token;
CREATE TRIGGER api_token_restriction_immutable
  BEFORE UPDATE ON app.api_token
  FOR EACH ROW WHEN (
    (OLD.read_only, OLD.workspace_ids, OLD.project_ids,
     OLD.request_limit, OLD.change_limit, OLD.concurrency_limit)
    IS DISTINCT FROM (NEW.read_only, NEW.workspace_ids, NEW.project_ids,
     NEW.request_limit, NEW.change_limit, NEW.concurrency_limit)
  )
  EXECUTE FUNCTION app.api_token_keep_restriction();

DROP FUNCTION app.find_api_token(text);
CREATE FUNCTION app.find_api_token(hash text)
  RETURNS TABLE (user_id uuid, token_id uuid, read_only boolean,
                 request_limit integer, change_limit integer, concurrency_limit integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT t.user_id, t.id, t.read_only, t.request_limit, t.change_limit, t.concurrency_limit
    FROM app.api_token t
    JOIN app.auth_user u ON u.id = t.user_id
   WHERE t.token_hash = hash AND t.revoked_at IS NULL AND u.locked_at IS NULL
$$;
