-- The same results as before, but what has no source any more is found without comparing every entry with every other
-- one, which the planner chose while its statistics knew only few of them.

CREATE OR REPLACE FUNCTION app.search_entry_index(of_kind text, ids uuid[], anew boolean) RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  -- What the source of the kind does not have.
  more CONSTANT text := CASE
    WHEN of_kind IN ('page', 'shared_page') THEN ', NULL::text AS meta'
    WHEN of_kind = 'file' THEN ', NULL::uuid AS type_id'
    WHEN of_kind = 'base_entry' THEN ', NULL::uuid AS type_id, NULL::text AS meta'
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
        -- One by one through the index: as long as the statistics do not know the kind, the planner expects
        -- none of it and would read all of them for every call.
        LEFT JOIN LATERAL (
          SELECT x.title, x.body, x.place_id, x.more_place_ids, x.title_words, x.words FROM app.search_entry x
           WHERE x.kind = $1 AND x.object_id = s.object_id OFFSET 0) o ON true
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
       -- EXCEPT, as NOT EXISTS could become a nested loop over the whole source.
       WHERE e.kind = $1 AND e.object_id = ANY (ARRAY(
         SELECT x.object_id FROM app.search_entry x WHERE x.kind = $1 AND ($2 IS NULL OR x.object_id = ANY ($2))
         EXCEPT SELECT s.object_id FROM source s))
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
     -- BETWEEN keeps it off the trigram index, which can only do =.
     WHERE NOT EXISTS (SELECT 1 FROM app.search_word x
                        WHERE x.workspace_id = h.workspace_id AND x.word BETWEEN h.word AND h.word OFFSET 0)
  $sql$, more, 'search_source_' || of_kind) USING of_kind, ids, anew;
END;
$$;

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
       -- For the same reason as in app.search_entry_index.
       WHERE e.kind = $1 AND e.object_id = ANY (ARRAY(
         SELECT x.object_id FROM app.search_trash_entry x WHERE x.kind = $1 AND ($2 IS NULL OR x.object_id = ANY ($2))
         EXCEPT SELECT s.object_id FROM source s))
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
                        WHERE x.workspace_id = h.workspace_id AND x.word BETWEEN h.word AND h.word OFFSET 0)
  $sql$, 'search_trash_source_' || of_kind) USING of_kind, ids;
END;
$$;
