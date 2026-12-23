-- Files are found by the text of their current version too, and a hit can name the page, slide or
-- sheet it is in.

-- Where the pages, slides or sheets begin in the text, as the reader tells it, counted in characters,
-- and what each is, such as page:3. NULL for other formats and for what was read before.
ALTER TABLE app.file_text
  ADD COLUMN section_starts integer[],
  ADD COLUMN section_ids    text[];

-- As before, with the sections. A caller that knows none leaves them out.
DROP FUNCTION app.record_file_text(uuid, integer, text, text, boolean, text);
CREATE FUNCTION app.record_file_text(
  target uuid, version_number integer, result text, found text, cut boolean, why text,
  starts integer[] DEFAULT NULL, ids text[] DEFAULT NULL
) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO app.file_text AS t (file_id, number, state, content, truncated, reason, section_starts, section_ids)
    SELECT v.file_id, v.number, result, found, cut, why, starts, ids FROM app.file_version v
     WHERE v.file_id = target AND v.number = version_number
       AND app.acting_account() IS NULL AND app.file_version_is_readable(v)
       FOR KEY SHARE
  ON CONFLICT (file_id, number) DO UPDATE
    SET state = excluded.state, content = excluded.content, truncated = excluded.truncated,
        reason = excluded.reason, tried_at = excluded.tried_at,
        section_starts = excluded.section_starts, section_ids = excluded.section_ids
$$;

-- The body is the text of the current version, if it has one and may be read, and behind it the
-- content type as a section of its own, so that no excerpt of the text runs into it.
DROP FUNCTION app.search_source_file(uuid[]);
CREATE FUNCTION app.search_source_file(ids uuid[]) RETURNS TABLE (
    object_id uuid, workspace_id uuid, place_ids uuid[], parent_kind text, parent_id uuid, title text, body text,
    person_id uuid, token_name text, is_open boolean, changed_at timestamptz, status_id uuid, label_ids uuid[],
    archived boolean, meta text, starts integer[], headings text[])
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT f.id, f.workspace_id, ARRAY[COALESCE(f.project_id, f.teamspace_id)], NULL, NULL::uuid, f.name,
         coalesce(x.text || E'\n', '') || v.content_type, v.created_by,
         (SELECT a.name FROM app.api_token a WHERE a.id = v.created_by_token),
         false, v.created_at, NULL::uuid, '{}'::uuid[], false, v.content_type,
         CASE WHEN x.text IS NULL THEN '{1}' ELSE coalesce(s.found_at, '{1}') || (length(x.text) + 2) END,
         CASE WHEN x.text IS NULL THEN ARRAY[NULL::text]
              ELSE coalesce(s.found_ids, ARRAY[NULL::text]) || NULL::text END
    FROM app.file f JOIN app.file_version v ON v.file_id = f.id AND v.number = f.version
    LEFT JOIN app.file_text t ON t.file_id = v.file_id AND t.number = v.number
                             AND app.file_version_is_readable(v)
   -- Cut here, so that the content type is within what app.search_index takes.
   CROSS JOIN LATERAL (
     SELECT normalize(left(t.content, 99999 - length(v.content_type)), NFC) AS text OFFSET 0) x
   CROSS JOIN LATERAL (
     SELECT array_agg(u.start ORDER BY u.n) AS found_at, array_agg(u.id ORDER BY u.n) AS found_ids
       FROM unnest(t.section_starts, t.section_ids) WITH ORDINALITY u (start, id, n)
      WHERE u.start <= length(x.text)) s
   -- Until a version is released, only whoever uploaded it knows of the file.
   WHERE f.only_for IS NULL AND (ids IS NULL OR f.id = ANY (ids))
$$;

-- As before, and for a file with its metadata apart from its text: every word of the text counts once,
-- so that a long one is not ranked higher, and the metadata counts twice, so that it beats the text.
CREATE OR REPLACE FUNCTION app.search_index(of_kind text, ids uuid[]) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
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

-- The plain words of a long text lie apart from the row, and to read those of thousands takes seconds.
-- So the row holds the beginning, where most of what is in many texts is found, and always the title.
ALTER TABLE app.search_plain ADD COLUMN head text NOT NULL GENERATED ALWAYS AS (
  CASE WHEN length(plain) > 8000 THEN left(plain, greatest(2000, strpos(plain, '|'))) ELSE '' END) STORED;
ALTER TABLE app.search_plain ALTER head SET STORAGE MAIN, ALTER head SET COMPRESSION lz4;
-- Added before that, the beginning of a long text may lie apart as well.
UPDATE app.search_plain SET plain = plain WHERE head <> '';

-- Hashes of the words that stand next to each other, those in the title once more with another seed.
-- As numbers, because the pairs themselves would make the index several times as large.
CREATE FUNCTION app.search_pairs(plain text) RETURNS bigint[]
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT ARRAY(
    SELECT DISTINCT hashtextextended(p.word || ' ' || p.next, p.seed)
      FROM (SELECT x.seed, t.word, lead(t.word) OVER (PARTITION BY x.seed ORDER BY t.n) AS next
              FROM (VALUES (0, plain), (1, split_part(plain, '|', 1))) x (seed, words)
             CROSS JOIN LATERAL unnest(string_to_array(x.words, ' ')) WITH ORDINALITY t (word, n)) p
     WHERE p.word NOT IN ('', '|') AND p.next NOT IN ('', '|'))
$$;

-- As before, except for what is tested on the plain words: a sequence of words comes from the index over
-- pairs, and a long text is read only where neither that nor its beginning tells.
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

CREATE TRIGGER file_text_search_added AFTER INSERT ON app.file_text REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('file', 'file_id');
CREATE TRIGGER file_text_search_changed AFTER UPDATE ON app.file_text REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('file', 'file_id');
CREATE TRIGGER file_text_search_removed AFTER DELETE ON app.file_text REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('file', 'file_id');

-- The files that are there already, also those whose text does not change their body.
DELETE FROM app.search_entry WHERE kind = 'file';
SELECT app.search_index('file', NULL);

-- After the entries, as that over the words.
CREATE INDEX search_plain_pairs_idx ON app.search_plain USING gin (app.search_pairs(plain))
  WITH (gin_pending_list_limit = 512);
-- ANALYZE would take the pairs of thousands of texts apart and hold all of them in memory.
ALTER INDEX app.search_plain_pairs_idx ALTER COLUMN 1 SET STATISTICS 0;
