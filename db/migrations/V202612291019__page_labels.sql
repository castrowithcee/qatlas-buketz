-- The labels of a page, like those of a task. They count as a part of its title: every change of them is a new entry of
-- app.page_version.

-- Neither is written any more. They stay for an older version of the app that still runs during the update, and in the
-- entries it wrote.
ALTER TABLE app.page ALTER COLUMN type_id DROP NOT NULL;
ALTER TABLE app.page_version
  ALTER COLUMN type_id DROP NOT NULL,
  -- By id. Null for an entry from before pages had labels: then the label of its type counts, see app.page_type.
  ADD COLUMN label_ids uuid[];
-- An import can name a label as well, by the id that the API still gives a page type.
ALTER TABLE app.page_import DROP CONSTRAINT page_import_default_type_id_workspace_id_fkey;
ALTER TABLE app.page_import_source DROP CONSTRAINT page_import_source_default_type_id_workspace_id_fkey;

-- The foreign keys follow once it is filled: each row would lock its page until then.
CREATE TABLE app.page_label (
  page_id      uuid NOT NULL,
  label_id     uuid NOT NULL,
  workspace_id uuid NOT NULL,
  PRIMARY KEY (page_id, label_id)
);
CREATE INDEX page_label_label_idx ON app.page_label (label_id, page_id);

ALTER TABLE app.page_label ENABLE ROW LEVEL SECURITY;
-- The subselects are subject to the policies of app.page. No update policy.
CREATE POLICY page_label_select ON app.page_label FOR SELECT
  USING (EXISTS (SELECT 1 FROM app.page p WHERE p.id = page_id));
CREATE POLICY page_label_insert ON app.page_label FOR INSERT
  WITH CHECK (EXISTS (SELECT 1 FROM app.page p
                       WHERE p.id = page_id AND app.has_place_permission(p.place_id, 'project.edit')));
CREATE POLICY page_label_delete ON app.page_label FOR DELETE
  USING (EXISTS (SELECT 1 FROM app.page p
                  WHERE p.id = page_id AND app.has_place_permission(p.place_id, 'project.edit')));

-- As before, also for what is taken away from a page.
CREATE OR REPLACE FUNCTION app.check_page_unlocked() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  of_page uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.page_id ELSE NEW.page_id END;
  found_protection text;
BEGIN
  SELECT p.protection INTO found_protection FROM app.page p WHERE p.id = of_page FOR SHARE;
  IF found_protection = 'locked' THEN
    RAISE EXCEPTION 'the page is locked' USING ERRCODE = 'check_violation', CONSTRAINT = 'page_locked';
  END IF;
  RETURN NULL;
END;
$$;
-- At depth 0 no deletion that takes such a row along, and not what follows from the type of the page below.
CREATE TRIGGER page_label_editors AFTER INSERT OR DELETE ON app.page_label
  FOR EACH ROW WHEN (app.acting_account() IS NOT NULL AND pg_trigger_depth() = 0)
  EXECUTE FUNCTION app.check_page_part_editor();
CREATE TRIGGER page_label_locked AFTER INSERT OR DELETE ON app.page_label
  FOR EACH ROW WHEN (app.acting_account() IS NOT NULL AND pg_trigger_depth() = 0)
  EXECUTE FUNCTION app.check_page_unlocked();

-- Temporary, goes with app.page.type_id: the type that an older version of the app gives a page during the update
-- becomes its label, and takes the place of the label of the type before. All other labels stay.
CREATE FUNCTION app.follow_page_type() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  -- Waits for the end of the migration that fills the table, whose rows it does not see before.
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('page_label_fill', 0));
  IF TG_OP = 'UPDATE' THEN
    DELETE FROM app.page_label l USING app.page_type t
     WHERE l.page_id = NEW.id AND t.id = OLD.type_id AND t.label_id = l.label_id;
  END IF;
  INSERT INTO app.page_label (page_id, label_id, workspace_id)
  SELECT NEW.id, t.label_id, t.workspace_id FROM app.page_type t WHERE t.id = NEW.type_id AND t.label_id IS NOT NULL
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$$;
CREATE TRIGGER page_type_added AFTER INSERT ON app.page
  FOR EACH ROW WHEN (NEW.type_id IS NOT NULL) EXECUTE FUNCTION app.follow_page_type();
CREATE TRIGGER page_type_changed AFTER UPDATE OF type_id ON app.page
  FOR EACH ROW WHEN (OLD.type_id IS DISTINCT FROM NEW.type_id) EXECUTE FUNCTION app.follow_page_type();

-- As before, with the labels instead of the type.
CREATE OR REPLACE FUNCTION app.save_page_version(page uuid, saved integer, saved_blocks jsonb, why text, label text)
  RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  found_page record;
  -- All of one length, one entry per actor.
  accounts uuid[];
  tokens uuid[];
  latest timestamptz[];
  added integer;
  -- What is saved.
  found_revision integer;
  found_blocks jsonb := saved_blocks;
