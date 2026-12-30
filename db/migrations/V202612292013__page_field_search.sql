-- The search finds a page by the values of its custom fields as well: by texts, numbers and dates, by the names of
-- options and of people. They follow the text of the page in its entry.
--
-- Whoever only has a share of the page does not see the values, and so must not find it by them. A page with values
-- has a second entry for them without the values, of the kind shared_page, which app.search tells as a page. Its place
-- is the page itself, so that it belongs to no place that anybody sees.
--
-- No page had a value before the version of the app that also brings this, so nothing is indexed anew.

-- NULL without any. A checkbox says nothing.
CREATE FUNCTION app.search_page_values(page uuid) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT string_agg(l.text, E'\n' ORDER BY lower(l.name), l.id)
    FROM (
      SELECT f.id, f.name, normalize(CASE v.type
               WHEN 'text' THEN v.text_value
               WHEN 'single_select' THEN (SELECT o.name FROM app.field_option o WHERE o.id = v.option_id)
               WHEN 'multi_select' THEN (
                 SELECT string_agg(o.name, ', ' ORDER BY o.position, o.id)
                   FROM app.field_option o WHERE o.definition_id = v.definition_id AND o.id = ANY (v.option_ids))
               WHEN 'person' THEN (SELECT u.name FROM app.auth_user u WHERE u.id = v.account_id)
               -- As in the entry of a base: the search takes both signs for the end of a word.
               WHEN 'number' THEN replace(app.field_value_json(v) #>> '{}', '.', ',')
               WHEN 'date' THEN to_char(v.date_value, 'DD.MM.YYYY') END, NFC) AS text
        FROM app.field_value v JOIN app.field_definition f ON f.id = v.definition_id
       WHERE v.page_id = page) l
   WHERE l.text <> ''
$$;

-- The text of a page with its values as the last part, under the heading ':values', which no block has as its id. A
-- text that is too long for the index makes room for them.
CREATE FUNCTION app.search_page_body(page uuid, content jsonb, OUT body text, OUT starts integer[], OUT headings text[])
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  max_length CONSTANT integer := 100000; -- as in app.search_entry_index
  shown text;
  start integer;
  n     integer;
BEGIN
  SELECT t.body, t.starts, t.headings INTO body, starts, headings FROM app.search_page_text(content) t;
  body := coalesce(body, '');
  starts := coalesce(starts, '{}');
  headings := coalesce(headings, '{}');
  -- Most pages have none.
  IF EXISTS (SELECT 1 FROM app.field_value v WHERE v.page_id = page) THEN
    shown := left(app.search_page_values(page), max_length / 2);
  END IF;
  IF shown IS NULL THEN
    RETURN;
  END IF;
  body := left(body, max_length - length(shown) - 1);
  start := CASE body WHEN '' THEN 1 ELSE length(body) + 2 END;
  n := (SELECT count(*) FROM unnest(starts) s WHERE s < start);
  body := concat_ws(E'\n', NULLIF(body, ''), shown);
  starts := starts[:n] || start;
  headings := headings[:n] || ':values'::text;
END;
$$;

-- As before, with the values.
CREATE OR REPLACE FUNCTION app.search_source_page(ids uuid[]) RETURNS TABLE (
    object_id uuid, workspace_id uuid, place_ids uuid[], parent_kind text, parent_id uuid, title text, body text,
    person_id uuid, token_name text, is_open boolean, changed_at timestamptz, status_id uuid, label_ids uuid[],
    archived boolean, type_id uuid, starts integer[], headings text[])
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p.id, p.workspace_id, ARRAY[p.place_id], NULL, NULL::uuid, p.title, t.body,
         last.created_by, (SELECT a.name FROM app.api_token a WHERE a.id = last.created_by_token),
         false, last.created_at, NULL::uuid,
         ARRAY(SELECT l.label_id FROM app.page_label l WHERE l.page_id = p.id ORDER BY 1), false,
         p.type_id, t.starts, t.headings
    FROM app.page p
    LEFT JOIN app.page_content c ON c.page_id = p.id
   CROSS JOIN LATERAL app.search_page_body(p.id, c.content) t
   CROSS JOIN LATERAL (
     SELECT x.created_at, x.created_by, x.created_by_token FROM (
       (SELECT 1 AS n, g.created_at, g.created_by, g.created_by_token FROM app.page_change g
         WHERE g.page_id = p.id AND g.revision <= c.revision ORDER BY g.revision DESC LIMIT 1)
       UNION ALL
       SELECT 2, v.created_at, v.created_by, v.created_by_token FROM app.page_version v
        WHERE v.page_id = p.id AND v.number = p.title_version
       UNION ALL
       -- A new page is there a moment before its first version.
       SELECT 3, p.created_at, p.created_by, p.created_by_token) x
     ORDER BY x.created_at DESC, x.n LIMIT 1) last
   -- The trash holds the pages below a deleted one as well.
   WHERE p.deleted_at IS NULL AND (ids IS NULL OR p.id = ANY (ids))
$$;

-- As before, with the values. Nobody finds what is in the trash through a share.
CREATE OR REPLACE FUNCTION app.search_trash_source_page(ids uuid[]) RETURNS SETOF app.search_trash_source
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p.id, p.workspace_id, ARRAY[p.place_id], p.title, t.body, NULL::uuid,
         ARRAY(SELECT l.label_id FROM app.page_label l WHERE l.page_id = p.id ORDER BY 1),
         p.type_id, p.deleted_at, p.deleted_by, p.deleted_token_name, p.deleted_with, p.version
    FROM app.page p
    LEFT JOIN app.page_content c ON c.page_id = p.id
   CROSS JOIN LATERAL app.search_page_body(p.id, c.content) t
   WHERE p.deleted_at IS NOT NULL AND (ids IS NULL OR p.id = ANY (ids))
$$;

INSERT INTO app.search_kind (kind, object_table) VALUES ('shared_page', 'page');

-- Tells nothing of who worked on the page, and nothing that depends on its place.
CREATE FUNCTION app.search_source_shared_page(ids uuid[]) RETURNS TABLE (
    object_id uuid, workspace_id uuid, place_ids uuid[], parent_kind text, parent_id uuid, title text, body text,
    person_id uuid, token_name text, is_open boolean, changed_at timestamptz, status_id uuid, label_ids uuid[],
    archived boolean, type_id uuid, starts integer[], headings text[])
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT s.object_id, s.workspace_id, ARRAY[s.object_id], NULL, NULL::uuid, s.title,
         CASE WHEN x.is_told THEN left(s.body, greatest(s.starts[x.n] - 2, 0)) ELSE s.body END,
         NULL::uuid, NULL, false, s.changed_at, NULL::uuid, '{}'::uuid[], false, NULL::uuid,
         CASE WHEN x.is_told THEN s.starts[:x.n - 1] ELSE s.starts END,
         CASE WHEN x.is_told THEN s.headings[:x.n - 1] ELSE s.headings END
    FROM app.search_source_page(ARRAY(
           SELECT v.page_id FROM app.field_value v
            WHERE v.page_id IS NOT NULL AND (ids IS NULL OR v.page_id = ANY (ids)))) s
   -- A checkbox alone adds no part.
   CROSS JOIN LATERAL (
     SELECT cardinality(s.headings) AS n, (s.headings[cardinality(s.headings)] = ':values') IS TRUE AS is_told) x
$$;

-- As before, with the sections of a shared page.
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
     -- BETWEEN keeps it off the trigram index, which can only do =.
     WHERE NOT EXISTS (SELECT 1 FROM app.search_word x
                        WHERE x.workspace_id = h.workspace_id AND x.word BETWEEN h.word AND h.word OFFSET 0)
  $sql$, more, 'search_source_' || of_kind) USING of_kind, ids, anew;
