-- The search over everything an account may see.
--
-- app.search_entry holds one row per object, derived from its tables by the function
-- app.search_source_<kind>. Triggers renew it in the transaction of the change, and
-- app.rebuild_search_index makes all of it again. A further kind of object registers with
--
--   1. its name in app.search_kind,
--   2. app.search_source_<kind>(ids uuid[]), which returns what is to be found of these objects, or of
--      all for NULL. What it leaves out, such as a deleted object, is not found,
--   3. a trigger on app.search_rows_changed for every table and event the source depends on.
--
-- Row level security would keep PostgreSQL from using the index, because a policy is evaluated before
-- any condition that is not leakproof. app.search therefore takes the visible places as a set and
-- returns only where something was found. The contents are read from app.search_entry, whose policy
-- applies as everywhere.

-- Trusted extensions, so that the owner of the database may create them without being superuser.
CREATE EXTENSION pg_trgm WITH SCHEMA app;
CREATE EXTENSION unaccent WITH SCHEMA app;
CREATE EXTENSION fuzzystrmatch WITH SCHEMA app;

-- Stop words are recognized before the accents go, "für" would not be one any more after that.
CREATE TEXT SEARCH DICTIONARY app.search_stop_de (TEMPLATE = pg_catalog.simple, STOPWORDS = german, ACCEPT = false);
CREATE TEXT SEARCH DICTIONARY app.search_stop_en (TEMPLATE = pg_catalog.simple, STOPWORDS = english, ACCEPT = false);
CREATE TEXT SEARCH CONFIGURATION app.search_de (COPY = pg_catalog.german);
CREATE TEXT SEARCH CONFIGURATION app.search_en (COPY = pg_catalog.english);
ALTER TEXT SEARCH CONFIGURATION app.search_de ALTER MAPPING FOR asciiword, word, numword
  WITH app.search_stop_de, app.unaccent, pg_catalog.german_stem;
ALTER TEXT SEARCH CONFIGURATION app.search_en ALTER MAPPING FOR asciiword, word, numword
  WITH app.search_stop_en, app.unaccent, pg_catalog.english_stem;

