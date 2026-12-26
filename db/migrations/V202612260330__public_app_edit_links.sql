-- Whoever has sent a form of a public app can change that entry again, where the app says so, with a link that nobody
-- else knows. What it opens are the fields that the form asks for now, nothing else of the entry.

ALTER TABLE app.base_app_public
  -- Off: no form gives such a link and none opens anything. Those that there are rest until it is on again.
  ADD COLUMN edit_links boolean NOT NULL DEFAULT false,
  -- How many days a new one lasts.
  ADD COLUMN edit_days  integer NOT NULL DEFAULT 14 CHECK (edit_days BETWEEN 1 AND 90);
GRANT UPDATE (edit_links, edit_days) ON app.base_app_public TO buketz_app;

-- Goes with the state of the app and with the entry, so whatever ends one of these for good ends the link as well.
CREATE TABLE app.base_app_edit_link (
  -- SHA-256. The secret itself was told once, to whoever sent the form.
  secret_hash text        NOT NULL PRIMARY KEY CHECK (secret_hash ~ '^[0-9a-f]{64}$'),
  app_id      uuid        NOT NULL REFERENCES app.base_app_public (app_id) ON DELETE CASCADE,
  page_id     text        NOT NULL,
  block_id    text        NOT NULL,
  entry_id    uuid        NOT NULL REFERENCES app.base_entry_with_trash (id) ON DELETE CASCADE,
  expires_at  timestamptz NOT NULL
);
CREATE INDEX base_app_edit_link_app_id_idx ON app.base_app_edit_link (app_id);
CREATE INDEX base_app_edit_link_entry_id_idx ON app.base_app_edit_link (entry_id);
CREATE INDEX base_app_edit_link_expires_at_idx ON app.base_app_edit_link (expires_at);
-- The runtime role reaches it only through the functions below.
ALTER TABLE app.base_app_edit_link ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.base_app_edit_link FROM buketz_app;

-- As before, and without the links that are over.
CREATE OR REPLACE FUNCTION app.delete_old_public_form_counts() RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.only_for_worker();
  DELETE FROM app.bot_challenge_use u WHERE u.expires_at < now() - interval '1 hour';
  DELETE FROM app.base_app_edit_link l WHERE l.expires_at < now();
  DELETE FROM app.base_app_entry_count c WHERE c.day < (now() - interval '3 days')::date;
END;
$$;

-- As before, with editDays: how long a link to change what is sent lasts, null where there is none.
CREATE OR REPLACE FUNCTION app.app_form_state_public(of_app uuid, of_page text, of_block text) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('perAddress', p.address_entries,
                            'editDays', CASE WHEN p.edit_links THEN p.edit_days END, 'state', CASE
           WHEN (b.shown -> 'closed')::boolean OR NOT app.takes_public_entries(a.base_id) THEN 'closed'
           WHEN EXISTS (SELECT 1 FROM app.base_app_entry_count c
                         WHERE c.app_id = a.id AND c.day = app.day_of_base(a.base_id) AND c.entries >= p.daily_entries)
             THEN 'full'
           ELSE 'open' END)
    FROM app.public_app(of_app) a
    JOIN app.base_app_public p ON p.app_id = a.id
   CROSS JOIN LATERAL app.app_block(a.id, '{}', false, of_page, of_block, 'form') b
   WHERE b.shown IS NOT NULL
$$;

-- ------------------------------------------------------------------------------------- holding and writing

-- As before, and with own the entry that is to be changed: held with all that it is linked to by the form.
DROP FUNCTION app.hold_form(app.app_form, uuid, uuid, uuid[], uuid[]);
CREATE FUNCTION app.hold_form(
  f app.app_form, of_app uuid, account uuid, grants uuid[], linked uuid[], own uuid DEFAULT NULL
) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ends app.base_link_end[];
  e    app.base_link_end;
