-- What is in the trash, found over all places where the account may edit.
--
-- It has a table and a search of its own, so that app.search neither visits nor counts it. Only its
-- words are in app.search_word with the others, which says of none of them where it is. A kind of
-- object that has a trash registers here with
--
--   1. app.search_kind.has_trash,
--   2. app.search_trash_source_<kind>(ids uuid[]), which returns what is in the trash of these
--      objects, or of all for NULL,
--   3. app.count_deleted_below, if a deletion takes other objects along.
--
-- The triggers that call app.search_index for the kind keep both tables up to date. They have to see
-- a change of every column that the source returns.

ALTER TABLE app.search_kind ADD COLUMN has_trash boolean NOT NULL DEFAULT false;
UPDATE app.search_kind SET has_trash = true WHERE kind IN ('task', 'page');

CREATE TYPE app.search_trash_source AS (
  object_id          uuid,
  workspace_id       uuid,
  place_ids          uuid[],
  title              text,
  body               text,
  status_id          uuid,
  label_ids          uuid[],
  type_id            uuid,
  deleted_at         timestamptz,
  deleted_by         uuid,
  deleted_token_name text,
  deleted_with       uuid,
  version            integer
);

-- Every search visits the rows, so the texts and the vectors lie elsewhere and leave them short.
CREATE TABLE app.search_trash_entry (
  object_id          uuid        NOT NULL,
  workspace_id       uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  place_id           uuid        NOT NULL,
  deleted_by         uuid,
  deleted_with       uuid,
  status_id          uuid,
  type_id            uuid,
  -- The end follows from app.trash_end whenever somebody asks.
  deleted_at         timestamptz NOT NULL,
  version            integer     NOT NULL,
  kind               text        NOT NULL REFERENCES app.search_kind (kind),
  more_place_ids     uuid[],
  label_ids          uuid[]      NOT NULL,
  deleted_token_name text,
  title              text        NOT NULL,
  title_words        tsvector    NOT NULL,
  words              tsvector    NOT NULL,
  -- ' title | body ' as cleaned words, as in app.search_plain.
  plain              text        NOT NULL,
  body               text        NOT NULL,
  PRIMARY KEY (kind, object_id)
) WITH (toast_tuple_target = 500);
ALTER TABLE app.search_trash_entry
  ALTER words SET STORAGE EXTERNAL,
  ALTER plain SET COMPRESSION lz4,
  ALTER body SET COMPRESSION lz4;
CREATE INDEX search_trash_entry_place_id_idx ON app.search_trash_entry (place_id);
CREATE INDEX search_trash_entry_more_place_ids_idx ON app.search_trash_entry USING gin (more_place_ids)
  WHERE more_place_ids IS NOT NULL;
CREATE INDEX search_trash_entry_workspace_id_idx ON app.search_trash_entry (workspace_id);
CREATE INDEX search_trash_entry_words_idx ON app.search_trash_entry USING gin (words)
  WITH (gin_pending_list_limit = 512);

ALTER TABLE app.search_trash_entry ENABLE ROW LEVEL SECURITY;
-- Only the triggers write. The places and deleted_with may be hidden from the actor.
REVOKE ALL ON app.search_trash_entry FROM buketz_app;
GRANT SELECT (kind, object_id, workspace_id, type_id, title, body, deleted_at, deleted_by,
              deleted_token_name, version) ON app.search_trash_entry TO buketz_app;
CREATE POLICY search_trash_entry_select ON app.search_trash_entry FOR SELECT
  USING (app.trash_until(workspace_id, deleted_at) > now()
         AND (place_id IN (SELECT app.places_with_permission('project.edit'))
              OR EXISTS (SELECT 1 FROM unnest(more_place_ids) p
                          WHERE p IN (SELECT app.places_with_permission('project.edit')))));

CREATE FUNCTION app.search_trash_source_task(ids uuid[]) RETURNS SETOF app.search_trash_source
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT t.id, t.workspace_id,
         ARRAY(SELECT tp.project_id FROM app.task_project tp WHERE tp.task_id = t.id ORDER BY 1),
         t.title, t.description, t.status_id,
         ARRAY(SELECT l.label_id FROM app.task_label l WHERE l.task_id = t.id ORDER BY 1), NULL::uuid,
         t.deleted_at, t.deleted_by, t.deleted_token_name, t.deleted_with, t.version
    FROM app.task t
   WHERE t.deleted_at IS NOT NULL AND (ids IS NULL OR t.id = ANY (ids))
