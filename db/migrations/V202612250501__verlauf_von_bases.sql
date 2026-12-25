-- The history of the entries of bases: what everybody did to them, with the values before and after it. It hears of
-- that from app.follow_base_changes, like rules and webhooks, but of everything.
--
-- An operation is all that belongs together, see app.current_operation: one request, or a whole import. The history
-- shows operations as lines. A line holds one operation or several of the same actor in the same table with less
-- than ten minutes in between. Which one is decided when the first change of an operation is written.

-- The order of all of it. Two transactions that change the same entry take their numbers in the order in which they
-- hold it.
CREATE SEQUENCE app.base_history_seq;
REVOKE ALL ON SEQUENCE app.base_history_seq FROM buketz_app;

-- Not changed any more once it is there, so that nobody who adds to the same line waits for somebody else.
CREATE TABLE app.base_history_line (
  id               uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  seq              bigint      NOT NULL DEFAULT nextval('app.base_history_seq'),
  workspace_id     uuid        NOT NULL,
  base_id          uuid        NOT NULL,
  -- Where the actor writes. What that changes in other tables of the base is on the line as well.
  table_id         uuid        REFERENCES app.base_table_with_trash (id) ON DELETE SET NULL,
  -- Only edit takes several operations.
  kind             text        NOT NULL CHECK (kind IN ('edit', 'import', 'conversion', 'undo')),
  -- As app.stamp_actor has it.
  created_by       uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_by_token uuid        REFERENCES app.api_token (id) ON DELETE SET NULL,
  token_name       text,
  -- Without a foreign key: that it was a rule stays true after its end.
  automation_id    uuid,
  -- Account, token and rule in one, see app.base_history_actor.
  actor            text        NOT NULL,
  -- Of an undo: the line it takes back, or only one operation of it.
  undoes           uuid        REFERENCES app.base_history_line (id) ON DELETE SET NULL,
  undoes_operation uuid,
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (base_id, workspace_id) REFERENCES app.base (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX base_history_line_base_idx ON app.base_history_line (base_id);
CREATE INDEX base_history_line_actor_idx ON app.base_history_line (table_id, actor, seq);
CREATE INDEX base_history_line_age_idx ON app.base_history_line (workspace_id, created_at);
CREATE INDEX base_history_line_created_by_idx ON app.base_history_line (created_by);
CREATE INDEX base_history_line_created_by_token_idx ON app.base_history_line (created_by_token);
CREATE INDEX base_history_line_undoes_idx ON app.base_history_line (undoes) WHERE undoes IS NOT NULL;

-- What one transaction did in one table. Only that transaction writes it.
CREATE TABLE app.base_history_part (
  id           bigint      NOT NULL GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  line_id      uuid        NOT NULL REFERENCES app.base_history_line (id) ON DELETE CASCADE,
  operation_id uuid        NOT NULL,
  base_id      uuid        NOT NULL,
  table_id     uuid        NOT NULL REFERENCES app.base_table_with_trash (id) ON DELETE CASCADE,
  transaction  xid8        NOT NULL DEFAULT pg_current_xact_id(),
  -- How many rows of app.base_history_change it adds, and how many entries it created and so on that the line did
  -- not count before. Only the sums over a line and a table mean something: a later transaction can take away
  -- what an earlier one counted.
  changes      integer     NOT NULL,
  created      integer     NOT NULL,
  changed      integer     NOT NULL,
  deleted      integer     NOT NULL,
  restored     integer     NOT NULL,
  -- The keys of the values that changed, see app.base_history_change.
  fields       text[]      NOT NULL,
  started_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT base_history_part_once UNIQUE (operation_id, table_id, transaction)
);
CREATE INDEX base_history_part_line_idx ON app.base_history_part (line_id, ended_at, id);
CREATE INDEX base_history_part_base_idx ON app.base_history_part (base_id, ended_at, id);
CREATE INDEX base_history_part_table_idx ON app.base_history_part (table_id);

-- What one operation did to one entry, all in all. Whoever writes it holds the entry. Without foreign keys, which would
-- take most of the time that an import spends on its history: it goes with its entry by a trigger, and a line only
-- ends when it is empty.
CREATE TABLE app.base_history_change (
  entry_id     uuid        NOT NULL,
  operation_id uuid        NOT NULL,
  line_id      uuid        NOT NULL,
  table_id     uuid        NOT NULL,
  seq          bigint      NOT NULL DEFAULT nextval('app.base_history_seq'),
  -- seq when it was new, and the transaction that wrote it last. By both, taking a line back knows what is on it only
  -- since its preview, see app.is_base_undo_part.
  first_seq    bigint      NOT NULL DEFAULT currval('app.base_history_seq'),
  transaction  xid8        NOT NULL DEFAULT pg_current_xact_id(),
  -- discarded: created and then deleted.
  kind         text        NOT NULL CHECK (kind IN ('created', 'changed', 'deleted', 'restored', 'discarded')),
  -- Whether it is the one by which the line counts the entry.
  counted      boolean     NOT NULL,
  -- The values that differ by the id of their field, an empty one is missing. Of a link or a file field the ids that
  -- went and those that came. Under files those attached to the entry itself, under description its text. A value
  -- of a field that was converted before is { value, since } with the last conversion before it.
  -- Those of a new entry are not here, see app.base_values_at_creation.
  before       jsonb       NOT NULL,
  after        jsonb       NOT NULL,
  changed_at   timestamptz NOT NULL,
  PRIMARY KEY (entry_id, operation_id)
);
CREATE INDEX base_history_change_line_idx ON app.base_history_change (line_id, seq);
CREATE INDEX base_history_change_entry_idx ON app.base_history_change (entry_id, seq);

-- What the values of a field were before a conversion, so that they can still be read. It stays as long as the field.
CREATE TABLE app.base_history_conversion (
  -- That of app.base_conversion, and the operation.
  id        uuid   NOT NULL PRIMARY KEY,
  seq       bigint NOT NULL DEFAULT nextval('app.base_history_seq'),
  base_id   uuid   NOT NULL,
  table_id  uuid   NOT NULL,
  field_id  uuid   NOT NULL REFERENCES app.base_field_with_trash (id) ON DELETE CASCADE,
  from_type text   NOT NULL,
  -- { id, name } of the options that the field had then, null when its type has none.
  options   jsonb
);
CREATE INDEX base_history_conversion_table_idx ON app.base_history_conversion (table_id);
CREATE INDEX base_history_conversion_field_idx ON app.base_history_conversion (field_id, seq);

-- Only the functions here write. The changes name links and files that a reader may not see, so nobody reads them
-- but through app.base_history_changes.
REVOKE ALL ON app.base_history_change FROM buketz_app;
REVOKE INSERT, UPDATE, DELETE ON app.base_history_line, app.base_history_part, app.base_history_conversion FROM buketz_app;
ALTER TABLE app.base_history_line ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.base_history_part ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.base_history_change ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.base_history_conversion ENABLE ROW LEVEL SECURITY;
CREATE POLICY base_history_line_select ON app.base_history_line FOR SELECT
  USING (base_id IN (SELECT app.places_with_permission('project.history')));
CREATE POLICY base_history_part_select ON app.base_history_part FOR SELECT
  USING (base_id IN (SELECT app.places_with_permission('project.history'))
         AND table_id NOT IN (SELECT app.deleted_base_tables()));
CREATE POLICY base_history_conversion_select ON app.base_history_conversion FOR SELECT
  USING (base_id IN (SELECT app.places_with_permission('project.history'))
         AND table_id NOT IN (SELECT app.deleted_base_tables()));

-- ------------------------------------------------------------------------------------- finding the line

-- Somebody acts, or the worker does for whoever began a conversion. Off is what ends with an account: whoever deletes
-- that did nothing in the bases, and may not even see them.
CREATE FUNCTION app.is_base_history_kept() RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT (app.acting_account() IS NOT NULL OR COALESCE(current_setting('buketz.operation_kind', true) = 'conversion', false))
     AND current_setting('buketz.entry_history', true) IS DISTINCT FROM 'off'
$$;

-- A person, each of its tokens and each of its rules are different actors.
CREATE FUNCTION app.base_history_actor() RETURNS text
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT concat_ws(' ', COALESCE(app.acting_account()::text, '-'), COALESCE(app.acting_token()::text, '-'),
                   COALESCE(NULLIF(current_setting('buketz.automation', true), ''), '-'))
$$;

-- The line that the operation is on in the base, or with joins one that it can go on, as far as others have
-- committed it. Keeps it from being deleted.
CREATE FUNCTION app.visible_base_line(b uuid, t uuid, op uuid, joins boolean) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  found_id uuid;
BEGIN
  SELECT l.id INTO found_id FROM app.base_history_line l
   WHERE l.id = (SELECT p.line_id FROM app.base_history_part p WHERE p.operation_id = op AND p.base_id = b LIMIT 1)
     FOR KEY SHARE;
  IF FOUND OR NOT joins THEN
    RETURN found_id;
  END IF;
  SELECT l.id INTO found_id FROM app.base_history_line l
   WHERE l.id = (SELECT x.id FROM app.base_history_line x
                  WHERE x.table_id = t AND x.actor = app.base_history_actor() AND x.kind = 'edit'
                  ORDER BY x.seq DESC LIMIT 1)
     -- What comes after a line was taken back is not taken back.
     AND NOT EXISTS (SELECT 1 FROM app.base_history_line u WHERE u.undoes = l.id)
     AND EXISTS (SELECT 1 FROM app.base_history_part p
                  WHERE p.line_id = l.id AND p.ended_at > clock_timestamp() - interval '10 minutes')
     FOR KEY SHARE;
  RETURN found_id;
END;
$$;

-- The line of the operation in the base, with opens a new one if need be. buketz.operation_kind is set for an operation
-- that other transactions take part in, edit for one that a client names.
--
-- Two transactions that begin at the same time must not open a line each, so whoever finds none takes a lock until
-- its end. With waits it waits for that, for which it must not hold any entry yet. Without, it gives up after a
-- second, and at worst there are two lines instead of one.
CREATE FUNCTION app.line_of_base_operation(b uuid, t uuid, waits boolean, opens boolean) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  op        CONSTANT uuid := app.current_operation();
  is_shared CONSTANT boolean := COALESCE(current_setting('buketz.operation_kind', true), '') <> '';
  of_kind   CONSTANT text := CASE WHEN is_shared THEN current_setting('buketz.operation_kind') ELSE 'edit' END;
  opening   CONSTANT bigint := hashtextextended(
    'base_history ' || CASE of_kind WHEN 'edit' THEN app.base_history_actor() ELSE op::text END, 0);
  tries     integer := 0;
  line      uuid;
BEGIN
  line := app.visible_base_line(b, t, op, of_kind = 'edit' AND NOT is_shared);
  IF line IS NOT NULL THEN
    RETURN line;
  END IF;
  IF waits THEN
    PERFORM pg_advisory_xact_lock(opening);
  ELSE
    WHILE NOT pg_try_advisory_xact_lock(opening) AND tries < 40 LOOP
      PERFORM pg_sleep(0.025);
      tries := tries + 1;
    END LOOP;
  END IF;
  line := app.visible_base_line(b, t, op, of_kind = 'edit');
  IF line IS NOT NULL OR NOT opens THEN
    RETURN line;
  END IF;
  INSERT INTO app.base_history_line AS l
    (workspace_id, base_id, table_id, kind, created_by, created_by_token, token_name, automation_id, actor, undoes,
     undoes_operation)
  SELECT x.workspace_id, x.id, t, of_kind,
         COALESCE(app.acting_account(), (SELECT c.account_id FROM app.base_conversion c WHERE c.id = op)), app.acting_token(),
         (SELECT a.name FROM app.api_token a WHERE a.id = app.acting_token() AND a.user_id = app.acting_account()),
         NULLIF(current_setting('buketz.automation', true), '')::uuid, app.base_history_actor(), u.id,
         CASE WHEN u.id IS NOT NULL THEN NULLIF(current_setting('buketz.undoes_operation', true), '')::uuid END
    FROM app.base x
    LEFT JOIN app.base_history_line u
      ON of_kind = 'undo' AND u.base_id = x.id AND u.id = NULLIF(current_setting('buketz.undoes', true), '')::uuid
   WHERE x.id = b
  RETURNING l.id INTO line;
  RETURN line;
END;
$$;

-- As before (V202612241420), and finds out before the first entry is locked whether somebody is about to open the line of
-- the history that this will be on.
CREATE OR REPLACE FUNCTION app.hold_base_table(t uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  place uuid := (SELECT bt.base_id FROM app.base_table bt WHERE bt.id = t);
  needed uuid[];
  held uuid[] := '{}';
  is_open boolean;
BEGIN
  IF app.has_place_permission(place, 'project.edit') IS NOT TRUE THEN
    RETURN NULL;
  END IF;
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
    IF COALESCE(current_setting('buketz.base_history', true), '') = '' THEN
      PERFORM app.line_of_base_operation(place, t, true, false);
    END IF;
    -- The table that the transaction writes in, see app.keep_base_history.
    PERFORM set_config('buketz.base_history', t::text, true);
  END IF;
  RETURN is_open;
END;
$$;

-- ------------------------------------------------------------------------------------- keeping changes

-- By field that was ever converted { now, then, runs }: the last conversion, the one before it, and whether the last one
-- still runs. Null without any, as in most tables.
CREATE FUNCTION app.base_conversion_marks(tables uuid[]) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_object_agg(f.field_id, jsonb_build_object(
           'now', f.ids[1], 'then', f.ids[2], 'runs', EXISTS (SELECT 1 FROM app.base_conversion r WHERE r.id = f.ids[1])))
    FROM (SELECT c.field_id, array_agg(c.id ORDER BY c.seq DESC) AS ids FROM app.base_history_conversion c
           WHERE c.table_id = ANY (tables) GROUP BY c.field_id) f
$$;

-- The values with the conversion they were made after. converted: what their entry is done with, of a value that may
-- still have the former type, null for one that has just been written.
CREATE FUNCTION app.mark_base_values(vals jsonb, marks jsonb, converted uuid[]) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN marks IS NULL OR vals = '{}' THEN vals ELSE (
    SELECT jsonb_object_agg(v.key, CASE WHEN m.id IS NULL THEN v.value
                                        ELSE jsonb_build_object('value', v.value, 'since', m.id) END)
      FROM jsonb_each(vals) v
     CROSS JOIN LATERAL (
       SELECT marks #>> ARRAY[v.key, CASE WHEN (marks #>> ARRAY[v.key, 'runs'])::boolean
                                           AND NOT converted @> ARRAY[(marks #>> ARRAY[v.key, 'now'])::uuid]
                                          THEN 'then' ELSE 'now' END] AS id) m) END
$$;

-- What an operation does to an entry in the end that did one thing to it, if any, and then another. For the planner to
-- inline, hence no search_path.
CREATE FUNCTION app.next_base_history_kind(was text, now text) RETURNS text
  LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN was IS NULL THEN now WHEN now = 'changed' THEN was
              WHEN was = 'created' THEN 'discarded' WHEN was = 'discarded' THEN 'created'
              WHEN (was, now) IN (('deleted', 'restored'), ('restored', 'deleted')) THEN 'changed'
              ELSE now END
$$;

-- The oldest value before and the newest one after two changes of an entry, without what is the same again. In the
-- fields of lists came what is there only since then, and went what no longer is.
CREATE FUNCTION app.join_base_values(
  first_before jsonb, first_after jsonb, next_before jsonb, next_after jsonb, lists text[], OUT before jsonb, OUT after jsonb
)
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT COALESCE(jsonb_object_agg(k.key, v.before) FILTER (WHERE v.before IS DISTINCT FROM v.after AND v.before IS NOT NULL), '{}'),
         COALESCE(jsonb_object_agg(k.key, v.after) FILTER (WHERE v.before IS DISTINCT FROM v.after AND v.after IS NOT NULL), '{}')
    FROM jsonb_object_keys(first_before || first_after || next_before || next_after) k (key)
   CROSS JOIN LATERAL (
     SELECT first_before -> k.key AS before, first_after -> k.key AS after WHERE NOT next_before || next_after ? k.key
     UNION ALL
     SELECT CASE WHEN first_before || first_after ? k.key THEN first_before -> k.key ELSE next_before -> k.key END,
            next_after -> k.key
      WHERE next_before || next_after ? k.key AND k.key <> ALL (lists)
     UNION ALL
     SELECT jsonb_agg(i.id) FILTER (WHERE i.step < 0), jsonb_agg(i.id) FILTER (WHERE i.step > 0)
       FROM (SELECT x.id, sum(x.step) AS step
               FROM (SELECT o.id, l.step
                       FROM (VALUES (first_before, -1), (first_after, 1), (next_before, -1), (next_after, 1)) l (ids, step)
                      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(l.ids -> k.key, '[]')) o (id)) x
              GROUP BY x.id) i
      WHERE next_before || next_after ? k.key AND k.key = ANY (lists)) v
$$;

-- Adds changes to the history. Each names an entry once. Results of formulas are none, and neither is what is written to
-- an entry by the operation that creates it: that is how it was created.
CREATE FUNCTION app.keep_base_history(changes app.base_change[]) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
  -- An import runs through this while nobody knows yet how many rows there are.
  SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  op        CONSTANT uuid := app.current_operation();
  began     CONSTANT bigint := nextval('app.base_history_seq');
  own_table CONSTANT uuid := NULLIF(current_setting('buketz.base_history', true), '')::uuid;
  tables    CONSTANT uuid[] := ARRAY(SELECT DISTINCT c.table_id FROM unnest(changes) c);
  results   text[] := '{}';
  lists     text[] := '{}';
  marks     jsonb;
  place     record;
  line_id   uuid;
  line      app.base_history_line;
  extended  uuid[] := '{}';
BEGIN
  IF EXISTS (SELECT 1 FROM unnest(changes) c WHERE c.kind = 'changed') THEN
    SELECT COALESCE(array_agg(f.id::text) FILTER (WHERE f.type = 'formula'), '{}'),
           COALESCE(array_agg(f.id::text) FILTER (WHERE f.type <> 'formula'), '{}') || 'files'::text
      INTO results, lists
      FROM app.base_field_with_trash f WHERE f.table_id = ANY (tables) AND f.type IN ('formula', 'link', 'file');
    marks := app.base_conversion_marks(tables);
  END IF;
  changes := ARRAY(
    SELECT ROW(c.id, c.kind, c.workspace_id, c.base_id, c.table_id, c.entry_id, v.before, v.after, c.is_new, c.quiet,
               c.happened_at, c.account_id, c.token_id, c.automation_id, c.operation_id)::app.base_change
      FROM unnest(changes) c
     CROSS JOIN LATERAL (
       SELECT CASE WHEN c.kind <> 'changed' THEN '{}'
                   WHEN marks IS NULL THEN c.before - results
                   ELSE app.mark_base_values(c.before - results, marks, COALESCE(array_remove(
                          (SELECT e.converted FROM app.base_entry_with_trash e WHERE e.id = c.entry_id), op), '{}')) END AS before,
              CASE WHEN c.kind <> 'changed' THEN '{}'
                   ELSE app.mark_base_values(c.after - results, marks, NULL) END AS after) v
     WHERE c.kind IN ('created', 'deleted', 'restored')
        OR c.kind = 'changed' AND NOT c.is_new AND (v.before <> '{}' OR v.after <> '{}'));

  FOR place IN
    SELECT c.base_id AS id, COALESCE((SELECT t.id FROM app.base_table_with_trash t WHERE t.id = own_table AND t.base_id = c.base_id),
                                     (array_agg(c.table_id ORDER BY c.table_id))[1]) AS table_id
      FROM unnest(changes) c GROUP BY c.base_id ORDER BY c.base_id
  LOOP
    line_id := app.line_of_base_operation(place.id, place.table_id, false, true);
    SELECT l.* INTO line FROM app.base_history_line l WHERE l.id = line_id;

    -- A text that is saved while somebody writes it would leave a copy with every request, so it goes on with the change
    -- before it.
    IF changes[1].before || changes[1].after ? 'description' THEN
      WITH further AS (
        UPDATE app.base_history_change h
           SET after = c.after, seq = nextval('app.base_history_seq'), transaction = pg_current_xact_id(), changed_at = c.happened_at
          FROM unnest(changes) c
         WHERE h.entry_id = c.entry_id AND h.line_id = line.id AND h.kind = 'changed'
           AND h.before - 'description' = '{}' AND h.after - 'description' = '{}'
           AND h.operation_id <> op
           AND h.seq = (SELECT max(x.seq) FROM app.base_history_change x WHERE x.entry_id = c.entry_id)
           AND NOT EXISTS (SELECT 1 FROM app.base_history_change x WHERE x.entry_id = c.entry_id AND x.operation_id = op)
        RETURNING h.entry_id)
      SELECT COALESCE(array_agg(f.entry_id), '{}') INTO extended FROM further f;
    END IF;

    WITH written AS (
      INSERT INTO app.base_history_change AS h
        (entry_id, operation_id, line_id, table_id, kind, counted, before, after, changed_at)
      SELECT c.entry_id, op, line.id, c.table_id, n.kind,
             CASE WHEN n.kind = own.kind THEN own.counted
                  WHEN n.kind = 'created' THEN true
                  -- Goes through the entry and not through the line, which may have any number of others.
                  ELSE NOT EXISTS (
                    SELECT 1 FROM (SELECT x.line_id, x.operation_id, x.kind FROM app.base_history_change x
                                    WHERE x.entry_id = c.entry_id AND x.seq > line.seq ORDER BY x.seq DESC OFFSET 0) o
                     WHERE o.line_id = line.id AND o.operation_id <> op
                       AND (o.kind = n.kind OR o.kind = 'discarded' AND n.kind = 'deleted')) END,
             COALESCE(j.before, c.before), COALESCE(j.after, c.after), c.happened_at
        FROM unnest(changes) c
        LEFT JOIN LATERAL (
          SELECT x.kind, x.counted, x.before, x.after FROM app.base_history_change x
           WHERE x.entry_id = c.entry_id AND x.operation_id = op OFFSET 0) own ON true
       CROSS JOIN LATERAL (SELECT app.next_base_history_kind(own.kind, c.kind) AS kind) n
        LEFT JOIN LATERAL (
          SELECT * FROM app.join_base_values(own.before, own.after, c.before, c.after, lists) WHERE own.kind IS NOT NULL OFFSET 0) j ON true
       WHERE c.base_id = place.id AND c.entry_id <> ALL (extended)
         AND (own.kind = 'created' AND c.kind = 'changed') IS NOT TRUE
      ON CONFLICT (entry_id, operation_id) DO UPDATE
        SET kind = excluded.kind, counted = excluded.counted, before = excluded.before, after = excluded.after,
            seq = excluded.seq, transaction = excluded.transaction, changed_at = excluded.changed_at
      RETURNING new.table_id, new.before || new.after AS vals, old.entry_id IS NULL AS is_added,
                CASE WHEN new.counted THEN new.kind END AS kind, CASE WHEN old.counted THEN old.kind END AS former
    )
    INSERT INTO app.base_history_part AS p
      (line_id, operation_id, base_id, table_id, changes, created, changed, deleted, restored, fields)
    SELECT line.id, op, place.id, t.table_id, n.changes, n.created, n.changed, n.deleted, n.restored,
           ARRAY(SELECT DISTINCT k.key FROM written w CROSS JOIN LATERAL jsonb_object_keys(w.vals) k (key)
                  WHERE w.table_id = t.table_id)
      -- Also without anything new: the line goes on until now.
      FROM (SELECT DISTINCT c.table_id FROM unnest(changes) c WHERE c.base_id = place.id) t
     CROSS JOIN LATERAL (
       SELECT count(*) FILTER (WHERE w.is_added) AS changes,
              count(*) FILTER (WHERE w.kind IN ('created', 'discarded'))
                - count(*) FILTER (WHERE w.former IN ('created', 'discarded')) AS created,
              count(*) FILTER (WHERE w.kind = 'changed') - count(*) FILTER (WHERE w.former = 'changed') AS changed,
              count(*) FILTER (WHERE w.kind IN ('deleted', 'discarded'))
                - count(*) FILTER (WHERE w.former IN ('deleted', 'discarded')) AS deleted,
              count(*) FILTER (WHERE w.kind = 'restored') - count(*) FILTER (WHERE w.former = 'restored') AS restored
         FROM written w WHERE w.table_id = t.table_id) n
    ON CONFLICT ON CONSTRAINT base_history_part_once DO UPDATE
      SET changes = p.changes + excluded.changes, created = p.created + excluded.created,
          changed = p.changed + excluded.changed, deleted = p.deleted + excluded.deleted,
          restored = p.restored + excluded.restored, ended_at = excluded.ended_at,
          fields = ARRAY(SELECT unnest(p.fields) UNION SELECT unnest(excluded.fields));
  END LOOP;

  -- What is the same again was no change.
  IF EXISTS (SELECT 1 FROM unnest(changes) c WHERE c.kind <> 'created') THEN
    DELETE FROM app.base_history_change h
     WHERE h.entry_id = ANY (ARRAY(SELECT c.entry_id FROM unnest(changes) c)) AND h.seq > began
       AND h.kind = 'changed' AND h.before = h.after;
  END IF;
END;
$$;

-- An entry that ends takes its history along, also with its table or its base.
CREATE FUNCTION app.end_base_entry_history() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_custom_plan
AS $$
BEGIN
  DELETE FROM app.base_history_change h WHERE h.entry_id = ANY (ARRAY(SELECT g.id FROM gone g));
  RETURN NULL;
END;
$$;
CREATE TRIGGER base_entry_history_ended AFTER DELETE ON app.base_entry_with_trash REFERENCING OLD TABLE AS gone
  FOR EACH STATEMENT EXECUTE FUNCTION app.end_base_entry_history();

-- Keeps the numbers of app.base_history_part right when changes go: with an entry or a field that is deleted for good, an
-- entry that is taken back while it is created, or because nothing is left of them.
CREATE FUNCTION app.uncount_base_history() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET plan_cache_mode = force_custom_plan
AS $$
BEGIN
  WITH heir AS (
    -- Another change of the line now counts the entry.
    UPDATE app.base_history_change h SET counted = true
      FROM (SELECT g.entry_id, (SELECT x.operation_id FROM app.base_history_change x
                                 WHERE x.entry_id = g.entry_id AND x.line_id = g.line_id AND x.kind = g.kind LIMIT 1) AS operation_id
              FROM gone g WHERE g.counted) n
     WHERE h.entry_id = n.entry_id AND h.operation_id = n.operation_id
    RETURNING h.entry_id, h.line_id, h.kind
  ), lost AS (
    SELECT g.operation_id, g.table_id, count(*) AS changes,
           count(*) FILTER (WHERE g.is_lost AND g.kind IN ('created', 'discarded')) AS created,
           count(*) FILTER (WHERE g.is_lost AND g.kind = 'changed') AS changed,
           count(*) FILTER (WHERE g.is_lost AND g.kind IN ('deleted', 'discarded')) AS deleted,
           count(*) FILTER (WHERE g.is_lost AND g.kind = 'restored') AS restored
      FROM (SELECT x.*, x.counted AND NOT EXISTS (SELECT 1 FROM heir h WHERE (h.entry_id, h.line_id, h.kind)
                                                                             = (x.entry_id, x.line_id, x.kind)) AS is_lost
              FROM gone x) g
     GROUP BY g.operation_id, g.table_id
  )
  UPDATE app.base_history_part p
     SET changes = p.changes - l.changes, created = p.created - l.created, changed = p.changed - l.changed,
         deleted = p.deleted - l.deleted, restored = p.restored - l.restored
    FROM lost l
   -- Rather one of its own than one that others may wait for. Only the sums count.
   WHERE p.id = COALESCE(
     (SELECT x.id FROM app.base_history_part x
       WHERE x.operation_id = NULLIF(current_setting('buketz.operation', true), '')::uuid AND x.table_id = l.table_id
         AND x.transaction = pg_current_xact_id_if_assigned()),
     (SELECT min(x.id) FROM app.base_history_part x WHERE x.operation_id = l.operation_id AND x.table_id = l.table_id));
  RETURN NULL;
END;
$$;
CREATE TRIGGER base_history_change_uncounted AFTER DELETE ON app.base_history_change REFERENCING OLD TABLE AS gone
  FOR EACH STATEMENT EXECUTE FUNCTION app.uncount_base_history();

-- An account that is deleted leaves no name. That of the account itself is changed where it is.
CREATE FUNCTION app.forget_base_history_token() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE app.base_history_line l SET token_name = 'Gelöschtes Token' WHERE l.created_by = NEW.id AND l.token_name IS NOT NULL;
  RETURN NULL;
END;
$$;
CREATE TRIGGER base_history_account_deleted AFTER UPDATE OF deleted_at ON app.auth_user
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL) EXECUTE FUNCTION app.forget_base_history_token();

-- ------------------------------------------------------------------------------------- conversions

-- What app.begin_base_conversion begins is an operation of whoever does that. The worker goes on with it.
CREATE FUNCTION app.begin_base_history_conversion() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  former_operation CONSTANT text := COALESCE(current_setting('buketz.operation', true), '');
  former_kind      CONSTANT text := COALESCE(current_setting('buketz.operation_kind', true), '');
BEGIN
  INSERT INTO app.base_history_conversion (id, base_id, table_id, field_id, from_type, options)
  SELECT NEW.id, NEW.base_id, NEW.table_id, NEW.field_id, NEW.from_type,
         CASE WHEN NEW.from_type IN ('single_select', 'multi_select') THEN (
           SELECT jsonb_agg(o.one - 'active') FROM jsonb_array_elements(NEW.options) o (one)) END;
  PERFORM set_config('buketz.operation', NEW.id::text, true), set_config('buketz.operation_kind', 'conversion', true);
  INSERT INTO app.base_history_part
    (line_id, operation_id, base_id, table_id, changes, created, changed, deleted, restored, fields)
  VALUES (app.line_of_base_operation(NEW.base_id, NEW.table_id, false, true), NEW.id, NEW.base_id, NEW.table_id, 0, 0, 0, 0, 0, '{}');
  PERFORM set_config('buketz.operation', former_operation, true), set_config('buketz.operation_kind', former_kind, true);
  RETURN NULL;
END;
$$;
CREATE TRIGGER base_conversion_history AFTER INSERT ON app.base_conversion
  FOR EACH ROW EXECUTE FUNCTION app.begin_base_history_conversion();
-- Those that run already.
INSERT INTO app.base_history_conversion (id, base_id, table_id, field_id, from_type, options)
SELECT c.id, c.base_id, c.table_id, c.field_id, c.from_type,
       CASE WHEN c.from_type IN ('single_select', 'multi_select') THEN (
         SELECT jsonb_agg(o.one - 'active') FROM jsonb_array_elements(c.options) o (one)) END
  FROM app.base_conversion c;

-- As before (V202612242000), and names the conversion as the operation.
CREATE OR REPLACE FUNCTION app.keep_base_conversion(f uuid, results jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  running app.base_conversion;
  unindexed uuid[];
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker converts values' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE app.base_conversion c
     SET done = c.done + jsonb_array_length(results), blocked = false,
         emptied = c.emptied + (SELECT count(*) FROM jsonb_array_elements(results) x (entry) WHERE x.entry -> 'value' = 'null')
   WHERE c.field_id = f RETURNING c.* INTO STRICT running;
  IF running.emptied > running.may_empty THEN
    RAISE EXCEPTION 'more values would be lost than confirmed' USING ERRCODE = 'check_violation';
  END IF;
  -- The trigger takes only what changes in an entry that is not deleted.
  unindexed := ARRAY(SELECT e.id FROM jsonb_array_elements(results) x (entry)
                       JOIN app.base_entry_with_trash e ON e.id = (x.entry ->> 'id')::uuid
                      WHERE e.deleted_at IS NOT NULL OR e.doc -> f::text = x.entry -> 'value');
  PERFORM set_config('buketz.operation', running.id::text, true), set_config('buketz.operation_kind', 'conversion', true);
  UPDATE app.base_entry_with_trash e
     SET doc = CASE x.entry -> 'value' WHEN 'null' THEN e.doc - f::text
                    ELSE e.doc || jsonb_build_object(f, x.entry -> 'value') END,
         version = e.version + 1, updated_at = now(), updated_by = COALESCE(running.account_id, e.updated_by),
         changed = e.changed || jsonb_build_object(f, e.version + 1),
         converted = app.with_base_conversion(running.table_id, e.converted, ARRAY[running.id])
    FROM jsonb_array_elements(results) x (entry)
   WHERE e.id = (x.entry ->> 'id')::uuid AND e.table_id = running.table_id AND (e.converted @> ARRAY[running.id]) IS NOT TRUE;
  PERFORM set_config('buketz.operation', '', true), set_config('buketz.operation_kind', '', true);
  IF cardinality(unindexed) > 0 THEN
    PERFORM app.search_index('base_entry', unindexed);
  END IF;
END;
$$;

-- ------------------------------------------------------------------------------------- hearing of changes

-- What app.is_base_followed was before (V202612242006): whether a rule or a webhook wants to know of changes in the
-- table, or without one of any. Without them nobody needs the values of a new entry.
CREATE FUNCTION app.is_base_watched(t uuid, quiet text) RETURNS boolean
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.automation r
                  WHERE r.table_id IS NOT NULL AND (t IS NULL OR r.table_id = t) AND r.paused_at IS NULL
                    AND (r.trigger_type = 'entry.date_reached'
                      OR quiet IS NULL AND r.trigger_type <> 'entry.button_pressed'))
      OR quiet IS DISTINCT FROM 'import' AND app.acting_account() IS NOT NULL AND app.has_entry_webhook(t)
$$;
CREATE OR REPLACE FUNCTION app.is_base_followed(t uuid, quiet text) RETURNS boolean
  LANGUAGE sql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.is_base_history_kept() OR app.is_base_watched(t, quiet)
$$;

-- As before (V202612242006), and everything goes into the history. A change that is quiet by the word history is for
-- that alone: a description, a file attached to the entry itself, and what is converted in the trash.
CREATE OR REPLACE FUNCTION app.follow_base_changes(changes app.base_change[]) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  told uuid[];
BEGIN
  IF app.is_base_history_kept() THEN
    PERFORM app.keep_base_history(changes);
  END IF;
  changes := ARRAY(SELECT c::app.base_change FROM unnest(changes) c WHERE c.quiet IS DISTINCT FROM 'history');
  IF NOT EXISTS (SELECT 1 FROM (SELECT DISTINCT c.table_id FROM unnest(changes) c OFFSET 0) d
                  WHERE app.is_base_watched(d.table_id, app.quiet_change())) THEN
    RETURN;
  END IF;

  WITH rule AS MATERIALIZED (
    SELECT r.* FROM app.automation r
     WHERE r.table_id IN (SELECT c.table_id FROM unnest(changes) c) AND r.paused_at IS NULL
       AND NOT app.is_automation_at_rest(r)
  )
  INSERT INTO app.automation_run (automation_id, workspace_id, object_type, object_id, occasion, happened_at)
  SELECT r.id, r.workspace_id, 'base_entry', c.entry_id, 'event:' || c.id, c.happened_at
    FROM unnest(changes) WITH ORDINALITY c JOIN rule r ON r.table_id = c.table_id
   WHERE c.quiet IS NULL
     AND CASE WHEN r.trigger_type = 'entry.created' THEN c.kind = 'created'
              WHEN r.trigger_type IN ('entry.field_changed', 'entry.choice_changed') THEN
                c.kind = 'changed' AND NOT c.is_new AND (c.before ? r.trigger_field OR c.after ? r.trigger_field)
                AND app.is_base_automation_value(r.trigger_comparison, r.trigger_value,
                                                 c.before -> r.trigger_field, c.after -> r.trigger_field)
              ELSE false END
   ORDER BY c.ordinality, r.id;

  -- Days that are over when an import brings them count as done, or they would be due with the next minute. One
  -- that a rule sets counts as done even before it comes: rules set off no rules.
  INSERT INTO app.automation_run
    (automation_id, workspace_id, object_type, object_id, occasion, happened_at, status, reason, finished_at)
  SELECT r.id, r.workspace_id, 'base_entry', c.entry_id, 'day:' || d.day, d.reached, 'canceled', c.quiet, now()
    FROM unnest(changes) c
    JOIN app.automation r ON r.table_id = c.table_id AND r.paused_at IS NULL AND r.trigger_type = 'entry.date_reached'
    JOIN app.base b ON b.id = r.place_id
   CROSS JOIN LATERAL (
     SELECT v.day, v.day::date::timestamp AT TIME ZONE app.zone_or_default(b.time_zone) AS reached
       FROM (SELECT c.after ->> r.trigger_field AS day) v WHERE v.day ~ '^\d{4}-\d{2}-\d{2}$') d
   WHERE c.quiet IS NOT NULL AND d.reached > now() - interval '3 days'
     AND (c.quiet = 'automation' OR d.reached > r.active_since AND d.reached <= now())
  ON CONFLICT (automation_id, object_id, occasion) DO NOTHING;

  DELETE FROM app.automation_run w
   USING unnest(changes) c JOIN app.automation r ON r.table_id = c.table_id
   WHERE c.kind = 'withdrawn' AND w.automation_id = r.id AND w.object_id = c.entry_id;

  IF app.acting_account() IS NULL OR current_setting('buketz.webhooks', true) = 'off' THEN
    RETURN;
  END IF;
  told := ARRAY(SELECT d.table_id FROM (SELECT DISTINCT c.table_id FROM unnest(changes) c OFFSET 0) d
                 WHERE app.has_entry_webhook(d.table_id));
  IF cardinality(told) > 0 THEN
    INSERT INTO app.base_webhook_change (change, is_first)
    SELECT c.one, c.n = 1 AND COALESCE(current_setting('buketz.entry_events', true), '') = ''
      FROM (SELECT x::app.base_change AS one, row_number() OVER () AS n
              FROM unnest(changes) x WHERE x.table_id = ANY (told)) c
     ORDER BY c.n;
    PERFORM set_config('buketz.entry_events', 'collected', true);
  END IF;
END;
$$;

-- As before (V202612242002), but the values of new entries and the results of formulas are read only for a rule or a
-- webhook, and what changes in the trash is told to the history.
CREATE OR REPLACE FUNCTION app.tell_base_entries() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  quiet    CONSTANT text := app.quiet_change();
  followed uuid[];
  watched  boolean;
  changes  app.base_change[];
BEGIN
  IF NOT app.is_base_change_told(quiet) THEN
    RETURN NULL;
  END IF;
  followed := ARRAY(SELECT d.table_id FROM (SELECT DISTINCT c.table_id FROM changed c) d
                     WHERE app.is_base_followed(d.table_id, quiet));
  IF cardinality(followed) = 0 THEN
    RETURN NULL;
  END IF;
  watched := EXISTS (SELECT 1 FROM unnest(followed) f (id) WHERE app.is_base_watched(f.id, quiet));
  IF TG_OP = 'INSERT' THEN
    SELECT array_agg(ROW(gen_random_uuid(), 'created', c.workspace_id, c.base_id, c.table_id, c.id, '{}',
                         CASE WHEN watched THEN c.doc ELSE '{}' END, true, quiet,
                         clock_timestamp(), app.acting_account(), app.acting_token(),
                         NULLIF(current_setting('buketz.automation', true), '')::uuid, o.id)::app.base_change)
      INTO changes
      FROM changed c CROSS JOIN (SELECT app.current_operation() AS id) o
     WHERE c.table_id = ANY (followed) AND c.deleted_at IS NULL;
  ELSIF TG_OP = 'DELETE' THEN
    -- Creating an entry takes it back when one of its links is refused.
    SELECT array_agg(ROW(gen_random_uuid(), 'withdrawn', c.workspace_id, c.base_id, c.table_id, c.id, '{}', '{}', true, quiet,
                         clock_timestamp(), app.acting_account(), app.acting_token(),
                         NULLIF(current_setting('buketz.automation', true), '')::uuid, o.id)::app.base_change)
      INTO changes
      FROM changed c CROSS JOIN (SELECT app.current_operation() AS id) o
     WHERE c.table_id = ANY (followed) AND c.created_at = now() AND app.acting_account() IS NOT NULL;
  ELSE
    -- Planned anew each time, see app.search_base_entries_changed.
    EXECUTE $sql$
      WITH pair AS MATERIALIZED (
        SELECT n.workspace_id, n.base_id, n.table_id, n.id, o.doc AS old_doc, n.doc AS new_doc,
               CASE WHEN (n.deleted_at IS NULL) = (o.deleted_at IS NULL) THEN 'changed'
                    WHEN n.deleted_at IS NOT NULL THEN 'deleted' ELSE 'restored' END AS kind,
               n.deleted_at IS NOT NULL AND o.deleted_at IS NOT NULL AS is_trashed,
               -- Somebody created it, and these are its first results.
               n.formula_revision > 0 AND o.formula_revision = 0 AND o.results_before = 0 AS is_first,
               o.formula_revision < n.formula_revision
                 AND (o.formula_revision > 0 OR COALESCE(o.results_before NOT IN (0, n.formula_revision), true)) AS is_calculated
          FROM changed n JOIN before o ON o.id = n.id
         WHERE n.table_id = ANY ($1)
           -- Only the results of formulas raise it.
           AND ($3 OR n.formula_revision <= o.formula_revision)
           AND ((n.deleted_at IS NULL) <> (o.deleted_at IS NULL) OR o.doc <> n.doc)
      )
      SELECT array_agg(ROW(gen_random_uuid(), p.kind, p.workspace_id, p.base_id, p.table_id, p.id,
                           COALESCE(d.before, '{}'), COALESCE(d.after, '{}'), COALESCE(p.is_first, false),
                           CASE WHEN p.is_trashed THEN 'history'
                                ELSE COALESCE($2, CASE WHEN p.is_calculated THEN 'calculated' END) END,
                           clock_timestamp(), app.acting_account(), app.acting_token(),
                           NULLIF(current_setting('buketz.automation', true), '')::uuid, o.id)::app.base_change)
        FROM pair p CROSS JOIN (SELECT app.current_operation() AS id) o
       CROSS JOIN LATERAL (
         SELECT jsonb_object_agg(k.key, p.old_doc -> k.key) FILTER (WHERE p.old_doc ? k.key) AS before,
                jsonb_object_agg(k.key, p.new_doc -> k.key) FILTER (WHERE p.new_doc ? k.key) AS after
           FROM jsonb_object_keys(p.old_doc || p.new_doc) k (key)
          WHERE p.kind = 'changed' AND p.old_doc -> k.key IS DISTINCT FROM p.new_doc -> k.key) d
    $sql$ INTO changes USING followed, quiet, watched;
  END IF;
  IF changes IS NOT NULL THEN
    PERFORM app.follow_base_changes(changes);
  END IF;
  RETURN NULL;
END;
$$;

-- As before (V202612242301), and tells the history of files attached to the entry itself, under files.
CREATE OR REPLACE FUNCTION app.tell_base_entry_lists() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  quiet    CONSTANT text := app.quiet_change();
  -- By table, entry and field what came or went there.
  listed   jsonb;
  followed uuid[];
  changes  app.base_change[];
BEGIN
  IF NOT app.is_base_change_told(quiet) THEN
    RETURN NULL;
  END IF;
  IF TG_TABLE_NAME = 'base_entry_file' THEN
    listed := (SELECT jsonb_agg(jsonb_build_array(e.table_id, c.entry_id, COALESCE(c.field_id::text, 'files'), c.file_id))
                 FROM changed c
                CROSS JOIN LATERAL (SELECT x.table_id FROM app.base_entry x WHERE x.id = c.entry_id OFFSET 0) e);
  ELSE
    listed := (
      SELECT jsonb_agg(jsonb_build_array(e.table_id, e.entry_id, e.field_id, e.target_id))
        FROM changed c
        JOIN app.base_link_with_trash k ON k.field_id = c.field_id
       CROSS JOIN LATERAL (VALUES (k.table_id, c.entry_id, c.field_id, c.target_id, c.base_id, c.target_base_id),
                                  (k.target_table_id, c.target_entry_id, k.target_field_id, c.entry_id, c.target_base_id, c.base_id))
             e (table_id, entry_id, field_id, target_id, base_id, other_base_id)
       WHERE NOT c.entry_gone AND NOT c.target_gone AND e.field_id IS NOT NULL
         AND NOT app.is_private_elsewhere(e.other_base_id, e.base_id));
  END IF;
  followed := ARRAY(SELECT d.table_id FROM (SELECT DISTINCT (x.one ->> 0)::uuid AS table_id
                                              FROM jsonb_array_elements(listed) x (one)) d
                     WHERE app.is_base_followed(d.table_id, quiet));
  IF cardinality(followed) = 0 THEN
    RETURN NULL;
  END IF;
  SELECT array_agg(ROW(gen_random_uuid(), 'changed', e.workspace_id, e.base_id, e.table_id, e.id,
                       CASE TG_OP WHEN 'DELETE' THEN l.ids ELSE '{}' END, CASE TG_OP WHEN 'DELETE' THEN '{}' ELSE l.ids END,
                       e.created_at = now(), CASE WHEN l.ids ? 'files' THEN 'history' ELSE quiet END,
                       clock_timestamp(), app.acting_account(), app.acting_token(),
                       NULLIF(current_setting('buketz.automation', true), '')::uuid, o.id)::app.base_change)
    INTO changes
    FROM (SELECT f.entry_id, jsonb_object_agg(f.field_id, f.ids) AS ids
            FROM (SELECT (x.one ->> 1)::uuid AS entry_id, x.one ->> 2 AS field_id, jsonb_agg(x.one -> 3) AS ids
                    FROM jsonb_array_elements(listed) x (one)
                   WHERE (x.one ->> 0)::uuid = ANY (followed) GROUP BY 1, 2) f
           GROUP BY f.entry_id) l
   -- Entry by entry, because during an import nobody knows yet how many there are.
   CROSS JOIN LATERAL (
     SELECT x.id, x.workspace_id, x.base_id, x.table_id, x.created_at FROM app.base_entry x WHERE x.id = l.entry_id OFFSET 0) e
   CROSS JOIN (SELECT app.current_operation() AS id) o;
  IF changes IS NOT NULL THEN
    PERFORM app.follow_base_changes(changes);
  END IF;
  RETURN NULL;
END;
$$;

-- Tells the history of a description, but not of that of an entry that the same transaction has created.
CREATE FUNCTION app.tell_base_entry_descriptions() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  changes app.base_change[];
BEGIN
  IF NOT app.is_base_history_kept() OR NOT app.is_base_change_told(app.quiet_change()) THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'INSERT' THEN
    changes := ARRAY(
      SELECT ROW(gen_random_uuid(), 'changed', e.workspace_id, e.base_id, e.table_id, e.id,
                 '{}', jsonb_build_object('description', c.text), false, 'history', clock_timestamp(),
                 app.acting_account(), app.acting_token(), NULLIF(current_setting('buketz.automation', true), '')::uuid,
                 o.id)::app.base_change
        FROM changed c
       CROSS JOIN LATERAL (
         SELECT x.id, x.workspace_id, x.base_id, x.table_id, x.created_at FROM app.base_entry x WHERE x.id = c.entry_id OFFSET 0) e
       CROSS JOIN (SELECT app.current_operation() AS id) o
       WHERE c.text <> '' AND e.created_at <> now());
  ELSE
    changes := ARRAY(
      SELECT ROW(gen_random_uuid(), 'changed', e.workspace_id, e.base_id, e.table_id, e.id,
                 CASE b.text WHEN '' THEN '{}' ELSE jsonb_build_object('description', b.text) END,
                 CASE c.text WHEN '' THEN '{}' ELSE jsonb_build_object('description', c.text) END, false, 'history', clock_timestamp(),
                 app.acting_account(), app.acting_token(), NULLIF(current_setting('buketz.automation', true), '')::uuid,
                 o.id)::app.base_change
        FROM changed c JOIN before b ON b.entry_id = c.entry_id
       CROSS JOIN LATERAL (
         SELECT x.id, x.workspace_id, x.base_id, x.table_id, x.created_at FROM app.base_entry x WHERE x.id = c.entry_id OFFSET 0) e
       CROSS JOIN (SELECT app.current_operation() AS id) o
       WHERE c.text <> b.text AND e.created_at <> now());
  END IF;
  IF cardinality(changes) > 0 THEN
    PERFORM app.follow_base_changes(changes);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER base_entry_description_told_added AFTER INSERT ON app.base_entry_description REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.tell_base_entry_descriptions();
CREATE TRIGGER base_entry_description_told_changed AFTER UPDATE ON app.base_entry_description
  REFERENCING OLD TABLE AS before NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.tell_base_entry_descriptions();

REVOKE EXECUTE ON FUNCTION
  app.is_base_history_kept(), app.base_history_actor(), app.visible_base_line(uuid, uuid, uuid, boolean),
  app.line_of_base_operation(uuid, uuid, boolean, boolean), app.base_conversion_marks(uuid[]),
  app.keep_base_history(app.base_change[]),
  app.end_base_entry_history(), app.uncount_base_history(), app.forget_base_history_token(), app.begin_base_history_conversion(),
  app.is_base_watched(uuid, text), app.tell_base_entry_descriptions()
  FROM PUBLIC;
