-- Sending a form of a public app without an account. Like everything of a public app it goes the way of those who have
-- access, behind functions that check on every call whether the app is public. Nothing that protects a base looks at
-- somebody without an account, so these functions do. That a person sent it and not a program is judged before, by the
-- server.

ALTER TABLE app.base_app_public
  -- New entries on a day of the base, with every run of a rule that they set off.
  ADD COLUMN daily_entries   integer NOT NULL DEFAULT 1000 CHECK (daily_entries BETWEEN 1 AND 10000),
  -- New entries within ten minutes from one address on the internet. The server counts them.
  ADD COLUMN address_entries integer NOT NULL DEFAULT 20 CHECK (address_entries BETWEEN 1 AND 1000);
GRANT UPDATE (daily_entries, address_entries) ON app.base_app_public TO buketz_app;
CREATE POLICY base_app_public_update ON app.base_app_public FOR UPDATE
  USING (app.acting_token() IS NULL AND app.may_build_apps(base_id));

-- How many it were on a day. Kept beside the state of the app: ending that and making the app public again starts no new
-- count.
CREATE TABLE app.base_app_entry_count (
  app_id       uuid        NOT NULL,
  workspace_id uuid        NOT NULL,
  base_id      uuid        NOT NULL,
  day          date        NOT NULL,
  entries      integer     NOT NULL,
  -- When those who manage the base heard that the limit is near.
  told_at      timestamptz,
  PRIMARY KEY (app_id, day),
  FOREIGN KEY (app_id, base_id, workspace_id) REFERENCES app.base_app (id, base_id, workspace_id) ON DELETE CASCADE
);
REVOKE INSERT, UPDATE, DELETE ON app.base_app_entry_count FROM buketz_app;
ALTER TABLE app.base_app_entry_count ENABLE ROW LEVEL SECURITY;
CREATE POLICY base_app_entry_count_select ON app.base_app_entry_count FOR SELECT
  USING ((SELECT app.acting_token()) IS NULL AND base_id IN (SELECT app.places_with_permission('project.manage')));
-- For the day that it is in the base when the count is read.
GRANT EXECUTE ON FUNCTION app.zone_or_default(text) TO buketz_app;

-- The challenges that were solved and used, see src/lib/bot-protection. Each counts once, in the transaction of what it
-- was solved for. Nothing here tells what that was.
CREATE TABLE app.bot_challenge_use (
  id         text        NOT NULL PRIMARY KEY CHECK (id ~ '^[0-9a-f]{64}$'),
  -- A hash of the whole request, so that the same one can be told from another with this solution.
  used_by    text        NOT NULL CHECK (used_by ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL
);
CREATE INDEX bot_challenge_use_expires_at_idx ON app.bot_challenge_use (expires_at);
REVOKE UPDATE, DELETE ON app.bot_challenge_use FROM buketz_app;

-- For the worker. An hour longer than a challenge can be used, and two days longer than a day lasts anywhere.
CREATE FUNCTION app.delete_old_public_form_counts() RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.only_for_worker();
  DELETE FROM app.bot_challenge_use u WHERE u.expires_at < now() - interval '1 hour';
  DELETE FROM app.base_app_entry_count c WHERE c.day < (now() - interval '3 days')::date;
END;
$$;

-- ------------------------------------------------------------------------------------- the notice before the limit

ALTER TABLE app.notification
  ADD COLUMN public_app_id uuid REFERENCES app.base_app (id) ON DELETE CASCADE,
  DROP CONSTRAINT notification_event_check,
  ADD CONSTRAINT notification_event_check CHECK (
    events <@ ARRAY['mention', 'assignment', 'comment', 'status', 'new_task', 'page_change', 'deadline_near',
                    'deadline_overdue', 'automation', 'inspection', 'inspection_rule', 'area_deletion',
                    'domain_lost', 'domain_ended', 'workspace_deleted', 'workspace_restored', 'app_limit']
    AND event = ANY (events)),
  ADD CONSTRAINT notification_public_app_check CHECK ((public_app_id IS NOT NULL) = (event = 'app_limit'));
CREATE INDEX notification_public_app_id_idx ON app.notification (public_app_id) WHERE public_app_id IS NOT NULL;
CREATE POLICY notification_public_app_select ON app.notification FOR SELECT
  USING (account_id = (SELECT app.acting_account()) AND (SELECT app.acting_token()) IS NULL AND public_app_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM app.base_app a WHERE a.id = public_app_id OFFSET 0));
