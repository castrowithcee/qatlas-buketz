-- Pages in the search: title and text, the type, and where in the text the sections begin, so that a
-- hit can name the one it is in.
--
-- The text comes from app.page_content, which the worker brings up to date after a change. Title,
-- place and trash count from their transaction on. The path and the name of the type are not in the
-- index but read with the hit, under the policies of app.page and app.page_type.

INSERT INTO app.search_kind VALUES ('page');

ALTER TABLE app.search_entry ADD COLUMN type_id uuid; -- of a page
GRANT SELECT (type_id) ON app.search_entry TO buketz_app;

-- The text of an entry in parts, in order: from which character on which heading stands above it. An
-- id may come again, where the text goes on behind columns with headings of their own, and is null
-- before the first heading. Apart from the entry, whose rows have to stay short.
CREATE TABLE app.search_section (
  object_id uuid      NOT NULL,
  kind      text      NOT NULL,
  starts    integer[] NOT NULL,
  headings  text[]    NOT NULL,
  PRIMARY KEY (kind, object_id),
  FOREIGN KEY (kind, object_id) REFERENCES app.search_entry (kind, object_id) ON DELETE CASCADE
);
ALTER TABLE app.search_section ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.search_section FROM buketz_app;
GRANT SELECT ON app.search_section TO buketz_app;
-- The subselect is subject to the policy of app.search_entry.
CREATE POLICY search_section_select ON app.search_section FOR SELECT
  USING (EXISTS (SELECT 1 FROM app.search_entry e
                  WHERE e.kind = search_section.kind AND e.object_id = search_section.object_id));

-- What an external address is shown with. NULL for one of this instance, whose title would be that of
-- an object. Its own host is only known to the application, so the form of the path decides.
CREATE FUNCTION app.search_link_title(attrs jsonb) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN attrs ? 'kind' OR attrs ? 'target' OR attrs ->> 'href' IS NULL
                OR attrs ->> 'href' ~* '^/|^https?://[^/]+/(workspaces/[0-9a-f-]{36}|api/v1)([/?#]|$)'
              THEN NULL ELSE coalesce(attrs ->> 'title', attrs ->> 'href') END
$$;

-- What a page says itself, a line per paragraph, heading, cell and so on, and its parts as in
-- app.search_section. Objects of this instance that it points to add nothing, not even a title that
-- is stored with an address: not everybody who sees the page sees them. Neither do unknown blocks
-- with all that is in them, like everywhere else where a page is searched for what it names.
CREATE FUNCTION app.search_page_text(content jsonb)
  RETURNS TABLE (body text, starts integer[], headings text[])
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  SET search_path = pg_catalog, pg_temp
  -- The planner expects many times the blocks there are, and compiling takes longer than running.
  SET jit = off
