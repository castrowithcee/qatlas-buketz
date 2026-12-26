-- What whoever holds a share reads of the page: how far it reaches up and down, the files it shows
-- and its entry in the search. As before only while buketz.shared_pages is on, but app.search, which
-- names a shared page without its place.

-- The pages below which everything is shared with the acting account. The way from a page to the one
-- above it is known to the account only where that one is among them: of two pages shared by
-- themselves nothing tells that one lies below the other.
CREATE FUNCTION app.shared_with_subpages() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH RECURSIVE reached (id) AS (
    SELECT p.id FROM app.account_shares(app.acting_account()) s JOIN app.page p ON p.id = s.page_id
     WHERE s.subpages AND p.deleted_at IS NULL
    UNION
    SELECT c.id FROM reached r JOIN app.page c ON c.parent_id = r.id WHERE c.deleted_at IS NULL
  )
  -- With the limits of the token.
  SELECT r.id FROM reached r WHERE r.id IN (SELECT app.shared_pages('project.view'))
$$;

-- The files that shared pages show and that everybody in the place of the page sees. One of another
-- place stays closed, as does one that is only for whoever uploaded it.
CREATE FUNCTION app.shared_files() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT f.id
    FROM app.page p
    JOIN app.page_file_usage u ON u.page_id = p.id
    JOIN app.file f ON f.id = u.file_id AND f.place_id = p.place_id
   WHERE p.id IN (SELECT app.shared_pages('project.view'))
     AND f.only_for IS NULL AND f.deleted_at IS NULL
$$;

-- app.file_version and app.page_file_usage follow app.file.
CREATE POLICY file_shared_select ON app.file FOR SELECT
  USING ((SELECT current_setting('buketz.shared_pages', true)) = 'on'
         AND id IN (SELECT app.shared_files()));
-- These do so as well, but nobody needs them for a shared page.
CREATE POLICY file_text_not_shared ON app.file_text AS RESTRICTIVE
  USING ((SELECT current_setting('buketz.shared_pages', true)) IS DISTINCT FROM 'on');
CREATE POLICY task_attachment_not_shared ON app.task_attachment AS RESTRICTIVE
  USING ((SELECT current_setting('buketz.shared_pages', true)) IS DISTINCT FROM 'on');

-- app.search_section follows app.search_entry.
CREATE POLICY search_entry_shared_select ON app.search_entry FOR SELECT
  USING ((SELECT current_setting('buketz.shared_pages', true)) = 'on'
         AND kind = 'page' AND object_id IN (SELECT app.shared_pages('project.view')));

-- As before, also for an address that names a place behind the question mark.
CREATE OR REPLACE FUNCTION app.search_link_title(attrs jsonb) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN attrs ? 'kind' OR attrs ? 'target' OR attrs ->> 'href' IS NULL
                OR attrs ->> 'href' ~* '^/|^https?://[^/]+/(workspaces/[0-9a-f-]{36}|api/v1)([/?#]|$)|[?&](ort|workspace)=[0-9a-f-]{36}'
              THEN NULL ELSE coalesce(attrs ->> 'title', attrs ->> 'href') END
$$;

-- As before, without the words that link to an address of this instance. Not everybody who reads the
-- page sees what they lead to, and whoever reads it through a share does not see the words either.
CREATE OR REPLACE FUNCTION app.search_page_text(content jsonb)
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
                        WHEN 'text' THEN CASE WHEN NOT i.value ? 'marks' OR NOT EXISTS (
                            SELECT 1 FROM jsonb_path_query(i.value, '$.marks[*] ? (@.type == "link").attrs') a (attrs)
                             WHERE app.search_link_title(a.attrs) IS NULL) THEN i.value ->> 'text' END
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

SELECT app.request_search_rebuild('page');

-- As before, and also the pages that are shared with the account. They have no place, and nothing of
-- the answer depends on it: the place in a hit is null.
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
  homes      uuid[]; -- the places they are in, only for the index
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
  IF request -> 'archived' IS DISTINCT FROM 'true' AND NOT request ?| ARRAY['types', 'pages']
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
  IF cardinality(places) + cardinality(homes) <= max_places THEN
    in_places := '(e.place_id = ANY ($1) OR e.more_place_ids && $1)';
    SELECT string_agg(format('''ꞌꞌ%s''', p), '|')::tsquery INTO at_places FROM unnest(places || homes) p;
  ELSE
    -- As a test of the row only, so that the planner does not fetch the objects by their place.
    in_places := format(at_one_of, '$1');
  END IF;
  IF cardinality(shared) > 0 THEN
    -- Each query that asks it gives them a number of its own.
    in_places := format('(%s OR e.kind = ''page'' AND e.object_id = ANY (:shared))', in_places);
  END IF;
  sees := CASE WHEN cardinality(shared) > 0
                 OR EXISTS (SELECT unnest(places) EXCEPT SELECT unnest(history))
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
