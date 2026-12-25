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
  -- What a page reads at most is counted before anything is read.
  size          integer     GENERATED ALWAYS AS (octet_length(content::text)) STORED,
  -- Transactions that began before the grant could be seen did not note their changes. Until all of them are over,
  -- the content is not final: `fence` is the first one that began later.
  settled       boolean     NOT NULL DEFAULT false,
  fence         xid8,
  UNIQUE NULLS NOT DISTINCT (share_id, page_id, base_id, view_id),
  -- Without its place: a page that moves ends this with a mark, which comes after the statement.
  FOREIGN KEY (page_id) REFERENCES app.page (id) ON DELETE CASCADE,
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

-- Those that are over for good, until the worker removes them. What ends them only adds a row here and locks
-- nothing: it happens while places, memberships or accounts are changed, whose order of locks knows no public page.
CREATE TABLE app.public_base_ended (id uuid NOT NULL);
CREATE INDEX public_base_ended_id_idx ON app.public_base_ended (id);
REVOKE ALL ON app.public_base_ended FROM buketz_app;
ALTER TABLE app.public_base_ended ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION app.ended_public_bases() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT e.id FROM app.public_base_ended e $$;

-- For a person who manages the place of the page or the base. Either of them may end it.
ALTER TABLE app.public_base ENABLE ROW LEVEL SECURITY;
CREATE POLICY public_base_select ON app.public_base FOR SELECT
  USING ((SELECT app.acting_token()) IS NULL
         AND id NOT IN (SELECT app.ended_public_bases())
         AND (place_id IN (SELECT app.places_with_permission('project.manage'))
           OR base_id IN (SELECT app.places_with_permission('project.manage'))));
CREATE POLICY public_base_delete ON app.public_base FOR DELETE
  USING (app.acting_token() IS NULL
         AND id NOT IN (SELECT app.ended_public_bases())
         AND (app.has_place_permission(place_id, 'project.manage')
           OR app.has_place_permission(base_id, 'project.manage')));

-- Tables of which something has changed. Rows are only added, so that nobody who writes entries waits for anybody.
CREATE TABLE app.public_base_change (table_id uuid NOT NULL);
REVOKE ALL ON app.public_base_change FROM buketz_app;
ALTER TABLE app.public_base_change ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------------------- what is shown

-- The blocks with a base in the stored content of a page, by their first place in it.
CREATE FUNCTION app.bases_on_page(content jsonb) RETURNS TABLE (base text, view text, at bigint)
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT lower(b.block #>> '{attrs,base}'), lower(b.block #>> '{attrs,view}'), min(b.at)
    FROM jsonb_path_query(content, 'strict $.** ? (@.type == "base")') WITH ORDINALITY b (block, at)
   GROUP BY 1, 2
$$;
CREATE FUNCTION app.page_shows_base(content jsonb, base uuid, view uuid) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.bases_on_page(content) b
                  WHERE b.base = $2::text AND b.view IS NOT DISTINCT FROM $3::text)
$$;

-- Whether the account can still show a table of a base in this place.
CREATE FUNCTION app.may_show_base(account uuid, place uuid, base uuid, of_table uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM app.auth_user u
                  WHERE u.id = account AND u.locked_at IS NULL AND u.deleted_at IS NULL)
     AND EXISTS (SELECT 1 FROM app.base_table_with_trash t
                  WHERE t.id = of_table AND t.base_id = base AND t.deleted_at IS NULL)
     AND NOT app.is_private_place(place) AND NOT app.is_private_place(base)
     AND NOT app.is_place_trashed(place) AND NOT app.is_place_trashed(base)
     AND app.account_has_place_permission(account, place, 'project.manage')
     AND app.account_has_place_permission(account, base, 'project.manage')