END;
$$;

-- As before, a page also with its entry for those who only have a share.
CREATE OR REPLACE FUNCTION app.search_index(of_kind text, ids uuid[]) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  max_entries CONSTANT integer := 50;
  waiting uuid[];
BEGIN
  IF of_kind = 'base_entry' AND cardinality(ids) > max_entries THEN
    waiting := ARRAY(SELECT e.id FROM app.base_entry e WHERE e.id = ANY (ids));
    INSERT INTO app.search_waiting_entry (entry_id) SELECT unnest(waiting);
    DELETE FROM app.search_trash_entry e WHERE e.kind = of_kind AND e.object_id = ANY (waiting);
    ids := ARRAY(SELECT unnest(ids) EXCEPT SELECT unnest(waiting));
    IF cardinality(ids) = 0 THEN
      RETURN;
    END IF;
  END IF;
  -- The ids of a kind are in 64 shares, by their first six bits.
  PERFORM pg_advisory_xact_lock_shared(hashtext('search ' || of_kind), n)
     FROM generate_series(0, 63) n
    WHERE ids IS NULL OR n = ANY (ARRAY(SELECT get_byte(uuid_send(x), 0) / 4 FROM unnest(ids) x));
  PERFORM app.search_entry_index(of_kind, ids, false);
  PERFORM app.search_trash_index(of_kind, ids);
  -- Without ids every kind is asked for by itself.
  IF of_kind = 'page' AND ids IS NOT NULL THEN
    ids := ARRAY(
      SELECT v.page_id FROM app.field_value v WHERE v.page_id = ANY (ids)
      UNION SELECT e.object_id FROM app.search_entry e WHERE e.kind = 'shared_page' AND e.object_id = ANY (ids));
    IF cardinality(ids) > 0 THEN
      PERFORM app.search_index('shared_page', ids);
    END IF;
  END IF;
END;
$$;

-- As before, likewise.
CREATE OR REPLACE FUNCTION app.request_search_rebuild(of_kind text DEFAULT NULL) RETURNS void
  LANGUAGE sql
  SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO app.search_rebuild (kind)
    SELECT k.kind FROM app.search_kind k WHERE of_kind IS NULL
    UNION ALL
    -- An unknown one fails.
    SELECT of_kind WHERE of_kind IS NOT NULL
    UNION ALL
    SELECT 'shared_page' WHERE of_kind = 'page'
  ON CONFLICT (kind) DO UPDATE SET last_id = NULL
$$;

-- Another value, or another name of what a value is, changes the entries of all pages that have it. Taking many apart
-- takes seconds, so with more the worker renews all pages, and until then each is found as it was.
CREATE FUNCTION app.index_page_values(pages uuid[]) RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF cardinality(pages) > 50 THEN
    PERFORM app.request_search_rebuild('page');
  ELSIF cardinality(pages) > 0 THEN
    PERFORM app.search_index('page', pages);
  END IF;
END;
$$;

-- As before, but many pages at once that only have a new version wait for the worker: one changed a value of all of them.
CREATE OR REPLACE FUNCTION app.search_pages_changed() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ids uuid[];
  counted uuid[];
BEGIN
  SELECT array_agg(d.id) FILTER (WHERE d.is_shown), array_agg(d.id) FILTER (WHERE NOT d.is_shown AND d.is_counted)
    INTO ids, counted
    FROM (
      SELECT n.id, n.version <> o.version AS is_counted,
             (n.title, n.type_id, n.place_id, n.created_by, n.created_by_token,
              n.deleted_at, n.deleted_by, n.deleted_token_name, n.deleted_with)
             IS DISTINCT FROM
             (o.title, o.type_id, o.place_id, o.created_by, o.created_by_token,
              o.deleted_at, o.deleted_by, o.deleted_token_name, o.deleted_with) AS is_shown
        FROM changed n JOIN before o ON o.id = n.id) d;
  IF ids IS NOT NULL THEN
    PERFORM app.search_index('page', ids);
  END IF;
  PERFORM app.index_page_values(counted);
  RETURN NULL;