-- The words of a text in lower case with single spaces between them, so that the parser finds words
-- only, and "Angebot/Rechnung" is no path. What lies behind the first 100000 characters is not found.
-- ꞌ marks lexemes that do not come from a stemmer, see below.
CREATE FUNCTION app.search_clean(input text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT btrim(regexp_replace(lower(normalize(translate(left(input, 100000), 'ꞌ', ' '), NFC)),
                              '[^[:alnum:]]+', ' ', 'g'))
$$;

-- Three kinds of lexemes in one vector, so that one tsquery can ask for all of them: the stems of both
-- languages as they are, the words themselves as ꞌword, and with ꞌꞌ the workspace and the places of the
-- object, which app.search_index adds.
CREATE FUNCTION app.search_vector(clean text) RETURNS tsvector
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT to_tsvector('pg_catalog.simple', replace(' ' || clean, ' ', ' ꞌ'))
      || to_tsvector('app.search_de', clean) || to_tsvector('app.search_en', clean)
$$;

CREATE TABLE app.search_kind (
  kind text NOT NULL PRIMARY KEY CHECK (kind ~ '^[a-z_]+$')
);
INSERT INTO app.search_kind VALUES ('task'), ('comment'), ('project'), ('teamspace'), ('file');

-- A frequent word visits every row and reads the first columns of it. What is hardly ever read then,
-- the text and its vector, lies elsewhere and leaves the rows short.
CREATE TABLE app.search_entry (
  object_id      uuid        NOT NULL,
  workspace_id   uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  -- Whoever sees one of its places finds the object. Nearly all have only one.
  place_id       uuid        NOT NULL,
  person_id      uuid,
  status_id      uuid,
  -- What the object is a part of and is shown with, such as the task of a comment.
  parent_id      uuid,
  changed_at     timestamptz NOT NULL,
  -- Whether person and time are shown to everyone. Otherwise only with project.history.
  is_open        boolean     NOT NULL,
  -- For an object that is a place itself: what lies in it counts as archived too.
  archived       boolean     NOT NULL,
  kind           text        NOT NULL REFERENCES app.search_kind (kind),
  more_place_ids uuid[],
  title_words    tsvector    NOT NULL,
  label_ids      uuid[]      NOT NULL,
  parent_kind    text,
  title          text        NOT NULL,
  -- Set if an agent acted for the person.
  token_name     text,
  words          tsvector    NOT NULL,
  body           text        NOT NULL,
  PRIMARY KEY (kind, object_id)
) WITH (fillfactor = 90, toast_tuple_target = 700);
ALTER TABLE app.search_entry
  ALTER words SET STORAGE EXTERNAL,
  ALTER title_words SET STORAGE MAIN, ALTER title_words SET COMPRESSION lz4,
  ALTER body SET COMPRESSION lz4;
CREATE INDEX search_entry_place_id_idx ON app.search_entry (place_id);
CREATE INDEX search_entry_more_place_ids_idx ON app.search_entry USING gin (more_place_ids)
  WHERE more_place_ids IS NOT NULL;
CREATE INDEX search_entry_workspace_id_idx ON app.search_entry (workspace_id);

-- ' title | body ' as cleaned words, for what no index can tell: sequences and parts of words. Not a
-- column of the entry, because that would triple the way of every other search.
CREATE TABLE app.search_plain (
  object_id uuid NOT NULL,
  kind      text NOT NULL,
  plain     text NOT NULL,
  PRIMARY KEY (kind, object_id),
  FOREIGN KEY (kind, object_id) REFERENCES app.search_entry (kind, object_id) ON DELETE CASCADE
);
ALTER TABLE app.search_plain ALTER plain SET STORAGE MAIN, ALTER plain SET COMPRESSION lz4;

-- The words of a workspace, to find those similar to a mistyped one or with a certain part. Without a
-- unique index on purpose: two transactions with the same new word would wait for each other.
CREATE TABLE app.search_word (
  workspace_id uuid NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  word         text NOT NULL
);
CREATE INDEX search_word_word_idx ON app.search_word (workspace_id, word);
CREATE INDEX search_word_part_idx ON app.search_word USING gin (word app.gin_trgm_ops);

-- Words that stand for each other in one workspace.
CREATE TABLE app.search_synonym (
  id           uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id uuid        NOT NULL REFERENCES app.workspace (id) ON DELETE CASCADE,
  terms        text[]      NOT NULL CHECK (cardinality(terms) BETWEEN 2 AND 20),
  -- What app.search compares with the words searched for, set by a trigger.
  keys         text[]      NOT NULL,
  version      integer     NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX search_synonym_order_idx ON app.search_synonym (workspace_id, created_at, id);

-- The stem of each word, whatever form it has.
CREATE FUNCTION app.search_key(clean text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT string_agg(coalesce((tsvector_to_array(to_tsvector('app.search_de', w)))[1], w), ' ' ORDER BY n)
    FROM unnest(string_to_array(clean, ' ')) WITH ORDINALITY AS t (w, n)
$$;
CREATE FUNCTION app.set_synonym_keys() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  NEW.keys := ARRAY(SELECT coalesce(app.search_key(app.search_clean(t)), '')
                      FROM unnest(NEW.terms) WITH ORDINALITY AS x (t, n) ORDER BY n);
  RETURN NEW;
END;
$$;
CREATE TRIGGER search_synonym_keys BEFORE INSERT OR UPDATE ON app.search_synonym
  FOR EACH ROW EXECUTE FUNCTION app.set_synonym_keys();
CREATE TRIGGER search_synonym_version BEFORE UPDATE ON app.search_synonym
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.count_version();

ALTER TABLE app.search_kind ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.search_entry ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.search_plain ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.search_word ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.search_synonym ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.search_kind, app.search_plain, app.search_word FROM buketz_app;
-- Only the triggers write. more_place_ids may name places that are hidden from the actor.
REVOKE ALL ON app.search_entry FROM buketz_app;
GRANT SELECT (kind, object_id, workspace_id, parent_kind, parent_id, title, body, person_id, token_name,
              changed_at, archived) ON app.search_entry TO buketz_app;

CREATE POLICY search_entry_select ON app.search_entry FOR SELECT
  USING (place_id IN (SELECT app.places_with_permission('project.view'))
         OR EXISTS (SELECT 1 FROM unnest(more_place_ids) p
                     WHERE p IN (SELECT app.places_with_permission('project.view'))));

-- Like the catalogs, but nothing refers to an entry, so it can be deleted.
CREATE POLICY search_synonym_select ON app.search_synonym FOR SELECT
  USING (app.is_workspace_member(workspace_id));
CREATE POLICY search_synonym_insert ON app.search_synonym FOR INSERT
  WITH CHECK (app.has_workspace_permission(workspace_id, 'workspace_catalog.manage'));
CREATE POLICY search_synonym_update ON app.search_synonym FOR UPDATE
  USING (app.has_workspace_permission(workspace_id, 'workspace_catalog.manage'))
  WITH CHECK (app.has_workspace_permission(workspace_id, 'workspace_catalog.manage'));
CREATE POLICY search_synonym_delete ON app.search_synonym FOR DELETE
  USING (app.has_workspace_permission(workspace_id, 'workspace_catalog.manage'));

-- When a place itself was changed last. Nothing told so far, what exists starts with its creation.
ALTER TABLE app.project ADD COLUMN updated_at timestamptz;
ALTER TABLE app.teamspace ADD COLUMN updated_at timestamptz;
-- Without the triggers, because this raises no version.
ALTER TABLE app.project DISABLE TRIGGER USER;
ALTER TABLE app.teamspace DISABLE TRIGGER USER;
UPDATE app.project SET updated_at = created_at;
UPDATE app.teamspace SET updated_at = created_at;
ALTER TABLE app.project ENABLE TRIGGER USER;
ALTER TABLE app.teamspace ENABLE TRIGGER USER;
ALTER TABLE app.project ALTER updated_at SET DEFAULT now(), ALTER updated_at SET NOT NULL;
ALTER TABLE app.teamspace ALTER updated_at SET DEFAULT now(), ALTER updated_at SET NOT NULL;
CREATE TRIGGER project_touch BEFORE UPDATE ON app.project
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.touch_task();
CREATE TRIGGER teamspace_touch BEFORE UPDATE ON app.teamspace
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.touch_task();

-- What a kind registers of an object. The meaning of the columns is that of app.search_entry.
CREATE TYPE app.search_source AS (
  object_id    uuid,
  workspace_id uuid,
  place_ids    uuid[],
  parent_kind  text,
  parent_id    uuid,
  title        text,
  body         text,
  person_id    uuid,
  token_name   text,
  is_open      boolean,
  changed_at   timestamptz,
  status_id    uuid,
  label_ids    uuid[],
  archived     boolean
);

CREATE FUNCTION app.search_source_task(ids uuid[]) RETURNS SETOF app.search_source
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT t.id, t.workspace_id,
         ARRAY(SELECT tp.project_id FROM app.task_project tp WHERE tp.task_id = t.id ORDER BY 1),
         NULL, NULL::uuid, t.title, t.description, t.created_by,
         (SELECT a.name FROM app.api_token a WHERE a.id = t.created_by_token),
         false, t.updated_at, t.status_id,
         ARRAY(SELECT l.label_id FROM app.task_label l WHERE l.task_id = t.id ORDER BY 1), false
    FROM app.task t
   WHERE t.deleted_at IS NULL AND (ids IS NULL OR t.id = ANY (ids))
$$;

CREATE FUNCTION app.search_source_comment(ids uuid[]) RETURNS SETOF app.search_source
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT c.id, c.workspace_id,
         ARRAY(SELECT tp.project_id FROM app.task_project tp WHERE tp.task_id = c.task_id ORDER BY 1),
         -- Whoever imported it did not write it.
         'task', c.task_id, '', c.body, CASE WHEN c.imported_author IS NULL THEN c.created_by END,
         CASE WHEN c.imported_author IS NULL THEN c.token_name END,
         true, coalesce(c.edited_at, c.created_at), NULL::uuid, '{}'::uuid[], false
    FROM app.task_comment c JOIN app.task t ON t.id = c.task_id
   WHERE c.deleted_at IS NULL AND t.deleted_at IS NULL AND (ids IS NULL OR c.id = ANY (ids))
$$;

CREATE FUNCTION app.search_source_project(ids uuid[]) RETURNS SETOF app.search_source
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p.id, p.workspace_id, ARRAY[p.id], NULL, NULL::uuid, p.name, '', NULL::uuid, NULL,
         false, p.updated_at, NULL::uuid, '{}'::uuid[], p.archived_at IS NOT NULL
    FROM app.project p WHERE ids IS NULL OR p.id = ANY (ids)
$$;

CREATE FUNCTION app.search_source_teamspace(ids uuid[]) RETURNS SETOF app.search_source
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT t.id, t.workspace_id, ARRAY[t.id], NULL, NULL::uuid, t.name, t.description, NULL::uuid, NULL,
         false, t.updated_at, NULL::uuid, '{}'::uuid[], t.archived_at IS NOT NULL
    FROM app.teamspace t WHERE ids IS NULL OR t.id = ANY (ids)
$$;

CREATE FUNCTION app.search_source_file(ids uuid[]) RETURNS SETOF app.search_source
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT f.id, f.workspace_id, ARRAY[f.project_id], NULL, NULL::uuid, f.name, v.content_type, v.created_by,
         (SELECT a.name FROM app.api_token a WHERE a.id = v.created_by_token),
         false, v.created_at, NULL::uuid, '{}'::uuid[], false
    FROM app.file f JOIN app.file_version v ON v.file_id = f.id AND v.number = f.version
   -- Until a version is released, only whoever uploaded it knows of the file.
   WHERE f.only_for IS NULL AND (ids IS NULL OR f.id = ANY (ids))
$$;

-- Makes the entries of these objects again, or of all of the kind for NULL.
CREATE FUNCTION app.search_index(of_kind text, ids uuid[]) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  -- Whoever changes the same object at the same time through another table is done after this, and
  -- the next statement sees what it did.
  PERFORM 1 FROM app.search_entry e
    WHERE e.kind = of_kind AND (ids IS NULL OR e.object_id = ANY (ids))
    ORDER BY e.object_id FOR UPDATE;
  EXECUTE format($sql$
    WITH source AS MATERIALIZED (
      SELECT s.*, normalize(s.title, NFC) AS new_title, normalize(left(s.body, 100000), NFC) AS new_body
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
         person_id, token_name, is_open, changed_at, status_id, label_ids, archived, title_words, words)
      SELECT $1, m.object_id, m.workspace_id, m.place_ids[1], NULLIF(m.place_ids[2:], '{}'),
             m.parent_kind, m.parent_id, m.new_title, m.new_body, m.person_id, m.token_name, m.is_open,
             m.changed_at, m.status_id, m.label_ids, m.archived, m.title_words, m.words
        FROM made m
      ON CONFLICT (kind, object_id) DO UPDATE SET
        place_id = EXCLUDED.place_id, more_place_ids = EXCLUDED.more_place_ids,
        parent_kind = EXCLUDED.parent_kind, parent_id = EXCLUDED.parent_id,
        title = EXCLUDED.title, body = EXCLUDED.body, person_id = EXCLUDED.person_id,
        token_name = EXCLUDED.token_name, is_open = EXCLUDED.is_open, changed_at = EXCLUDED.changed_at,
        status_id = EXCLUDED.status_id, label_ids = EXCLUDED.label_ids, archived = EXCLUDED.archived,
        title_words = EXCLUDED.title_words, words = EXCLUDED.words
    ), plains AS (
      INSERT INTO app.search_plain (kind, object_id, plain)
      SELECT $1, m.object_id, m.plain FROM made m WHERE NOT m.kept
      ON CONFLICT (kind, object_id) DO UPDATE SET plain = EXCLUDED.plain
    )
    INSERT INTO app.search_word (workspace_id, word)
    SELECT DISTINCT m.workspace_id, w
      FROM made m, unnest(string_to_array(m.plain, ' ')) w
     WHERE NOT m.kept AND w NOT IN ('', '|')
       AND NOT EXISTS (SELECT 1 FROM app.search_word x
                        WHERE x.workspace_id = m.workspace_id AND x.word = w)
  $sql$, 'search_source_' || of_kind) USING of_kind, ids;
END;
$$;

-- For an AFTER trigger per statement with the transition table "changed". Arguments: the kind and the
-- column of the table that names the object.
CREATE FUNCTION app.search_rows_changed() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ids uuid[];
BEGIN
  EXECUTE format('SELECT array_agg(DISTINCT %I) FROM changed', TG_ARGV[1]) INTO ids;
  IF ids IS NOT NULL THEN
    PERFORM app.search_index(TG_ARGV[0], ids);
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER task_search_added AFTER INSERT ON app.task REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('task', 'id');
CREATE TRIGGER task_search_changed AFTER UPDATE ON app.task REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('task', 'id');
CREATE TRIGGER task_search_removed AFTER DELETE ON app.task REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('task', 'id');
CREATE TRIGGER task_label_search_added AFTER INSERT ON app.task_label REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('task', 'task_id');
CREATE TRIGGER task_label_search_removed AFTER DELETE ON app.task_label REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('task', 'task_id');
CREATE TRIGGER task_project_search_added AFTER INSERT ON app.task_project REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('task', 'task_id');
CREATE TRIGGER task_project_search_removed AFTER DELETE ON app.task_project REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('task', 'task_id');

CREATE TRIGGER task_comment_search_added AFTER INSERT ON app.task_comment REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('comment', 'id');
CREATE TRIGGER task_comment_search_changed AFTER UPDATE ON app.task_comment REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('comment', 'id');
CREATE TRIGGER task_comment_search_removed AFTER DELETE ON app.task_comment REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('comment', 'id');

CREATE TRIGGER project_search_added AFTER INSERT ON app.project REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('project', 'id');
CREATE TRIGGER project_search_changed AFTER UPDATE ON app.project REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('project', 'id');
CREATE TRIGGER project_search_removed AFTER DELETE ON app.project REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('project', 'id');
CREATE TRIGGER teamspace_search_added AFTER INSERT ON app.teamspace REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('teamspace', 'id');
CREATE TRIGGER teamspace_search_changed AFTER UPDATE ON app.teamspace REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('teamspace', 'id');
CREATE TRIGGER teamspace_search_removed AFTER DELETE ON app.teamspace REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('teamspace', 'id');

CREATE TRIGGER file_search_added AFTER INSERT ON app.file REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('file', 'id');
CREATE TRIGGER file_search_changed AFTER UPDATE ON app.file REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('file', 'id');
CREATE TRIGGER file_search_removed AFTER DELETE ON app.file REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('file', 'id');
CREATE TRIGGER file_version_search_added AFTER INSERT ON app.file_version REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('file', 'file_id');
CREATE TRIGGER file_version_search_changed AFTER UPDATE ON app.file_version REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_rows_changed('file', 'file_id');

-- A comment lies where its task lies and goes with it into the trash and back.
CREATE FUNCTION app.search_comments_moved() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  tasks uuid[];
  ids   uuid[];
BEGIN
  IF TG_TABLE_NAME = 'task' THEN
    tasks := ARRAY(SELECT n.id FROM changed n JOIN before o ON o.id = n.id
                    WHERE (o.deleted_at IS NULL) <> (n.deleted_at IS NULL));
  ELSE
    tasks := ARRAY(SELECT DISTINCT c.task_id FROM changed c);
  END IF;
  SELECT array_agg(c.id) INTO ids FROM app.task_comment c WHERE c.task_id = ANY (tasks);
  IF ids IS NOT NULL THEN
    PERFORM app.search_index('comment', ids);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER task_search_comments AFTER UPDATE ON app.task
  REFERENCING OLD TABLE AS before NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_comments_moved();
CREATE TRIGGER task_project_search_comments_added AFTER INSERT ON app.task_project
  REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_comments_moved();
CREATE TRIGGER task_project_search_comments_removed AFTER DELETE ON app.task_project
  REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.search_comments_moved();

-- app.delete_account renames the tokens of the account. Comments carry the name themselves.
CREATE FUNCTION app.search_token_renamed() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  ids uuid[];
BEGIN
  SELECT array_agg(t.id) INTO ids FROM app.task t WHERE t.created_by_token = NEW.id;
  IF ids IS NOT NULL THEN
    PERFORM app.search_index('task', ids);
  END IF;
  SELECT array_agg(DISTINCT v.file_id) INTO ids FROM app.file_version v WHERE v.created_by_token = NEW.id;
  IF ids IS NOT NULL THEN
    PERFORM app.search_index('file', ids);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER api_token_search_name AFTER UPDATE ON app.api_token
  FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name) EXECUTE FUNCTION app.search_token_renamed();

-- For the operator, and for a migration that changes a source or how a text is taken apart. Also takes
-- the words away that only deleted objects held.
CREATE FUNCTION app.rebuild_search_index() RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  -- A change at the same time could count on a word that is taken away here.
  LOCK TABLE app.search_entry, app.search_word IN SHARE ROW EXCLUSIVE MODE;
  DELETE FROM app.search_entry;
  DELETE FROM app.search_word;
  PERFORM app.search_index(k.kind, NULL) FROM app.search_kind k;
END;
$$;
SELECT app.rebuild_search_index();
-- After the entries, entry by entry it takes many times as long. The list of pending entries halves the
-- time of a change, but every search reads it as well, so it stays short (in kB).
CREATE INDEX search_entry_words_idx ON app.search_entry USING gin (words) WITH (gin_pending_list_limit = 512);

-- Only the triggers and the owner index.
REVOKE EXECUTE ON FUNCTION app.search_index(text, uuid[]), app.rebuild_search_index() FROM PUBLIC;

-- A lexeme as a query. NULL for NULL, which the operators of tsquery pass on.
CREATE FUNCTION app.search_lexeme(lexeme text) RETURNS tsquery
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT ('''' || replace(replace(lexeme, '\', '\\'), '''', '''''') || '''')::tsquery $$;

-- All forms of a word. NULL for a stop word of one of the languages, which says nothing.
CREATE FUNCTION app.search_forms(word text) RETURNS tsquery
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN de = en THEN app.search_lexeme(de) ELSE app.search_lexeme(de) || app.search_lexeme(en) END
    FROM (SELECT (tsvector_to_array(to_tsvector('app.search_de', word)))[1] AS de,
                 (tsvector_to_array(to_tsvector('app.search_en', word)))[1] AS en) stems
$$;

-- Words directly behind each other, exactly as they are. Only for the relevance: finding them this way
-- reads the vector of every row that holds the words, however far apart.
CREATE FUNCTION app.search_sequence(clean text) RETURNS tsquery
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT string_agg(app.search_lexeme('ꞌ' || w)::text, '<->' ORDER BY n)::tsquery
    FROM unnest(string_to_array(clean, ' ')) WITH ORDINALITY t (w, n)
$$;

-- All of the words, in any form or exactly as they are.
CREATE FUNCTION app.search_words(clean text, exact boolean) RETURNS tsquery
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT string_agg('(' || coalesce(CASE WHEN NOT exact THEN app.search_forms(w) END,
                                    app.search_lexeme('ꞌ' || w))::text || ')', '&')::tsquery
    FROM unnest(string_to_array(clean, ' ')) w
$$;

-- One of the words, to tell which words of a hit made it one.
CREATE FUNCTION app.search_marks(clean text, exact boolean) RETURNS tsquery
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT string_agg(coalesce(CASE WHEN NOT exact THEN app.search_forms(w) END,
                             app.search_lexeme('ꞌ' || w))::text, '|')::tsquery
    FROM unnest(string_to_array(clean, ' ')) w
$$;

-- How well the words of an object match, up to 1100. For synonyms and similar words it only counts that
-- there is one: the similar ones come from all places of the workspace, and a rank would tell how many
-- there are. Without a search_path, so that the planner can put it in place.
CREATE FUNCTION app.search_score(words tsvector, direct tsquery, loose tsquery) RETURNS integer
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
  SELECT round(1000 * coalesce(ts_rank('{1,1,1,1}', words, direct), 0))::integer
       + CASE WHEN words @@ loose THEN 100 ELSE 0 END
$$;

-- Whether a word is what was meant by a mistyped one: a letter too many, too few, wrong or swapped
-- with another, in a long word two of them.
CREATE FUNCTION app.is_mistyped(typed text, word text) RETURNS boolean
  LANGUAGE sql STABLE STRICT
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN length(w) NOT BETWEEN 3 AND 63 OR length(t) > 63 THEN false
              ELSE app.levenshtein(t, w) <= CASE WHEN length(t) < 8 THEN 1 ELSE 2 END
                OR (app.levenshtein(t, w) = 2 AND length(t) = length(w)
                    AND ARRAY(SELECT c FROM unnest(string_to_array(t, NULL)) c ORDER BY 1)
                      = ARRAY(SELECT c FROM unnest(string_to_array(w, NULL)) c ORDER BY 1)) END
    FROM (SELECT app.unaccent(typed) AS t, app.unaccent(word) AS w OFFSET 0) x
$$;

-- All forms of the words of these workspaces that a mistyped one may stand for. NULL without any.
CREATE FUNCTION app.search_similar(typed text, spaces uuid[]) RETURNS tsquery
  LANGUAGE plpgsql STABLE STRICT
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  -- The first call loads the library, which knows the setting. Swapped letters in a short word leave
  -- little in common.
  PERFORM app.similarity('', '');
  PERFORM set_config('pg_trgm.similarity_threshold', '0.18', true);
  RETURN (
    SELECT string_agg(coalesce(app.search_forms(x.word), app.search_lexeme('ꞌ' || x.word))::text, '|')::tsquery
      FROM (SELECT w.word
              FROM (SELECT DISTINCT s.word FROM app.search_word s
                     WHERE s.workspace_id = ANY (spaces) AND s.word OPERATOR(app.%) typed) w
             WHERE app.is_mistyped(typed, w.word)
             -- shortcut: with more similar words the rest is not tried, raise it if that shows.
             ORDER BY app.levenshtein(typed, w.word), w.word LIMIT 200) x);
END;
$$;

CREATE FUNCTION app.search_ids(list jsonb) RETURNS uuid[]
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT ARRAY(SELECT jsonb_array_elements_text(list)::uuid) $$;

-- Finds what the acting account may see. Returns no contents: which objects, at which place the
-- account sees them, whether it may see person and time, the key to go on from, the number per kind,
-- and in which forms the objects of the page hold the words searched for. For sequences and parts of
-- words the caller knows that itself.
--
-- The request, everything but limit optional:
--   groups      [[{type, text, not}]], every group has to match with one of its terms
--               (src/lib/search/language.ts). Without it the objects changed last.
--   titleOnly   true
--   workspaces, places, people, statuses, labels   ids, one of them has to match
--   kinds       names of kinds
--   from, until calendar dates in UTC, both included
--   archived    whether all places where the account sees the object are archived
--   counts      true for the number per kind, whatever kinds asks for, at most one more than max_count
--   after       {score, at, kind, id, byText} of the last hit
CREATE FUNCTION app.search(request jsonb) RETURNS jsonb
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
          parts;
    EXIT WHEN tried OR n = 0 OR result -> 'counts' <> '{}';
    tried := true;
  END LOOP;
  RETURN result;
END;
$$;