$$;
-- Whether all of it still holds, apart from the block, the link itself and the switch of the workspace.
CREATE FUNCTION app.is_public_base_valid(of app.public_base) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NOT EXISTS (SELECT 1 FROM app.public_base_ended e WHERE e.id = (of).id)
     AND EXISTS (SELECT 1 FROM app.public_share s
                  WHERE s.id = (of).share_id AND s.place_id = (of).place_id
                    AND app.is_page_published(s.place_id, s.page_id, (of).page_id))
     AND app.may_show_base((of).created_by, (of).place_id, (of).base_id, (of).table_id)
$$;
REVOKE EXECUTE ON FUNCTION app.bases_on_page(jsonb), app.page_shows_base(jsonb, uuid, uuid),
  app.may_show_base(uuid, uuid, uuid, uuid), app.is_public_base_valid(app.public_base) FROM PUBLIC;

-- What the blocks of a public page show of their bases. Like the other functions app.read_public_*: it takes the
-- link itself, checks it in full every time and does not ask who is acting. No row for every block that is not
-- public, whatever the reason. most: no further content once this many characters have been read.
CREATE FUNCTION app.read_public_base(link text, page uuid, most integer)
  RETURNS TABLE (base_id uuid, view_id uuid, name text, table_name text, content text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH opened AS MATERIALIZED (
    SELECT s.id, s.place_id FROM app.public_share s
     WHERE s.token = link AND EXISTS (SELECT 1 FROM app.open_public_share(link))
       AND app.is_page_published(s.place_id, s.page_id, page)
  ), block AS MATERIALIZED (
    SELECT b.base, b.view, b.at FROM app.page_content c CROSS JOIN LATERAL app.bases_on_page(c.content) b
     WHERE c.page_id = page AND EXISTS (SELECT 1 FROM opened)
  ), granted AS MATERIALIZED (
    SELECT g.id, g.base_id, g.view_id, g.table_id, g.place_id, g.created_by, g.size, b.at
      FROM opened s
      JOIN app.public_base g ON g.share_id = s.id AND g.page_id = page AND g.place_id = s.place_id
      -- The first two find the blocks at once, the last one is exact.
      JOIN block b ON b.base = g.base_id::text AND COALESCE(b.view, '') = COALESCE(g.view_id::text, '')
                  AND b.view IS NOT DISTINCT FROM g.view_id::text
     WHERE g.size IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.public_base_ended e WHERE e.id = g.id)
  -- Once for all blocks of a table: OFFSET 0 keeps the check behind the DISTINCT.
  ), allowed AS MATERIALIZED (
    SELECT o.table_id, o.created_by
      FROM (SELECT DISTINCT g.table_id, g.created_by, g.place_id, g.base_id FROM granted g OFFSET 0) o
     WHERE app.may_show_base(o.created_by, o.place_id, o.base_id, o.table_id)
  ), shown AS (
    SELECT g.*, sum(g.size) OVER (ORDER BY g.at) - g.size AS before
      FROM granted g JOIN allowed a ON a.table_id = g.table_id AND a.created_by = g.created_by
  )
  SELECT n.base_id, n.view_id, x.name, t.name,
         CASE WHEN n.before < most THEN (SELECT p.content::text FROM app.public_base p WHERE p.id = n.id) END
    FROM shown n
    JOIN app.base x ON x.id = n.base_id
    JOIN app.base_table_with_trash t ON t.id = n.table_id
   ORDER BY n.at
$$;

-- ------------------------------------------------------------------------------------- showing it

-- The page and those above it, from below.
CREATE FUNCTION app.pages_above(page uuid) RETURNS uuid[]
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH RECURSIVE up (id, parent_id, depth) AS (
    SELECT p.id, p.parent_id, 0 FROM app.page p WHERE p.id = page
    UNION ALL
    SELECT p.id, p.parent_id, u.depth + 1 FROM up u JOIN app.page p ON p.id = u.parent_id
  )
  SELECT COALESCE(array_agg(u.id ORDER BY u.depth), '{}') FROM up u
$$;
REVOKE EXECUTE ON FUNCTION app.pages_above(uuid) FROM PUBLIC;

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
  way uuid[];
