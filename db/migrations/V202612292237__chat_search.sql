-- The search for messages. It has an index of its own beside app.search_entry: messages are many and short, lie in a
-- channel and not at a place, and whoever sees a place says nothing about who reads a channel. So the search for
-- everything else reads and writes nothing of it.
--
-- A trigger renews an entry in the transaction that writes the message, and the entry goes with its message. The worker
-- makes those of the messages that are there already, see app.rebuild_chat_search_step.
--
-- Who may read a message is up to app.readable_chat_channels alone, here and in the policy. The words of messages are
-- never in app.search_word: what is taken for a mistyped word would tell others that somebody wrote it. So there are no
-- similar words for messages.

CREATE TABLE app.chat_search_entry (
  message_id   uuid        PRIMARY KEY REFERENCES app.chat_message (id) ON DELETE CASCADE,
  -- Those of the message, whose channel never changes.
  channel_id   uuid        NOT NULL,
  workspace_id uuid        NOT NULL,
  person_id    uuid,
  created_at   timestamptz NOT NULL,
  -- ' words ' as app.search_clean leaves them, for sequences and parts of words.
  plain        text        NOT NULL
);
ALTER TABLE app.chat_search_entry ALTER plain SET COMPRESSION lz4;

ALTER TABLE app.chat_search_entry ENABLE ROW LEVEL SECURITY;
CREATE POLICY chat_search_entry_select ON app.chat_search_entry FOR SELECT
  USING (channel_id IN (SELECT app.readable_chat_channels()));
-- Only the trigger and the worker write.
REVOKE INSERT, UPDATE, DELETE ON app.chat_search_entry FROM buketz_app;

