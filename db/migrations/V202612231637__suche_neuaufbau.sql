-- The search index is renewed in steps while everybody goes on working. A migration that changes a
-- source or how a text is taken apart only asks for it, instead of doing it while nobody can write:
--
--   SELECT app.request_search_rebuild('task');   -- or without a kind for all of them
--
-- The worker then calls app.rebuild_search_step until nothing is left. Until its turn comes, every
-- object is found as it was. A new kind of object asks for its first entries in the same way, and
-- registers in app.search_kind.object_table where the ids of its objects are.
--
-- The triggers and the steps keep apart by an advisory lock on a share of the ids of a kind, because an
-- object without an entry has no row to lock. The triggers share it, a step takes it for itself, or
-- leaves at once if anybody holds it, so that nobody has to queue behind a waiting step.

ALTER TABLE app.search_kind ADD COLUMN object_table text; -- in app, with a primary key id
UPDATE app.search_kind SET object_table = CASE kind WHEN 'comment' THEN 'task_comment' ELSE kind END;
ALTER TABLE app.search_kind ALTER object_table SET NOT NULL;

-- The kinds that are being renewed, in the order of the ids.
CREATE TABLE app.search_rebuild (
  kind    text NOT NULL PRIMARY KEY REFERENCES app.search_kind (kind) ON DELETE CASCADE,
  last_id uuid -- done up to here, NULL at the beginning
);
ALTER TABLE app.search_rebuild ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.search_rebuild FROM buketz_app;

-- Starts over with a kind that is being renewed already. A step at the same time keeps its row locked,
-- so that this comes after it.
CREATE FUNCTION app.request_search_rebuild(of_kind text DEFAULT NULL) RETURNS void
  LANGUAGE sql
  SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO app.search_rebuild (kind)
    SELECT k.kind FROM app.search_kind k WHERE of_kind IS NULL
    UNION ALL
    -- An unknown one fails.
    SELECT of_kind WHERE of_kind IS NOT NULL
  ON CONFLICT (kind) DO UPDATE SET last_id = NULL
$$;

-- As before, but every word is looked up once and not wherever it occurs, and with anew also what
-- has not changed is taken apart again.
DROP FUNCTION app.search_entry_index(text, uuid[]);
CREATE FUNCTION app.search_entry_index(of_kind text, ids uuid[], anew boolean) RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  -- What the source of the kind does not have.
  more CONSTANT text := CASE of_kind
    WHEN 'page' THEN ', NULL::text AS meta'
    WHEN 'file' THEN ', NULL::uuid AS type_id'
    ELSE ', NULL::uuid AS type_id, NULL::integer[] AS starts, NULL::text[] AS headings, NULL::text AS meta' END;