BEGIN
  IF app.acting_account() IS NULL OR app.acting_token() IS NOT NULL THEN
    RAISE EXCEPTION 'only a person publishes a base'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'public_base_token';
  END IF;
  IF place IS NULL THEN
    RETURN false;
  END IF;
  -- Whoever deletes one of the places, takes the right there or locks the account waits, as in
  -- app.check_public_share. Places, memberships, accounts, pages, share: in the order of everybody else.
  PERFORM app.lock_place_members(p.id) FROM (SELECT unnest(ARRAY[place, base]) AS id ORDER BY 1) p;
  PERFORM app.lock_places(ARRAY[place, base]);
  PERFORM 1 FROM app.workspace_member m JOIN app.place p ON p.id = place AND p.workspace_id = m.workspace_id
    WHERE m.user_id = app.acting_account() FOR SHARE OF m;
  PERFORM app.lock_assignee(app.acting_account());
  PERFORM 1 FROM app.auth_user u WHERE u.id = app.acting_account() FOR SHARE;
  PERFORM 1 FROM app.base_table_with_trash t WHERE t.id = of_table FOR SHARE;
  -- With all pages above it, so that none of them leaves the share meanwhile. One that did while this waited has
  -- another way up now.
  way := app.pages_above(page);
  PERFORM 1 FROM app.page p WHERE p.id = ANY (way) ORDER BY p.id FOR SHARE;
  IF app.pages_above(page) <> way THEN
    RETURN false;
  END IF;
  SELECT p.workspace_id INTO ws FROM app.page p WHERE p.id = page AND p.place_id = place;
  -- So that the block does not go meanwhile.
  PERFORM 1 FROM app.page_content c WHERE c.page_id = page FOR SHARE;
  PERFORM 1 FROM app.public_share s WHERE s.id = share FOR KEY SHARE;
  IF NOT FOUND OR ws IS NULL
     OR NOT app.has_place_permission(place, 'project.manage') OR NOT app.has_place_permission(base, 'project.manage')
     OR NOT EXISTS (SELECT 1 FROM app.base b WHERE b.id = base AND b.workspace_id = ws)
     OR NOT app.may_show_base(app.acting_account(), place, base, of_table)
     OR NOT EXISTS (SELECT 1 FROM app.workspace_setting s WHERE s.workspace_id = ws AND s.public_shares)
     OR (view IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM app.base_view v WHERE v.id = view AND v.table_id = of_table
            UNION ALL SELECT 1 FROM app.base_page_view v WHERE v.id = view AND v.table_id = of_table))
     OR NOT EXISTS (SELECT 1 FROM app.page_content c WHERE c.page_id = page AND app.page_shows_base(c.content, base, view))
     OR NOT EXISTS (SELECT 1 FROM app.public_share s
                     WHERE s.id = share AND app.is_page_published(s.place_id, s.page_id, page))
  THEN
    RETURN false;
  END IF;
  IF expected IS NULL THEN
    -- One that is over and not removed yet.
    DELETE FROM app.public_base b
     WHERE b.share_id = share AND b.page_id = page AND b.base_id = base AND b.view_id IS NOT DISTINCT FROM view
       AND b.id IN (SELECT e.id FROM app.public_base_ended e);
    INSERT INTO app.public_base (workspace_id, share_id, place_id, page_id, base_id, table_id, view_id,
                                 definition, print, created_by)
    VALUES (ws, share, place, page, base, of_table, view, shown, shown_print, app.acting_account())
    ON CONFLICT DO NOTHING;
  ELSE
    UPDATE app.public_base b
       SET table_id = of_table, definition = shown, print = shown_print, version = b.version + 1,
           created_by = app.acting_account(), due_at = now(), claim = NULL, claimed_until = NULL, read_at = NULL,
           content = NULL, settled = false, fence = NULL
     WHERE b.share_id = share AND b.page_id = page AND b.base_id = base AND b.view_id IS NOT DISTINCT FROM view
       AND b.version = expected AND b.id NOT IN (SELECT e.id FROM app.public_base_ended e);
  END IF;
  RETURN FOUND;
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
      INSERT INTO app.public_base_ended
      SELECT b.id FROM app.public_base b WHERE b.base_id = COALESCE(NEW.place_id, OLD.place_id);
    WHEN 'base_table_with_trash' THEN
      INSERT INTO app.public_base_ended SELECT b.id FROM app.public_base b WHERE b.table_id = NEW.id;
    WHEN 'page_content' THEN
      INSERT INTO app.public_base_ended
      SELECT b.id FROM app.public_base b
       WHERE b.page_id = NEW.page_id AND NOT app.page_shows_base(NEW.content, b.base_id, b.view_id);
  END CASE;
  RETURN NULL;
