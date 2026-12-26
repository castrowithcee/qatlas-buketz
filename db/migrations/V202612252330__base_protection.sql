-- A base can be protected in the two ways of a page. Locked against changes by mistake, which is no right: whoever
-- edits in the base sets and ends it. Or restricted to named people and groups, which only takes away: the list gives
-- nobody the right to edit, and whoever has that and is not named cannot use it in the base.
--
-- Both cover the base itself, its tables, fields, shared views, entries and rules. Comments, files in the base and
-- the drafts of its apps stay open. What the database or the worker derives goes on.

ALTER TABLE app.base
  ADD COLUMN protection text NOT NULL DEFAULT 'none'
    CONSTRAINT base_protection_check CHECK (protection IN ('none', 'locked')),
  ADD COLUMN restricted boolean NOT NULL DEFAULT false;

-- Ends with the base, the membership in the workspace and the group.
CREATE TABLE app.base_editor (
  base_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  user_id uuid,
  group_id uuid,
  CONSTRAINT base_editor_holder_check CHECK (num_nonnulls(user_id, group_id) = 1),
  CONSTRAINT base_editor_key UNIQUE NULLS NOT DISTINCT (base_id, user_id, group_id),
  FOREIGN KEY (base_id, workspace_id) REFERENCES app.base (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, user_id) REFERENCES app.workspace_member (workspace_id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (group_id, workspace_id) REFERENCES app.account_group (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX base_editor_account_idx ON app.base_editor (user_id, workspace_id) WHERE user_id IS NOT NULL;
CREATE INDEX base_editor_group_idx ON app.base_editor (group_id) WHERE group_id IS NOT NULL;
-- Who is named may be hidden from the reader, so the runtime role has no way to the table itself.
ALTER TABLE app.base_editor ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.base_editor FROM buketz_app;

-- What keeps the account from changing the base, null when nothing does. Says nothing of its rights. The restriction
-- comes first: whoever is not named could not end the lock either.
CREATE FUNCTION app.base_refusal(of_base uuid, account uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN b.restricted AND NOT EXISTS (
      SELECT 1 FROM app.base_editor e
       WHERE e.base_id = b.id AND (e.user_id = account OR EXISTS (
         SELECT 1 FROM app.account_group_member gm WHERE gm.group_id = e.group_id AND gm.user_id = account))) THEN 'restricted'
    WHEN b.protection = 'locked' THEN 'locked' END
    FROM app.base b WHERE b.id = of_base
$$;
-- The same for the acting account. Nothing keeps the worker, which acts for none.
CREATE FUNCTION app.base_refusal(of_base uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.base_refusal(of_base, app.acting_account()) WHERE app.acting_account() IS NOT NULL
$$;

-- Behind a lock on the row of the base, which makes a change and setting the protection wait for each other. Volatile,
-- so that it sees what was set while that lock was waited for.
CREATE FUNCTION app.check_base_writable(of_base uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  CASE app.base_refusal(of_base)
    WHEN 'restricted' THEN
      RAISE EXCEPTION 'the base is restricted' USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'base_restricted';
    WHEN 'locked' THEN
      RAISE EXCEPTION 'the base is locked' USING ERRCODE = 'check_violation', CONSTRAINT = 'base_locked';
    ELSE NULL;
  END CASE;
END;
$$;

-- For what the runtime role writes itself. What functions of the database write is checked in them, and what follows
-- from another change, such as the end of an account, goes on.
CREATE FUNCTION app.check_base_part() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  part CONSTANT jsonb := to_jsonb(CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END);
  of_base CONSTANT uuid := part ->> CASE TG_TABLE_NAME WHEN 'automation' THEN 'place_id' ELSE 'base_id' END;
BEGIN
  PERFORM 1 FROM app.base b WHERE b.id = of_base FOR SHARE;
  PERFORM app.check_base_writable(of_base);
  RETURN NULL;
END;
$$;
CREATE TRIGGER base_table_with_trash_protected AFTER INSERT OR UPDATE OR DELETE ON app.base_table_with_trash
  FOR EACH ROW WHEN (CURRENT_USER = 'buketz_app') EXECUTE FUNCTION app.check_base_part();
CREATE TRIGGER base_field_with_trash_protected AFTER INSERT OR UPDATE OR DELETE ON app.base_field_with_trash
  FOR EACH ROW WHEN (CURRENT_USER = 'buketz_app') EXECUTE FUNCTION app.check_base_part();
CREATE TRIGGER base_field_option_protected AFTER INSERT OR UPDATE OR DELETE ON app.base_field_option
  FOR EACH ROW WHEN (CURRENT_USER = 'buketz_app') EXECUTE FUNCTION app.check_base_part();
CREATE TRIGGER base_link_with_trash_protected AFTER INSERT OR UPDATE OR DELETE ON app.base_link_with_trash
  FOR EACH ROW WHEN (CURRENT_USER = 'buketz_app') EXECUTE FUNCTION app.check_base_part();
CREATE TRIGGER base_lookup_with_trash_protected AFTER INSERT OR UPDATE OR DELETE ON app.base_lookup_with_trash
  FOR EACH ROW WHEN (CURRENT_USER = 'buketz_app') EXECUTE FUNCTION app.check_base_part();
CREATE TRIGGER base_button_protected AFTER INSERT OR UPDATE OR DELETE ON app.base_button
  FOR EACH ROW WHEN (CURRENT_USER = 'buketz_app') EXECUTE FUNCTION app.check_base_part();
CREATE TRIGGER base_diagram_position_protected AFTER INSERT OR UPDATE OR DELETE ON app.base_diagram_position
  FOR EACH ROW WHEN (CURRENT_USER = 'buketz_app') EXECUTE FUNCTION app.check_base_part();

CREATE FUNCTION app.check_base_row() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' OR OLD.restricted <> NEW.restricted OR app.base_refusal(NEW.id) = 'restricted' THEN
    -- Restricting and ending that goes through app.restrict_base and app.unrestrict_base alone.
    RAISE EXCEPTION 'the base is restricted' USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'base_restricted';
  END IF;
  -- Archiving and ending the lock stay open, as moving and deleting a locked page do.
  IF OLD.protection = 'locked'
     AND (OLD.name, OLD.description, OLD.time_zone) IS DISTINCT FROM (NEW.name, NEW.description, NEW.time_zone) THEN
    RAISE EXCEPTION 'the base is locked' USING ERRCODE = 'check_violation', CONSTRAINT = 'base_locked';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER base_protected_added AFTER INSERT ON app.base
  FOR EACH ROW WHEN (CURRENT_USER = 'buketz_app' AND NEW.restricted) EXECUTE FUNCTION app.check_base_row();
CREATE TRIGGER base_protected AFTER UPDATE ON app.base
  FOR EACH ROW WHEN (
    CURRENT_USER = 'buketz_app' AND app.acting_account() IS NOT NULL
    AND (OLD.name, OLD.description, OLD.time_zone, OLD.archived_at, OLD.protection, OLD.restricted)
      IS DISTINCT FROM (NEW.name, NEW.description, NEW.time_zone, NEW.archived_at, NEW.protection, NEW.restricted))
  EXECUTE FUNCTION app.check_base_row();

-- Rules halt, resume and are deleted with their table in functions of the database.
CREATE TRIGGER automation_base_protected AFTER INSERT OR UPDATE ON app.automation
  FOR EACH ROW WHEN (CURRENT_USER = 'buketz_app' AND NEW.table_id IS NOT NULL) EXECUTE FUNCTION app.check_base_part();
CREATE TRIGGER automation_base_protected_removed AFTER DELETE ON app.automation
  FOR EACH ROW WHEN (CURRENT_USER = 'buketz_app' AND OLD.table_id IS NOT NULL) EXECUTE FUNCTION app.check_base_part();

CREATE TRIGGER symbol_base_protected AFTER INSERT OR UPDATE ON app.symbol
  FOR EACH ROW WHEN (CURRENT_USER = 'buketz_app' AND NEW.base_id IS NOT NULL) EXECUTE FUNCTION app.check_base_part();

-- A personal view shows its author the base and changes nothing in it. Sharing is ended in a function of the database
-- as well. At depth 0 nothing that a deletion takes along.
CREATE TRIGGER base_view_protected AFTER UPDATE OF name, presentation, options, position, shared ON app.base_view
  FOR EACH ROW WHEN ((OLD.shared OR NEW.shared) AND app.acting_account() IS NOT NULL AND pg_trigger_depth() = 0)
  EXECUTE FUNCTION app.check_base_part();
CREATE TRIGGER base_view_protected_added AFTER INSERT ON app.base_view
  FOR EACH ROW WHEN (NEW.shared AND CURRENT_USER = 'buketz_app') EXECUTE FUNCTION app.check_base_part();
CREATE TRIGGER base_view_protected_removed AFTER DELETE ON app.base_view
  FOR EACH ROW WHEN (OLD.shared AND CURRENT_USER = 'buketz_app') EXECUTE FUNCTION app.check_base_part();

-- Deleting is left to those on the list as well, unlike with a lock. The base may come back to whoever manages it.
CREATE FUNCTION app.check_base_deletion() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM 1 FROM app.base b WHERE b.id = NEW.place_id FOR SHARE;
  IF app.base_refusal(NEW.place_id) = 'restricted' THEN
    RAISE EXCEPTION 'the base is restricted' USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'base_restricted';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER trashed_place_base_protected AFTER INSERT ON app.trashed_place
  FOR EACH ROW WHEN (NEW.kind = 'base') EXECUTE FUNCTION app.check_base_deletion();

-- The same for what functions of the database do for an account. They change other bases only by what follows.
CREATE TRIGGER base_table_protected_deletion AFTER UPDATE OF deleted_at ON app.base_table_with_trash
  FOR EACH ROW WHEN (app.acting_account() IS NOT NULL AND OLD.deleted_at IS DISTINCT FROM NEW.deleted_at)
  EXECUTE FUNCTION app.check_base_part();
CREATE TRIGGER base_field_protected_deletion AFTER UPDATE OF deleted_at, deleted_with, type ON app.base_field_with_trash
  FOR EACH ROW WHEN (
    app.acting_account() IS NOT NULL
    AND (OLD.deleted_at, OLD.deleted_with, OLD.type) IS DISTINCT FROM (NEW.deleted_at, NEW.deleted_with, NEW.type))
  EXECUTE FUNCTION app.check_base_part();
-- What a formula says. Its results follow from it, also in a protected base.
CREATE TRIGGER base_formula_protected_added AFTER INSERT ON app.base_formula_with_trash
  FOR EACH ROW WHEN (app.acting_account() IS NOT NULL) EXECUTE FUNCTION app.check_base_part();
CREATE TRIGGER base_formula_protected AFTER UPDATE OF source ON app.base_formula_with_trash
  FOR EACH ROW WHEN (app.acting_account() IS NOT NULL AND OLD.source IS DISTINCT FROM NEW.source)
  EXECUTE FUNCTION app.check_base_part();

-- As before, and nothing is written in a protected base. Every way to write entries comes through here.
CREATE OR REPLACE FUNCTION app.hold_table_of_entries(t uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  place uuid := (SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t);
  needed uuid[];
  held uuid[] := '{}';
  is_open boolean;
BEGIN
  -- Again when a field with another side came while waiting.
  LOOP
    needed := place || ARRAY(
      SELECT l.target_base_id FROM app.base_link l WHERE l.table_id = t AND l.target_field_id IS NOT NULL
      UNION
      SELECT l.base_id FROM app.base_link l WHERE l.target_table_id = t AND l.target_field_id IS NOT NULL);
    EXIT WHEN needed <@ held;
    PERFORM 1 FROM app.base b WHERE b.id = ANY (needed) ORDER BY b.id FOR SHARE;
    held := needed;
  END LOOP;
  is_open := (SELECT b.archived_at IS NULL FROM app.base_table bt JOIN app.base b ON b.id = bt.base_id WHERE bt.id = t);
  IF is_open THEN
    PERFORM app.check_base_writable(place);
    IF COALESCE(current_setting('buketz.base_history', true), '') = '' THEN
      PERFORM app.line_of_base_operation(place, t, true, false);
    END IF;
    -- The table that the transaction writes in, see app.keep_base_history.
    PERFORM set_config('buketz.base_history', t::text, true);
  END IF;
  RETURN is_open;
END;
$$;

-- The same for attaching files to an entry.
CREATE OR REPLACE FUNCTION app.hold_filed_entry(entry uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  place CONSTANT uuid := (SELECT e.base_id FROM app.base_entry e WHERE e.id = entry);
BEGIN
  IF NOT (app.sees_base_entry(entry) AND app.has_place_permission(place, 'project.edit')) THEN
    RETURN NULL;
  END IF;
  PERFORM app.lock_places(ARRAY[place]);
  IF NOT app.hold_bases(ARRAY[place]) THEN
    RETURN false;
  END IF;
  PERFORM app.check_base_writable(place);
  PERFORM 1 FROM app.base_entry e WHERE e.id = entry FOR NO KEY UPDATE;
  RETURN CASE WHEN app.sees_base_entry(entry) THEN true END;
END;
$$;

-- As before, and an end in a protected base is closed like one in an archived base.
CREATE OR REPLACE FUNCTION app.base_link_ends(t uuid, reach app.base_reach DEFAULT NULL) RETURNS SETOF app.base_link_end
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT f.id, f.multiple,
         CASE WHEN NOT (f.lacks OR e.away OR app.is_place_trashed(e.other_base_id)) OR app.is_concealed(e.other_base_id)
              THEN e.link_id END,
         COALESCE(e.outgoing, true), COALESCE(e.other_kind, 'entry'), e.other_base_id, e.other_table_id, o.id, o.multiple,
         COALESCE(e.other_kind <> 'entry' OR NOT (f.lacks OR e.away) AND (e.other_base_id = (reach).base_id
                    OR app.has_place_permission(e.other_base_id, 'project.view')), false), b.archived_at IS NULL AND app.base_refusal(b.id) IS NULL
    FROM app.base_field f
    LEFT JOIN (SELECT l.field_id, l.field_id AS link_id, true AS outgoing, l.target_kind AS other_kind,
                      l.target_base_id AS other_base_id, l.target_table_id AS other_table_id,
                      l.target_field_id AS other_field_id, l.away
                 FROM app.base_link_with_trash l WHERE l.table_id = t
               UNION ALL
               SELECT l.target_field_id, l.field_id, false, 'entry', l.base_id, l.table_id, l.field_id, l.away
                 FROM app.base_link_with_trash l WHERE l.target_table_id = t AND l.target_field_id IS NOT NULL) e
      ON e.field_id = f.id
    LEFT JOIN app.base b ON b.id = e.other_base_id
    LEFT JOIN app.base_field o ON o.id = e.other_field_id
   WHERE f.table_id = t AND f.type = 'link'
   ORDER BY f.position, f.id
$$;

CREATE OR REPLACE FUNCTION app.set_base_links(place uuid, entry uuid, e app.base_link_end, targets uuid[]) RETURNS uuid[]
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ws uuid := (SELECT b.workspace_id FROM app.base b WHERE b.id = place);
  before uuid[];
  shown uuid[];
  others uuid[];
  added uuid[];
  removed uuid[];
BEGIN
  IF NOT e.visible AND cardinality(targets) = 0 THEN
    RETURN NULL;
  END IF;
  IF e.visible THEN
    before := ARRAY(SELECT l.id FROM app.base_linked_ids(entry, e.link_id, e.outgoing) l ORDER BY l.place, l.id);
    IF e.other_kind = 'entry' THEN
      shown := before;
    ELSE
      SELECT COALESCE(array_agg(b.id ORDER BY b.n) FILTER (WHERE x.visible), '{}'),
             COALESCE(array_agg(b.id ORDER BY b.n) FILTER (WHERE x.visible IS NOT TRUE), '{}')
        INTO shown, others
        FROM unnest(before) WITH ORDINALITY b(id, n)
        LEFT JOIN app.base_link_targets(ws, e.other_kind, before) x ON x.id = b.id;
    END IF;
    IF shown = targets THEN
      RETURN NULL;
    END IF;
  END IF;
  IF e.other_kind <> 'entry' THEN
    IF cardinality(targets) > (
      SELECT count(*) FROM app.base_link_targets(ws, e.other_kind, targets) x WHERE x.visible) THEN
      RAISE EXCEPTION 'nothing that the account can link'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'link_unknown';
    END IF;
    IF e.multiple OR cardinality(targets) = 0 THEN
      targets := targets || others;
    END IF;
  END IF;
  added := ARRAY(SELECT unnest(targets) EXCEPT SELECT unnest(before));
  removed := ARRAY(SELECT unnest(before) EXCEPT SELECT unnest(targets));
  IF NOT e.visible OR e.other_kind = 'entry' AND cardinality(added) > (
    SELECT count(*) FROM app.base_entry b WHERE b.id = ANY (added) AND b.table_id = e.other_table_id) THEN
    RAISE EXCEPTION 'not an entry of the linked table'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'link_unknown';
  END IF;
  IF e.other_field_id IS NOT NULL AND NOT e.open AND cardinality(added || removed) > 0 THEN
    IF app.base_refusal(e.other_base_id) IS NOT NULL THEN
      RAISE EXCEPTION 'the base of the other side is protected'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'link_protected';
    END IF;
    RAISE EXCEPTION 'the base of the other side is archived'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'link_archived';
  END IF;
  IF e.other_multiple IS FALSE AND EXISTS (
    SELECT 1 FROM unnest(added) a(id)
     CROSS JOIN LATERAL app.base_linked_ids(a.id, e.link_id, NOT e.outgoing) l) THEN
    RAISE EXCEPTION 'the other side takes one link and has it'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'link_taken';
  END IF;
  IF e.outgoing THEN
    DELETE FROM app.base_entry_link l
     WHERE l.entry_id = entry AND l.field_id = e.link_id AND l.target_id = ANY (removed);
    UPDATE app.base_entry_link l SET position = n.n
      FROM unnest(targets) WITH ORDINALITY n(id, n)
     WHERE l.entry_id = entry AND l.field_id = e.link_id AND l.target_id = n.id AND l.position <> n.n;
    INSERT INTO app.base_entry_link
           (field_id, base_id, entry_id, target_base_id, target_entry_id, target_task_id, target_project_id,
            target_page_id, position, target_position)
    SELECT e.link_id, place, entry, e.other_base_id,
           CASE e.other_kind WHEN 'entry' THEN n.id END, CASE e.other_kind WHEN 'task' THEN n.id END,
           CASE e.other_kind WHEN 'project' THEN n.id END, CASE e.other_kind WHEN 'page' THEN n.id END,
           n.n, nextval('app.base_entry_link_position')
      FROM unnest(targets) WITH ORDINALITY n(id, n) WHERE n.id = ANY (added);
  ELSE
    DELETE FROM app.base_entry_link l
     WHERE l.target_entry_id = entry AND l.field_id = e.link_id AND l.entry_id = ANY (removed);
    UPDATE app.base_entry_link l SET target_position = n.n
      FROM unnest(targets) WITH ORDINALITY n(id, n)
     WHERE l.target_entry_id = entry AND l.field_id = e.link_id AND l.entry_id = n.id AND l.target_position <> n.n;
    INSERT INTO app.base_entry_link
           (field_id, base_id, entry_id, target_base_id, target_entry_id, position, target_position)
    SELECT e.link_id, e.other_base_id, n.id, place, entry, nextval('app.base_entry_link_position'), n.n
      FROM unnest(targets) WITH ORDINALITY n(id, n) WHERE n.id = ANY (added);
  END IF;
  RETURN added || removed;
END;
$$;

CREATE OR REPLACE FUNCTION app.set_links_of_entries(
  t uuid, entries jsonb, OUT touched uuid[], OUT touched_fields uuid[], OUT refused jsonb
)
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  place uuid := (SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t);
  ends app.base_link_end[];
  given record;
  e app.base_link_end;
  others uuid[];
  ids uuid[];
  fields uuid[];
  reason text;
BEGIN
  refused := '{}';
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(entries) v(entry) WHERE v.entry -> 'links' <> '{}') THEN
    ends := ARRAY(SELECT x FROM app.base_link_ends(t) x);
    SELECT a.touched, a.touched_fields INTO touched, touched_fields FROM app.set_all_base_links(t, entries, ends) a;
    IF touched IS NOT NULL THEN
      RETURN;
    END IF;
  END IF;
  touched := '{}';
  touched_fields := '{}';
  FOR given IN
    SELECT (v.entry ->> 'id')::uuid AS id, v.entry -> 'links' AS links
      FROM jsonb_array_elements(entries) WITH ORDINALITY v(entry, n)
     WHERE v.entry -> 'links' <> '{}' ORDER BY v.n
  LOOP
    ids := '{}';
    fields := '{}';
    BEGIN
      FOREACH e IN ARRAY ends LOOP
        CONTINUE WHEN NOT given.links ? e.field_id::text;
        others := app.set_base_links(place, given.id, e, ARRAY(
          SELECT w.id::uuid FROM jsonb_array_elements_text(given.links -> e.field_id::text) WITH ORDINALITY w(id, n)
           ORDER BY w.n));
        CONTINUE WHEN others IS NULL;
        ids := ids || given.id;
        fields := fields || e.field_id;
        IF e.other_field_id IS NOT NULL THEN
          ids := ids || others;
          fields := fields || array_fill(e.other_field_id, ARRAY[cardinality(others)]);
        END IF;
      END LOOP;
      touched := touched || ids;
      touched_fields := touched_fields || fields;
    EXCEPTION WHEN check_violation THEN
      GET STACKED DIAGNOSTICS reason = CONSTRAINT_NAME;
      IF reason NOT IN ('link_unknown', 'link_archived', 'link_protected', 'link_taken') THEN
        RAISE;
      END IF;
      refused := refused || jsonb_build_object(given.id, jsonb_build_object('reason', reason, 'field', e.field_id));
    END;
  END LOOP;
END;
$$;

-- As before, and an app over a protected base is only read, like one over an archived base.
CREATE OR REPLACE FUNCTION app.app_access(of_app uuid) RETURNS TABLE (
  app_id uuid, workspace_id uuid, base_id uuid, account_id uuid,
  -- view or edit, of several grants the strongest.
  level text, grants uuid[], manages boolean)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.id, a.workspace_id, a.base_id, app.acting_account(),
         -- An archived or protected base and the area of an owner who may not use one right now leave only reading.
         CASE WHEN g.edits AND b.archived_at IS NULL AND app.base_refusal(b.id) IS NULL
                AND NOT EXISTS (SELECT 1 FROM app.api_token t WHERE t.id = app.acting_token() AND t.read_only)
                AND NOT EXISTS (
                  SELECT 1 FROM app.personal pe
                   WHERE pe.id = app.private_area(a.base_id) AND NOT EXISTS (
                     SELECT 1 FROM app.workspace_member wm
                      WHERE wm.workspace_id = pe.workspace_id AND wm.user_id = pe.owner_id
                        AND app.role_has_permission(wm.role_id, 'personal.use')))
              THEN 'edit' ELSE 'view' END,
         COALESCE(g.ids, '{}'), app.has_place_permission(a.base_id, 'project.manage')
    FROM app.base_app a JOIN app.base b ON b.id = a.base_id
   CROSS JOIN LATERAL (
     SELECT array_agg(x.id ORDER BY x.id) AS ids, bool_or(x.level = 'edit') AS edits
       FROM app.base_app_access x
      WHERE x.app_id = a.id
        AND (x.user_id = app.acting_account() OR x.group_id IN (
          SELECT gm.group_id FROM app.account_group_member gm WHERE gm.user_id = app.acting_account()))
        -- A token restricted to places reaches no app this way, as in app.shared_pages.
        AND (app.acting_token() IS NULL OR EXISTS (
          SELECT 1 FROM app.api_token t
           WHERE t.id = app.acting_token() AND t.user_id = app.acting_account()
             AND t.revoked_at IS NULL AND NOT t.excludes_personal
             AND (t.workspace_ids IS NULL OR a.workspace_id = ANY (t.workspace_ids))))) g
   WHERE a.id = of_app AND a.deleted_at IS NULL AND NOT app.is_place_trashed(a.base_id)
     AND EXISTS (SELECT 1 FROM app.base_app_version v WHERE v.app_id = a.id)
     AND (g.ids IS NOT NULL OR app.has_place_permission(a.base_id, 'project.view'))
$$;

-- As before, and nothing is taken back in a protected base.
CREATE OR REPLACE FUNCTION app.base_undo_refusal(b uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN app.has_place_permission(b, 'project.history') AND app.has_place_permission(b, 'project.edit')
                AND NOT app.acting_token_is_read_only()
                AND EXISTS (SELECT 1 FROM app.auth_user u WHERE u.id = app.acting_account() AND u.locked_at IS NULL)
              THEN (SELECT CASE WHEN x.archived_at IS NOT NULL THEN 'archived' ELSE app.base_refusal(b) END FROM app.base x WHERE x.id = b)
              ELSE 'forbidden' END
$$;

ALTER TABLE app.base_undo DROP CONSTRAINT base_undo_reason_check, ADD CONSTRAINT base_undo_reason_check
  CHECK (reason IN ('forbidden', 'archived', 'locked', 'restricted'));

-- A rule changes entries only while its person may. The other actions change nothing in the base.
ALTER TABLE app.automation DROP CONSTRAINT automation_pause_reason_check, ADD CONSTRAINT automation_pause_reason_check
  CHECK (pause_reason IN ('manual', 'access_lost', 'base_restricted', 'field_unavailable', 'project_unavailable',
                          'webhook_unavailable'));
CREATE OR REPLACE FUNCTION app.automation_fault(rule app.automation) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  fault text;
BEGIN
  IF rule.table_id IS NULL THEN
    RETURN app.automation_fault(rule.account_id, rule.place_id, rule.trigger_field, rule.action);
  END IF;
  -- The account and what the action leads to.
  fault := app.automation_fault(rule.account_id, rule.place_id, NULL, rule.action);
  IF fault IS NOT NULL THEN
    RETURN fault;
  END IF;
  IF EXISTS (
    SELECT 1
      FROM (VALUES
        (rule.trigger_field, CASE
           WHEN rule.trigger_type = 'entry.button_pressed' THEN ARRAY['button']
           WHEN rule.trigger_type = 'entry.choice_changed' THEN ARRAY['single_select', 'multi_select']
           WHEN rule.trigger_type = 'entry.date_reached' THEN ARRAY['date', 'formula date']
           WHEN rule.trigger_comparison <> 'eq' THEN ARRAY['number', 'date', 'formula number', 'formula date'] END),
        (CASE rule.action ->> 'type' WHEN 'set_field' THEN rule.action ->> 'fieldId' END,
           ARRAY['text', 'long_text', 'url', 'email', 'number', 'date', 'checkbox', 'single_select', 'multi_select',
                 'person']),
        (CASE rule.action ->> 'type' WHEN 'notify' THEN rule.action ->> 'fieldId' END, ARRAY['person'])) n (id, types)
     CROSS JOIN LATERAL (SELECT app.automation_field_type(rule.table_id, n.id::uuid) AS type) f
     WHERE n.id IS NOT NULL AND (f.type IS NULL OR f.type <> ALL (n.types))) THEN
    RETURN 'field_unavailable';
  END IF;
  IF rule.action ->> 'type' = 'set_field' AND app.base_refusal(rule.place_id, rule.account_id) = 'restricted' THEN
    RETURN 'base_restricted';
  END IF;
  RETURN NULL;
END;
$$;

-- As before, and whoever fills a group that a base names as its editors manages that base.
CREATE OR REPLACE FUNCTION app.may_fill_group(g uuid) RETURNS boolean
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NOT EXISTS (SELECT 1 FROM app.place_group pg
                      WHERE pg.group_id = g AND NOT app.may_give_place_role(pg.place_id, pg.role_id))
     AND NOT EXISTS (SELECT 1 FROM app.base_app_access a
                      WHERE a.group_id = g AND NOT app.may_give_place_permission(a.base_id, 'project.manage'))
     AND NOT EXISTS (SELECT 1 FROM app.page_share s
                      WHERE s.group_id = g AND NOT app.may_give_place_permission(s.place_id, 'project.manage'))
     AND NOT EXISTS (SELECT 1 FROM app.page_editor e JOIN app.page p ON p.id = e.page_id
                      WHERE e.group_id = g AND NOT app.may_give_place_permission(p.place_id, 'project.manage'))
     AND NOT EXISTS (SELECT 1 FROM app.base_editor e
                      WHERE e.group_id = g AND NOT app.may_give_place_permission(e.base_id, 'project.manage'))
$$;

-- Whose name the acting account sees in the base anyway: its members and groups, and itself. Nobody for a token that
-- is limited to some places.
CREATE FUNCTION app.seen_at_base(of_base uuid) RETURNS TABLE (user_id uuid, group_id uuid)
  LANGUAGE sql STABLE
AS $$
  WITH at AS (
    SELECT b.id FROM app.base b
     WHERE b.id = of_base AND app.has_place_permission(b.id, 'project.view')
       AND (app.acting_token() IS NULL OR EXISTS (
         SELECT 1 FROM app.api_token t
          WHERE t.id = app.acting_token() AND t.workspace_ids IS NULL AND NOT t.excludes_personal))
  )
  SELECT pp.user_id, NULL::uuid FROM at CROSS JOIN LATERAL app.place_people(at.id) pp
  UNION
  SELECT app.acting_account(), NULL FROM at
  UNION
  SELECT NULL, pg.group_id FROM at JOIN app.place_group pg ON pg.place_id = at.id
$$;

-- Of the list of a restricted base, whom the acting account sees anyway, and the number of all others. No row to
-- whoever may know neither.
CREATE FUNCTION app.base_editors_seen(of_base uuid) RETURNS TABLE (accounts uuid[], groups uuid[], hidden integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH seen AS (SELECT s.user_id, s.group_id FROM app.seen_at_base(of_base) s)
  SELECT COALESCE(array_agg(e.user_id) FILTER (WHERE e.user_id IS NOT NULL AND s.found), '{}'),
         COALESCE(array_agg(e.group_id) FILTER (WHERE e.group_id IS NOT NULL AND s.found), '{}'),
         (count(*) FILTER (WHERE e.base_id IS NOT NULL AND NOT s.found))::integer
    FROM app.base b
    LEFT JOIN app.base_editor e ON e.base_id = b.id
   CROSS JOIN LATERAL (
     SELECT EXISTS (SELECT 1 FROM seen WHERE (seen.user_id, seen.group_id) IS NOT DISTINCT FROM (e.user_id, e.group_id))
       AS found) s
   WHERE b.id = of_base AND b.restricted
  HAVING EXISTS (SELECT 1 FROM seen)
$$;

-- Whom the acting account may name: who edits in the base, as far as it sees them. Nobody unless it manages the base
-- in a session.
CREATE FUNCTION app.base_editor_candidates(of_base uuid) RETURNS TABLE (user_id uuid, group_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT s.user_id, s.group_id FROM app.seen_at_base(of_base) s
   WHERE app.acting_token() IS NULL AND app.has_place_permission(of_base, 'project.manage')
     AND CASE WHEN s.user_id IS NOT NULL THEN app.account_has_place_permission(s.user_id, of_base, 'project.edit')
       ELSE EXISTS (
         SELECT 1 FROM app.place_group pg
          WHERE pg.place_id = of_base AND pg.group_id = s.group_id AND app.role_has_permission(pg.role_id, 'project.edit')) END
$$;

-- The locks for changing a restriction, and whether the acting account may: whoever manages the base, in a session.
-- In the order in which the end of a group or a membership takes them.
CREATE FUNCTION app.lock_base_restriction(of_base uuid, accounts uuid[], groups uuid[]) RETURNS void
  LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM 1 FROM app.account_group g
    WHERE g.id = ANY (groups) OR g.id IN (SELECT e.group_id FROM app.base_editor e WHERE e.base_id = of_base)
    ORDER BY g.id FOR KEY SHARE;
  -- Whoever takes the right to manage away holds it too.
  PERFORM app.lock_place_members(of_base);
  IF app.acting_token() IS NOT NULL OR app.has_place_permission(of_base, 'project.manage') IS NOT TRUE THEN
    RAISE EXCEPTION 'the base is not managed' USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'base_restriction_right';
  END IF;
  PERFORM 1 FROM app.workspace_member wm
    WHERE wm.workspace_id = (SELECT b.workspace_id FROM app.base b WHERE b.id = of_base)
      AND (wm.user_id = ANY (accounts) OR wm.user_id IN (SELECT e.user_id FROM app.base_editor e WHERE e.base_id = of_base))
    ORDER BY wm.user_id FOR KEY SHARE;
  PERFORM 1 FROM app.base b WHERE b.id = of_base FOR NO KEY UPDATE;
END;
$$;

-- Locks the base or ends that, for whoever may edit in it: the row itself is only changed by who manages the base.
-- False and nothing is changed while it is restricted.
CREATE FUNCTION app.protect_base(of_base uuid, wanted text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.has_place_permission(of_base, 'project.edit') IS NOT TRUE THEN
    RAISE EXCEPTION 'the base is not editable' USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'base_protection_right';
  END IF;
  PERFORM 1 FROM app.base b WHERE b.id = of_base FOR NO KEY UPDATE;
  IF (SELECT b.restricted FROM app.base b WHERE b.id = of_base) THEN
    RETURN false;
  END IF;
  UPDATE app.base b SET protection = wanted WHERE b.id = of_base AND b.protection <> wanted;
  RETURN true;
END;
$$;

-- Restricts the base to these, or changes the list, and ends a lock. Those of whom only the number is known stay on
-- it. False and nothing is changed when one of them is unknown, not seen or not among those who may edit.
CREATE FUNCTION app.restrict_base(of_base uuid, accounts uuid[], groups uuid[]) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  named_before app.base_editor[];
BEGIN
  PERFORM app.lock_base_restriction(of_base, accounts, groups);
  named_before := ARRAY(
    SELECT e FROM app.base_editor e
      JOIN app.base_editors_seen(of_base) s ON e.user_id = ANY (s.accounts) OR e.group_id = ANY (s.groups)
     WHERE e.base_id = of_base);
  IF EXISTS (
    SELECT a, NULL FROM unnest(accounts) a UNION ALL SELECT NULL, g FROM unnest(groups) g
    EXCEPT
    (SELECT c.user_id, c.group_id FROM app.base_editor_candidates(of_base) c
     UNION ALL SELECT b.user_id, b.group_id FROM unnest(named_before) b)
  ) THEN
    RETURN false;
  END IF;
  DELETE FROM app.base_editor e USING unnest(named_before) b
   WHERE e.base_id = of_base AND (e.user_id, e.group_id) IS NOT DISTINCT FROM (b.user_id, b.group_id)
     AND NOT COALESCE(e.user_id = ANY (accounts), e.group_id = ANY (groups));
  INSERT INTO app.base_editor (base_id, workspace_id, user_id, group_id)
  SELECT b.id, b.workspace_id, n.user_id, n.group_id
    FROM app.base b CROSS JOIN (
      SELECT a AS user_id, NULL::uuid AS group_id FROM unnest(accounts) a
      UNION SELECT NULL, g FROM unnest(groups) g) n
   WHERE b.id = of_base
  ON CONFLICT DO NOTHING;
  UPDATE app.base b SET protection = 'none', restricted = true WHERE b.id = of_base;
  RETURN true;
END;
$$;

-- Ends the restriction of the base with its list.
CREATE FUNCTION app.unrestrict_base(of_base uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.lock_base_restriction(of_base, '{}', '{}');
  DELETE FROM app.base_editor e WHERE e.base_id = of_base;
  UPDATE app.base b SET restricted = false WHERE b.id = of_base;
END;
$$;

-- As in V202612242003, but nobody has a rule change a protected base for it.
CREATE OR REPLACE FUNCTION app.press_base_button(base uuid, t uuid, entry uuid, field uuid)
  RETURNS TABLE (outcome text, run uuid, status text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor CONSTANT uuid := app.acting_account();
  rule  app.automation;
  found_run uuid;
  found_status text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.base_entry e WHERE e.id = entry AND e.table_id = t AND e.base_id = base)
     OR NOT app.sees_base_entry(entry)
     OR NOT EXISTS (SELECT 1 FROM app.base_field f WHERE f.id = field AND f.table_id = t AND f.type = 'button') THEN
    RETURN QUERY SELECT 'not_found', NULL::uuid, NULL::text;
    RETURN;
  END IF;
  IF app.has_place_permission(base, 'project.edit') IS NOT TRUE THEN
    RETURN QUERY SELECT 'forbidden', NULL::uuid, NULL::text;
    RETURN;
  END IF;
  IF app.base_refusal(base) IS NOT NULL THEN
    RETURN QUERY SELECT app.base_refusal(base), NULL::uuid, NULL::text;
    RETURN;
  END IF;
  SELECT r.* INTO rule FROM app.automation r
   WHERE r.table_id = t AND r.trigger_type = 'entry.button_pressed' AND r.trigger_field = field::text;
  -- Waits for a change of the rule, which drops what waits.
  SELECT r.* INTO rule FROM app.automation r WHERE r.id = rule.id FOR SHARE;
  -- One that cannot act is only refused here, app.tend_automations halts it: the answer undoes what this does.
  IF rule.id IS NULL OR rule.paused_at IS NOT NULL OR rule.trigger_type <> 'entry.button_pressed'
     OR rule.trigger_field <> field::text OR app.is_automation_at_rest(rule)
     OR app.automation_fault(rule) IS NOT NULL THEN
    RETURN QUERY SELECT 'unavailable', NULL::uuid, NULL::text;
    RETURN;
  END IF;
  -- One after the other for this rule and entry, also when pressed at the same time.
  PERFORM pg_advisory_xact_lock(hashtextextended('button:' || rule.id || ':' || entry, 0));
  SELECT w.id, w.status INTO found_run, found_status FROM app.automation_run w
   WHERE w.automation_id = rule.id AND w.object_id = entry AND w.pressers IS NOT NULL
     AND (w.status = 'waiting'
          OR w.status <> 'canceled' AND w.created_at > clock_timestamp() - interval '5 seconds')
   ORDER BY w.seq DESC LIMIT 1;
  IF found_run IS NOT NULL THEN
    UPDATE app.automation_run w SET pressers = w.pressers || actor
     WHERE w.id = found_run AND actor <> ALL (w.pressers);
  ELSE
    INSERT INTO app.automation_run AS w (automation_id, workspace_id, object_type, object_id, occasion,
      happened_at, created_at, pressed_by, pressed_token_id, pressed_token_name, pressers)
    VALUES (rule.id, rule.workspace_id, 'base_entry', entry, 'event:' || gen_random_uuid(), clock_timestamp(),
      clock_timestamp(), actor, app.acting_token(),
      (SELECT a.name FROM app.api_token a WHERE a.id = app.acting_token()), ARRAY[actor])
    RETURNING w.id, w.status INTO found_run, found_status;
  END IF;
  RETURN QUERY SELECT 'pressed', found_run, found_status;
END;
$$;