END;
$$;

-- The first values of a new page. Every later change of them counts with the new version of the page that comes after it.
CREATE FUNCTION app.search_page_values_added() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.index_page_values(ARRAY(
    SELECT DISTINCT p.id FROM changed c JOIN app.page p ON p.id = c.page_id AND p.version = 1));
  RETURN NULL;
END;
$$;
CREATE TRIGGER field_value_search_added AFTER INSERT ON app.field_value REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_page_values_added();

-- For the name of an option or a person, which no page gets a new version for.
CREATE FUNCTION app.search_page_value_renamed() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_TABLE_NAME = 'field_option' THEN
    PERFORM app.index_page_values(ARRAY(
      SELECT v.page_id FROM app.field_value v
       WHERE v.definition_id = NEW.definition_id AND v.page_id IS NOT NULL
         AND (v.option_id = NEW.id OR NEW.id = ANY (v.option_ids))));
  ELSE
    PERFORM app.index_page_values(ARRAY(
      SELECT DISTINCT v.page_id FROM app.field_value v WHERE v.account_id = NEW.id AND v.page_id IS NOT NULL));
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER field_option_search_name AFTER UPDATE ON app.field_option
  FOR EACH ROW WHEN (OLD.name <> NEW.name) EXECUTE FUNCTION app.search_page_value_renamed();
CREATE TRIGGER auth_user_search_name AFTER UPDATE ON app.auth_user
  FOR EACH ROW WHEN (OLD.name <> NEW.name) EXECUTE FUNCTION app.search_page_value_renamed();

REVOKE EXECUTE ON FUNCTION app.search_page_values(uuid), app.search_page_body(uuid, jsonb), app.search_source_shared_page(uuid[]),
  app.index_page_values(uuid[]), app.search_page_values_added(), app.search_page_value_renamed() FROM PUBLIC;

-- The entry without the values where the page has some.
ALTER POLICY search_entry_shared_select ON app.search_entry
  USING ((SELECT current_setting('buketz.shared_pages', true)) = 'on'
         AND kind IN ('page', 'shared_page') AND object_id IN (SELECT app.shared_pages('project.view'))
         AND (kind = 'shared_page' OR NOT EXISTS (
              SELECT 1 FROM app.field_value v WHERE v.page_id = search_entry.object_id)));

-- As before, and a page that is only shared with the account is not found by the values of its fields.
CREATE OR REPLACE FUNCTION app.search(request jsonb) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  -- A frequent word gives a row for every object.
  SET work_mem = '64MB'
  SET jit = off
  -- The planner takes the check of a row for much cheaper than it is and would leave it to one process.
  SET parallel_tuple_cost = 0.001
  -- Changed below, as is the one before. This keeps the change inside the function.
  SET enable_seqscan = on