END;
$$;
CREATE TRIGGER trashed_place_public_bases AFTER INSERT OR DELETE ON app.trashed_place
  FOR EACH ROW EXECUTE FUNCTION app.end_public_bases();
CREATE TRIGGER base_table_public_bases AFTER UPDATE OF deleted_at ON app.base_table_with_trash
  FOR EACH ROW WHEN ((OLD.deleted_at IS NULL) <> (NEW.deleted_at IS NULL))
  EXECUTE FUNCTION app.end_public_bases();
CREATE TRIGGER page_content_public_bases AFTER UPDATE ON app.page_content
  FOR EACH ROW WHEN (OLD.content IS DISTINCT FROM NEW.content) EXECUTE FUNCTION app.end_public_bases();

-- Pages that move or go to the trash, thousands of them at once. Those below may have left a shared page above them.
CREATE FUNCTION app.end_moved_public_bases() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  gone uuid[];
  places uuid[];
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.public_base) THEN
    RETURN NULL;
  END IF;
  SELECT array_agg(n.id) FILTER (WHERE n.place_id <> o.place_id OR n.deleted_at IS NOT NULL),
         array_agg(DISTINCT o.place_id)
    INTO gone, places
    FROM before o JOIN changed n ON n.id = o.id
   WHERE n.place_id <> o.place_id OR n.parent_id IS DISTINCT FROM o.parent_id
      OR (o.deleted_at IS NULL AND n.deleted_at IS NOT NULL);
  INSERT INTO app.public_base_ended
  SELECT b.id FROM app.public_base b JOIN app.public_share s ON s.id = b.share_id
   WHERE b.place_id = ANY (places)
     AND (b.page_id = ANY (gone)
       OR (s.page_id IS NOT NULL AND NOT app.is_page_published(s.place_id, s.page_id, b.page_id)));
  RETURN NULL;
END;
$$;
CREATE TRIGGER page_public_bases AFTER UPDATE ON app.page REFERENCING OLD TABLE AS before NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.end_moved_public_bases();

-- In the same transaction in which somebody loses the right to show them, so that they do not come back with it.
CREATE FUNCTION app.end_lost_public_bases() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  affected uuid[];
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.public_base) THEN
    RETURN NULL;
  END IF;
  CASE TG_TABLE_NAME
    WHEN 'auth_user' THEN
      affected := ARRAY(SELECT b.id FROM app.public_base b JOIN app.auth_user u ON u.id = b.created_by
                         WHERE u.locked_at IS NOT NULL OR u.deleted_at IS NOT NULL);
    WHEN 'role_permission' THEN
      affected := ARRAY(SELECT b.id FROM app.public_base b
                         WHERE b.workspace_id IN (SELECT r.workspace_id FROM app.role r JOIN changed c ON c.role_id = r.id)
                            OR EXISTS (SELECT 1 FROM app.role r JOIN changed c ON c.role_id = r.id
                                        WHERE r.workspace_id IS NULL));
    WHEN 'place_group' THEN
      affected := ARRAY(SELECT b.id FROM app.public_base b JOIN changed c ON c.place_id IN (b.place_id, b.base_id));
    ELSE
      affected := ARRAY(SELECT b.id FROM app.public_base b
                         WHERE b.created_by IN (SELECT c.user_id FROM changed c));
  END CASE;
  INSERT INTO app.public_base_ended
  SELECT b.id FROM app.public_base b WHERE b.id = ANY (affected) AND NOT app.is_public_base_valid(b);
  RETURN NULL;