BEGIN
  -- Whoever changes the same object at the same time through another table is done after this, and
  -- the next statement sees what it did.
  -- Planned anew each time: a plan for any ids would read all entries of the kind.
  EXECUTE 'SELECT 1 FROM app.search_entry e
    WHERE e.kind = $1 AND ($2 IS NULL OR e.object_id = ANY ($2))
    ORDER BY e.object_id FOR UPDATE' USING of_kind, ids;
  EXECUTE format($sql$
    WITH source AS MATERIALIZED (
      SELECT s.*, normalize(s.title, NFC) AS new_title, normalize(left(s.body, 100000), NFC) AS new_body%s
        FROM app.%I($2) s
       WHERE cardinality(s.place_ids) > 0
         -- While a workspace is being deleted, the rows of its tables go one after the other.
         AND EXISTS (SELECT 1 FROM app.workspace w WHERE w.id = s.workspace_id)
    ), made AS MATERIALIZED (
      SELECT s.*, same.kept, n.*
        FROM source s
        LEFT JOIN app.search_entry o ON o.kind = $1 AND o.object_id = s.object_id
       CROSS JOIN LATERAL (
         SELECT (NOT $3 AND o.title = s.new_title AND o.body = s.new_body AND o.place_id = s.place_ids[1]
                 AND o.more_place_ids IS NOT DISTINCT FROM NULLIF(s.place_ids[2:], '{}')) IS TRUE AS kept
         OFFSET 0) same
       -- Taken apart only if something of it is new.
       CROSS JOIN LATERAL (
         SELECT o.title_words, o.words, NULL AS plain WHERE same.kept
         UNION ALL
         SELECT v.title_words,
                v.title_words
                  || CASE WHEN s.meta IS NULL THEN app.search_vector(c.body)
                       ELSE strip(app.search_vector(c.body))
                         || app.search_vector(app.search_clean(s.meta || ' ' || s.meta)) END
                  || array_to_tsvector(ARRAY(SELECT 'ꞌꞌ' || x FROM unnest(s.workspace_id || s.place_ids) x)),
                ' ' || c.title || ' | ' || c.body || ' '
           FROM (SELECT app.search_clean(s.new_title) AS title, app.search_clean(s.new_body) AS body
                 OFFSET 0) c
          CROSS JOIN LATERAL (SELECT app.search_vector(c.title) AS title_words OFFSET 0) v
          WHERE NOT same.kept
       ) n
    ), gone AS (
      DELETE FROM app.search_entry e
       WHERE e.kind = $1 AND ($2 IS NULL OR e.object_id = ANY ($2))
         AND NOT EXISTS (SELECT 1 FROM source s WHERE s.object_id = e.object_id)
    ), entries AS (
      INSERT INTO app.search_entry
        (kind, object_id, workspace_id, place_id, more_place_ids, parent_kind, parent_id, title, body,
         person_id, token_name, is_open, changed_at, status_id, label_ids, archived, title_words, words,
         type_id)
      SELECT $1, m.object_id, m.workspace_id, m.place_ids[1], NULLIF(m.place_ids[2:], '{}'),
             m.parent_kind, m.parent_id, m.new_title, m.new_body, m.person_id, m.token_name, m.is_open,
             m.changed_at, m.status_id, m.label_ids, m.archived, m.title_words, m.words,
             m.type_id
        FROM made m
      ON CONFLICT (kind, object_id) DO UPDATE SET
        place_id = EXCLUDED.place_id, more_place_ids = EXCLUDED.more_place_ids,
        parent_kind = EXCLUDED.parent_kind, parent_id = EXCLUDED.parent_id,
        title = EXCLUDED.title, body = EXCLUDED.body, person_id = EXCLUDED.person_id,
        token_name = EXCLUDED.token_name, is_open = EXCLUDED.is_open, changed_at = EXCLUDED.changed_at,
        status_id = EXCLUDED.status_id, label_ids = EXCLUDED.label_ids, archived = EXCLUDED.archived,
        title_words = EXCLUDED.title_words, words = EXCLUDED.words,
        type_id = EXCLUDED.type_id
    ), plains AS (
      INSERT INTO app.search_plain (kind, object_id, plain)
      SELECT $1, m.object_id, m.plain FROM made m WHERE NOT m.kept
      ON CONFLICT (kind, object_id) DO UPDATE SET plain = EXCLUDED.plain
    ), sections AS (
      INSERT INTO app.search_section (kind, object_id, starts, headings)
      SELECT $1, m.object_id, m.starts, m.headings FROM made m WHERE m.starts IS NOT NULL
      ON CONFLICT (kind, object_id) DO UPDATE SET starts = EXCLUDED.starts, headings = EXCLUDED.headings
    ), held AS (
      SELECT DISTINCT m.workspace_id, w.word
        FROM made m, unnest(string_to_array(m.plain, ' ')) w (word)
       WHERE NOT m.kept AND w.word NOT IN ('', '|')
    )
    INSERT INTO app.search_word (workspace_id, word)
    SELECT h.workspace_id, h.word FROM held h
     -- One by one through the index: the planner expects far more words and would read all of them.
     WHERE NOT EXISTS (SELECT 1 FROM app.search_word x
                        WHERE x.workspace_id = h.workspace_id AND x.word = h.word OFFSET 0)
  $sql$, more, 'search_source_' || of_kind) USING of_kind, ids, anew;
END;
$$;

