-- Adding entries to a base, parted into who may and how, as V202612250720 does for changing them. For the entries of a
-- base nothing changes.

-- As app.write_base_links for somebody with this reach, of entries that are held and whose links are checked: what the
-- table takes is not refused but fails. Internal.
CREATE FUNCTION app.link_entries_within(
  t uuid, entries jsonb, reach app.base_reach, OUT touched uuid[], OUT touched_fields uuid[], OUT refused jsonb
)
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ends CONSTANT app.base_link_end[] := ARRAY(SELECT x FROM app.base_link_ends(t, reach) x);
  e app.base_link_end;
  given record;
  others uuid[];
BEGIN
  touched := '{}';
  touched_fields := '{}';
  refused := '{}';
  FOR given IN
    SELECT (v.entry ->> 'id')::uuid AS id, v.entry -> 'links' AS links
      FROM jsonb_array_elements(entries) WITH ORDINALITY v (entry, n)
     WHERE v.entry -> 'links' <> '{}' ORDER BY v.n
  LOOP
    FOREACH e IN ARRAY ends LOOP
      CONTINUE WHEN NOT given.links ? e.field_id::text;
      others := app.set_base_links((reach).base_id, given.id, e, ARRAY(
        SELECT w.id::uuid FROM jsonb_array_elements_text(given.links -> e.field_id::text) WITH ORDINALITY w (id, n)
         ORDER BY w.n));
      CONTINUE WHEN others IS NULL;
      touched := touched || given.id;
      touched_fields := touched_fields || e.field_id;
      IF e.other_field_id IS NOT NULL THEN
        touched := touched || others;
        touched_fields := touched_fields || array_fill(e.other_field_id, ARRAY[cardinality(others)]);
      END IF;
    END LOOP;
  END LOOP;
END;
$$;

-- What app.create_base_entries did behind its check, of entries that are held. With a reach the links are those that
-- somebody with it can set. Internal.
CREATE FUNCTION app.create_entries(t uuid, entries jsonb, reach app.base_reach)
  RETURNS TABLE (entry_id uuid, place_id uuid, outcome text, refused_field uuid, current_version integer, written boolean)
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ids uuid[] := ARRAY(SELECT (e.entry ->> 'id')::uuid FROM jsonb_array_elements(entries) e(entry));
  place uuid := (SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t);
  behind numeric;
  links record;
BEGIN
  PERFORM app.check_base_values(t, entries);
  -- The fraction keeps apart what others add at the same time, because nobody waits here.
  behind := (SELECT floor(COALESCE(max(b.position), 0)) + round(random()::numeric, 6)
               FROM app.base_entry b WHERE b.table_id = t);
  INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position, created_by, updated_by)
  SELECT (e.entry ->> 'id')::uuid, bt.workspace_id, bt.base_id, bt.id,
         jsonb_strip_nulls(COALESCE(e.entry -> 'values', '{}')),
         COALESCE((e.entry ->> 'position')::numeric, behind + e.n), app.acting_account(), app.acting_account()
    FROM jsonb_array_elements(entries) WITH ORDINALITY e(entry, n)
    JOIN app.base_table bt ON bt.id = t;
  IF (reach).base_id IS NULL THEN
    links := app.write_base_links(t, entries);
  ELSE
    links := app.link_entries_within(t, entries, reach);
  END IF;
  DELETE FROM app.base_entry b WHERE b.id IN (SELECT r.id::uuid FROM jsonb_object_keys(links.refused) r(id));
  RETURN QUERY
  WITH linked AS (
    UPDATE app.base_entry b
       SET version = b.version + 1, updated_at = now(), updated_by = app.acting_account(),
           changed = b.changed || (SELECT jsonb_object_agg(k, b.version + 1) FROM unnest(l.keys) k)
      FROM (SELECT x.id, array_agg(DISTINCT x.field) AS keys
              FROM unnest(links.touched, links.touched_fields) x(id, field)
             WHERE x.id <> ALL (ids) GROUP BY x.id) l
     WHERE b.id = l.id
    RETURNING b.id, b.base_id, b.version
  )
  SELECT c.id, place, COALESCE(links.refused #>> ARRAY[c.id::text, 'reason'], 'created'),
         (links.refused #>> ARRAY[c.id::text, 'field'])::uuid, 1, NOT links.refused ? c.id::text
    FROM unnest(ids) c(id)
  UNION ALL
  SELECT l.id, l.base_id, NULL, NULL, l.version, true FROM linked l;
END;
$$;

CREATE OR REPLACE FUNCTION app.create_base_entries(t uuid, entries jsonb)
  RETURNS TABLE (entry_id uuid, place_id uuid, outcome text, refused_field uuid, current_version integer, written boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.hold_base_entries(t, entries);
  RETURN QUERY SELECT * FROM app.create_entries(t, entries, NULL);
END;
$$;
REVOKE EXECUTE ON FUNCTION app.link_entries_within(uuid, jsonb, app.base_reach),
  app.create_entries(uuid, jsonb, app.base_reach) FROM PUBLIC;