END;
$$;
CREATE TRIGGER auth_user_public_bases AFTER UPDATE OF locked_at, deleted_at ON app.auth_user
  FOR EACH STATEMENT EXECUTE FUNCTION app.end_lost_public_bases();
CREATE TRIGGER role_permission_public_bases_changed AFTER UPDATE ON app.role_permission REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.end_lost_public_bases();
CREATE TRIGGER role_permission_public_bases_removed AFTER DELETE ON app.role_permission REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION app.end_lost_public_bases();
CREATE TRIGGER workspace_member_public_bases_changed AFTER UPDATE ON app.workspace_member
  REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.end_lost_public_bases();
CREATE TRIGGER workspace_member_public_bases_removed AFTER DELETE ON app.workspace_member
  REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.end_lost_public_bases();
CREATE TRIGGER place_member_public_bases_changed AFTER UPDATE ON app.place_member
  REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.end_lost_public_bases();
CREATE TRIGGER place_member_public_bases_removed AFTER DELETE ON app.place_member
  REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.end_lost_public_bases();
CREATE TRIGGER place_group_public_bases_changed AFTER UPDATE ON app.place_group
  REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.end_lost_public_bases();
CREATE TRIGGER place_group_public_bases_removed AFTER DELETE ON app.place_group
  REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.end_lost_public_bases();
CREATE TRIGGER account_group_member_public_bases_changed AFTER UPDATE ON app.account_group_member
  REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.end_lost_public_bases();
CREATE TRIGGER account_group_member_public_bases_removed AFTER DELETE ON app.account_group_member
  REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION app.end_lost_public_bases();

-- Removes what is over, with whatever no trigger has seen. What somebody else holds comes next time.
CREATE FUNCTION app.end_invalid_public_bases() RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_account() IS NOT NULL THEN
    RAISE EXCEPTION 'only the worker ends them' USING ERRCODE = 'insufficient_privilege';
  END IF;
  DELETE FROM app.public_base b
   WHERE b.id IN (SELECT n.id FROM app.public_base n WHERE NOT app.is_public_base_valid(n) FOR UPDATE SKIP LOCKED);
  DELETE FROM app.public_base_ended e WHERE NOT EXISTS (SELECT 1 FROM app.public_base b WHERE b.id = e.id);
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
     SET due_at = NULL, claim = gen_random_uuid(), claimed_until = now() + interval '1 minute',
         settled = b.settled OR COALESCE(b.fence <= pg_snapshot_xmin(pg_current_snapshot()), false),
         -- One from beyond comes from a backup of another cluster.
         fence = CASE WHEN b.fence <= pg_snapshot_xmax(pg_current_snapshot()) THEN b.fence
                      ELSE pg_snapshot_xmax(pg_current_snapshot()) END
   WHERE b.id = (SELECT n.id FROM app.public_base n
                  WHERE CASE WHEN n.claim IS NULL THEN n.due_at ELSE n.claimed_until END <= now()
                    AND app.is_public_base_valid(n)
                  ORDER BY n.due_at LIMIT 1 FOR UPDATE SKIP LOCKED)
  RETURNING b.id, b.claim, b.base_id, b.table_id, b.created_by, b.definition;
END;
$$;

-- again: when it has to be made again although nothing changes, null for no particular time. Every one is made again
-- each hour, in case a change did not come through.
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
     SET content = made, read_at = now(), claim = NULL, claimed_until = NULL,
         due_at = LEAST(b.due_at, now() + again,
                        now() + CASE WHEN b.settled THEN interval '1 hour' ELSE interval '20 seconds' END)
   WHERE b.id = of AND b.claim = of_claim;
END;
$$;