$$;

CREATE FUNCTION app.search_trash_source_page(ids uuid[]) RETURNS SETOF app.search_trash_source
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p.id, p.workspace_id, ARRAY[p.place_id], p.title, coalesce(t.body, ''), NULL::uuid, '{}'::uuid[],
         p.type_id, p.deleted_at, p.deleted_by, p.deleted_token_name, p.deleted_with, p.version
    FROM app.page p
    LEFT JOIN app.page_content c ON c.page_id = p.id
    LEFT JOIN LATERAL app.search_page_text(c.content) t ON true
   WHERE p.deleted_at IS NOT NULL AND (ids IS NULL OR p.id = ANY (ids))
$$;

-- How many objects below this one the same deletion took and restoring it brings back, also hidden
-- ones. Internal.
CREATE FUNCTION app.count_deleted_below(of_kind text, root uuid) RETURNS integer
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE of_kind
    WHEN 'task' THEN (
      WITH RECURSIVE below (id, deletion) AS (
        SELECT t.id, t.deleted_with FROM app.task t WHERE t.id = root
        UNION ALL
        SELECT c.id, c.deleted_with
          FROM below
          JOIN app.task_parent h ON h.parent_id = below.id
          JOIN app.task c ON c.id = h.task_id AND c.deleted_with = below.deletion)
      SELECT count(*)::integer - 1 FROM below)
    WHEN 'page' THEN (
      WITH RECURSIVE below (id, deletion) AS (
        SELECT p.id, p.deleted_with FROM app.page p WHERE p.id = root
        UNION ALL
        SELECT c.id, c.deleted_with
          FROM below JOIN app.page c ON c.parent_id = below.id AND c.deleted_with = below.deletion)
      SELECT count(*)::integer - 1 FROM below)
    ELSE 0 END
$$;

-- Makes the entries of these objects again, or of all of the kind for NULL.
CREATE FUNCTION app.search_trash_index(of_kind text, ids uuid[]) RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.search_kind k WHERE k.kind = of_kind AND k.has_trash) THEN
    RETURN;
  END IF;
  -- For the same reason as in app.search_entry_index.
  PERFORM 1 FROM app.search_trash_entry e
    WHERE e.kind = of_kind AND (ids IS NULL OR e.object_id = ANY (ids))
    ORDER BY e.object_id FOR UPDATE;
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
    )
    INSERT INTO app.search_word (workspace_id, word)
    SELECT DISTINCT e.workspace_id, w
      FROM entries e, unnest(string_to_array(e.plain, ' ')) w
     WHERE w NOT IN ('', '|')
       AND NOT EXISTS (SELECT 1 FROM app.search_word x
                        WHERE x.workspace_id = e.workspace_id AND x.word = w)
  $sql$, 'search_trash_source_' || of_kind) USING of_kind, ids;
END;
$$;

-- What the triggers call. An object that leaves one of the tables may have to enter the other. A later
-- change of how the entries of app.search_entry are made belongs in app.search_entry_index.
ALTER FUNCTION app.search_index(text, uuid[]) RENAME TO search_entry_index;
CREATE FUNCTION app.search_index(of_kind text, ids uuid[]) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.search_entry_index(of_kind, ids);
  PERFORM app.search_trash_index(of_kind, ids);
END;
$$;
REVOKE EXECUTE ON FUNCTION app.search_index(text, uuid[]), app.search_trash_index(text, uuid[]),
  app.count_deleted_below(text, uuid) FROM PUBLIC;

-- As before, with the trash, whose words stay.
CREATE OR REPLACE FUNCTION app.rebuild_search_index() RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  -- A change at the same time could count on a word that is taken away here.
  LOCK TABLE app.search_entry, app.search_word, app.search_trash_entry IN SHARE ROW EXCLUSIVE MODE;
  DELETE FROM app.search_entry;
  DELETE FROM app.search_word;
  DELETE FROM app.search_trash_entry;
  PERFORM app.search_index(k.kind, NULL) FROM app.search_kind k;
