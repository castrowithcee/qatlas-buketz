-- Who sees the history and the earlier versions in a project: everybody whose role holds
-- project.history, or only those who manage the project. Teamspaces have no such setting.

ALTER TABLE app.project
  ADD COLUMN history_access text NOT NULL DEFAULT 'editors' CHECK (history_access IN ('editors', 'managers'));
CREATE INDEX project_history_restricted_idx ON app.project (workspace_id) INCLUDE (id)
  WHERE history_access = 'managers';

-- As before, and in a restricted project project.history counts only from a role that holds
-- project.manage too. This is the one place for that: every question about a right in a place ends
-- here. Owners hold only what comes with project.manage and need no condition. For any other
-- permission the first part of the new condition is true.
CREATE OR REPLACE FUNCTION app.account_places(account uuid, perm text)
  RETURNS TABLE (place_id uuid, workspace_id uuid)
  LANGUAGE sql STABLE AS $$
  SELECT r.place_id, r.workspace_id FROM app.place_roles(account) r
   WHERE r.workspace_id = ANY (ARRAY(
           SELECT wm.workspace_id FROM app.workspace_member wm WHERE wm.user_id = account))
     AND r.role_id = ANY (ARRAY(
           SELECT x.id FROM app.role x JOIN app.role_permission rp ON rp.role_id = x.id
            WHERE x.level = 'project' AND rp.permission = perm))
     AND (perm <> 'project.history'
       OR r.role_id = ANY (ARRAY(
            SELECT x.id FROM app.role x JOIN app.role_permission rp ON rp.role_id = x.id
             WHERE x.level = 'project' AND rp.permission = 'project.manage'))
       OR NOT (r.place_id = ANY (ARRAY(
            SELECT p.id FROM app.project p
             WHERE p.history_access = 'managers'
               AND p.workspace_id = ANY (ARRAY(
                     SELECT wm.workspace_id FROM app.workspace_member wm WHERE wm.user_id = account))))))
  UNION ALL
  SELECT o.place_id, o.workspace_id FROM app.owned_places(account) o
   WHERE EXISTS (
     SELECT 1 FROM app.role_permission m JOIN app.role_permission rp ON rp.role_id = m.role_id
      WHERE m.permission = 'project.manage' AND rp.permission = perm)
$$;

-- A restriction can end what a connection to an open page may do, see app.notify_access.
CREATE TRIGGER project_history_access_changed AFTER UPDATE OF history_access ON app.project
  FOR EACH ROW WHEN (OLD.history_access <> NEW.history_access)
  EXECUTE FUNCTION app.notify_access('workspace_id');

-- As before, and a restriction does not keep an editor from giving the role of an editor: whoever
-- gets it sees no more of the history than they do themselves.
CREATE OR REPLACE FUNCTION app.may_give_place_role(p uuid, role_uuid uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM app.role_permission rp
     WHERE rp.role_id = role_uuid AND NOT app.has_place_permission(p, rp.permission)
       AND NOT (rp.permission = 'project.history' AND EXISTS (
         SELECT 1 FROM app.place_roles(app.acting_account()) r
          WHERE r.place_id = p AND app.role_has_permission(r.role_id, 'project.history'))))
$$;

-- As before, but person and time of a deletion count only with project.history in one of the places,
-- as in app.search: without it the order and the cursor know the day in UTC, and the filter by
-- person matches nothing.
CREATE OR REPLACE FUNCTION app.search_trash(request jsonb) RETURNS jsonb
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
  history    uuid[] := ARRAY(SELECT app.places_with_permission('project.history'));
  -- Whether the account may know who deleted e and at what time.
  sees       CONSTANT text := '((e.place_id = ANY ($11) OR e.more_place_ids && $11) IS TRUE)';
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
    conds := conds || format(' AND %s AND e.deleted_by = ANY (%L::uuid[])', sees,
                             app.search_ids(request -> 'people'));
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
      SELECT e.kind, e.object_id, %1$s AS sees,
             CASE WHEN %1$s THEN e.deleted_at ELSE date_trunc('day', e.deleted_at, 'UTC') END AS shown_at
        FROM %2$s WHERE true %3$s
    ), total AS (
      SELECT m.kind, count(*) AS n FROM m GROUP BY m.kind
    ), page AS (
      SELECT * FROM m
       WHERE (NOT $4 ? 'kinds' OR $4 -> 'kinds' ? m.kind)
         AND (NOT $4 ? 'after' OR (m.shown_at, m.kind, m.object_id)
           < (($4 -> 'after' ->> 'at')::timestamptz, $4 -> 'after' ->> 'kind', ($4 -> 'after' ->> 'id')::uuid))
       ORDER BY m.shown_at DESC, m.kind DESC, m.object_id DESC
       LIMIT ($4 ->> 'limit')::integer
    ), hits AS (
      SELECT p.*, e.words, e.place_id || e.more_place_ids AS place_ids, e.deleted_with
        FROM page p JOIN app.search_trash_entry e ON e.kind = p.kind AND e.object_id = p.object_id
    )
    SELECT jsonb_build_object(
      'hits', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                 'kind', h.kind, 'id', h.object_id, 'score', 0, 'sees', h.sees,
                 'at', to_char(h.shown_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
                 'place', (SELECT x FROM unnest(h.place_ids) x WHERE x = ANY ($1) ORDER BY x <> ALL ($3), x LIMIT 1),
                 'places', to_jsonb(ARRAY(SELECT x FROM unnest(h.place_ids) x WHERE x = ANY ($6))),
                 'hiddenPlaces', (SELECT count(*) FROM unnest(h.place_ids) x WHERE x <> ALL ($6)),
                 'below', app.count_deleted_below(h.kind, h.object_id),
                 'deletedWith', (SELECT w.object_id FROM app.search_trash_entry w
                                  WHERE w.kind = h.kind AND w.object_id = h.deleted_with
                                    AND w.object_id <> h.object_id
                                    AND (w.place_id || w.more_place_ids) && $5))
                 ORDER BY h.shown_at DESC, h.kind DESC, h.object_id DESC), '[]') FROM hits h),
      'counts', (SELECT coalesce(jsonb_object_agg(t.kind, least(t.n, $10 + 1)), '{}') FROM total t),
      'marks', (SELECT coalesce(jsonb_agg(DISTINCT w.word), '[]')
                  FROM (SELECT substr(l, 2) AS word FROM hits h, unnest(tsvector_to_array(h.words)) l
                         WHERE $7 IS NOT NULL AND l LIKE 'ꞌ%%' OFFSET 0) w
                 WHERE left(app.unaccent(w.word), 1) = ANY ($8) AND app.search_vector(w.word) @@ $7),
      'byText', false)
  $sql$, sees, entries, conds)
    INTO result
    USING places, most, active, request, editable, visible, marks,
          ARRAY(SELECT DISTINCT left(app.unaccent(m[1]), 1) FROM regexp_matches(marks::text, '''ꞌ?([^'']+)', 'g') m),
          below, max_count, history;
  RETURN result;
END;
$$;