AS $$
  WITH RECURSIVE node (path, type, value, heading) AS (
    SELECT '{}'::integer[], 'doc', content, NULL::text
    UNION ALL
    SELECT n.path || c.n::integer, c.value ->> 'type', c.value,
           -- A heading counts for what follows it in the same parent, up to the next one of any level.
           CASE WHEN c.above > 0 THEN first_value(c.value -> 'attrs' ->> 'id') OVER (
                                        PARTITION BY n.path, c.above ORDER BY c.n)
                ELSE n.heading END
      FROM node n
     CROSS JOIN LATERAL (
       SELECT e.value, e.n, count(*) FILTER (WHERE e.value ->> 'type' = 'heading') OVER (ORDER BY e.n) AS above
         FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(n.value -> 'content') = 'array' THEN n.value -> 'content' ELSE '[]' END)
              WITH ORDINALITY e (value, n)) c
     WHERE n.type IN ('doc', 'bulletList', 'orderedList', 'listItem', 'taskList', 'taskItem', 'blockquote',
                      'table', 'tableRow', 'callout', 'details', 'detailsContent', 'columns', 'column')
  ), line AS MATERIALIZED (
    SELECT n.path, n.type = 'heading' AS is_heading, n.heading, normalize(coalesce(CASE
             WHEN n.type IN ('paragraph', 'heading', 'codeBlock', 'tableHeader', 'tableCell', 'detailsSummary') THEN (
               SELECT string_agg(coalesce(CASE i.value ->> 'type'
                        WHEN 'text' THEN i.value ->> 'text'
                        WHEN 'weblink' THEN app.search_link_title(i.value -> 'attrs') END, ' '), '' ORDER BY i.n)
                 FROM jsonb_array_elements(
                        CASE WHEN jsonb_typeof(n.value -> 'content') = 'array' THEN n.value -> 'content' ELSE '[]' END)
                      WITH ORDINALITY i (value, n))
             WHEN n.type = 'image' THEN concat_ws(E'\n', n.value -> 'attrs' ->> 'alt', n.value -> 'attrs' ->> 'caption')
             WHEN n.type = 'bookmark' THEN app.search_link_title(n.value -> 'attrs')
           END, ''), NFC) AS text
      FROM node n
  ), placed AS (
    SELECT l.path, l.is_heading, l.heading, l.text,
           1 + coalesce(sum(length(l.text) + 1) OVER (ORDER BY l.path ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS start,
           lag(l.heading) OVER (ORDER BY l.path) AS before, row_number() OVER (ORDER BY l.path) = 1 AS is_first
      FROM line l WHERE l.text <> '' OR l.is_heading
  ), part AS (
    SELECT p.start::integer AS start, p.heading FROM placed p
     WHERE p.is_first OR p.is_heading OR p.heading IS DISTINCT FROM p.before
  )
  SELECT coalesce((SELECT string_agg(p.text, E'\n' ORDER BY p.path) FROM placed p), ''),
         ARRAY(SELECT p.start FROM part p ORDER BY p.start),
         ARRAY(SELECT p.heading FROM part p ORDER BY p.start)
$$;

-- More columns than app.search_source, for app.search_index: the type and what app.search_page_text
-- returns. Person and time are those of the last change that the entry shows, of title and type or of
-- the content up to the revision that the text is from.
CREATE FUNCTION app.search_source_page(ids uuid[]) RETURNS TABLE (
    object_id uuid, workspace_id uuid, place_ids uuid[], parent_kind text, parent_id uuid, title text, body text,
    person_id uuid, token_name text, is_open boolean, changed_at timestamptz, status_id uuid, label_ids uuid[],
    archived boolean, type_id uuid, starts integer[], headings text[])
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p.id, p.workspace_id, ARRAY[p.place_id], NULL, NULL::uuid, p.title, coalesce(t.body, ''),
         last.created_by, (SELECT a.name FROM app.api_token a WHERE a.id = last.created_by_token),
         false, last.created_at, NULL::uuid, '{}'::uuid[], false,
         p.type_id, coalesce(t.starts, '{}'), coalesce(t.headings, '{}')
    FROM app.page p
    LEFT JOIN app.page_content c ON c.page_id = p.id
    LEFT JOIN LATERAL app.search_page_text(c.content) t ON true
   CROSS JOIN LATERAL (
     SELECT x.created_at, x.created_by, x.created_by_token FROM (
       (SELECT 1 AS n, g.created_at, g.created_by, g.created_by_token FROM app.page_change g
         WHERE g.page_id = p.id AND g.revision <= c.revision ORDER BY g.revision DESC LIMIT 1)
       UNION ALL
       SELECT 2, v.created_at, v.created_by, v.created_by_token FROM app.page_version v
        WHERE v.page_id = p.id AND v.number = p.version
       UNION ALL
       -- A new page is there a moment before its first version.
       SELECT 3, p.created_at, p.created_by, p.created_by_token) x
     ORDER BY x.created_at DESC, x.n LIMIT 1) last
   -- The trash holds the pages below a deleted one as well.
   WHERE p.deleted_at IS NULL AND (ids IS NULL OR p.id = ANY (ids))
$$;

-- As before, with the type and the parts of the text of a page.
CREATE OR REPLACE FUNCTION app.search_index(of_kind text, ids uuid[]) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  -- What only the source of pages has.
  more CONSTANT text := CASE WHEN of_kind = 'page' THEN ''
    ELSE ', NULL::uuid AS type_id, NULL::integer[] AS starts, NULL::text[] AS headings' END;
BEGIN
  -- Whoever changes the same object at the same time through another table is done after this, and
  -- the next statement sees what it did.
  PERFORM 1 FROM app.search_entry e
    WHERE e.kind = of_kind AND (ids IS NULL OR e.object_id = ANY (ids))
    ORDER BY e.object_id FOR UPDATE;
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
         SELECT (o.title = s.new_title AND o.body = s.new_body AND o.place_id = s.place_ids[1]
                 AND o.more_place_ids IS NOT DISTINCT FROM NULLIF(s.place_ids[2:], '{}')) IS TRUE AS kept
         OFFSET 0) same
       -- Taken apart only if something of it is new.
       CROSS JOIN LATERAL (
         SELECT o.title_words, o.words, NULL AS plain WHERE same.kept
         UNION ALL
         SELECT v.title_words,
                v.title_words || app.search_vector(c.body)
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
    )
    INSERT INTO app.search_word (workspace_id, word)
    SELECT DISTINCT m.workspace_id, w
      FROM made m, unnest(string_to_array(m.plain, ' ')) w
     WHERE NOT m.kept AND w NOT IN ('', '|')
       AND NOT EXISTS (SELECT 1 FROM app.search_word x
                        WHERE x.workspace_id = m.workspace_id AND x.word = w)
  $sql$, more, 'search_source_' || of_kind) USING of_kind, ids;