AS $$
DECLARE
  nothing    CONSTANT jsonb := '{"hits": [], "counts": {}, "marks": [], "byText": false}';
  -- With more hits than this, what is newer comes before what holds a word more often. That a frequent
  -- word is frequent in a text says little, and reading the vectors of all of them takes seconds.
  max_ranked CONSTANT integer := 1000;
  max_count  CONSTANT integer := 1000;
  -- More words with the wanted part are not worth asking the index for one by one.
  max_parts  CONSTANT integer := 200;
  -- Up to this many places the index finds the objects in them, above that the rows are checked.
  max_places CONSTANT integer := 50;

  title_only CONSTANT boolean := coalesce((request ->> 'titleOnly')::boolean, false);
  -- A test of the plain words. In this order, so that a long text is only read where its beginning
  -- does not tell, and the title never needs it.
  plain_like CONSTANT text := CASE WHEN title_only
    THEN 'split_part(CASE t.head WHEN '''' THEN t.plain ELSE t.head END, ''|'', 1) LIKE %1$L'
    ELSE '(t.head LIKE %1$L OR t.plain LIKE %1$L)' END;
  -- Two ways to apply it, for a few objects and for all of them.
  like_one   CONSTANT text := '%s EXISTS (SELECT 1 FROM app.search_plain t WHERE t.kind = e.kind
    AND t.object_id = e.object_id AND %s OFFSET 0)';
  like_all   CONSTANT text := '((e.kind, e.object_id) %s IN (SELECT t.kind, t.object_id
    FROM app.search_plain t WHERE %s %s)) IS TRUE';
  -- The objects with certain pairs of words, from the index. As a test of the row like the one above.
  with_pairs CONSTANT text := '((e.kind, e.object_id) IN (SELECT t.kind, t.object_id
    FROM app.search_plain t WHERE app.search_pairs(t.plain) @> %L::bigint[])) IS TRUE';
  max_ones   CONSTANT integer := 20000;

  visible    uuid[] := ARRAY(SELECT app.places_with_permission('project.view'));
  history    uuid[] := ARRAY(SELECT app.places_with_permission('project.history'));
  active     uuid[]; -- the visible ones that are not archived
  places     uuid[]; -- the visible ones that the request asks for
  -- Pages that are shared with the account and in no visible place, as far as the request asks for
  -- them. Whatever would tell of their place counts as unknown: they match no filter for it.
  shared     uuid[] := '{}';
  -- Those of them with values of fields, which a share does not show. They are found as a 'shared_page'.
  valued     uuid[];
  homes      uuid[]; -- the places they are in, only for the index
  away       uuid[]; -- the deleted tables of bases in these places
  hidden     uuid[]; -- the apps in them that are not published, but for those who manage the base
  veiled     uuid[]; -- the pages, boards and files whose last change belongs to the history of another place
  spaces     uuid[];
  -- Most objects in several places are in two. A subquery would keep the rows from being checked in
  -- parallel.
  at_one_of  CONSTANT text := '(e.place_id = ANY (%1$s) OR e.more_place_ids[1] = ANY (%1$s)
    OR e.more_place_ids[2:] && %1$s) IS TRUE';
  in_places  text;
  at_places  tsquery;
  sees       text;

  -- One entry per term.
  groups     integer[] := '{}';
  types      text[]    := '{}';
  nots       boolean[] := '{}';
  cleans     text[]    := '{}';
  forms      tsquery[] := '{}'; -- NULL for a stop word
  likes      text[]    := '{}'; -- of a part of a word without forms, the test of the plain words
  sequences  text[]    := '{}'; -- of several words in a row, the condition for a hit
  alone      boolean[] := '{}'; -- the only term of its group

  term       record;
  synonym    record;
  other      text;
  tokens     text[];
  wanted     text[]  := '{}'; -- the keys of the words and of runs of them
  runs       jsonb   := '[]';
  joined     text;
  extra      tsquery;
  q          tsquery;
  ok         boolean;
  common     boolean;
  few        boolean;
  listed     text;
  telling    boolean := false; -- there is more to find than stop words
  n          integer := 0;
  i          integer;
  j          integer;
  either     text[];

  needed     tsquery; -- every hit matches it
  excluded   tsquery;
  direct     tsquery; -- the words searched for
  loose      tsquery; -- synonyms and similar words
  parts      text[]; -- patterns for the parts of words
  marks      tsquery; -- every word that makes a hit, each by itself
  filters    text    := '';
  conds      text;
  below      uuid[]; -- the pages asked for with everything below them
  tried      boolean := false; -- similar words as well
  changed    boolean;
  result     jsonb;
BEGIN
  active := ARRAY(SELECT v FROM unnest(visible) v WHERE NOT EXISTS (
    SELECT 1 FROM app.place p JOIN app.search_entry e ON e.kind = p.kind AND e.object_id = p.id
     WHERE p.id = v AND e.archived));
  places := ARRAY(
    SELECT p.id FROM app.place p
     WHERE p.id = ANY (visible)
       AND (NOT request ? 'workspaces' OR p.workspace_id = ANY (app.search_ids(request -> 'workspaces')))
       AND (NOT request ? 'places' OR p.id = ANY (app.search_ids(request -> 'places')))
       AND (request -> 'archived' IS DISTINCT FROM 'false' OR p.id = ANY (active)));
  IF request -> 'archived' IS DISTINCT FROM 'true' AND NOT request ?| ARRAY['labels', 'types', 'typeLabels', 'pages']
     AND coalesce((request ->> 'shared')::boolean, NOT request ? 'places') THEN
    shared := ARRAY(
      SELECT p.id FROM app.page p
       WHERE p.id IN (SELECT app.shared_pages('project.view')) AND p.place_id <> ALL (visible)
         AND (NOT request ? 'workspaces' OR p.workspace_id = ANY (app.search_ids(request -> 'workspaces'))));
  END IF;
  IF cardinality(places) = 0 AND cardinality(shared) = 0 THEN
    RETURN nothing;
  END IF;
  homes := ARRAY(SELECT DISTINCT p.place_id FROM app.page p WHERE p.id = ANY (shared));
  valued := ARRAY(SELECT e.object_id FROM app.search_entry e WHERE e.kind = 'shared_page' AND e.object_id = ANY (shared));
  shared := ARRAY(SELECT unnest(shared) EXCEPT SELECT unnest(valued));
  IF cardinality(places) + cardinality(homes) + cardinality(valued) <= max_places THEN
    in_places := '(e.place_id = ANY ($1) OR e.more_place_ids && $1)';
    SELECT string_agg(format('''ꞌꞌ%s''', p), '|')::tsquery INTO at_places FROM unnest(places || homes || valued) p;
  ELSE
    -- As a test of the row only, so that the planner does not fetch the objects by their place.
    in_places := format(at_one_of, '$1');
  END IF;
  IF cardinality(shared) > 0 THEN
    -- Each query that asks it gives them a number of its own.
    in_places := format('(%s OR e.kind = ''page'' AND e.object_id = ANY (:shared))', in_places);
  END IF;
  IF cardinality(valued) > 0 THEN
    in_places := format('(%s OR e.kind = ''shared_page'' AND e.object_id = ANY (%L::uuid[]))', in_places, valued);
  END IF;
  away := ARRAY(SELECT t.id FROM app.base_table_with_trash t WHERE t.base_id = ANY (places) AND t.deleted_at IS NOT NULL);
  IF cardinality(away) > 0 THEN
    in_places := format('(%s AND (e.kind <> ''base_entry'' OR e.parent_id <> ALL (%L::uuid[])))', in_places, away);
  END IF;
  hidden := ARRAY(SELECT a.id FROM app.base_app a
                   WHERE a.base_id = ANY (places) AND a.deleted_at IS NULL
                     AND a.base_id NOT IN (SELECT app.places_with_permission('project.manage'))
                     AND NOT EXISTS (SELECT 1 FROM app.base_app_version v WHERE v.app_id = a.id));
  IF cardinality(hidden) > 0 THEN
    in_places := format('(%s AND (e.kind <> ''base_app'' OR e.object_id <> ALL (%L::uuid[])))', in_places, hidden);
  END IF;
  sees := CASE WHEN cardinality(shared) + cardinality(valued) > 0
                 OR EXISTS (SELECT unnest(places) EXCEPT SELECT unnest(history))
    THEN '(e.is_open OR ' || format(at_one_of, '$2') || ')' ELSE 'true' END;
  veiled := ARRAY(
    SELECT e.object_id FROM app.search_entry e
     WHERE e.kind = 'page' AND e.place_id = ANY (places) AND e.object_id IN (
             SELECT d.page_id FROM app.page_departure d
              WHERE d.guarded AND (d.place_id = ANY (history)) IS NOT TRUE
                AND d.workspace_id IN (SELECT p.workspace_id FROM app.place p WHERE p.id = ANY (places)))
       AND NOT app.sees_page_past(e.object_id, e.changed_at)
    UNION ALL
    -- app.sees_object_past for all at once, a folder can take thousands of files along.
    SELECT e.object_id FROM app.object_departure d
      JOIN app.search_entry e ON e.object_id = d.object_id AND e.kind IN ('board', 'file')
     WHERE d.guarded AND (d.place_id = ANY (history)) IS NOT TRUE
       AND d.workspace_id IN (SELECT p.workspace_id FROM app.place p WHERE p.id = ANY (places))
       AND e.place_id = ANY (places) AND d.left_at > e.changed_at
       AND NOT EXISTS (SELECT 1 FROM app.object_departure o
                        WHERE o.object_id = d.object_id AND o.place_id = e.place_id
                          AND o.left_at > e.changed_at AND o.left_at <= d.left_at));
  IF cardinality(veiled) > 0 THEN
    sees := format('(%s AND (e.kind NOT IN (''page'', ''board'', ''file'') OR e.object_id <> ALL (%L::uuid[])))', sees, veiled);
  END IF;

  IF request -> 'archived' = 'true' THEN
    filters := filters || ' AND e.place_id <> ALL ($3)
      AND NOT EXISTS (SELECT 1 FROM unnest(e.more_place_ids) p WHERE p = ANY ($3))';
  END IF;
  IF request ? 'people' THEN
    filters := filters || format(' AND e.person_id = ANY (%L::uuid[]) AND %s',
                             app.search_ids(request -> 'people'), sees);
  END IF;
  IF request ? 'statuses' THEN
    filters := filters || format(' AND e.status_id = ANY (%L::uuid[])', app.search_ids(request -> 'statuses'));
  END IF;
  IF request ? 'labels' THEN
    filters := filters || format(' AND e.label_ids && %L::uuid[]', app.search_ids(request -> 'labels'));
  END IF;
  IF request ? 'types' THEN
    filters := filters || format(' AND e.type_id = ANY (%L::uuid[])', app.search_ids(request -> 'types'));
  END IF;
  -- A page type as the labels that it became. Pages without any have the type of the workspaces in untypedIn.
  IF request ? 'typeLabels' THEN
    filters := filters || format(' AND e.kind = ''page'' AND (e.label_ids && %L::uuid[]
      OR e.label_ids = ''{}'' AND e.workspace_id = ANY (%L::uuid[]))',
      app.search_ids(request -> 'typeLabels'), app.search_ids(request -> 'untypedIn'));
  END IF;
  IF request ? 'pages' THEN
    below := ARRAY(
      WITH RECURSIVE page (id) AS (
        SELECT p.id FROM app.page p
         WHERE p.id = ANY (app.search_ids(request -> 'pages')) AND p.place_id = ANY (places) AND p.deleted_at IS NULL
        UNION
        SELECT c.id FROM page JOIN app.page c ON c.parent_id = page.id WHERE c.deleted_at IS NULL)
      SELECT page.id FROM page);
    filters := filters || ' AND e.kind = ''page'' AND e.object_id = ANY ($12)';
  END IF;
  -- Whole days only, so that nothing tells the time to an account that may not see it.
  IF request ? 'from' THEN
    filters := filters || format(' AND e.changed_at >= %L::timestamp AT TIME ZONE ''UTC''',
                             (request ->> 'from')::date);
  END IF;
  IF request ? 'until' THEN
    filters := filters || format(' AND e.changed_at < %L::timestamp AT TIME ZONE ''UTC''',
                             (request ->> 'until')::date + 1);
  END IF;
  IF request ? 'ids' THEN
    filters := filters || format(' AND e.object_id = ANY (%L::uuid[])', app.search_ids(request -> 'ids'));
  END IF;
  IF request ? 'kinds' AND request -> 'counts' IS DISTINCT FROM 'true' THEN
    filters := filters || format(' AND e.kind = ANY (%L::text[])',
                             ARRAY(SELECT jsonb_array_elements_text(request -> 'kinds')
                                   UNION ALL SELECT 'shared_page' WHERE request -> 'kinds' ? 'page'));
  END IF;

  IF request ? 'groups' THEN
    spaces := ARRAY(SELECT DISTINCT p.workspace_id FROM app.place p WHERE p.id = ANY (places || homes));
    FOR term IN
      SELECT x.g, x.type, x.negated, x.clean, count(*) OVER (PARTITION BY x.g) = 1 AS alone
        FROM (SELECT a.g::integer, b.term ->> 'type' AS type, (b.term ->> 'not')::boolean AS negated,
                     app.search_clean(b.term ->> 'text') AS clean, b.n
                FROM jsonb_array_elements(request -> 'groups') WITH ORDINALITY a (terms, g),
                     jsonb_array_elements(a.terms) WITH ORDINALITY b (term, n)) x
       WHERE x.clean <> '' ORDER BY x.g, x.n
    LOOP
      n := n + 1;
      groups[n] := term.g;
      -- Several words without a space, such as "E-Mail", count like two words. As a number or a date,
      -- and when they are excluded, only their sequence says what is meant.
      types[n] := CASE WHEN term.type = 'word' AND term.clean LIKE '% %'
                            AND (term.negated OR term.clean ~ '[0-9]') THEN 'phrase' ELSE term.type END;
      nots[n] := term.negated;
      cleans[n] := term.clean;
      alone[n] := term.alone;
      likes[n] := NULL;
      sequences[n] := NULL;
      IF types[n] = 'word' THEN
        q := CASE WHEN term.clean LIKE '% %' THEN app.search_words(term.clean, false)
                  ELSE app.search_forms(term.clean) END;
      ELSIF types[n] = 'contains' THEN
        tokens := ARRAY(SELECT DISTINCT w.word FROM app.search_word w
                         WHERE w.workspace_id = ANY (spaces) AND w.word LIKE '%' || term.clean || '%'
                         LIMIT max_parts + 1);
        IF term.clean LIKE '% %' OR cardinality(tokens) > max_parts THEN
          q := NULL;
          likes[n] := format(plain_like, '%' || term.clean || '%');
        ELSE
          -- No object holds the mark without a word.
          SELECT coalesce(string_agg(app.search_lexeme('ꞌ' || w)::text, '|'), '''ꞌꞌ''')::tsquery
            INTO q FROM unnest(tokens) w;
        END IF;
        IF NOT term.negated THEN
          -- The ways a title writes it. To lower the titles of all objects takes longer than the rest.
          parts := parts || ('%' || term.clean || '%') || ('%' || upper(term.clean) || '%')
            || ('%' || upper(left(term.clean, 1)) || substr(term.clean, 2) || '%');
        END IF;
      ELSE
        q := app.search_words(term.clean, true);
        IF term.clean LIKE '% %' THEN
          -- Without the bar all words would be taken for a title.
          sequences[n] := format(with_pairs,
            app.search_pairs(CASE WHEN title_only THEN '' ELSE '| ' END || term.clean));
          -- The pairs of three words can stand apart.
          IF term.clean LIKE '% % %' THEN
            sequences[n] := sequences[n]
              || format(' AND ' || like_one, '', format(plain_like, '% ' || term.clean || ' %'));
          END IF;
          sequences[n] := format('%s (%s)', CASE WHEN term.negated THEN 'NOT' ELSE '' END, sequences[n]);
        END IF;
        IF NOT term.negated AND (term.type = 'word' OR sequences[n] IS NULL) THEN
          extra := app.search_marks(term.clean, true);
          marks := coalesce(marks || extra, extra);
        END IF;
      END IF;
      forms[n] := q;
      IF NOT term.negated THEN
        IF term.type <> 'contains' THEN
          -- Counted once more where the word stands just as typed.
          extra := app.search_sequence(term.clean);
          extra := coalesce(q || extra, extra);
          direct := coalesce(direct || extra, extra);
        END IF;
        telling := telling OR q IS NOT NULL OR likes[n] IS NOT NULL;
      END IF;
    END LOOP;
    IF n = 0 THEN
      RETURN nothing;
    END IF;

    -- Words that have synonyms, also several of them one after the other.
    FOR i IN 1 .. n LOOP
      CONTINUE WHEN types[i] <> 'word' OR nots[i];
      joined := NULL;
      FOR j IN i .. least(i + 4, n) LOOP
        EXIT WHEN types[j] <> 'word' OR nots[j] OR (j > i AND NOT (alone[i] AND alone[j]));
        joined := concat_ws(' ', joined, app.search_key(cleans[j]));
        wanted := wanted || joined;
        runs := runs || jsonb_build_object('key', joined, 'first', i, 'last', j);
      END LOOP;
    END LOOP;
    FOR synonym IN
      SELECT DISTINCT s.workspace_id, r.first, r.last,
             ARRAY(SELECT app.search_clean(t.term) FROM unnest(s.terms, s.keys) t (term, key)
                    WHERE t.key <> r.key AND t.key <> '') AS others
        FROM app.search_synonym s, jsonb_to_recordset(runs) r (key text, first integer, last integer)
       WHERE s.workspace_id = ANY (spaces) AND s.keys && wanted AND r.key = ANY (s.keys)
    LOOP
      FOREACH other IN ARRAY synonym.others LOOP
        extra := app.search_words(other, false);
        loose := coalesce(loose || extra, extra);
        q := app.search_marks(other, false);
        marks := coalesce(marks || q, q);
        -- Only in the workspace that has the synonym.
        extra := extra && app.search_lexeme('ꞌꞌ' || synonym.workspace_id);
        FOR i IN synonym.first .. synonym.last LOOP
          forms[i] := coalesce(forms[i], app.search_words(cleans[i], true)) || extra;
        END LOOP;
      END LOOP;
    END LOOP;

    -- The planner does not know what it costs to read the vectors of all rows.
    PERFORM set_config('enable_seqscan', 'off', true);
    FOR i IN 1 .. n LOOP
      CONTINUE WHEN types[i] <> 'word';
      IF forms[i] IS NULL THEN
        CONTINUE WHEN telling AND NOT nots[i] AND alone[i];
        forms[i] := app.search_words(cleans[i], true);
      END IF;
      IF NOT nots[i] THEN
        q := app.search_marks(cleans[i], false);
        marks := coalesce(marks || q, q);
      END IF;
    END LOOP;
  END IF;

  LOOP
    conds := filters;
    needed := NULL;
    excluded := NULL;
    changed := false;

    -- For a word that is nowhere the similar ones. Without a hit for a word that has to be there nothing
    -- is found, so those are looked at only then.
    FOR i IN 1 .. n LOOP
      CONTINUE WHEN types[i] <> 'word' OR nots[i] OR alone[i] <> tried
        OR length(cleans[i]) NOT BETWEEN 4 AND 60 OR cleans[i] ~ '[ 0-9]';
      -- Judged by what the account sees. Otherwise the answer would tell that a word exists elsewhere.
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM app.search_entry e WHERE e.words @@ $3 AND %s %s)',
                     replace(in_places, ':shared', '$5'),
                     CASE WHEN title_only THEN 'AND e.title_words @@ $4' ELSE '' END)
        INTO ok USING places, history, coalesce(forms[i] && at_places, forms[i]), forms[i], shared;
      CONTINUE WHEN ok;
      -- The first call loads the library, which knows the setting. Swapped letters in a short word leave
      -- little in common.
      PERFORM app.similarity('', '');
      PERFORM set_config('pg_trgm.similarity_threshold', '0.18', true);
      EXECUTE format($sql$
        SELECT string_agg(coalesce(app.search_forms(y.word), app.search_lexeme('ꞌ' || y.word))::text, '|')::tsquery
          FROM (SELECT w.word
                  FROM (SELECT DISTINCT s.word FROM app.search_word s
                         WHERE s.workspace_id = ANY ($2) AND s.word OPERATOR(app.%%) $3) w
                 WHERE app.is_mistyped($3, w.word)
                   AND EXISTS (SELECT 1 FROM app.search_entry e
                                WHERE e.words @@ %s AND %s OFFSET 0)
                 ORDER BY app.levenshtein($3, w.word), w.word LIMIT 200) y
      $sql$, CASE WHEN at_places IS NULL THEN 'app.search_lexeme(''ꞌ'' || w.word)'
                  ELSE '(app.search_lexeme(''ꞌ'' || w.word) && $4)' END,
           replace(in_places, ':shared', '$5'))
        INTO extra USING places, spaces, cleans[i], at_places, shared;
      CONTINUE WHEN extra IS NULL;
      forms[i] := forms[i] || extra;
      loose := coalesce(loose || extra, extra);
      marks := coalesce(marks || extra, extra);
      changed := true;
    END LOOP;
    EXIT WHEN tried AND NOT changed;

    i := 1;
    WHILE i <= n LOOP
      IF alone[i] THEN
        IF NOT nots[i] THEN
          needed := coalesce(needed && forms[i], needed, forms[i]);
        ELSIF likes[i] IS NULL AND sequences[i] IS NULL THEN
          excluded := coalesce(excluded || forms[i], forms[i]);
        END IF;
        conds := conds || coalesce(' AND ' || sequences[i], '');
        i := i + 1;
      ELSE
        q := NULL;
        ok := true; -- One query says it all.
        either := '{}';
        j := i;
        WHILE j <= n AND groups[j] = groups[i] LOOP
          ok := ok AND NOT nots[j] AND likes[j] IS NULL AND sequences[j] IS NULL;
          q := coalesce(q || forms[j], q, forms[j]);
          either := either || CASE
            WHEN sequences[j] IS NOT NULL
              THEN sequences[j]
            WHEN likes[j] IS NOT NULL
              THEN format(like_all, CASE WHEN nots[j] THEN 'NOT' ELSE '' END, '', likes[j])
            WHEN title_only
              THEN format('%s (e.title_words @@ %L)', CASE WHEN nots[j] THEN 'NOT' ELSE '' END, forms[j])
            -- Through the index, instead of reading the vector of every row.
            ELSE format('e.ctid %s (SELECT x.ctid FROM app.search_entry x WHERE x.words @@ %L)',
                        CASE WHEN nots[j] THEN 'NOT IN' ELSE 'IN' END, forms[j]) END;
          j := j + 1;
        END LOOP;
        IF ok THEN
          needed := coalesce(needed && q, q);
        ELSE
          conds := conds || ' AND (' || array_to_string(either, ' OR ') || ')';
        END IF;
        i := j;
      END IF;
    END LOOP;

    -- The parts of words that every hit has to hold or must not hold.
    ok := false;
    IF needed IS NOT NULL AND cardinality(array_remove(likes, NULL)) > 0 THEN
      EXECUTE 'SELECT count(*) <= $2 FROM (SELECT 1 FROM app.search_entry e WHERE e.words @@ $1 LIMIT $2 + 1) x'
        INTO ok USING needed, max_ones;
    END IF;
    FOR i IN 1 .. n LOOP
      CONTINUE WHEN NOT alone[i] OR likes[i] IS NULL;
      IF ok THEN
        conds := conds || ' AND ' || format(like_one, CASE WHEN nots[i] THEN 'NOT' ELSE '' END, likes[i]);
      ELSE
        -- What most objects hold is quicker to tell by those that do not. A look at some decides.
        EXECUTE format('SELECT x.n * 2 > x.of_all, least(x.n, x.of_all - x.n) * 100 <= $1
                          FROM (SELECT count(*) FILTER (WHERE %s) AS n, count(*) AS of_all
                                  FROM app.search_plain t TABLESAMPLE SYSTEM (1)) x', likes[i])
          INTO common, few USING max_ones;
        IF few THEN
          -- Looked up beforehand, every process would do it again otherwise.
          EXECUTE format($sql$
            SELECT sum(cardinality(k.ids)) <= $1,
                   string_agg(format('e.kind = %%L AND e.object_id = ANY (%%L)', k.kind, k.ids), ' OR ')
              FROM (SELECT x.kind, array_agg(x.object_id) AS ids
                      FROM (SELECT t.kind, t.object_id FROM app.search_plain t
                             WHERE %s %s LIMIT $1 + 1) x
                     GROUP BY x.kind) k
          $sql$, CASE WHEN common THEN 'NOT' ELSE '' END, likes[i]) INTO few, listed USING max_ones;
        END IF;
        IF few IS NOT FALSE THEN
          conds := conds || format(' AND %s (%s)', CASE WHEN nots[i] <> common THEN 'NOT' ELSE '' END,
                                   coalesce(listed, 'false'));
        ELSE
          conds := conds || ' AND ' || format(like_all, CASE WHEN nots[i] <> common THEN 'NOT' ELSE '' END,
                                              CASE WHEN common THEN 'NOT' ELSE '' END, likes[i]);
          PERFORM set_config('parallel_tuple_cost', '1', true);
        END IF;
      END IF;
    END LOOP;

    IF title_only THEN
      IF excluded IS NOT NULL THEN
        conds := conds || format(' AND NOT e.title_words @@ %L', excluded);
      END IF;
      IF needed IS NOT NULL THEN
        conds := conds || format(' AND e.title_words @@ %L', needed);
      END IF;
    ELSIF excluded IS NOT NULL AND needed IS NOT NULL THEN
      needed := needed && !!excluded;
    ELSIF excluded IS NOT NULL THEN
      conds := conds || format(
        ' AND e.ctid NOT IN (SELECT x.ctid FROM app.search_entry x WHERE x.words @@ %L)', excluded);
    END IF;
    IF needed IS NOT NULL THEN
      conds := conds || format(' AND e.words @@ %L', coalesce(needed && at_places, needed));
    END IF;

    EXECUTE format($sql$
      WITH m AS MATERIALIZED (
        SELECT CASE e.kind WHEN 'shared_page' THEN 'page' ELSE e.kind END AS kind, e.kind AS entry_kind, e.object_id,
               %1$s AS sees,
               CASE WHEN %1$s THEN e.changed_at
                 -- The day in UTC, many times as fast as date_trunc.
                 ELSE date_bin('1 day', e.changed_at, '2000-01-01Z') END AS moment,
               app.search_score(e.title_words, $4, $5)
                 + CASE WHEN e.title LIKE ANY ($11) THEN 100 ELSE 0 END AS title_score
          FROM app.search_entry e
         WHERE %2$s %3$s
      ), total AS (
        SELECT m.kind, count(*) AS n FROM m GROUP BY m.kind
      ), mode AS (
        SELECT coalesce(($6 -> 'after' ->> 'byText')::boolean, sum(n) <= $7) AS by_text FROM total
      ), scored AS (
        SELECT m.kind, m.entry_kind, m.object_id, m.sees, m.moment,
               m.title_score * 2000 + CASE WHEN (SELECT by_text FROM mode)
                 THEN (SELECT app.search_score(b.words, $4, $5) FROM app.search_entry b
                        WHERE b.kind = m.entry_kind AND b.object_id = m.object_id)
                 ELSE 0 END AS score
          FROM m
         WHERE NOT $6 ? 'kinds' OR $6 -> 'kinds' ? m.kind
      ), page AS (
        SELECT * FROM scored s
         WHERE NOT $6 ? 'after' OR (s.score, s.moment, s.kind, s.object_id)
           < (($6 -> 'after' ->> 'score')::integer, ($6 -> 'after' ->> 'at')::timestamptz,
              $6 -> 'after' ->> 'kind', ($6 -> 'after' ->> 'id')::uuid)
         ORDER BY s.score DESC, s.moment DESC, s.kind DESC, s.object_id DESC
         LIMIT ($6 ->> 'limit')::integer
      ), hits AS (
        SELECT p.*, e.words,
               (SELECT x FROM unnest(e.place_id || e.more_place_ids) x WHERE x = ANY ($1)
                 ORDER BY x <> ALL ($3), x LIMIT 1) AS place_id
          FROM page p JOIN app.search_entry e ON e.kind = p.entry_kind AND e.object_id = p.object_id
      )
      SELECT jsonb_build_object(
        'hits', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                   'kind', h.kind, 'id', h.object_id, 'place', h.place_id, 'sees', h.sees, 'score', h.score,
                   'at', to_char(h.moment AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
                   ORDER BY h.score DESC, h.moment DESC, h.kind DESC, h.object_id DESC), '[]') FROM hits h),
        'counts', (SELECT coalesce(jsonb_object_agg(t.kind, least(t.n, $8 + 1)), '{}') FROM total t),
        -- A word begins with the letter that its stems begin with, only those are worth a closer look.
        'marks', (SELECT coalesce(jsonb_agg(DISTINCT w.word), '[]')
                    FROM (SELECT substr(l, 2) AS word FROM hits h, unnest(tsvector_to_array(h.words)) l
                           WHERE $9 IS NOT NULL AND l LIKE 'ꞌ%%' AND l NOT LIKE 'ꞌꞌ%%' OFFSET 0) w
                   WHERE left(app.unaccent(w.word), 1) = ANY ($10) AND app.search_vector(w.word) @@ $9),
        'byText', coalesce((SELECT by_text FROM mode), false))
    $sql$, sees, replace(in_places, ':shared', '$13'), conds)
      INTO result
      USING places, history, active, direct, loose, request, max_ranked, max_count, marks,
            ARRAY(SELECT DISTINCT left(app.unaccent(m[1]), 1) FROM regexp_matches(marks::text, '''ꞌ?([^'']+)', 'g') m),
          parts, below, shared;
    EXIT WHEN tried OR n = 0 OR result -> 'counts' <> '{}';
    tried := true;
  END LOOP;
  RETURN result;
END;
$$;

-- What an archive of pages says of the values of a page, NULL when it says nothing of any.
ALTER TABLE app.page_import_item ADD COLUMN source_fields jsonb;
-- What the last import gave the page, by id of the field.
ALTER TABLE app.page_import_origin ADD COLUMN field_values jsonb NOT NULL DEFAULT '{}';