BEGIN
  -- The lock of the head orders the changes of the content.
  SELECT p.workspace_id, p.title, h.revision, COALESCE(h.covered_revision, 0) AS covered,
         ARRAY(SELECT l.label_id FROM app.page_label l WHERE l.page_id = p.id ORDER BY 1) AS label_ids INTO found_page
    FROM app.page p JOIN app.page_head h ON h.page_id = p.id
   WHERE p.id = page AND p.deleted_at IS NULL
     AND (app.may_write_page(p.id, p.place_id) OR (app.acting_account() IS NULL AND why = 'automatic'))
     FOR UPDATE OF h;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the page cannot be edited' USING ERRCODE = 'insufficient_privilege';
  END IF;
  found_revision := COALESCE(saved, found_page.revision);

  -- The changes of the content, and those of title and labels since the last version with content.
  SELECT array_agg(o.account ORDER BY o.at, o.account, o.token), array_agg(o.token ORDER BY o.at, o.account, o.token),
         array_agg(o.latest ORDER BY o.at, o.account, o.token)
    INTO accounts, tokens, latest
    FROM (
      SELECT x.account, x.token, min(x.at) AS at, max(x.at) AS latest FROM (
        SELECT c.created_by AS account, c.created_by_token AS token, c.created_at AS at
          FROM app.page_change c
         WHERE c.page_id = page AND c.revision > found_page.covered AND c.revision <= found_revision
        UNION ALL
        SELECT v.created_by, v.created_by_token, v.created_at
          FROM app.page_version v
         WHERE v.page_id = page AND v.number > COALESCE((
                 SELECT max(l.number) FROM app.page_version l
                  WHERE l.page_id = page AND (l.content IS NOT NULL OR l.blocks IS NOT NULL)), 0)
      ) x GROUP BY x.account, x.token
    ) o;
  -- Whoever asks for a version gets one. Otherwise only what is new counts, and an older revision
  -- never comes after a newer one.
  IF why <> 'requested' AND (accounts IS NULL OR found_revision < found_page.covered) THEN
    RETURN NULL;
  END IF;
  -- What the agent itself has changed before belongs to its own version.
  IF why = 'before_agent' AND NOT EXISTS (
    SELECT 1 FROM unnest(accounts, tokens) o (account, token)
     WHERE (o.account, o.token) IS DISTINCT FROM (app.acting_account(), app.acting_token())
  ) THEN
    RETURN NULL;
  END IF;

  IF found_blocks IS NULL THEN
    SELECT v.blocks INTO found_blocks FROM app.page_version v
     WHERE v.page_id = page AND v.revision = found_revision ORDER BY v.number DESC LIMIT 1;
  END IF;
  IF found_blocks IS NULL THEN
    SELECT c.content INTO found_blocks FROM app.page_content c
     WHERE c.page_id = page AND c.revision = found_revision;
  END IF;
  IF found_blocks IS NULL THEN
    RETURN NULL;
  END IF;

  added := app.next_page_version(page);
  -- Nobody asked for the one that the worker saves.
  INSERT INTO app.page_version (page_id, workspace_id, number, title, label_ids, reason, name, revision,
                                format, blocks, created_by, created_by_token, created_at, last_change_at)
  VALUES (page, found_page.workspace_id, added, found_page.title, found_page.label_ids, why, label, found_revision,
          (found_blocks->>'formatVersion')::integer, found_blocks,
          CASE WHEN why <> 'automatic' THEN app.acting_account() END,
          CASE WHEN why <> 'automatic' THEN app.acting_token() END, clock_timestamp(),
          -- Whoever asks for a version does something of their own, the others are as old as what they hold. One of
          -- an older text is as old as that, whatever became of the title since.
          CASE WHEN why <> 'requested' THEN COALESCE(
            (SELECT c.created_at FROM app.page_change c
              WHERE c.page_id = page AND c.revision = found_revision AND found_revision < found_page.revision),
            (SELECT max(l.at) FROM unnest(latest) l (at))) END);
  INSERT INTO app.page_version_actor (page_id, workspace_id, number, position, account_id, token_id, token_name,
                                      last_change_at)
  SELECT page, found_page.workspace_id, added, o.position, o.account, o.token,
         (SELECT t.name FROM app.api_token t WHERE t.id = o.token), o.latest
    FROM unnest(accounts, tokens, latest) WITH ORDINALITY o (account, token, latest, position)
   WHERE o.account IS NOT NULL;
  UPDATE app.page_head h SET covered_revision = GREATEST(found_page.covered, found_revision) WHERE h.page_id = page;
  RETURN added;
END;
$$;
