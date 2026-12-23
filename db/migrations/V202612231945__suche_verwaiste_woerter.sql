-- Words that no object holds any more leave app.search_word within a day. The worker calls
-- app.remove_unused_words, which looks at a hundred words at a time.
--
-- app.search_index adds a word only if it is missing, and holds the lock of its INSERT on app.search_word
-- until its transaction ends. Words are therefore taken away under a lock that excludes this one: what
-- was written before is seen, and whoever writes afterwards sees that the word is missing.

-- Where the round over all words is.
CREATE TABLE app.search_word_round (
  one          boolean     NOT NULL PRIMARY KEY DEFAULT true CHECK (one),
  -- Done up to this word.
  workspace_id uuid        NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
  word         text        NOT NULL DEFAULT '',
  due_at       timestamptz NOT NULL DEFAULT now()
);
INSERT INTO app.search_word_round DEFAULT VALUES;
ALTER TABLE app.search_word_round ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.search_word_round FROM buketz_app;

-- Whether an object of the workspace holds the word, in the trash or not. Asks the indexes over the words
-- only: the planner does not know what it costs to read the vectors of all rows.
CREATE FUNCTION app.is_search_word_used(space uuid, word text) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
  SET enable_seqscan = off
AS $$
  SELECT EXISTS (SELECT 1 FROM app.search_entry e
                  WHERE e.words @@ (app.search_lexeme('ꞌ' || word) && app.search_lexeme('ꞌꞌ' || space)))
      OR EXISTS (SELECT 1 FROM app.search_trash_entry e
                  WHERE e.words @@ app.search_lexeme('ꞌ' || word) AND (e.workspace_id = space) IS TRUE)
$$;

-- Returns whether to go on at once. False if there is nothing to do or it is not possible now.
CREATE FUNCTION app.remove_unused_words() RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET jit = off
AS $$
DECLARE
  -- As many may be looked up again under the lock, while nobody can write.
  max_words CONSTANT integer := 100;
  done   record;
  spaces uuid[];
  words  text[];
  unused_spaces uuid[];
  unused_words  text[];
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker removes words' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT r.workspace_id, r.word INTO done FROM app.search_word_round r WHERE r.due_at <= now()
    FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  SELECT array_agg(n.workspace_id ORDER BY n.workspace_id, n.word), array_agg(n.word ORDER BY n.workspace_id, n.word)
    INTO spaces, words
    FROM (SELECT DISTINCT w.workspace_id, w.word FROM app.search_word w
           WHERE (w.workspace_id, w.word) > (done.workspace_id, done.word)
           ORDER BY w.workspace_id, w.word LIMIT max_words) n;
  IF words IS NULL THEN
    -- Twice a day, so that a word never stays for longer than one.
    UPDATE app.search_word_round r
       SET workspace_id = DEFAULT, word = DEFAULT, due_at = now() + interval '12 hours';
    RETURN false;
  END IF;

  -- First without the lock, because this takes most of the time.
  SELECT array_agg(n.space), array_agg(n.word) INTO unused_spaces, unused_words
    FROM unnest(spaces, words) n (space, word) WHERE NOT app.is_search_word_used(n.space, n.word);
  IF unused_words IS NOT NULL THEN
    BEGIN
      -- Nobody has to queue behind a waiting one.
      LOCK TABLE app.search_word IN SHARE ROW EXCLUSIVE MODE NOWAIT;
    EXCEPTION WHEN lock_not_available THEN
      RETURN false;
    END;
    DELETE FROM app.search_word w USING unnest(unused_spaces, unused_words) n (space, word)
     WHERE w.workspace_id = n.space AND w.word = n.word AND NOT app.is_search_word_used(n.space, n.word);
  END IF;
  UPDATE app.search_word_round r
     SET workspace_id = spaces[cardinality(spaces)], word = words[cardinality(words)];
  RETURN true;
END;
$$;

REVOKE EXECUTE ON FUNCTION app.is_search_word_used(uuid, text), app.remove_unused_words() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.remove_unused_words() TO buketz_app;