END;
$$;

CREATE TRIGGER page_search_added AFTER INSERT ON app.page REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('page', 'id');
CREATE TRIGGER page_search_removed AFTER DELETE ON app.page REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('page', 'id');
CREATE TRIGGER page_content_search_added AFTER INSERT ON app.page_content REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('page', 'page_id');
CREATE TRIGGER page_content_search_changed AFTER UPDATE ON app.page_content REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('page', 'page_id');
CREATE TRIGGER page_content_search_removed AFTER DELETE ON app.page_content REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('page', 'page_id');
-- Both only change when an account or a token is deleted. A new version counts with the change of its
-- page, and a new change of the content with app.page_content.
CREATE TRIGGER page_version_search_changed AFTER UPDATE ON app.page_version REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('page', 'page_id');
CREATE TRIGGER page_change_search_changed AFTER UPDATE ON app.page_change REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('page', 'page_id');

-- Not for a new position or parent, which can concern a whole level and are not in the index.
CREATE FUNCTION app.search_pages_changed() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ids uuid[];
BEGIN
  SELECT array_agg(n.id) INTO ids FROM changed n JOIN before o ON o.id = n.id
   WHERE (n.title, n.type_id, n.place_id, n.version, n.created_by, n.created_by_token, n.deleted_at IS NULL)
         IS DISTINCT FROM
         (o.title, o.type_id, o.place_id, o.version, o.created_by, o.created_by_token, o.deleted_at IS NULL);
  IF ids IS NOT NULL THEN
    PERFORM app.search_index('page', ids);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER page_search_changed AFTER UPDATE ON app.page
  REFERENCING OLD TABLE AS before NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_pages_changed();

-- Beside app.search_token_renamed. The name tells which of the many pages of a token it still stands at.
CREATE FUNCTION app.search_page_token_renamed() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ids uuid[];
BEGIN
  SELECT array_agg(e.object_id) INTO ids FROM app.search_entry e
   WHERE e.kind = 'page' AND e.token_name = OLD.name
     AND e.object_id IN (SELECT v.page_id FROM app.page_version v WHERE v.created_by_token = NEW.id
                         UNION SELECT g.page_id FROM app.page_change g WHERE g.created_by_token = NEW.id);
  IF ids IS NOT NULL THEN
    PERFORM app.search_index('page', ids);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER api_token_search_page_name AFTER UPDATE ON app.api_token
  FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name) EXECUTE FUNCTION app.search_page_token_renamed();