-- As before, with the same change for the words.
CREATE OR REPLACE FUNCTION app.search_trash_index(of_kind text, ids uuid[]) RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.search_kind k WHERE k.kind = of_kind AND k.has_trash) THEN
    RETURN;
  END IF;
  -- For the same reason as in app.search_entry_index.
  EXECUTE 'SELECT 1 FROM app.search_trash_entry e
    WHERE e.kind = $1 AND ($2 IS NULL OR e.object_id = ANY ($2))
    ORDER BY e.object_id FOR UPDATE' USING of_kind, ids;
  EXECUTE format($sql$
    WITH source AS MATERIALIZED (
      SELECT s.*, normalize(s.title, NFC) AS new_title, normalize(left(s.body, 100000), NFC) AS new_body
        FROM app.%I($2) s
       WHERE cardinality(s.place_ids) > 0
         AND EXISTS (SELECT 1 FROM app.workspace w WHERE w.id = s.workspace_id)
    ), gone AS (
      DELETE FROM app.search_trash_entry e
       WHERE e.kind = $1 AND ($2 IS NULL OR e.object_id = ANY ($2))
         AND NOT EXISTS (SELECT 1 FROM source s WHERE s.object_id = e.object_id)
    ), entries AS (
      INSERT INTO app.search_trash_entry
        (kind, object_id, workspace_id, place_id, more_place_ids, deleted_at, deleted_by, deleted_token_name,
         deleted_with, version, status_id, label_ids, type_id, title, body, title_words, words, plain)
      SELECT $1, s.object_id, s.workspace_id, s.place_ids[1], NULLIF(s.place_ids[2:], '{}'), s.deleted_at,
             s.deleted_by, s.deleted_token_name, s.deleted_with, s.version, s.status_id, s.label_ids, s.type_id,
             s.new_title, s.new_body, v.title_words, v.title_words || app.search_vector(c.body),
             ' ' || c.title || ' | ' || c.body || ' '
        FROM source s
       CROSS JOIN LATERAL (
         SELECT app.search_clean(s.new_title) AS title, app.search_clean(s.new_body) AS body OFFSET 0) c
       CROSS JOIN LATERAL (SELECT app.search_vector(c.title) AS title_words OFFSET 0) v
      ON CONFLICT (kind, object_id) DO UPDATE SET
        place_id = EXCLUDED.place_id, more_place_ids = EXCLUDED.more_place_ids,
        deleted_at = EXCLUDED.deleted_at, deleted_by = EXCLUDED.deleted_by,
        deleted_token_name = EXCLUDED.deleted_token_name, deleted_with = EXCLUDED.deleted_with,
        version = EXCLUDED.version, status_id = EXCLUDED.status_id, label_ids = EXCLUDED.label_ids,
        type_id = EXCLUDED.type_id, title = EXCLUDED.title, body = EXCLUDED.body,
        title_words = EXCLUDED.title_words, words = EXCLUDED.words, plain = EXCLUDED.plain
      RETURNING workspace_id, plain
    ), held AS (
      SELECT DISTINCT e.workspace_id, w.word
        FROM entries e, unnest(string_to_array(e.plain, ' ')) w (word)
       WHERE w.word NOT IN ('', '|')
    )
    INSERT INTO app.search_word (workspace_id, word)
    SELECT h.workspace_id, h.word FROM held h
     WHERE NOT EXISTS (SELECT 1 FROM app.search_word x
                        WHERE x.workspace_id = h.workspace_id AND x.word = h.word OFFSET 0)
  $sql$, 'search_trash_source_' || of_kind) USING of_kind, ids;
END;
$$;

-- What the triggers call. As before, but never at the same time as a step for the same objects: one that
-- was there first has committed when the lock is granted, and the statements below see what it wrote.
CREATE OR REPLACE FUNCTION app.search_index(of_kind text, ids uuid[]) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  -- The ids of a kind are in 64 shares, by their first six bits.
  PERFORM pg_advisory_xact_lock_shared(hashtext('search ' || of_kind), n)
     FROM generate_series(0, 63) n
    WHERE ids IS NULL OR n = ANY (ARRAY(SELECT get_byte(uuid_send(x), 0) / 4 FROM unnest(ids) x));
  PERFORM app.search_entry_index(of_kind, ids, false);
  PERFORM app.search_trash_index(of_kind, ids);