BEGIN
  PERFORM app.hold_table_of_entries(f.table_id);
  -- Whoever publishes holds the draft.
  PERFORM 1 FROM app.base_app_draft d WHERE d.id = of_app FOR SHARE;
  IF cardinality(linked) > 0 OR own IS NOT NULL THEN
    -- In the order and with the strength of app.hold_base_entries.
    ends := ARRAY(SELECT l FROM app.app_form_links(f.reach, f.table_id) l
                   WHERE f.asked ? l.field_id::text ORDER BY l.link_id);
    FOREACH e IN ARRAY ends LOOP
      IF e.other_field_id IS NOT NULL THEN
        PERFORM 1 FROM app.base_link_with_trash l WHERE l.field_id = e.link_id FOR NO KEY UPDATE;
      ELSE
        PERFORM 1 FROM app.base_link_with_trash l WHERE l.field_id = e.link_id FOR KEY SHARE;
      END IF;
    END LOOP;
    linked := linked || own || ARRAY(
      SELECT o.id FROM unnest(ends) l CROSS JOIN LATERAL app.base_linked_ids(own, l.link_id, l.outgoing) o);
    PERFORM 1 FROM app.base_entry b
      WHERE b.id = ANY (linked)
        AND (b.id = own
          OR b.table_id IN (SELECT l.other_table_id FROM unnest(ends) l WHERE l.other_field_id IS NOT NULL))
      ORDER BY b.id FOR NO KEY UPDATE;
  END IF;
  -- In the order in which the end of a group or of a membership takes them.
  PERFORM 1 FROM app.account_group_member m
    WHERE m.user_id = account
      AND m.group_id IN (SELECT g.group_id FROM app.base_app_access g WHERE g.id = ANY (grants))
    ORDER BY m.group_id FOR SHARE;
  PERFORM 1 FROM app.base_app_access g WHERE g.id = ANY (grants) ORDER BY g.id FOR SHARE;
END;
$$;

-- As before. With a reach, links lead within its base, for somebody who has no right there.
DROP FUNCTION app.change_entries(uuid, jsonb);
CREATE FUNCTION app.change_entries(t uuid, entries jsonb, reach app.base_reach DEFAULT NULL)
  RETURNS TABLE (entry_id uuid, place_id uuid, outcome text, refused_field uuid, current_version integer, written boolean)
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ids uuid[] := ARRAY(SELECT (e.entry ->> 'id')::uuid FROM jsonb_array_elements(entries) e(entry));
  place uuid := (SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t);
  linking jsonb;
  links record;