-- As before, with two more filters in the request, both for pages only:
--   types       ids of page types
--   pages       ids, one of them has to be the page or above it. One that the account does not see or
--               that is in the trash is like none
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
  -- Two ways to look at the plain words, for a few objects and for all of them.
  plain_of   CONSTANT text := CASE WHEN title_only THEN 'split_part(t.plain, ''|'', 1)' ELSE 't.plain' END;
  like_one   CONSTANT text := '%s EXISTS (SELECT 1 FROM app.search_plain t WHERE t.kind = e.kind
    AND t.object_id = e.object_id AND ' || plain_of || ' LIKE %L OFFSET 0)';
  like_all   CONSTANT text := '((e.kind, e.object_id) %s IN (SELECT t.kind, t.object_id
    FROM app.search_plain t WHERE ' || plain_of || ' %s LIKE %L)) IS TRUE';
  max_ones   CONSTANT integer := 20000;

  visible    uuid[] := ARRAY(SELECT app.places_with_permission('project.view'));
  history    uuid[] := ARRAY(SELECT app.places_with_permission('project.history'));
  active     uuid[]; -- the visible ones that are not archived
  places     uuid[]; -- the visible ones that the request asks for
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
  likes      text[]    := '{}'; -- what the words of a hit have to look like as well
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
  IF cardinality(places) = 0 THEN
    RETURN nothing;
  END IF;
  IF cardinality(places) <= max_places THEN
    in_places := '(e.place_id = ANY ($1) OR e.more_place_ids && $1)';
    SELECT string_agg(format('''ꞌꞌ%s''', p), '|')::tsquery INTO at_places FROM unnest(places) p;
  ELSE
    -- As a test of the row only, so that the planner does not fetch the objects by their place.
    in_places := format(at_one_of, '$1');
  END IF;
  sees := CASE WHEN EXISTS (SELECT unnest(places) EXCEPT SELECT unnest(history))
    THEN '(e.is_open OR ' || format(at_one_of, '$2') || ')' ELSE 'true' END;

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
  IF request ? 'kinds' AND request -> 'counts' IS DISTINCT FROM 'true' THEN
    filters := filters || format(' AND e.kind = ANY (%L::text[])',
                             ARRAY(SELECT jsonb_array_elements_text(request -> 'kinds')));
  END IF;

  IF request ? 'groups' THEN
    spaces := ARRAY(SELECT DISTINCT p.workspace_id FROM app.place p WHERE p.id = ANY (places));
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
      IF types[n] = 'word' THEN
        q := CASE WHEN term.clean LIKE '% %' THEN app.search_words(term.clean, false)
                  ELSE app.search_forms(term.clean) END;
      ELSIF types[n] = 'contains' THEN
        tokens := ARRAY(SELECT DISTINCT w.word FROM app.search_word w
                         WHERE w.workspace_id = ANY (spaces) AND w.word LIKE '%' || term.clean || '%'
                         LIMIT max_parts + 1);
        IF term.clean LIKE '% %' OR cardinality(tokens) > max_parts THEN
          q := NULL;
          likes[n] := '%' || term.clean || '%';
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
          likes[n] := '% ' || term.clean || ' %';
        END IF;
        IF NOT term.negated AND (term.type = 'word' OR likes[n] IS NULL) THEN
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
                     in_places, CASE WHEN title_only THEN 'AND e.title_words @@ $4' ELSE '' END)
        INTO ok USING places, history, coalesce(forms[i] && at_places, forms[i]), forms[i];
      CONTINUE WHEN ok;
      extra := app.search_similar(cleans[i], spaces);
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
        ELSIF likes[i] IS NULL THEN
          excluded := coalesce(excluded || forms[i], forms[i]);
        END IF;
        i := i + 1;
      ELSE
        q := NULL;
        ok := true; -- One query says it all.
        either := '{}';
        j := i;
        WHILE j <= n AND groups[j] = groups[i] LOOP
          ok := ok AND NOT nots[j] AND likes[j] IS NULL;
          q := coalesce(q || forms[j], q, forms[j]);
          either := either || CASE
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

    -- The sequences and parts that every hit has to hold or must not hold.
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
                          FROM (SELECT count(*) FILTER (WHERE t.plain LIKE %L) AS n, count(*) AS of_all
                                  FROM app.search_plain t TABLESAMPLE SYSTEM (1)) x', likes[i])
          INTO common, few USING max_ones;
        IF few THEN
          -- Looked up beforehand, every process would do it again otherwise.
          EXECUTE format($sql$
            SELECT sum(cardinality(k.ids)) <= $1,
                   string_agg(format('e.kind = %%L AND e.object_id = ANY (%%L)', k.kind, k.ids), ' OR ')
              FROM (SELECT x.kind, array_agg(x.object_id) AS ids
                      FROM (SELECT t.kind, t.object_id FROM app.search_plain t
                             WHERE %s %s LIKE %L LIMIT $1 + 1) x
                     GROUP BY x.kind) k
          $sql$, plain_of, CASE WHEN common THEN 'NOT' ELSE '' END, likes[i]) INTO few, listed USING max_ones;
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
        SELECT e.kind, e.object_id, %1$s AS sees,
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
        SELECT m.kind, m.object_id, m.sees, m.moment,
               m.title_score * 2000 + CASE WHEN (SELECT by_text FROM mode)
                 THEN (SELECT app.search_score(b.words, $4, $5) FROM app.search_entry b
                        WHERE b.kind = m.kind AND b.object_id = m.object_id)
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
          FROM page p JOIN app.search_entry e ON e.kind = p.kind AND e.object_id = p.object_id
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
    $sql$, sees, in_places, conds)
      INTO result
      USING places, history, active, direct, loose, request, max_ranked, max_count, marks,
            ARRAY(SELECT DISTINCT left(app.unaccent(m[1]), 1) FROM regexp_matches(marks::text, '''ꞌ?([^'']+)', 'g') m),
          parts, below;
    EXIT WHEN tried OR n = 0 OR result -> 'counts' <> '{}';
    tried := true;
  END LOOP;
  RETURN result;
END;
$$;

-- The pages that are there already. The content of those still stored as Markdown was never derived:
-- the worker does it, acting as who wrote the text, like after a change.
SELECT app.search_index('page', NULL);
INSERT INTO app.job (type, key, payload, max_attempts)
  SELECT 'page_content', p.id, jsonb_build_object('pageId', p.id, 'accountId', v.created_by, 'tokenId', v.created_by_token),
         2147483647
    FROM app.page p
    JOIN app.page_head h ON h.page_id = p.id AND h.state_revision IS NULL
    JOIN app.page_version v ON v.page_id = p.id AND v.number = p.version
   WHERE p.deleted_at IS NULL AND v.created_by IS NOT NULL AND btrim(v.content) <> ''
     AND NOT EXISTS (SELECT 1 FROM app.page_content c WHERE c.page_id = p.id)
  ON CONFLICT DO NOTHING;