END;
$$;

-- Renews the entries of the next few objects of a kind that is asked for, and takes those away whose
-- object is gone. Returns the kind, or NULL if there is nothing to do or it is not possible now. For the
-- worker, which calls it again and again, each time in a transaction of its own.
CREATE FUNCTION app.rebuild_search_step() RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET jit = off
  -- For the locks of rows and tables, since others may wait for this step by then. Shorter than
  -- deadlock_timeout, so that a deadlock never ends the change of somebody else.
  SET lock_timeout = '200ms'
AS $$
DECLARE
  -- What a step takes on: so many characters, of which every object counts 1000 more, but at least
  -- one object. Nobody may wait longer than a second for it, also on a slow machine.
  max_size CONSTANT integer := 40000;
  run      record;
  sources  text;
  ids      uuid[];
  batch    uuid[];
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker renews the index' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Any of them, so that one that cannot go on does not hold up the others.
  SELECT r.kind, r.last_id, k.object_table, k.has_trash INTO run
    FROM app.search_rebuild r JOIN app.search_kind k ON k.kind = r.kind
   ORDER BY random() LIMIT 1 FOR UPDATE OF r SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  EXECUTE format($sql$
    SELECT ARRAY(
      SELECT x.id FROM (
        (SELECT o.id FROM app.%I o WHERE $2 IS NULL OR o.id > $2 ORDER BY o.id LIMIT $3)
        UNION
        (SELECT e.object_id FROM app.search_entry e
          WHERE e.kind = $1 AND ($2 IS NULL OR e.object_id > $2) ORDER BY e.object_id LIMIT $3)
        UNION
        (SELECT e.object_id FROM app.search_trash_entry e
          WHERE e.kind = $1 AND ($2 IS NULL OR e.object_id > $2) ORDER BY e.object_id LIMIT $3)) x (id)
       ORDER BY x.id LIMIT $3)
  $sql$, run.object_table) INTO ids USING run.kind, run.last_id, max_size / 1000;
  IF cardinality(ids) = 0 THEN
    DELETE FROM app.search_rebuild r WHERE r.kind = run.kind;
    RETURN run.kind;
  END IF;

  sources := format('SELECT s.object_id, length(s.body) AS size FROM app.%I($1) s', 'search_source_' || run.kind);
  IF run.has_trash THEN
    sources := sources || format(' UNION ALL SELECT s.object_id, length(s.body) FROM app.%I($1) s',
                                 'search_trash_source_' || run.kind);
  END IF;
  EXECUTE format($sql$
    SELECT array_agg(x.id ORDER BY x.id)
      FROM (SELECT i.id, row_number() OVER (ORDER BY i.id) AS n,
                   sum(1000 + coalesce(t.size, 0)) OVER (ORDER BY i.id) AS total
              FROM unnest($1) i (id) LEFT JOIN (%s) t ON t.object_id = i.id) x
     WHERE x.n = 1 OR x.total <= $2
  $sql$, sources) INTO batch USING ids, max_size;

  -- As in app.search_index. Whoever held one of them has committed, and the statements below see it.
  IF EXISTS (
    SELECT 1 FROM (SELECT DISTINCT get_byte(uuid_send(x), 0) / 4 AS n FROM unnest(batch) x) s
     WHERE NOT pg_try_advisory_xact_lock(hashtext('search ' || run.kind), s.n)) THEN
    RETURN NULL;
  END IF;
  PERFORM app.search_entry_index(run.kind, batch, true);
  PERFORM app.search_trash_index(run.kind, batch);
  UPDATE app.search_rebuild r SET last_id = batch[cardinality(batch)] WHERE r.kind = run.kind;
  RETURN run.kind;
END;
$$;

REVOKE EXECUTE ON FUNCTION app.request_search_rebuild(text), app.search_entry_index(text, uuid[], boolean),
  app.rebuild_search_step() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.rebuild_search_step() TO buketz_app;