END;
$$;

-- As before, and for all that the trash shows of a deletion.
CREATE OR REPLACE FUNCTION app.search_pages_changed() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ids uuid[];
BEGIN
  SELECT array_agg(n.id) INTO ids FROM changed n JOIN before o ON o.id = n.id
   WHERE (n.title, n.type_id, n.place_id, n.version, n.created_by, n.created_by_token,
          n.deleted_at, n.deleted_by, n.deleted_token_name, n.deleted_with)
         IS DISTINCT FROM
         (o.title, o.type_id, o.place_id, o.version, o.created_by, o.created_by_token,
          o.deleted_at, o.deleted_by, o.deleted_token_name, o.deleted_with);
  IF ids IS NOT NULL THEN
    PERFORM app.search_index('page', ids);
  END IF;
  RETURN NULL;
END;
$$;

SELECT app.search_trash_index(k.kind, NULL) FROM app.search_kind k WHERE k.has_trash;

-- app.search for what is in the trash: the same request and the same search language, but
--   people, from, until   ask who deleted it and when
--   titleOnly, pages      look at deleted objects only
-- and the last deleted one comes first, with and without a text. Only places with project.edit count,
-- and what is over by the rule of the worker is gone, whether the worker was there or not.
--
-- Returns the same as app.search, and for every hit the places that the account sees and the number of
-- the others, how many objects below it come back with it, and which one took it along if the account
-- reaches that one.
CREATE FUNCTION app.search_trash(request jsonb) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET jit = off
  -- Changed below. This keeps the change inside the function.
  SET enable_seqscan = on
AS $$
DECLARE
  max_count  CONSTANT integer := 1000;
  max_places CONSTANT integer := 50;
  title_only CONSTANT boolean := coalesce((request ->> 'titleOnly')::boolean, false);
  words_of   CONSTANT text := CASE WHEN title_only THEN 'e.title_words' ELSE 'e.words' END;
  plain_of   CONSTANT text := CASE WHEN title_only THEN 'split_part(e.plain, ''|'', 1)' ELSE 'e.plain' END;
  most       CONSTANT jsonb := (SELECT i.value FROM app.instance_setting i WHERE i.key = 'trash.max_days');

  editable   uuid[] := ARRAY(SELECT app.places_with_permission('project.edit'));
  visible    uuid[] := ARRAY(SELECT app.places_with_permission('project.view'));
  active     uuid[]; -- the editable ones that are not archived
  places     uuid[]; -- the editable ones that the request asks for
  spaces     uuid[];
  entries    text; -- what the account may find there, as a table e

  -- One entry per term.
  groups     integer[] := '{}';
  types      text[]    := '{}';
  nots       boolean[] := '{}';
  cleans     text[]    := '{}';
  forms      tsquery[] := '{}'; -- NULL for a stop word and for a part of a word
  likes      text[]    := '{}'; -- what the words have to look like as well
  alone      boolean[] := '{}'; -- the only term of its group
  tests      text[]    := '{}'; -- NULL for a term that says nothing

  term       record;
  synonym    record;
  other      text;
  wanted     text[]  := '{}'; -- the keys of the words and of runs of them
  runs       jsonb   := '[]';
  joined     text;
  extra      tsquery;
  marks      tsquery; -- every word that makes a hit, each by itself
  telling    boolean := false; -- there is more to find than stop words
  ok         boolean;
  n          integer := 0;
  conds      text := '';
  below      uuid[]; -- the pages asked for with everything below them
  result     jsonb;