-- What can be found and is shown of a message. A mention is its name, and an address or a reference with the id of an
-- object says nothing: whoever reads the message does not always see the object.
CREATE FUNCTION app.chat_search_text(body text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT regexp_replace(
    regexp_replace(normalize(body, NFC), '\[(@[^]]*)\]\(buketz:account/[0-9a-f-]{36}\)', '\1', 'gi'),
    ':ref\[[^]]*\]\{[^}]*\}|(?:https?:/)?/[^\s<>()]*[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}[^\s<>()]*', '[…]', 'gi')
$$;
CREATE FUNCTION app.chat_search_plain(body text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT ' ' || app.search_clean(app.chat_search_text(body)) || ' ' $$;

-- The lexemes of an entry as in app.search_entry.words, only in the index and not in the row, which stays short. The
-- workspace is among them for its synonyms. So much more expensive than reading a row that a plan hardly ever makes them anew.
CREATE FUNCTION app.chat_search_words(plain text, space uuid) RETURNS tsvector
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE COST 100000
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT app.search_vector(btrim(plain)) || array_to_tsvector(ARRAY['ꞌꞌ' || space::text]) $$;

-- Without a list of pending entries: emptying it would hold up whoever happens to write then, and with it the channel.
CREATE INDEX chat_search_entry_words_idx ON app.chat_search_entry
  USING gin (app.chat_search_words(plain, workspace_id)) WITH (fastupdate = off);
CREATE INDEX chat_search_entry_channel_idx ON app.chat_search_entry (channel_id, created_at, message_id);
-- For the last hits of a frequent word, wherever they are.
CREATE INDEX chat_search_entry_newest_idx ON app.chat_search_entry (created_at, message_id);
CREATE INDEX chat_search_entry_person_idx ON app.chat_search_entry (person_id);

CREATE FUNCTION app.chat_message_search_changed() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.body IS NULL THEN
    DELETE FROM app.chat_search_entry e WHERE e.message_id = NEW.id;
  ELSE
    INSERT INTO app.chat_search_entry (message_id, channel_id, workspace_id, person_id, created_at, plain)
      SELECT NEW.id, NEW.channel_id, h.workspace_id, NEW.created_by, NEW.created_at, app.chat_search_plain(NEW.body)
        FROM app.chat_head h WHERE h.channel_id = NEW.channel_id
      ON CONFLICT (message_id) DO UPDATE SET person_id = EXCLUDED.person_id, plain = EXCLUDED.plain;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.chat_message_search_changed() FROM PUBLIC;
CREATE TRIGGER chat_message_search_added AFTER INSERT ON app.chat_message
  FOR EACH ROW WHEN (NEW.body IS NOT NULL) EXECUTE FUNCTION app.chat_message_search_changed();
-- Not for the numbers that a message gets with every reply and reaction.
CREATE TRIGGER chat_message_search_changed AFTER UPDATE OF body, created_by ON app.chat_message
  FOR EACH ROW WHEN (OLD.body IS DISTINCT FROM NEW.body OR OLD.created_by IS DISTINCT FROM NEW.created_by)
  EXECUTE FUNCTION app.chat_message_search_changed();

-- --------------------------------------------------------------------------------------- filling

-- A row while the worker goes through all messages, in the order of their ids.
CREATE TABLE app.chat_search_rebuild (
  one     boolean NOT NULL PRIMARY KEY DEFAULT true CHECK (one),
  last_id uuid    NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000' -- done up to here
);
ALTER TABLE app.chat_search_rebuild ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.chat_search_rebuild FROM buketz_app;

-- For a migration that changes what is found of a message. Until its turn comes, every message is found as it was.
CREATE FUNCTION app.request_chat_search_rebuild() RETURNS void
  LANGUAGE sql
  SET search_path = pg_catalog, pg_temp
AS $$ INSERT INTO app.chat_search_rebuild DEFAULT VALUES ON CONFLICT (one) DO UPDATE SET last_id = DEFAULT $$;

-- Makes the entries of the next few messages and returns whether to go on. Nobody who writes a new message waits for it,
-- and whoever changes one of these only for this step.
CREATE FUNCTION app.rebuild_chat_search_step() RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET jit = off
  -- As in app.rebuild_search_step.
  SET lock_timeout = '200ms'
AS $$
DECLARE
  max_messages CONSTANT integer := 100;
  done uuid;
  ids  uuid[];
BEGIN
  PERFORM app.only_for_worker();
  SELECT r.last_id INTO done FROM app.chat_search_rebuild r FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  ids := ARRAY(SELECT m.id FROM app.chat_message m WHERE m.id > done ORDER BY m.id LIMIT max_messages);
  IF cardinality(ids) = 0 THEN
    DELETE FROM app.chat_search_rebuild;
    RETURN false;
  END IF;
  INSERT INTO app.chat_search_entry (message_id, channel_id, workspace_id, person_id, created_at, plain)
    SELECT m.id, m.channel_id, h.workspace_id, m.created_by, m.created_at, app.chat_search_plain(m.body)
      -- Held, so that no text comes back that somebody changes or deletes meanwhile.
      FROM (SELECT x.id, x.channel_id, x.created_by, x.created_at, x.body FROM app.chat_message x
             WHERE x.id = ANY (ids) AND x.body IS NOT NULL ORDER BY x.id FOR SHARE) m
      JOIN app.chat_head h ON h.channel_id = m.channel_id
    ON CONFLICT (message_id) DO UPDATE SET person_id = EXCLUDED.person_id, plain = EXCLUDED.plain;
  UPDATE app.chat_search_rebuild r SET last_id = ids[cardinality(ids)];
  RETURN true;
END;
$$;
REVOKE EXECUTE ON FUNCTION app.request_chat_search_rebuild(), app.rebuild_chat_search_step() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.rebuild_chat_search_step() TO buketz_app;

-- As before, with the messages. Their table is locked first, because whoever writes a message with files goes on to
-- app.search_entry.
CREATE OR REPLACE FUNCTION app.rebuild_search_index() RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  -- A change at the same time could count on a word that is taken away here.
  LOCK TABLE app.chat_search_entry, app.search_entry, app.search_word, app.search_trash_entry
    IN SHARE ROW EXCLUSIVE MODE;
  DELETE FROM app.search_entry;
  DELETE FROM app.search_word;
  DELETE FROM app.search_trash_entry;
  PERFORM app.search_index(k.kind, NULL) FROM app.search_kind k;
  DELETE FROM app.chat_search_entry;
  PERFORM app.request_chat_search_rebuild();
  WHILE app.rebuild_chat_search_step() LOOP
    NULL;
  END LOOP;
END;
$$;

SELECT app.request_chat_search_rebuild();

-- ------------------------------------------------------------------------------------- searching

-- Finds the messages and replies that the acting account may read now, the last one first. Like app.search it runs with
-- the rights of the owner, takes what may be read as a set beforehand and returns no contents: {hits: [{id, at}], count,
-- marks}. Whatever is asked for besides is only looked for in these channels, so one that the account does not read
-- answers like one that does not exist, in the count as well.
--
-- The request, everything but limit optional:
--   groups      as for app.search. A word also finds its other forms and synonyms, but no similar ones
--   workspaces, places, channels, people   ids, one of them has to match
--   from, until calendar dates in UTC, both included
--   archived    whether the channel or its place is archived
--   counts      true for the number of all, at most one more than max_count
--   brief       with counts, true for no hits when there are more than max_count. To find the last ones of so many takes
--               many times as long as to know that there are so many
--   after       {at, id} of the last hit
CREATE FUNCTION app.search_messages(request jsonb) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  -- As for app.search.
  SET work_mem = '64MB'
  SET jit = off
  SET parallel_tuple_cost = 0.001
AS $$
DECLARE
  nothing   CONSTANT jsonb := '{"hits": [], "count": 0, "marks": []}';
  max_count CONSTANT integer := 1000;
  -- Rows that are read to count the hits of a frequent word, and of what leaves out others, which makes the words anew.
  max_tested  CONSTANT integer := 25000;
  max_renewed CONSTANT integer := 3000;
  -- Among so many of the last rows the hits of a frequent word are looked for.
  max_newest  CONSTANT integer := 2000;
  frequent    CONSTANT numeric := 0.05;
  -- The rows that match a query, from the index.
  matching  CONSTANT text := 'app.chat_search_words(%1$s.plain, %1$s.workspace_id) @@ %2$L';
  one_of    CONSTANT text := 'e.message_id IN (SELECT x.message_id FROM app.chat_search_entry x WHERE %s)';

  channels  uuid[];
  spaces    uuid[];

  -- One entry per term.
  groups    integer[] := '{}';
  types     text[]    := '{}';
  nots      boolean[] := '{}';
  cleans    text[]    := '{}';
  forms     tsquery[] := '{}'; -- NULL for a stop word and a part of a word
  likes     text[]    := '{}'; -- of a part of a word and several in a row, the test of the plain words
  alone     boolean[] := '{}'; -- the only term of its group

  term      record;
  synonym   record;
  other     text;
  wanted    text[] := '{}'; -- the keys of the words and of runs of them
  runs      jsonb  := '[]';
  joined    text;
  extra     tsquery;
  q         tsquery;
  ok        boolean;
  either    text[];
  telling   boolean := false; -- there is more to find than stop words
  n         integer := 0;
  i         integer;
  j         integer;

  needed    tsquery; -- every hit matches it
  excluded  tsquery;
  marks     tsquery; -- every word that makes a hit, each by itself
  filters   text := '';
  times     text := '';
  narrowed  text; -- all but the terms

  -- What makes a row a hit for certain and needs no index. NULL if the terms are not that simple.
  sure      text := '';
  positive  boolean := false; -- there is something to find, not only to leave out
  leaves    boolean;          -- of the words that the index has, there are only some to leave out
  portion   numeric := 0;     -- of such rows among the last ones of a few channels
  is_many   boolean := false; -- more than max_count for certain
  is_wide   boolean;          -- the channels have so many rows that to gather them all takes longer than those of a word
  is_brief  boolean := coalesce(request @> '{"brief": true, "counts": true}', false);
  source    text := 'app.chat_search_entry';
  newest    uuid[];
  settings  text[];
  later     text := ''; -- only what comes after the last hit
  matched   text;
  result    jsonb;
BEGIN
  channels := ARRAY(
    SELECT c.id FROM app.chat_channel c
     WHERE c.id IN (SELECT app.readable_chat_channels())
       AND (NOT request ? 'workspaces' OR c.workspace_id = ANY (app.search_ids(request -> 'workspaces')))
       AND (NOT request ? 'places' OR c.place_id = ANY (app.search_ids(request -> 'places')))
       AND (NOT request ? 'channels' OR c.id = ANY (app.search_ids(request -> 'channels')))
       AND (NOT request ? 'archived' OR (request ->> 'archived')::boolean
              = (c.archived_at IS NOT NULL OR (c.place_id IS NOT NULL AND app.is_place_archived(c.place_id)))));
  IF cardinality(channels) = 0 THEN
    RETURN nothing;
  END IF;

  IF request ? 'people' THEN
    filters := filters || format(' AND e.person_id = ANY (%L::uuid[])', app.search_ids(request -> 'people'));
  END IF;
  IF request ? 'from' THEN
    times := times || format(' AND e.created_at >= %L::timestamp AT TIME ZONE ''UTC''', (request ->> 'from')::date);
  END IF;
  IF request ? 'until' THEN
    times := times || format(' AND e.created_at < %L::timestamp AT TIME ZONE ''UTC''', (request ->> 'until')::date + 1);
  END IF;
  filters := filters || times;
  narrowed := filters;
  IF request ? 'after' THEN
    later := format(' AND (e.created_at, e.message_id) < (%L::timestamptz, %L::uuid)',
                    request -> 'after' ->> 'at', request -> 'after' ->> 'id');
  END IF;

  IF request ? 'groups' THEN
    -- The terms are taken as in app.search.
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
      forms[n] := NULL;
      likes[n] := NULL;
      IF types[n] = 'word' THEN
        forms[n] := CASE WHEN term.clean LIKE '% %' THEN app.search_words(term.clean, false)
                         ELSE app.search_forms(term.clean) END;
      ELSIF types[n] = 'contains' THEN
        likes[n] := format('e.plain LIKE %L', '%' || term.clean || '%');
      ELSE
        forms[n] := app.search_words(term.clean, true);
        IF term.clean LIKE '% %' THEN
          likes[n] := format('e.plain LIKE %L', '% ' || term.clean || ' %');
        END IF;
        IF NOT term.negated AND (term.type = 'word' OR likes[n] IS NULL) THEN
          extra := app.search_marks(term.clean, true);
          marks := coalesce(marks || extra, extra);
        END IF;
      END IF;
      telling := telling OR (NOT term.negated AND (forms[n] IS NOT NULL OR likes[n] IS NOT NULL));
    END LOOP;
    IF n = 0 THEN
      RETURN nothing;
    END IF;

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
    spaces := ARRAY(SELECT DISTINCT c.workspace_id FROM app.chat_channel c WHERE c.id = ANY (channels));
    FOR synonym IN
      SELECT DISTINCT s.workspace_id, r.first, r.last,
             ARRAY(SELECT app.search_clean(t.term) FROM unnest(s.terms, s.keys) t (term, key)
                    WHERE t.key <> r.key AND t.key <> '') AS others
        FROM app.search_synonym s, jsonb_to_recordset(runs) r (key text, first integer, last integer)
       WHERE s.workspace_id = ANY (spaces) AND s.keys && wanted AND r.key = ANY (s.keys)
    LOOP
      FOREACH other IN ARRAY synonym.others LOOP
        q := app.search_marks(other, false);
        marks := coalesce(marks || q, q);
        -- Only in the workspace that has the synonym.
        extra := app.search_words(other, false) && app.search_lexeme('ꞌꞌ' || synonym.workspace_id);
        FOR i IN synonym.first .. synonym.last LOOP
          forms[i] := coalesce(forms[i], app.search_words(cleans[i], true)) || extra;
        END LOOP;
      END LOOP;
    END LOOP;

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

    i := 1;
    WHILE i <= n LOOP
      IF alone[i] THEN
        -- Whoever has the word itself has one of its forms.
        IF likes[i] IS NOT NULL OR forms[i] IS NOT NULL THEN
          sure := sure || format(' AND %s(%s)', CASE WHEN nots[i] THEN 'NOT ' ELSE '' END,
                                 coalesce(likes[i], format('e.plain LIKE %L', '% ' || cleans[i] || ' %')));
          positive := positive OR NOT nots[i];
        END IF;
        IF nots[i] AND likes[i] IS NOT NULL THEN
          filters := filters || format(' AND NOT (%s)', likes[i]);
        ELSIF nots[i] THEN
          excluded := coalesce(excluded || forms[i], forms[i]);
        ELSE
          needed := coalesce(needed && forms[i], needed, forms[i]);
          filters := filters || coalesce(' AND ' || likes[i], '');
        END IF;
        i := i + 1;
      ELSE
        sure := NULL;
        q := NULL;
        ok := true; -- One query says it all.
        either := '{}';
        j := i;
        WHILE j <= n AND groups[j] = groups[i] LOOP
          ok := ok AND NOT nots[j] AND likes[j] IS NULL;
          q := coalesce(q || forms[j], q, forms[j]);
          either := either || format('%s (%s)', CASE WHEN nots[j] THEN 'NOT' ELSE '' END,
                                     coalesce(likes[j], format(one_of, format(matching, 'x', forms[j]))));
          j := j + 1;
        END LOOP;
        IF ok THEN
          needed := coalesce(needed && q, q);
        ELSE
          filters := filters || ' AND (' || array_to_string(either, ' OR ') || ')';
        END IF;
        i := j;
      END IF;
    END LOOP;

    -- How frequent it is where the account reads. Only the way to the hits depends on that, not what they are.
    IF positive AND sure IS NOT NULL THEN
      EXECUTE format($sql$
        SELECT coalesce(avg((true %s)::integer), 0)
          FROM (SELECT u.id FROM unnest($1) u (id) LIMIT 50) c
         CROSS JOIN LATERAL (
           SELECT e.plain FROM app.chat_search_entry e WHERE e.channel_id = c.id %s
            ORDER BY e.created_at DESC, e.message_id DESC LIMIT 10) e
      $sql$, sure, times) INTO portion USING channels;
    END IF;
    leaves := excluded IS NOT NULL AND needed IS NULL;
    IF excluded IS NOT NULL THEN
      sure := sure || ' AND NOT ' || format(matching, 'e', excluded);
      -- Every row has its workspace, so that the index has something to begin with.
      IF leaves THEN
        needed := (SELECT string_agg(app.search_lexeme('ꞌꞌ' || s.id)::text, '|')::tsquery FROM unnest(spaces) s (id));
      END IF;
      needed := needed && !!excluded;
    END IF;

    -- The index gathers all rows of a word before the first one is read. Of a frequent one a few rows tell enough.
    IF request -> 'counts' = 'true' AND sure IS NOT NULL AND (portion >= frequent OR NOT positive) THEN
      EXECUTE format($sql$
        SELECT count(*) > $2
          FROM (SELECT 1
                  FROM (SELECT e.plain, e.workspace_id FROM app.chat_search_entry e
                         WHERE e.channel_id = ANY ($1) %s LIMIT $3) e
                 WHERE true %s LIMIT $2 + 1) x
      $sql$, narrowed, sure) INTO is_many USING channels, max_count,
              CASE WHEN excluded IS NULL THEN max_tested ELSE max_renewed END;
      IF is_many AND is_brief THEN
        RETURN jsonb_build_object('hits', '[]'::jsonb, 'count', max_count + 1, 'marks', '[]'::jsonb);
      END IF;
    END IF;
    IF (is_many OR request -> 'counts' IS DISTINCT FROM 'true') AND NOT request ? 'people'
       AND sure IS NOT NULL AND (portion >= frequent OR NOT positive) THEN
      -- From the last row on, until there are enough. With too few of them nothing is won.
      EXECUTE format($sql$
        SELECT array_agg(h.message_id)
          FROM (SELECT e.message_id
                  FROM (SELECT e.* FROM app.chat_search_entry e WHERE e.channel_id = ANY ($1) %s %s
                         ORDER BY e.created_at DESC, e.message_id DESC LIMIT $3) e
                 WHERE true %s %s LIMIT $2) h
      $sql$, narrowed, later, filters, CASE WHEN needed IS NULL THEN '' ELSE 'AND ' || format(matching, 'e', needed) END)
        INTO newest USING channels, (request ->> 'limit')::integer, max_newest;
      IF cardinality(newest) < (request ->> 'limit')::integer THEN
        newest := NULL;
      END IF;
    END IF;

    is_wide := (SELECT sum(h.last_position) > 100000 FROM app.chat_head h WHERE h.channel_id = ANY (channels));
    IF needed IS NOT NULL AND (leaves OR portion >= 0.9 OR is_wide AND (is_brief OR portion < frequent)) THEN
      -- The index of the words alone, the only way by itself and without a sequential scan. When nearly every row matches,
      -- the planner sees no use in it and makes the words of each row anew. For a rare word it gathers all rows of the
      -- channels as well, because it takes the test of a row for expensive.
      source := '(SELECT x.* FROM app.chat_search_entry x WHERE ' || format(matching, 'x', needed) || ' OFFSET 0)';
    ELSIF needed IS NOT NULL THEN
      filters := filters || ' AND ' || format(matching, 'e', needed);
    END IF;
  END IF;

  IF newest IS NOT NULL THEN
    matched := $sql$
      page AS (
        SELECT e.message_id, e.created_at FROM app.chat_search_entry e WHERE e.message_id = ANY ($6)
      ), counted AS (
        SELECT 1 FROM generate_series(1, $3))
    $sql$;
  ELSIF request ?| ARRAY['groups', 'people'] THEN
    -- All of them once, for the page and the count. The planner would rather read messages from the last one on until
    -- enough of them match, which is slow for a rare word. In brief only as many as it takes to count them.
    matched := format($sql$
      m AS MATERIALIZED (
        SELECT e.message_id, e.created_at FROM %s e WHERE e.channel_id = ANY ($1) %s %s
      ), page AS (
        SELECT e.message_id, e.created_at FROM m e WHERE true %s
         ORDER BY e.created_at DESC, e.message_id DESC LIMIT %s
      ), counted AS (
        SELECT 1 FROM m LIMIT $3)
    $sql$, source, filters, CASE WHEN is_brief THEN 'LIMIT $3' ELSE '' END, later,
           CASE WHEN is_brief THEN format('CASE WHEN (SELECT count(*) FROM m) <= %s THEN $2 ELSE 0 END', max_count)
                ELSE '$2' END);
  ELSE
    -- The last ones of each channel, however many it has.
    matched := format($sql$
      page AS (
        SELECT l.* FROM unnest($1) c (id)
         CROSS JOIN LATERAL (
           SELECT e.message_id, e.created_at FROM app.chat_search_entry e WHERE e.channel_id = c.id %1$s %2$s
            ORDER BY e.created_at DESC, e.message_id DESC LIMIT $2) l
         ORDER BY l.created_at DESC, l.message_id DESC LIMIT $2
      ), counted AS (
        SELECT 1 FROM app.chat_search_entry e WHERE e.channel_id = ANY ($1) %1$s LIMIT $3)
    $sql$, filters, later);
  END IF;
  settings := ARRAY[current_setting('enable_seqscan'), current_setting('max_parallel_workers_per_gather')];
  IF source <> 'app.chat_search_entry' THEN
    PERFORM set_config('enable_seqscan', 'off', true);
  END IF;
  IF is_brief AND needed IS NOT NULL THEN
    -- Workers take longer to start than so few rows to read, and the search for everything else runs beside.
    PERFORM set_config('max_parallel_workers_per_gather', '0', true);
  END IF;
  EXECUTE 'WITH ' || matched || $sql$
    SELECT jsonb_build_object(
      'hits', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', p.message_id,
                        'at', to_char(p.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
                        ORDER BY p.created_at DESC, p.message_id DESC), '[]') FROM page p),
      'count', (SELECT count(*) FROM counted),
      -- As in app.search.
      'marks', (SELECT coalesce(jsonb_agg(DISTINCT w.word), '[]')
                  FROM (SELECT DISTINCT s.word
                          FROM page p JOIN app.chat_search_entry e ON e.message_id = p.message_id
                         CROSS JOIN LATERAL string_to_table(e.plain, ' ') s (word)
                         WHERE $4 IS NOT NULL AND s.word <> '' OFFSET 0) w
                 WHERE left(app.unaccent(w.word), 1) = ANY ($5) AND app.search_vector(w.word) @@ $4))
  $sql$ INTO result
    USING channels, (request ->> 'limit')::integer,
          CASE WHEN request -> 'counts' = 'true' THEN max_count + 1 ELSE 0 END, marks,
          ARRAY(SELECT DISTINCT left(app.unaccent(m[1]), 1) FROM regexp_matches(marks::text, '''ꞌ?([^'']+)', 'g') m),
          newest;
  PERFORM set_config('enable_seqscan', settings[1], true),
          set_config('max_parallel_workers_per_gather', settings[2], true);
  RETURN result;
END;
$$;
