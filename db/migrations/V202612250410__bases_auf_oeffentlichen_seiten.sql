-- A base on a public page. Somebody who manages both the place of the page and the base shows it there, by one
-- public link, in one block. What that shows is held here as it was confirmed: the fields, the filter, the order
-- and the groups. Whatever changes later in the view, the page or the base adds nothing to it.
--
-- Visitors never read the tables of the base. The worker writes what they see as finished texts into `content`,
-- and app.read_public_base gives that and nothing else.

CREATE TABLE app.public_base (
  id            uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id  uuid        NOT NULL,
  share_id      uuid        NOT NULL REFERENCES app.public_share (id) ON DELETE CASCADE,
  -- Of the page, as in the share.
  place_id      uuid        NOT NULL,
  page_id       uuid        NOT NULL,
  base_id       uuid        NOT NULL,
  table_id      uuid        NOT NULL,
  -- As the block names it, null for one without. Not a reference: what is shown does not come from the view.
  view_id       uuid,
  definition    jsonb       NOT NULL
                CHECK (jsonb_typeof(definition) = 'object' AND octet_length(definition::text) <= 400000),
  -- Stands for the definition, so that a view that has changed since can be told.
  print         text        NOT NULL,
  version       integer     NOT NULL DEFAULT 1,
  -- Whose rights the entries are read with. Without this account nothing is shown.
  created_by    uuid        NOT NULL REFERENCES app.auth_user (id) ON DELETE CASCADE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  -- For the worker: when the content has to be made again, null when nothing has changed. A claim that runs out
  -- is that of a worker that died.
  due_at        timestamptz DEFAULT now(),
  claim         uuid,
  claimed_until timestamptz,
  read_at       timestamptz,
  -- Null until it is made, and as long as it cannot be told what may be shown.
  content       jsonb       CHECK (jsonb_typeof(content) = 'object' AND octet_length(content::text) <= 4000000),
  withheld      boolean     GENERATED ALWAYS AS (content IS NULL AND read_at IS NOT NULL) STORED,
  UNIQUE NULLS NOT DISTINCT (share_id, page_id, base_id, view_id),
  FOREIGN KEY (page_id, place_id, workspace_id) REFERENCES app.page (id, place_id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (base_id, workspace_id) REFERENCES app.base (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (table_id, base_id, workspace_id)
    REFERENCES app.base_table_with_trash (id, base_id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX public_base_page_idx ON app.public_base (page_id);
CREATE INDEX public_base_place_idx ON app.public_base (place_id);
CREATE INDEX public_base_base_idx ON app.public_base (base_id);
CREATE INDEX public_base_table_idx ON app.public_base (table_id);
CREATE INDEX public_base_created_by_idx ON app.public_base (created_by);

-- Neither the definition, which names what the filter compares with, nor the content. Only app.publish_base adds
-- and changes.
REVOKE ALL ON app.public_base FROM buketz_app;
GRANT SELECT (id, workspace_id, share_id, place_id, page_id, base_id, table_id, view_id, print, version, withheld),
      DELETE ON app.public_base TO buketz_app;

-- For a person who manages the place of the page or the base. Either of them may end it.
ALTER TABLE app.public_base ENABLE ROW LEVEL SECURITY;
CREATE POLICY public_base_select ON app.public_base FOR SELECT
  USING ((SELECT app.acting_token()) IS NULL
         AND (place_id IN (SELECT app.places_with_permission('project.manage'))
           OR base_id IN (SELECT app.places_with_permission('project.manage'))));
CREATE POLICY public_base_delete ON app.public_base FOR DELETE
  USING (app.acting_token() IS NULL
         AND (app.has_place_permission(place_id, 'project.manage')
           OR app.has_place_permission(base_id, 'project.manage')));

-- Tables of which something has changed. Rows are only added, so that nobody who writes entries waits for anybody.
CREATE TABLE app.public_base_change (table_id uuid NOT NULL);
REVOKE ALL ON app.public_base_change FROM buketz_app;
ALTER TABLE app.public_base_change ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------------------- what is shown

-- Whether the stored content of a page has a block with exactly this base and view.
CREATE FUNCTION app.page_shows_base(content jsonb, base uuid, view uuid) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM jsonb_path_query(content, 'strict $.** ? (@.type == "base")') b (block)
     WHERE lower(b.block #>> '{attrs,base}') = base::text
       AND lower(b.block #>> '{attrs,view}') IS NOT DISTINCT FROM view::text)
$$;

-- Whether all of it still holds, apart from the block, the link itself and the switch of the workspace.
CREATE FUNCTION app.is_public_base_valid(of app.public_base) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM app.public_share s
      JOIN app.base_table_with_trash t ON t.id = (of).table_id AND t.base_id = (of).base_id AND t.deleted_at IS NULL
      JOIN app.auth_user u ON u.id = (of).created_by AND u.locked_at IS NULL AND u.deleted_at IS NULL
     WHERE s.id = (of).share_id AND s.place_id = (of).place_id
       AND app.is_page_published(s.place_id, s.page_id, (of).page_id)
       AND NOT app.is_private_place(s.place_id) AND NOT app.is_private_place((of).base_id)
       AND NOT app.is_place_trashed(s.place_id) AND NOT app.is_place_trashed((of).base_id)
       AND app.account_has_place_permission(u.id, s.place_id, 'project.manage')
       AND app.account_has_place_permission(u.id, (of).base_id, 'project.manage'))
$$;
REVOKE EXECUTE ON FUNCTION app.page_shows_base(jsonb, uuid, uuid), app.is_public_base_valid(app.public_base)
  FROM PUBLIC;

-- What a block of a public page shows of its base. Like the other functions app.read_public_*: it takes the link
-- itself, checks it in full every time and does not ask who is acting. No row for everything that is not public,
-- whatever the reason.
CREATE FUNCTION app.read_public_base(link text, page uuid, base uuid, view uuid)
  RETURNS TABLE (name text, table_name text, content text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT x.name, t.name, b.content::text
    FROM app.public_share s
    JOIN app.public_base b ON b.share_id = s.id AND b.page_id = page AND b.base_id = base
                          AND b.view_id IS NOT DISTINCT FROM view
    JOIN app.base x ON x.id = b.base_id
    JOIN app.base_table_with_trash t ON t.id = b.table_id
    JOIN app.page_content c ON c.page_id = b.page_id
   WHERE s.token = link AND b.content IS NOT NULL
     AND EXISTS (SELECT 1 FROM app.open_public_share(link))
     AND app.is_public_base_valid(b) AND app.page_shows_base(c.content, base, view)
$$;

-- ------------------------------------------------------------------------------------- showing it

-- Shows a base in a block, or again after its view has changed. expected is the version that is there, null for
-- none. False when something of it no longer fits, whatever it is: src/lib/shares/public-bases.ts has told why before.
CREATE FUNCTION app.publish_base(share uuid, page uuid, base uuid, of_table uuid, view uuid, shown jsonb,
                                 shown_print text, expected integer) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  place CONSTANT uuid := (SELECT s.place_id FROM app.public_share s WHERE s.id = share);
  ws uuid;
  is_done boolean;
BEGIN
  IF app.acting_account() IS NULL OR app.acting_token() IS NOT NULL THEN
    RAISE EXCEPTION 'only a person publishes a base'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'public_base_token';
  END IF;
  IF place IS NULL THEN
    RETURN false;
  END IF;
  -- Whoever deletes one of the places or takes the right there waits, as in app.check_public_share.
  PERFORM app.lock_place_members(p.id) FROM (SELECT unnest(ARRAY[place, base]) AS id ORDER BY 1) p;
  PERFORM app.lock_places(ARRAY[place, base]);
  PERFORM 1 FROM app.base_table_with_trash t WHERE t.id = of_table FOR SHARE;
  SELECT p.workspace_id INTO ws FROM app.page p WHERE p.id = page AND p.place_id = place FOR SHARE;
  -- So that the block does not go meanwhile.
  PERFORM 1 FROM app.page_content c WHERE c.page_id = page FOR SHARE;
  PERFORM 1 FROM app.public_share s WHERE s.id = share FOR KEY SHARE;
  IF NOT FOUND OR ws IS NULL
     OR NOT app.has_place_permission(place, 'project.manage') OR NOT app.has_place_permission(base, 'project.manage')
     OR NOT EXISTS (SELECT 1 FROM app.base b WHERE b.id = base AND b.workspace_id = ws)
     OR NOT EXISTS (SELECT 1 FROM app.base_table_with_trash t WHERE t.id = of_table AND t.base_id = base)
     OR NOT EXISTS (SELECT 1 FROM app.workspace_setting s WHERE s.workspace_id = ws AND s.public_shares)
     OR (view IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM app.base_view v WHERE v.id = view AND v.table_id = of_table
            UNION ALL SELECT 1 FROM app.base_page_view v WHERE v.id = view AND v.table_id = of_table))
     OR NOT EXISTS (SELECT 1 FROM app.page_content c WHERE c.page_id = page AND app.page_shows_base(c.content, base, view))
  THEN
    RETURN false;
  END IF;
  IF expected IS NULL THEN
    INSERT INTO app.public_base (workspace_id, share_id, place_id, page_id, base_id, table_id, view_id,
                                 definition, print, created_by)
    VALUES (ws, share, place, page, base, of_table, view, shown, shown_print, app.acting_account())
    ON CONFLICT DO NOTHING;
  ELSE
    UPDATE app.public_base b
       SET table_id = of_table, definition = shown, print = shown_print, version = b.version + 1,
           created_by = app.acting_account(), due_at = now(), claim = NULL, claimed_until = NULL, read_at = NULL,
           content = NULL
     WHERE b.share_id = share AND b.page_id = page AND b.base_id = base AND b.view_id IS NOT DISTINCT FROM view
       AND b.version = expected;
  END IF;
  is_done := FOUND;
  IF is_done AND NOT (SELECT app.is_public_base_valid(b) FROM app.public_base b
                       WHERE b.share_id = share AND b.page_id = page AND b.base_id = base
                         AND b.view_id IS NOT DISTINCT FROM view) THEN
    RAISE EXCEPTION 'nothing in a personal area is published, nor what is deleted or not part of the share'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'public_base_target';
  END IF;
  RETURN is_done;
END;
$$;

-- --------------------------------------------------------------------------------------- how it ends

-- For good, like a public share: what comes back is shown again only by a person.
CREATE FUNCTION app.end_public_bases() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'trashed_place' THEN
      DELETE FROM app.public_base b WHERE b.base_id = COALESCE(NEW.place_id, OLD.place_id);
    WHEN 'base_table_with_trash' THEN
      DELETE FROM app.public_base b WHERE b.table_id = NEW.id;
    WHEN 'page_content' THEN
      DELETE FROM app.public_base b
       WHERE b.page_id = NEW.page_id AND NOT app.page_shows_base(NEW.content, b.base_id, b.view_id);
    WHEN 'page' THEN
      IF NEW.place_id <> OLD.place_id OR NEW.deleted_at IS NOT NULL THEN
        DELETE FROM app.public_base b WHERE b.page_id = NEW.id;
      ELSE
        -- It may have left the shared page above it, with everything below.
        DELETE FROM app.public_base b USING app.public_share s
         WHERE b.place_id = NEW.place_id AND s.id = b.share_id AND s.page_id IS NOT NULL
           AND NOT app.is_page_published(s.place_id, s.page_id, b.page_id);
      END IF;
  END CASE;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trashed_place_public_bases AFTER INSERT OR DELETE ON app.trashed_place
  FOR EACH ROW EXECUTE FUNCTION app.end_public_bases();
CREATE TRIGGER base_table_public_bases AFTER UPDATE OF deleted_at ON app.base_table_with_trash
  FOR EACH ROW WHEN ((OLD.deleted_at IS NULL) <> (NEW.deleted_at IS NULL))
  EXECUTE FUNCTION app.end_public_bases();
CREATE TRIGGER page_content_public_bases AFTER UPDATE ON app.page_content
  FOR EACH ROW WHEN (OLD.content IS DISTINCT FROM NEW.content) EXECUTE FUNCTION app.end_public_bases();
-- BEFORE, because the foreign key looks at the end of the statement.
CREATE TRIGGER page_end_public_bases BEFORE UPDATE OF place_id, deleted_at ON app.page
  FOR EACH ROW WHEN (OLD.place_id <> NEW.place_id OR (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL))
  EXECUTE FUNCTION app.end_public_bases();
CREATE TRIGGER page_leaves_public_bases AFTER UPDATE OF parent_id ON app.page
  FOR EACH ROW WHEN (OLD.place_id = NEW.place_id AND OLD.parent_id IS DISTINCT FROM NEW.parent_id)
  EXECUTE FUNCTION app.end_public_bases();

-- What no trigger sees: the publisher lost a role or a group, or the account was locked. app.read_public_base has
-- given nothing since then already.
CREATE FUNCTION app.end_invalid_public_bases() RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker ends them' USING ERRCODE = 'insufficient_privilege';
  END IF;
  DELETE FROM app.public_base b WHERE NOT app.is_public_base_valid(b);
END;
$$;

-- ------------------------------------------------------------------------------------- the content

-- Once per statement, and over at once for tables that are not public.
CREATE FUNCTION app.note_public_base_change() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO app.public_base_change (table_id)
  SELECT DISTINCT b.table_id FROM app.public_base b
   WHERE EXISTS (SELECT 1 FROM changed c WHERE c.table_id = b.table_id);
  RETURN NULL;
END;
$$;
CREATE TRIGGER base_entry_public_added AFTER INSERT ON app.base_entry_with_trash REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.note_public_base_change();
CREATE TRIGGER base_entry_public_changed AFTER UPDATE ON app.base_entry_with_trash REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.note_public_base_change();
CREATE TRIGGER base_entry_public_removed AFTER DELETE ON app.base_entry_with_trash REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.note_public_base_change();
CREATE TRIGGER base_field_public_changed AFTER UPDATE ON app.base_field_with_trash REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.note_public_base_change();
CREATE TRIGGER base_field_option_public_changed AFTER UPDATE ON app.base_field_option REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.note_public_base_change();
CREATE TRIGGER base_formula_public_changed AFTER UPDATE ON app.base_formula_with_trash REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.note_public_base_change();

-- The next one whose content has to be made, for one minute. No row when there is none.
CREATE FUNCTION app.take_public_base()
  RETURNS TABLE (id uuid, claim uuid, base_id uuid, table_id uuid, account_id uuid, definition jsonb)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker makes them' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Shortly after a change, but not more often than every ten seconds.
  WITH noted AS (DELETE FROM app.public_base_change RETURNING table_id)
  UPDATE app.public_base b
     SET due_at = LEAST(b.due_at, GREATEST(now() + interval '2 seconds', b.read_at + interval '10 seconds'))
   WHERE b.table_id IN (SELECT n.table_id FROM noted n);
  RETURN QUERY
  UPDATE app.public_base b
     SET due_at = NULL, claim = gen_random_uuid(), claimed_until = now() + interval '1 minute'
   WHERE b.id = (SELECT n.id FROM app.public_base n
                  WHERE CASE WHEN n.claim IS NULL THEN n.due_at ELSE n.claimed_until END <= now()
                    AND app.is_public_base_valid(n)
                  ORDER BY n.due_at LIMIT 1 FOR UPDATE SKIP LOCKED)
  RETURNING b.id, b.claim, b.base_id, b.table_id, b.created_by, b.definition;
END;
$$;

-- again: when it has to be made again although nothing changes, null for never.
CREATE FUNCTION app.keep_public_base(of uuid, of_claim uuid, made jsonb, again interval) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker makes them' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Without the claim it was shown anew meanwhile, or another worker has taken it over.
  UPDATE app.public_base b
     SET content = made, read_at = now(), due_at = LEAST(b.due_at, now() + again), claim = NULL, claimed_until = NULL
   WHERE b.id = of AND b.claim = of_claim;
END;
$$;