BEGIN
  IF cardinality(ids) <> (SELECT count(*) FROM app.base_entry_with_trash b WHERE b.table_id = t AND b.id = ANY (ids)) THEN
    RAISE EXCEPTION 'not an entry of the table, or one named twice' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM app.check_base_values(t, entries);
  linking := (
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', b.id, 'links', e.entry -> 'links') ORDER BY e.n), '[]')
      FROM jsonb_array_elements(entries) WITH ORDINALITY e(entry, n)
      JOIN app.base_entry b ON b.id = (e.entry ->> 'id')::uuid
     WHERE e.entry -> 'links' <> '{}' AND NOT app.base_entry_conflicts(b.version, b.changed, e.entry));
  IF (reach).base_id IS NULL THEN
    links := app.write_base_links(t, linking);
  ELSE
    links := app.link_entries_within(t, linking, reach);
  END IF;
  RETURN QUERY
  WITH asked AS MATERIALIZED (
    SELECT b.id, b.version, b.doc, b.position, e.entry -> 'values' AS named,
           CASE WHEN app.base_entry_conflicts(b.version, b.changed, e.entry) THEN 'conflict'
                ELSE links.refused #>> ARRAY[b.id::text, 'reason'] END AS refusal,
           jsonb_strip_nulls(b.doc || COALESCE(e.entry -> 'values', '{}')) AS new_doc,
           COALESCE((e.entry ->> 'position')::numeric, b.position) AS new_position
      FROM jsonb_array_elements(entries) e(entry)
      JOIN app.base_entry b ON b.id = (e.entry ->> 'id')::uuid
  ), difference AS (
    SELECT a.id, a.new_doc, a.new_position, l.keys, l.id AS linked_id,
           ARRAY(SELECT k FROM jsonb_object_keys(a.named) k WHERE (a.doc -> k) IS DISTINCT FROM (a.new_doc -> k)
                 UNION ALL SELECT 'position' WHERE a.new_position <> a.position) AS own_keys
      FROM (SELECT * FROM asked x WHERE x.refusal IS NULL
               AND (x.new_doc <> x.doc OR x.new_position <> x.position)) a
      FULL JOIN (SELECT x.id, array_agg(DISTINCT x.field::text) AS keys
                   FROM unnest(links.touched, links.touched_fields) x(id, field) GROUP BY x.id) l ON l.id = a.id
  ), changed_now AS (
    UPDATE app.base_entry b
       SET doc = COALESCE(d.new_doc, b.doc), position = COALESCE(d.new_position, b.position),
           version = b.version + 1, updated_at = now(), updated_by = app.acting_account(),
           changed = b.changed || (SELECT jsonb_object_agg(k, b.version + 1) FROM unnest(d.own_keys || d.keys) k)
      FROM difference d
     WHERE b.id = COALESCE(d.id, d.linked_id)
    RETURNING b.id, b.base_id, b.version
  )
  SELECT COALESCE(a.id, w.id), COALESCE(w.base_id, place),
         CASE WHEN a.id IS NULL THEN NULL
              ELSE COALESCE(a.refusal, CASE WHEN w.id IS NULL THEN 'same' ELSE 'changed' END) END,
         CASE WHEN a.refusal <> 'conflict' THEN (links.refused #>> ARRAY[a.id::text, 'field'])::uuid END,
         COALESCE(w.version, a.version), w.id IS NOT NULL
    FROM asked a FULL JOIN changed_now w ON w.id = a.id
  UNION ALL
  SELECT i.id, place, 'gone', NULL, 0, false FROM unnest(ids) i (id) WHERE i.id NOT IN (SELECT a.id FROM asked a);
END;
$$;

-- The entry that the link with this secret, given as its hash, opens in the form. Null while it lies in the trash and
-- for every link that is not there, is over or belongs to another form or table. Internal.
CREATE FUNCTION app.own_entry(of_app uuid, of_page text, of_block text, of_table uuid, secret text) RETURNS uuid
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT e.id
    FROM app.base_app_edit_link l
    JOIN app.base_app_public p ON p.app_id = l.app_id AND p.edit_links
    JOIN app.base_entry e ON e.id = l.entry_id AND e.table_id = of_table
   WHERE l.secret_hash = secret AND l.app_id = of_app AND l.page_id = of_page AND l.block_id = of_block
     AND l.expires_at > now()
$$;

-- What the entry has in the fields that the form asks for, as in app.app_entries, but a link with the ids of what it
-- leads to. Without those that are empty. Internal.
CREATE FUNCTION app.own_entry_values(f app.app_form, of_entry uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  links CONSTANT uuid[] := ARRAY(SELECT l.field_id FROM app.app_form_links(f.reach, f.table_id) l
                                  WHERE f.asked ? l.field_id::text);
  s app.app_source;
BEGIN
  s.table_id := f.table_id;
  s.reach := f.reach;
  s.fields := app.app_tables((f.reach).base_id, ARRAY[f.table_id]) -> f.table_id::text;
  s.shown := ARRAY(SELECT a.id FROM jsonb_object_keys(f.asked) a (id) WHERE a.id <> ALL (links::text[]));
  RETURN (SELECT v.told FROM app.app_entry_values(s, ARRAY[of_entry]) v)
      || (SELECT COALESCE(jsonb_object_agg(l.field_id, l.named) FILTER (WHERE l.named <> '[]'), '{}')
            FROM app.links_of_entries(f.table_id, ARRAY[of_entry], links, NULL, f.reach) l);
END;
$$;

-- As before. With a secret, see app.own_entry, it holds the entry that this one opens as well, or finds nothing.
DROP FUNCTION app.hold_public_form(uuid, text, text, uuid[]);
CREATE FUNCTION app.hold_public_form(
  of_app uuid, of_page text, of_block text, linked uuid[], secret text DEFAULT NULL,
  OUT refused text, OUT f app.app_form, OUT state app.base_app_public, OUT own uuid
)
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  a    app.base_app;
  held uuid;
BEGIN
  PERFORM set_config('buketz.without_account', 'on', true);
  -- Judged before the locks, so that nobody holds what is not there for them, and again behind them.
  LOOP
    SELECT p.* INTO a FROM app.public_app(of_app) p;
    f := app.app_form(a.id, '{}', false, of_page, of_block);
    own := app.own_entry(a.id, of_page, of_block, f.table_id, secret);
    refused := CASE WHEN f.table_id IS NULL OR secret IS NOT NULL AND own IS NULL THEN 'not_found'
                    WHEN NOT app.takes_public_entries(a.base_id) THEN 'closed' END;
    EXIT WHEN refused IS NOT NULL OR f.table_id = held;
    held := f.table_id;
    PERFORM app.hold_form(f, a.id, NULL, '{}', linked, own);
    PERFORM 1 FROM app.workspace_setting s WHERE s.workspace_id = a.workspace_id FOR SHARE;
    -- Whatever ends the state, the trash as well, waits for this.
    SELECT p.* INTO state FROM app.base_app_public p WHERE p.app_id = a.id FOR SHARE;
  END LOOP;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.hold_form(app.app_form, uuid, uuid, uuid[], uuid[], uuid),
  app.change_entries(uuid, jsonb, app.base_reach), app.own_entry(uuid, text, text, uuid, text),
  app.own_entry_values(app.app_form, uuid), app.hold_public_form(uuid, text, text, uuid[], text) FROM PUBLIC;

-- ------------------------------------------------------------------------------------- what everybody can do

-- Keeps a link to the entry that app.send_app_form_public has added in this transaction, and tells until when it lasts.
-- Null where the app gives none.
CREATE FUNCTION app.keep_app_edit_link_public(
  of_app uuid, of_page text, of_block text, of_entry uuid, secret text
) RETURNS timestamptz
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  until timestamptz;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM app.public_app(of_app) a
      JOIN app.base_entry_without_account w ON w.app_id = a.id
     WHERE w.entry_id = of_entry AND w.created_at = now()
       AND w.table_id = (app.app_form(a.id, '{}', false, of_page, of_block)).table_id) THEN
    RAISE EXCEPTION 'not what was sent through the form' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO app.base_app_edit_link (secret_hash, app_id, page_id, block_id, entry_id, expires_at)
  SELECT secret, p.app_id, of_page, of_block, of_entry, now() + make_interval(days => p.edit_days)
    FROM app.base_app_public p WHERE p.app_id = of_app AND p.edit_links
  RETURNING expires_at INTO until;
  RETURN until;
END;
$$;

-- What the link opens: { fields, values, until } with fields those that the form asks for and values as in
-- app.own_entry_values. Null for every link that opens nothing here, whatever the reason.
CREATE FUNCTION app.app_own_entry_public(of_app uuid, of_page text, of_block text, secret text) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('fields', (SELECT jsonb_agg(k.id) FROM jsonb_object_keys(f.asked) k (id)),
                            'values', app.own_entry_values(f, l.entry_id), 'until', l.expires_at)
    FROM app.public_app(of_app) a
   CROSS JOIN LATERAL app.app_form(a.id, '{}', false, of_page, of_block) f
    JOIN app.base_app_edit_link l ON l.secret_hash = secret
   WHERE l.entry_id = app.own_entry(a.id, of_page, of_block, f.table_id, secret)
$$;

-- Holds that entry and tells the server what new values are checked against: that of app.form_rules, and values as
-- above. Else { refused: not_found or closed }.
CREATE FUNCTION app.hold_app_own_entry_public(
  of_app uuid, of_page text, of_block text, secret text, linked uuid[]
) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  held record;
BEGIN
  SELECT h.* INTO held FROM app.hold_public_form(of_app, of_page, of_block, linked, COALESCE(secret, '')) h;
  IF held.refused IS NOT NULL THEN
    RETURN jsonb_build_object('refused', held.refused);
  END IF;
  RETURN app.form_rules(held.f) || jsonb_build_object('values', app.own_entry_values(held.f, held.own));
END;
$$;

-- Writes checked values and links by field, those alone that are to change, and counts that as one more entry of the
-- day. Answers and refuses as app.send_app_form_public.
CREATE FUNCTION app.change_app_own_entry_public(
  of_app uuid, of_page text, of_block text, secret text, new_values jsonb, new_links jsonb
) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  held      record;
  wrong     text;
  converted uuid[];
  made      jsonb;
BEGIN
  SELECT h.* INTO held FROM app.hold_public_form(of_app, of_page, of_block, ARRAY(
    SELECT w.id::uuid FROM jsonb_each(new_links) l CROSS JOIN LATERAL jsonb_array_elements_text(l.value) w (id)),
    COALESCE(secret, '')) h;
  IF held.refused IS NOT NULL THEN
    RETURN jsonb_build_object('refused', held.refused);
  END IF;
  IF EXISTS (
    SELECT 1 FROM (SELECT k.id, false AS links FROM jsonb_object_keys(new_values) k (id)
                   UNION ALL SELECT k.id, true FROM jsonb_object_keys(new_links) k (id)) n
      LEFT JOIN app.base_field b ON b.table_id = (held.f).table_id AND b.id::text = n.id
     WHERE ((held.f).asked ? n.id AND b.type <> 'person' AND (b.type = 'link') = n.links) IS NOT TRUE) THEN
    RAISE EXCEPTION 'not a field that the form asks for' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- What is linked already can stay, also where nobody can choose it any more.
  wrong := (
    SELECT l.key FROM jsonb_each(new_links) l
      JOIN app.app_form_links((held.f).reach, (held.f).table_id) e ON e.field_id::text = l.key
     CROSS JOIN LATERAL (SELECT ARRAY(
       SELECT w.id::uuid FROM jsonb_array_elements_text(l.value) w (id)
       EXCEPT SELECT o.id FROM app.base_linked_ids(held.own, e.link_id, e.outgoing) o) AS ids) g
     WHERE cardinality(g.ids) > (SELECT count(*) FROM app.form_choices(held.f, l.key, NULL, g.ids, NULL)) LIMIT 1);
  IF wrong IS NOT NULL THEN
    RETURN jsonb_build_object('refused', 'link', 'field', wrong);
  END IF;
  -- As in app.send_app_form_public.
  INSERT INTO app.base_app_entry_count AS c (app_id, workspace_id, base_id, day, entries)
  VALUES (of_app, (held.state).workspace_id, (held.state).base_id, app.day_of_base((held.state).base_id), 1)
  ON CONFLICT (app_id, day) DO UPDATE SET entries = c.entries + 1 WHERE c.entries < (held.state).daily_entries;
  IF NOT FOUND THEN
    RETURN '{"refused": "full"}';
  END IF;
  made := (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', c.entry_id, 'version', c.current_version)), '[]')
             FROM app.change_entries((held.f).table_id, jsonb_build_array(jsonb_build_object(
                    'id', held.own, 'version', (SELECT e.version FROM app.base_entry e WHERE e.id = held.own),
                    'values', new_values, 'links', new_links)), (held.f).reach) c
            WHERE c.written);
  converted := ARRAY(SELECT b.id FROM app.base_field b
                      WHERE b.table_id = (held.f).table_id AND new_values ? b.id::text AND b.conversion_id IS NOT NULL);
  IF cardinality(converted) > 0 THEN
    PERFORM app.mark_entries_converted((held.f).table_id, jsonb_build_array(
      jsonb_build_object('id', held.own, 'fields', converted)));
  END IF;
  RETURN jsonb_build_object(
    'workspaceId', (held.state).workspace_id, 'baseId', (held.state).base_id, 'changes', made, 'sources', (
      SELECT jsonb_agg(x.sources) FROM app.formula_sources_of_entries(
        ARRAY(SELECT (m.one ->> 'id')::uuid FROM jsonb_array_elements(made) m (one)), true, (held.f).reach) x (sources)));
END;
$$;

-- As before, and also the last step of app.change_app_own_entry_public.
CREATE OR REPLACE FUNCTION app.finish_app_form_public(of_app uuid, changes jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  state    app.base_app_public;
  ids      uuid[];
  versions integer[];
  is_near  boolean;
BEGIN
  SELECT p.* INTO state FROM app.public_app(of_app) a JOIN app.base_app_public p ON p.app_id = a.id;
  SELECT array_agg(e.id ORDER BY e.id), array_agg(e.version ORDER BY e.id) INTO ids, versions
    FROM jsonb_to_recordset(changes) c (id uuid, version integer)
    JOIN app.base_entry e ON e.id = c.id AND e.version = c.version AND e.base_id = state.base_id
                         AND e.updated_at = now() AND e.updated_by IS NULL;
  IF cardinality(ids) IS DISTINCT FROM jsonb_array_length(changes) OR NOT EXISTS (
    SELECT 1 FROM app.base_entry_without_account w
     WHERE w.entry_id = ANY (ids) AND w.app_id = of_app) THEN
    RAISE EXCEPTION 'not what was sent through the app' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The runs of rules can lead past the limit once, because the entry that sets them off was still taken.
  UPDATE app.base_app_entry_count c SET entries = c.entries + (
           SELECT count(*) FROM app.automation_run r
            WHERE r.created_at = now() AND r.object_id = ANY (ids) AND r.status = 'waiting')
   WHERE c.app_id = of_app AND c.day = app.day_of_base(state.base_id)
  RETURNING c.told_at IS NULL AND c.entries >= ceil(state.daily_entries * 0.9) INTO is_near;
  IF is_near THEN
    UPDATE app.base_app_entry_count c SET told_at = now()
     WHERE c.app_id = of_app AND c.day = app.day_of_base(state.base_id);
    PERFORM app.tell_of_app_limit(of_app);
  END IF;
  -- As in app.record_changes.
  IF current_setting('buketz.entry_events', true) <> '' THEN
    SET CONSTRAINTS app.base_webhook_change_told IMMEDIATE;
    SET CONSTRAINTS app.base_webhook_change_told DEFERRED;
  END IF;
  PERFORM app.append_changes(state.workspace_id, state.base_id, 'base_entry', 'upsert', ids, versions);
END;
$$;