CREATE POLICY notification_public_app_update ON app.notification FOR UPDATE
  USING (account_id = (SELECT app.acting_account()) AND (SELECT app.acting_token()) IS NULL AND public_app_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM app.base_app a WHERE a.id = public_app_id OFFSET 0));
-- Nobody turns it off.
ALTER TABLE app.notification_setting
  DROP CONSTRAINT notification_setting_choice_check,
  ADD CONSTRAINT notification_setting_choice_check CHECK (
    event NOT IN ('inspection', 'inspection_rule', 'area_deletion', 'domain_lost', 'domain_ended',
                  'workspace_deleted', 'workspace_restored', 'app_limit'));

-- ------------------------------------------------------------------------------------- what everybody gets of a form

-- As before, and with the forms. What a form asks for is judged in app.shown_version, where a field that is kept back is
-- missing like one that was deleted.
CREATE OR REPLACE FUNCTION app.public_parts(of_base uuid, INOUT document jsonb, INOUT views jsonb, INOUT names jsonb)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  NOWHERE CONSTANT text := '00000000-0000-0000-0000-000000000000';
  parts text := jsonb_build_object('document', document, 'views', views, 'names', names)::text;
  kept  uuid;
BEGIN
  FOREACH kept IN ARRAY app.fields_kept_from_public(of_base) LOOP
    parts := replace(parts, kept::text, NOWHERE);
  END LOOP;
  -- Without a name nothing is offered in a form.
  names := (SELECT COALESCE(jsonb_object_agg(n.key, n.value), '{}') FROM jsonb_each_text(parts::jsonb -> 'names') n
             WHERE n.value <> NOWHERE);
  views := (SELECT COALESCE(jsonb_object_agg(v.key, v.value), '{}') FROM jsonb_each(parts::jsonb -> 'views') v
             WHERE v.value ->> 'presentation' = 'chart'
                -- Without its groups it would look like another view.
                OR v.value ->> 'presentation' IN ('table', 'list', 'gallery', 'board')
                   AND v.value #>> '{options,group,fieldId}' IS DISTINCT FROM NOWHERE);
  document := parts::jsonb -> 'document';
  document := document || jsonb_build_object('pages', (
    SELECT COALESCE(jsonb_agg(p.page || jsonb_build_object('blocks', (
             SELECT COALESCE(jsonb_agg(b.block - 'editable' ORDER BY b.n), '[]')
               FROM jsonb_array_elements(p.page -> 'blocks') WITH ORDINALITY b (block, n)
              WHERE NOT b.block ?| '{own,visibleTo}'
                AND (b.block ->> 'type' IN ('text', 'field', 'linked', 'form')
                  OR b.block ->> 'type' = 'view' AND views ? (b.block ->> 'viewId')))) ORDER BY p.n), '[]')
      FROM jsonb_array_elements(document -> 'pages') WITH ORDINALITY p (page, n)
     WHERE p.page ->> 'kind' IN ('free', 'list') AND NOT p.page ?| '{own,visibleTo}'));
END;
$$;

-- Whether the base takes an entry of somebody without an account. One that is protected takes it from nobody: such a
-- person is on no list. Internal.
CREATE FUNCTION app.takes_public_entries(of_base uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.base_refusal(of_base, NULL::uuid) IS NULL
     AND EXISTS (SELECT 1 FROM app.base b WHERE b.id = of_base AND b.archived_at IS NULL)
$$;

-- An opened app in which nobody can send a form right now. Internal.
CREATE FUNCTION app.with_closed_forms(shown jsonb) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT shown || jsonb_build_object('pages', (
    SELECT COALESCE(jsonb_agg(p.page || jsonb_build_object('blocks', (
             SELECT COALESCE(jsonb_agg(CASE b.block ->> 'type' WHEN 'form' THEN b.block || '{"closed": true}'
                                            ELSE b.block END ORDER BY b.n), '[]')
               FROM jsonb_array_elements(p.page -> 'blocks') WITH ORDINALITY b (block, n))) ORDER BY p.n), '[]')
      FROM jsonb_array_elements(shown -> 'pages') WITH ORDINALITY p (page, n)))
$$;

-- As before, and with the forms closed while the base takes nothing.
CREATE OR REPLACE FUNCTION app.open_app_public(asked text) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('id', a.id, 'address', COALESCE(a.address, a.id::text), 'name', a.name, 'icon', a.icon,
                            'color', a.color, 'timeZone', app.zone_or_default(b.time_zone))
         || s.shown || jsonb_build_object('fields', app.app_field_looks(a.base_id, s.shown -> 'fields'))
    FROM app.public_app(app.app_at_address(asked)) a
    JOIN app.base b ON b.id = a.base_id
   CROSS JOIN LATERAL (SELECT app.shown_app(a.id, '{}', false, false) AS shown) v
   CROSS JOIN LATERAL (SELECT CASE WHEN app.takes_public_entries(a.base_id) THEN v.shown
                                   ELSE app.with_closed_forms(v.shown) END AS shown) s
   WHERE s.shown IS NOT NULL
$$;

-- ------------------------------------------------------------------------------------- sending

-- The day that entries of the base count for. Internal.
CREATE FUNCTION app.day_of_base(of_base uuid) RETURNS date
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT (now() AT TIME ZONE app.zone_or_default(b.time_zone))::date FROM app.base b WHERE b.id = of_base
$$;

-- Holds the form of a public app as app.hold_form does, and the state of the app with it, or tells why nobody can send
-- it: not_found, or closed for one that is there. linked are entries that are to be linked. Internal.
CREATE FUNCTION app.hold_public_form(
  of_app uuid, of_page text, of_block text, linked uuid[],
  OUT refused text, OUT f app.app_form, OUT state app.base_app_public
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
    refused := CASE WHEN f.table_id IS NULL THEN 'not_found'
                    WHEN NOT app.takes_public_entries(a.base_id) THEN 'closed' END;
    EXIT WHEN refused IS NOT NULL OR f.table_id = held;
    held := f.table_id;
    PERFORM app.hold_form(f, a.id, NULL, '{}', linked);
    PERFORM 1 FROM app.workspace_setting s WHERE s.workspace_id = a.workspace_id FOR SHARE;
    -- Whatever ends the state, the trash as well, waits for this.
    SELECT p.* INTO state FROM app.base_app_public p WHERE p.app_id = a.id FOR SHARE;
  END LOOP;
END;
$$;

-- Tells once a day everybody who manages the base that the app will soon take nothing more. Internal.
CREATE FUNCTION app.tell_of_app_limit(of_app uuid) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO app.notification (account_id, event, events, workspace_id, public_app_id)
  SELECT m.user_id, 'app_limit', '{app_limit}', a.workspace_id, a.id
    FROM app.base_app a
    JOIN app.workspace_member m ON m.workspace_id = a.workspace_id
    JOIN app.auth_user u ON u.id = m.user_id AND u.deleted_at IS NULL AND u.locked_at IS NULL
   WHERE a.id = of_app AND app.account_has_place_permission(m.user_id, a.base_id, 'project.manage')
$$;
REVOKE EXECUTE ON FUNCTION app.takes_public_entries(uuid), app.with_closed_forms(jsonb), app.day_of_base(uuid),
  app.hold_public_form(uuid, text, text, uuid[]), app.tell_of_app_limit(uuid) FROM PUBLIC;

-- Whether the form takes an entry now: { state: open, closed or full, perAddress }, null when there is none.
CREATE FUNCTION app.app_form_state_public(of_app uuid, of_page text, of_block text) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('perAddress', p.address_entries, 'state', CASE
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

-- As app.app_form_choices, null for a field that is no link in the form.
CREATE FUNCTION app.app_form_choices_public(
  of_app uuid, of_page text, of_block text, field text, words text, most integer
) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('more', count(c.id) > least(most, 50), 'choices', COALESCE(
           jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) ORDER BY c.n)
             FILTER (WHERE c.n <= least(most, 50)), '[]'))
    FROM app.public_app(of_app) a
   CROSS JOIN LATERAL app.app_form(a.id, '{}', false, of_page, of_block) f
    LEFT JOIN LATERAL app.form_choices(f, field, words, NULL, least(most, 50) + 1) WITH ORDINALITY c (id, name, n) ON true
   WHERE f.asked ? field
     AND EXISTS (SELECT 1 FROM app.app_form_links(f.reach, f.table_id) l WHERE l.field_id::text = field)
  HAVING count(*) > 0
$$;

-- As app.hold_app_form.
CREATE FUNCTION app.hold_app_form_public(of_app uuid, of_page text, of_block text, linked uuid[]) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  held record;
BEGIN
  SELECT h.* INTO held FROM app.hold_public_form(of_app, of_page, of_block, linked) h;
  IF held.refused IS NOT NULL THEN
    RETURN jsonb_build_object('refused', held.refused);
  END IF;
  RETURN app.form_rules(held.f);
END;
$$;

-- As app.send_app_form, also { refused: full } when the app takes nothing more today. Whoever is refused has to take
-- back the transaction, or it counts all the same.
CREATE FUNCTION app.send_app_form_public(
  of_app uuid, of_page text, of_block text, new_entry uuid, new_values jsonb, new_links jsonb
) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  held record;
  made jsonb;
BEGIN
  SELECT h.* INTO held FROM app.hold_public_form(of_app, of_page, of_block, ARRAY(
    SELECT w.id::uuid FROM jsonb_each(new_links) l CROSS JOIN LATERAL jsonb_array_elements_text(l.value) w (id))) h;
  IF held.refused IS NOT NULL THEN
    RETURN jsonb_build_object('refused', held.refused);
  END IF;
  -- Everybody else who sends one of the app waits here, so that nobody gets past the limit.
  INSERT INTO app.base_app_entry_count AS c (app_id, workspace_id, base_id, day, entries)
  VALUES (of_app, (held.state).workspace_id, (held.state).base_id, app.day_of_base((held.state).base_id), 1)
  ON CONFLICT (app_id, day) DO UPDATE SET entries = c.entries + 1 WHERE c.entries < (held.state).daily_entries;
  IF NOT FOUND THEN
    RETURN '{"refused": "full"}';
  END IF;
  made := app.add_form_entry(held.f, NULL, new_entry, new_values, new_links);
  IF NOT made ? 'refused' THEN
    INSERT INTO app.base_entry_without_account (entry_id, workspace_id, base_id, table_id, app_id)
    VALUES (new_entry, (held.state).workspace_id, (held.state).base_id, (held.f).table_id, of_app);
  END IF;
  RETURN made;
END;
$$;

-- As app.keep_app_results, for what app.send_app_form_public wrote in this transaction.
CREATE FUNCTION app.keep_app_results_public(of_app uuid, t uuid, revision integer, results jsonb) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM jsonb_array_elements(results) r (entry)
      LEFT JOIN app.public_app(of_app) a ON true
      LEFT JOIN app.base_entry e ON e.id = (r.entry ->> 'id')::uuid AND e.table_id = t AND e.base_id = a.base_id
                                AND e.updated_at = now() AND e.updated_by IS NULL
     WHERE e.id IS NULL) THEN
    RAISE EXCEPTION 'not an entry that was changed through the app' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN app.keep_results_of_entries(t, revision, results);
END;
$$;

-- The last step of sending, once the formulas are calculated: counts what the entry set off, tells of a limit that is
-- near and records the changes, a list of { id, version } of app.send_app_form_public, for everybody who follows.
CREATE FUNCTION app.finish_app_form_public(of_app uuid, changes jsonb) RETURNS void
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
     WHERE w.entry_id = ANY (ids) AND w.app_id = of_app AND w.created_at = now()) THEN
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
