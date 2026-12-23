-- As before, but a negative cost gives something back, never beyond the capacity. An attempt is taken
-- out before its check and given back if it did not fail, so that attempts at the same time cannot
-- get past the limit.
CREATE OR REPLACE FUNCTION app.consume_rate_limits(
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
    SELECT array_agg(LEAST(c.capacity, GREATEST(0, c.level - LEAST(c.cost, c.capacity))) ORDER BY c.nr)
      INTO levels
      FROM unnest(levels, capacities, costs) WITH ORDINALITY AS c(level, capacity, cost, nr);
    INSERT INTO app.rate_limit_place (key, id, expires_at)
      SELECT k.key, place, moment + make_interval(secs => place_seconds)
        FROM unnest(place_keys) AS k(key);
  END IF;
  -- A counter from before the clock went back would not fill up until that time comes again.
  UPDATE app.rate_limit_counter r SET available = c.level, updated_at = moment
    FROM unnest(counter_keys, levels, costs) AS c(key, level, cost)
   WHERE r.key = c.key AND ((granted AND c.cost <> 0) OR r.updated_at > moment);

  allowed := granted;
  available := levels;
  taken := used;
  RETURN NEXT;
END;
$$;

-- Better Auth counts nothing any more and so no longer removes what is old in auth_rate_limit. No
-- window there is longer than an hour.
CREATE OR REPLACE FUNCTION app.delete_unused_rate_limits() RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
  DELETE FROM app.rate_limit_counter WHERE key IN (
    SELECT key FROM app.rate_limit_counter
     WHERE updated_at < clock_timestamp() - interval '1 hour' FOR UPDATE SKIP LOCKED);
  DELETE FROM app.rate_limit_place
   WHERE expires_at < clock_timestamp() OR expires_at > clock_timestamp() + interval '1 hour';
  DELETE FROM app.auth_rate_limit
   WHERE last_request < EXTRACT(epoch FROM clock_timestamp() - interval '1 hour') * 1000;
$$;