BEGIN
  active := ARRAY(SELECT v FROM unnest(editable) v WHERE NOT EXISTS (
    SELECT 1 FROM app.place p JOIN app.search_entry e ON e.kind = p.kind AND e.object_id = p.id
     WHERE p.id = v AND e.archived));
  places := ARRAY(
    SELECT p.id FROM app.place p
     WHERE p.id = ANY (editable)
       AND (NOT request ? 'workspaces' OR p.workspace_id = ANY (app.search_ids(request -> 'workspaces')))
       AND (NOT request ? 'places' OR p.id = ANY (app.search_ids(request -> 'places')))
       AND (request -> 'archived' IS DISTINCT FROM 'false' OR p.id = ANY (active)));
  IF cardinality(places) = 0 THEN
    RETURN '{"hits": [], "counts": {}, "marks": [], "byText": false}';
  END IF;
  -- The two ways to ask for the places are those of app.search. The end is that of app.trash_until,
  -- without asking for the settings of the workspace row by row.
  entries := '(SELECT x.* FROM app.search_trash_entry x
      LEFT JOIN app.workspace_setting s ON s.workspace_id = x.workspace_id
     WHERE app.trash_end(x.deleted_at, app.effective_trash_days(s.trash_days, $2)) > now() AND '
    || CASE WHEN cardinality(places) <= max_places
         THEN '(x.place_id = ANY ($1) OR x.more_place_ids && $1)'
         ELSE '(x.place_id = ANY ($1) OR x.more_place_ids[1] = ANY ($1) OR x.more_place_ids[2:] && $1) IS TRUE' END
    || ') e';

  IF request -> 'archived' = 'true' THEN
    conds := conds || ' AND e.place_id <> ALL ($3)
      AND NOT EXISTS (SELECT 1 FROM unnest(e.more_place_ids) p WHERE p = ANY ($3))';
  END IF;
  IF request ? 'people' THEN
    conds := conds || format(' AND e.deleted_by = ANY (%L::uuid[])', app.search_ids(request -> 'people'));
  END IF;
  IF request ? 'statuses' THEN
    conds := conds || format(' AND e.status_id = ANY (%L::uuid[])', app.search_ids(request -> 'statuses'));
  END IF;
  IF request ? 'labels' THEN
    conds := conds || format(' AND e.label_ids && %L::uuid[]', app.search_ids(request -> 'labels'));
  END IF;
  IF request ? 'types' THEN
    conds := conds || format(' AND e.type_id = ANY (%L::uuid[])', app.search_ids(request -> 'types'));
  END IF;
  IF request ? 'pages' THEN
    below := ARRAY(
      WITH RECURSIVE page (id) AS (
        SELECT p.id FROM app.page p
         WHERE p.id = ANY (app.search_ids(request -> 'pages')) AND p.place_id = ANY (places)
           AND (p.deleted_at IS NULL OR app.trash_until(p.workspace_id, p.deleted_at) > now())
        UNION
        SELECT c.id FROM page JOIN app.page c ON c.parent_id = page.id)
      SELECT page.id FROM page);
    conds := conds || ' AND e.kind = ''page'' AND e.object_id = ANY ($9)';
  END IF;
  IF request ? 'from' THEN
    conds := conds || format(' AND e.deleted_at >= %L::timestamp AT TIME ZONE ''UTC''', (request ->> 'from')::date);
  END IF;
  IF request ? 'until' THEN
    conds := conds || format(' AND e.deleted_at < %L::timestamp AT TIME ZONE ''UTC''',
                             (request ->> 'until')::date + 1);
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
      types[n] := CASE WHEN term.type = 'word' AND term.clean LIKE '% %'
                            AND (term.negated OR term.clean ~ '[0-9]') THEN 'phrase' ELSE term.type END;
      nots[n] := term.negated;
      cleans[n] := term.clean;
      alone[n] := term.alone;
      tests[n] := NULL;
      forms[n] := CASE WHEN types[n] = 'contains' THEN NULL
                       WHEN types[n] <> 'word' THEN app.search_words(term.clean, true)
                       WHEN term.clean LIKE '% %' THEN app.search_words(term.clean, false)
                       ELSE app.search_forms(term.clean) END;
      likes[n] := CASE WHEN types[n] = 'contains' THEN '%' || term.clean || '%'
                       WHEN types[n] <> 'word' AND term.clean LIKE '% %' THEN '% ' || term.clean || ' %' END;
      IF NOT term.negated THEN
        telling := telling OR forms[n] IS NOT NULL OR likes[n] IS NOT NULL;
        -- The caller marks sequences and parts itself.
        IF types[n] <> 'word' AND (term.type = 'word' OR likes[n] IS NULL) THEN
          extra := app.search_marks(term.clean, true);
          marks := coalesce(marks || extra, extra);
        END IF;
      END IF;
    END LOOP;
    IF n = 0 THEN
      RETURN '{"hits": [], "counts": {}, "marks": [], "byText": false}';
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
        extra := app.search_marks(other, false);
        marks := coalesce(marks || extra, extra);
        FOR i IN synonym.first .. synonym.last LOOP
          -- Only in the workspace that has the synonym.
          tests[i] := concat_ws(' OR ', tests[i], format('(e.workspace_id = %L::uuid AND %s @@ %L::tsquery)',
            synonym.workspace_id, words_of, app.search_words(other, false)));
        END LOOP;
      END LOOP;
    END LOOP;

    -- The planner does not know what it costs to read the vectors of all rows.
    PERFORM set_config('enable_seqscan', 'off', true);
    FOR i IN 1 .. n LOOP
      IF types[i] = 'word' THEN
        CONTINUE WHEN forms[i] IS NULL AND tests[i] IS NULL AND telling AND NOT nots[i] AND alone[i];
        forms[i] := coalesce(forms[i], app.search_words(cleans[i], true));
        IF NOT nots[i] THEN
          extra := app.search_marks(cleans[i], false);
          marks := coalesce(marks || extra, extra);
        END IF;
      END IF;
      tests[i] := concat_ws(' OR ',
        concat_ws(' AND ',
          CASE WHEN forms[i] IS NOT NULL THEN format('%s @@ %L::tsquery', words_of, forms[i]) END,
          CASE WHEN likes[i] IS NOT NULL THEN format('%s LIKE %L', plain_of, likes[i]) END),
        tests[i]);
      IF types[i] = 'word' AND NOT nots[i] AND length(cleans[i]) BETWEEN 4 AND 60 AND cleans[i] !~ '[ 0-9]' THEN
        EXECUTE 'SELECT EXISTS (SELECT 1 FROM ' || entries || ' WHERE ' || tests[i] || ')' INTO ok USING places, most;
        CONTINUE WHEN ok;
        -- As in app.search_similar, but only words that the account may find itself. Another form of a
        -- hidden one would tell that it exists.
        PERFORM app.similarity('', '');
        PERFORM set_config('pg_trgm.similarity_threshold', '0.18', true);
        EXECUTE 'SELECT string_agg(coalesce(app.search_forms(y.word), app.search_lexeme(''ꞌ'' || y.word))::text, ''|'')::tsquery
            FROM (SELECT w.word
                    FROM (SELECT DISTINCT s.word FROM app.search_word s
                           WHERE s.workspace_id = ANY ($4) AND s.word OPERATOR(app.%) $3) w
                   WHERE app.is_mistyped($3, w.word)
                     AND EXISTS (SELECT 1 FROM ' || entries || '
                                  WHERE e.words @@ app.search_lexeme(''ꞌ'' || w.word)'
          || CASE WHEN title_only THEN ' AND e.title_words @@ app.search_lexeme(''ꞌ'' || w.word)' ELSE '' END
          || ' OFFSET 0)
                   ORDER BY app.levenshtein($3, w.word), w.word LIMIT 200) y'
          INTO extra USING places, most, cleans[i], spaces;
        IF extra IS NOT NULL THEN
          marks := coalesce(marks || extra, extra);
          tests[i] := tests[i] || format(' OR %s @@ %L::tsquery', words_of, extra);
        END IF;
      END IF;
    END LOOP;
    SELECT conds || coalesce(string_agg(format(' AND (%s)', g.test), ''), '') INTO conds
      FROM (SELECT string_agg(CASE WHEN t.negated THEN 'NOT ' ELSE '' END || '(' || t.test || ')', ' OR ') AS test
              FROM unnest(groups, nots, tests) t (number, negated, test)
             WHERE t.test IS NOT NULL GROUP BY t.number) g;
  END IF;

  EXECUTE format($sql$
    WITH m AS MATERIALIZED (
      SELECT e.kind, e.object_id, e.deleted_at FROM %s WHERE true %s
    ), total AS (
      SELECT m.kind, count(*) AS n FROM m GROUP BY m.kind
    ), page AS (
      SELECT * FROM m
       WHERE (NOT $4 ? 'kinds' OR $4 -> 'kinds' ? m.kind)
         AND (NOT $4 ? 'after' OR (m.deleted_at, m.kind, m.object_id)
           < (($4 -> 'after' ->> 'at')::timestamptz, $4 -> 'after' ->> 'kind', ($4 -> 'after' ->> 'id')::uuid))
       ORDER BY m.deleted_at DESC, m.kind DESC, m.object_id DESC
       LIMIT ($4 ->> 'limit')::integer
    ), hits AS (
      SELECT p.*, e.words, e.place_id || e.more_place_ids AS place_ids, e.deleted_with
        FROM page p JOIN app.search_trash_entry e ON e.kind = p.kind AND e.object_id = p.object_id
    )
    SELECT jsonb_build_object(
      'hits', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                 'kind', h.kind, 'id', h.object_id, 'score', 0,
                 'at', to_char(h.deleted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
                 'place', (SELECT x FROM unnest(h.place_ids) x WHERE x = ANY ($1) ORDER BY x <> ALL ($3), x LIMIT 1),
                 'places', to_jsonb(ARRAY(SELECT x FROM unnest(h.place_ids) x WHERE x = ANY ($6))),
                 'hiddenPlaces', (SELECT count(*) FROM unnest(h.place_ids) x WHERE x <> ALL ($6)),
                 'below', app.count_deleted_below(h.kind, h.object_id),
                 'deletedWith', (SELECT w.object_id FROM app.search_trash_entry w
                                  WHERE w.kind = h.kind AND w.object_id = h.deleted_with
                                    AND w.object_id <> h.object_id
                                    AND (w.place_id || w.more_place_ids) && $5))
                 ORDER BY h.deleted_at DESC, h.kind DESC, h.object_id DESC), '[]') FROM hits h),
      'counts', (SELECT coalesce(jsonb_object_agg(t.kind, least(t.n, $10 + 1)), '{}') FROM total t),
      'marks', (SELECT coalesce(jsonb_agg(DISTINCT w.word), '[]')
                  FROM (SELECT substr(l, 2) AS word FROM hits h, unnest(tsvector_to_array(h.words)) l
                         WHERE $7 IS NOT NULL AND l LIKE 'ꞌ%%' OFFSET 0) w
                 WHERE left(app.unaccent(w.word), 1) = ANY ($8) AND app.search_vector(w.word) @@ $7),
      'byText', false)
  $sql$, entries, conds)
    INTO result
    USING places, most, active, request, editable, visible, marks,
          ARRAY(SELECT DISTINCT left(app.unaccent(m[1]), 1) FROM regexp_matches(marks::text, '''ꞌ?([^'']+)', 'g') m),
          below, max_count;
  RETURN result;
END;
$$;

-- For restoring tasks in another project. All of them only answer for tasks in the open trash that the
-- acting account may restore.

-- The projects of these tasks and whether the account may take them out of it. NULL for each hidden one.
CREATE FUNCTION app.trashed_task_projects(ids uuid[]) RETURNS TABLE (project_id uuid, allowed boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN app.has_place_permission(p.id, 'project.view') THEN p.id END, app.may_share_tasks_of(p.id)
    FROM (SELECT DISTINCT tp.project_id AS id FROM app.task_project tp
           WHERE tp.task_id = ANY (ids) AND app.has_task_trash_permission(tp.task_id)) p
$$;

-- Those whose assignee may not edit in the project.
CREATE FUNCTION app.trashed_tasks_assigned_without(ids uuid[], project uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT t.id FROM app.task t
   WHERE t.id = ANY (ids) AND t.assignee_id IS NOT NULL AND app.has_task_trash_permission(t.id)
     AND app.has_place_permission(project, 'project.edit')
     AND NOT app.account_has_place_permission(t.assignee_id, project, 'project.edit')
$$;

-- Who sees the project, but not every one of these tasks where it was.
CREATE FUNCTION app.new_readers_of_trashed_tasks(ids uuid[], project uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT m.id FROM app.accounts_with_permission(project, 'project.view') AS m (id)
   WHERE EXISTS (SELECT 1 FROM unnest(ids) AS t (id)
                  WHERE app.has_task_trash_permission(t.id)
                    AND NOT app.account_has_task_permission(m.id, t.id, 'project.view', NULL))
$$;
