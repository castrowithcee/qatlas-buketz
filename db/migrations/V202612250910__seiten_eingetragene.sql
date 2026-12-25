-- A page can be restricted to named people and groups. Unlike the lock against changes by mistake that is a
-- right, though one that only takes away: the list gives nobody the right to edit, and whoever has that and
-- is not named cannot use it on the page. On request it covers the pages below as well.
--
-- Checked here and not only by the operations. The worker, which acts for no account, goes on.

ALTER TABLE app.page
  DROP CONSTRAINT page_protection_check,
  ADD CONSTRAINT page_protection_check CHECK (protection IN ('none', 'locked', 'restricted')),
  ADD COLUMN protection_subpages boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT page_protection_subpages_check CHECK (protection = 'restricted' OR NOT protection_subpages);
CREATE INDEX page_restricted_idx ON app.page (place_id) WHERE protection = 'restricted';

-- Ends with the page, the membership in the workspace and the group.
CREATE TABLE app.page_editor (
  page_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  user_id uuid,
  group_id uuid,
  CONSTRAINT page_editor_holder_check CHECK (num_nonnulls(user_id, group_id) = 1),
  CONSTRAINT page_editor_key UNIQUE NULLS NOT DISTINCT (page_id, user_id, group_id),
  FOREIGN KEY (page_id, workspace_id) REFERENCES app.page (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, user_id) REFERENCES app.workspace_member (workspace_id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (group_id, workspace_id) REFERENCES app.account_group (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX page_editor_account_idx ON app.page_editor (user_id, workspace_id) WHERE user_id IS NOT NULL;
CREATE INDEX page_editor_group_idx ON app.page_editor (group_id) WHERE group_id IS NOT NULL;
-- Who is named may be hidden from the reader, so the runtime role has no way to the table itself.
ALTER TABLE app.page_editor ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.page_editor FROM buketz_app;

-- Which page restricts those below this one: itself or the nearest above that covers its subpages.
CREATE FUNCTION app.restricting_below(page uuid) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH RECURSIVE up (id, parent_id, covers) AS (
    SELECT p.id, p.parent_id, p.protection_subpages FROM app.page p WHERE p.id = page
    UNION ALL
    SELECT p.id, p.parent_id, p.protection_subpages FROM up JOIN app.page p ON p.id = up.parent_id WHERE NOT up.covers
  )
  SELECT up.id FROM up WHERE up.covers
$$;

-- Whose list counts for the page: its own, otherwise the one that covers it. Null while it is open.
CREATE FUNCTION app.restricting_page(page uuid) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN p.protection = 'restricted' THEN p.id ELSE app.restricting_below(p.id) END
    FROM app.page p WHERE p.id = page
$$;

-- Whether the list of a page names the account, by itself or through a group.
CREATE FUNCTION app.is_page_editor(page uuid, account uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.page_editor e
     WHERE e.page_id = page AND (e.user_id = account OR EXISTS (
       SELECT 1 FROM app.account_group_member gm WHERE gm.group_id = e.group_id AND gm.user_id = account)))
$$;

-- Whether no restriction keeps the acting account from changing the page. Says nothing of its rights.
CREATE FUNCTION app.may_change_page(page uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM app.restricting_page(page) r WHERE r IS NOT NULL AND NOT app.is_page_editor(r, app.acting_account()))
$$;

-- The same for a page that would come below this one.
CREATE FUNCTION app.may_add_below_page(page uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM app.restricting_below(page) r WHERE r IS NOT NULL AND NOT app.is_page_editor(r, app.acting_account()))
$$;

-- The same for the page and everything below it, which moves and goes with it.
CREATE FUNCTION app.may_move_page(page uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  -- Nearly every place.
  IF NOT EXISTS (
    SELECT 1 FROM app.page r
     WHERE r.place_id = (SELECT p.place_id FROM app.page p WHERE p.id = page) AND r.protection = 'restricted'
       AND NOT app.is_page_editor(r.id, app.acting_account())
  ) THEN
    RETURN true;
  END IF;
  RETURN app.may_change_page(page) AND NOT EXISTS (
    WITH RECURSIVE below (id, is_closed, closes) AS (
      SELECT page, false, NOT app.may_add_below_page(page)
      UNION ALL
      SELECT c.id, CASE WHEN c.protection = 'restricted' THEN o.closed ELSE b.closes END,
             CASE WHEN c.protection_subpages THEN o.closed ELSE b.closes END
        FROM below b JOIN app.page c ON c.parent_id = b.id AND c.deleted_at IS NULL
       CROSS JOIN LATERAL (
         SELECT c.protection = 'restricted' AND NOT app.is_page_editor(c.id, app.acting_account()) AS closed) o
    )
    SELECT 1 FROM below WHERE is_closed);
END;
$$;

CREATE FUNCTION app.refuse_restricted_page() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'the page is restricted' USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'page_restricted';
END;
$$;
-- Restricting and ending that goes through app.restrict_page and app.unrestrict_page alone, which check who does it.
CREATE TRIGGER page_restriction_added BEFORE INSERT ON app.page
  FOR EACH ROW WHEN (NEW.protection = 'restricted' AND CURRENT_USER = 'buketz_app')
  EXECUTE FUNCTION app.refuse_restricted_page();
CREATE TRIGGER page_restriction_changed BEFORE UPDATE OF protection, protection_subpages ON app.page
  FOR EACH ROW WHEN (
    'restricted' IN (OLD.protection, NEW.protection) AND CURRENT_USER = 'buketz_app'
    AND (OLD.protection, OLD.protection_subpages) IS DISTINCT FROM (NEW.protection, NEW.protection_subpages))
  EXECUTE FUNCTION app.refuse_restricted_page();

-- For the row of a page. Whoever restricts pages holds the rows of all that it covers, so each of them orders
-- its own changes and those of the restriction.
CREATE FUNCTION app.check_page_editor() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  returns_only boolean;
  moves boolean := true;
BEGIN
  IF app.acting_account() IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    -- Back from the trash to where it was, which stays open to everybody who edits in the place.
    returns_only := (NEW.title, NEW.type_id, NEW.version, NEW.title_version, NEW.titled_at, NEW.place_id, NEW.protection)
        IS NOT DISTINCT FROM (OLD.title, OLD.type_id, OLD.version, OLD.title_version, OLD.titled_at, OLD.place_id, OLD.protection)
      AND CASE
        WHEN OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL THEN
          (NEW.parent_id, NEW.restore_parent_id) IS NOT DISTINCT FROM (OLD.parent_id, OLD.restore_parent_id)
          -- At the top while its parent is still in the trash.
          OR (NEW.parent_id IS NULL AND NEW.restore_parent_id = OLD.parent_id)
        WHEN (NEW.deleted_at, NEW.position) IS DISTINCT FROM (OLD.deleted_at, OLD.position) THEN false
        -- And from there below it again.
        WHEN OLD.parent_id IS NULL THEN NEW.parent_id = OLD.restore_parent_id AND NEW.restore_parent_id IS NULL
        -- In the trash, when the page above goes elsewhere without it.
        ELSE OLD.deleted_at IS NOT NULL AND NEW.parent_id IS NULL AND NEW.restore_parent_id IS NULL
      END;
    IF returns_only THEN
      RETURN NEW;
    END IF;
    moves := (NEW.parent_id, NEW.restore_parent_id, NEW.position, NEW.place_id, NEW.deleted_at, NEW.deleted_with)
      IS DISTINCT FROM (OLD.parent_id, OLD.restore_parent_id, OLD.position, OLD.place_id, OLD.deleted_at, OLD.deleted_with);
    IF NOT app.may_change_page(OLD.id) OR (moves AND NOT app.may_move_page(OLD.id)) THEN
      RAISE EXCEPTION 'the page is restricted' USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'page_restricted';
    END IF;
    moves := NEW.parent_id IS DISTINCT FROM OLD.parent_id;
  END IF;
  IF moves AND NEW.parent_id IS NOT NULL THEN
    PERFORM 1 FROM app.page p WHERE p.id = NEW.parent_id FOR SHARE;
    IF NOT app.may_add_below_page(NEW.parent_id) THEN
      RAISE EXCEPTION 'the page is restricted' USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'page_restricted';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
-- Behind page_tree, which takes the lock of the tree, and page_forget_parent.
CREATE TRIGGER page_tree_editors_added BEFORE INSERT ON app.page
  FOR EACH ROW WHEN (NEW.parent_id IS NOT NULL) EXECUTE FUNCTION app.check_page_editor();
CREATE TRIGGER page_tree_editors_changed BEFORE UPDATE ON app.page
  FOR EACH ROW WHEN (
    (OLD.title, OLD.type_id, OLD.version, OLD.title_version, OLD.titled_at, OLD.parent_id, OLD.restore_parent_id,
     OLD.position, OLD.place_id, OLD.deleted_at, OLD.deleted_with)
      IS DISTINCT FROM
    (NEW.title, NEW.type_id, NEW.version, NEW.title_version, NEW.titled_at, NEW.parent_id, NEW.restore_parent_id,
     NEW.position, NEW.place_id, NEW.deleted_at, NEW.deleted_with)
    -- Restricting is checked by its functions.
    OR (OLD.protection <> NEW.protection AND 'restricted' NOT IN (OLD.protection, NEW.protection)))
  EXECUTE FUNCTION app.check_page_editor();

-- For what belongs to a page, like app.check_page_unlocked. The names come before those of the lock: whoever may
-- not change the page hears of that first.
CREATE FUNCTION app.check_page_part_editor() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  of_page uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.page_id ELSE NEW.page_id END;
BEGIN
  IF app.acting_account() IS NULL THEN
    RETURN NULL;
  END IF;
  PERFORM 1 FROM app.page p WHERE p.id = of_page FOR SHARE;
  IF NOT app.may_change_page(of_page) OR (TG_OP = 'UPDATE' AND NOT app.may_change_page(OLD.page_id)) THEN
    RAISE EXCEPTION 'the page is restricted' USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'page_restricted';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER page_change_editors AFTER INSERT ON app.page_change
  FOR EACH ROW EXECUTE FUNCTION app.check_page_part_editor();
CREATE TRIGGER page_state_editors AFTER INSERT ON app.page_state
  FOR EACH ROW EXECUTE FUNCTION app.check_page_part_editor();
-- Saving a version stays open. It adds a version and moves covered_revision, but not as the runtime role.
CREATE TRIGGER page_version_editors AFTER INSERT ON app.page_version
  FOR EACH ROW WHEN (CURRENT_USER = 'buketz_app') EXECUTE FUNCTION app.check_page_part_editor();
CREATE TRIGGER page_head_editors AFTER UPDATE ON app.page_head
  FOR EACH ROW WHEN ((OLD.revision, OLD.state_revision) IS DISTINCT FROM (NEW.revision, NEW.state_revision)
    OR (CURRENT_USER = 'buketz_app' AND OLD.covered_revision IS DISTINCT FROM NEW.covered_revision))
  EXECUTE FUNCTION app.check_page_part_editor();
-- What only the worker derives, but whoever edits could write as well. At depth 0 no deletion that takes such a row
-- along, as with its target.
CREATE TRIGGER page_content_editors AFTER INSERT OR UPDATE ON app.page_content
  FOR EACH ROW WHEN (app.acting_account() IS NOT NULL) EXECUTE FUNCTION app.check_page_part_editor();
CREATE TRIGGER page_reference_editors AFTER INSERT OR DELETE ON app.page_reference
  FOR EACH ROW WHEN (app.acting_account() IS NOT NULL AND pg_trigger_depth() = 0)
  EXECUTE FUNCTION app.check_page_part_editor();
CREATE TRIGGER page_file_usage_editors AFTER INSERT OR DELETE ON app.page_file_usage
  FOR EACH ROW WHEN (app.acting_account() IS NOT NULL AND pg_trigger_depth() = 0)
  EXECUTE FUNCTION app.check_page_part_editor();
CREATE TRIGGER page_base_usage_editors AFTER INSERT OR DELETE ON app.page_base_usage
  FOR EACH ROW WHEN (app.acting_account() IS NOT NULL AND pg_trigger_depth() = 0)
  EXECUTE FUNCTION app.check_page_part_editor();
CREATE TRIGGER base_page_view_editors AFTER INSERT OR UPDATE ON app.base_page_view
  FOR EACH ROW EXECUTE FUNCTION app.check_page_part_editor();
CREATE TRIGGER symbol_editors AFTER INSERT OR UPDATE ON app.symbol
  FOR EACH ROW WHEN (NEW.page_id IS NOT NULL) EXECUTE FUNCTION app.check_page_part_editor();

-- A page that leaves what covers it takes the restriction along as its own, wherever it goes: whoever is named
-- does not end a restriction, and in the trash somebody else may be the reason.
CREATE FUNCTION app.keep_page_restriction() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  source uuid := app.restricting_below(OLD.parent_id);
  kept uuid[];
BEGIN
  IF source IS NULL OR app.restricting_below(NEW.parent_id) IS NOT NULL THEN
    RETURN NULL;
  END IF;
  -- The page itself. Where it has a list of its own for itself alone, those right below it.
  kept := ARRAY(
    WITH RECURSIVE below (id, protection, covers) AS (
      SELECT p.id, p.protection, p.protection_subpages FROM app.page p WHERE p.id = NEW.id
      UNION ALL
      SELECT c.id, c.protection, c.protection_subpages
        FROM below b JOIN app.page c ON c.parent_id = b.id
       WHERE b.protection = 'restricted' AND NOT b.covers
    )
    SELECT b.id FROM below b WHERE b.protection <> 'restricted');
  UPDATE app.page SET protection = 'restricted', protection_subpages = true WHERE id = ANY (kept);
  INSERT INTO app.page_editor (page_id, workspace_id, user_id, group_id)
  SELECT k.id, e.workspace_id, e.user_id, e.group_id
    FROM app.page_editor e CROSS JOIN unnest(kept) AS k (id)
   WHERE e.page_id = source ORDER BY e.group_id, e.user_id, k.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER page_keep_restriction AFTER UPDATE OF parent_id ON app.page
  FOR EACH ROW WHEN (OLD.parent_id IS NOT NULL AND OLD.parent_id IS DISTINCT FROM NEW.parent_id)
  EXECUTE FUNCTION app.keep_page_restriction();

-- For whoever moves pages and locks places: groups come before those, and the lists may name some that the pages
-- take along. Between the lock of the tree and those of the places.
CREATE FUNCTION app.lock_page_editor_groups(pages uuid[]) RETURNS void
  LANGUAGE sql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT 1 FROM app.account_group g
   WHERE g.id IN (SELECT e.group_id FROM app.page_editor e
                   WHERE e.page_id IN (
                     SELECT app.restricting_page(c.id) FROM unnest(pages) AS c (id)
                     UNION SELECT app.restricting_below(c.id) FROM unnest(pages) AS c (id)))
   ORDER BY g.id FOR KEY SHARE
$$;

-- The shares that reach the page, those of the pages above it with their subpages included.
CREATE FUNCTION app.shares_of_page(page uuid) RETURNS TABLE (user_id uuid, group_id uuid, role_id uuid)
  LANGUAGE sql STABLE
AS $$
  WITH RECURSIVE up (id, parent_id) AS (
    SELECT p.id, p.parent_id FROM app.page p WHERE p.id = page
    UNION ALL
    SELECT p.id, p.parent_id FROM up JOIN app.page p ON p.id = up.parent_id
  )
  SELECT s.user_id, s.group_id, s.role_id FROM up JOIN app.page_share s ON s.page_id = up.id
   WHERE (s.page_id = page OR s.subpages) AND s.invitation_id IS NULL
$$;

-- Whose name the acting account sees at the page anyway: the members and groups of its place, itself, and whoever
-- manages the place also those it is shared with. Nobody for a token that is limited to some places.
CREATE FUNCTION app.seen_at_page(page uuid) RETURNS TABLE (user_id uuid, group_id uuid)
  LANGUAGE sql STABLE
AS $$
  WITH at AS (
    SELECT p.place_id, app.acting_token() IS NULL AND app.has_place_permission(p.place_id, 'project.manage') AS manages
      FROM app.page p
     WHERE p.id = page AND app.has_place_permission(p.place_id, 'project.view')
       AND (app.acting_token() IS NULL OR EXISTS (
         SELECT 1 FROM app.api_token t
          WHERE t.id = app.acting_token() AND t.workspace_ids IS NULL AND NOT t.excludes_personal))
  )
  SELECT pp.user_id, NULL::uuid FROM at CROSS JOIN LATERAL app.place_people(at.place_id) pp
  UNION
  SELECT app.acting_account(), NULL FROM at
  UNION
  SELECT NULL, pg.group_id FROM at JOIN app.place_group pg ON pg.place_id = at.place_id
  UNION
  SELECT s.user_id, s.group_id FROM at CROSS JOIN LATERAL app.shares_of_page(page) s
   WHERE at.manages AND (s.group_id IS NULL OR s.group_id IN (SELECT app.visible_groups()))
$$;

-- Of the list that counts for the page, whom the acting account sees anyway, and the number of all others. No row
-- to whoever may know neither.
CREATE FUNCTION app.page_editors_seen(page uuid) RETURNS TABLE (accounts uuid[], groups uuid[], hidden integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH seen AS (SELECT s.user_id, s.group_id FROM app.seen_at_page(page) s)
  SELECT COALESCE(array_agg(e.user_id) FILTER (WHERE e.user_id IS NOT NULL AND s.found), '{}'),
         COALESCE(array_agg(e.group_id) FILTER (WHERE e.group_id IS NOT NULL AND s.found), '{}'),
         (count(*) FILTER (WHERE e.page_id IS NOT NULL AND NOT s.found))::integer
    FROM app.restricting_page(page) r
    LEFT JOIN app.page_editor e ON e.page_id = r
   CROSS JOIN LATERAL (
     SELECT EXISTS (SELECT 1 FROM seen WHERE (seen.user_id, seen.group_id) IS NOT DISTINCT FROM (e.user_id, e.group_id))
       AS found) s
   WHERE r IS NOT NULL
  HAVING EXISTS (SELECT 1 FROM seen)
$$;

-- Whom the acting account may name: who edits in the place or through a share, as far as it sees them. Nobody
-- unless it manages the place in a session.
CREATE FUNCTION app.page_editor_candidates(page uuid) RETURNS TABLE (user_id uuid, group_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT s.user_id, s.group_id
    FROM app.page p CROSS JOIN LATERAL app.seen_at_page(p.id) s
   WHERE p.id = page AND p.deleted_at IS NULL
     AND app.acting_token() IS NULL AND app.has_place_permission(p.place_id, 'project.manage')
     AND CASE WHEN s.user_id IS NOT NULL
       THEN app.account_has_place_permission(s.user_id, p.place_id, 'project.edit')
         OR EXISTS (SELECT 1 FROM app.account_shared_pages(s.user_id, 'project.edit') x WHERE x.page_id = p.id)
       ELSE EXISTS (
         SELECT 1 FROM app.place_group pg
          WHERE pg.place_id = p.place_id AND pg.group_id = s.group_id AND app.role_has_permission(pg.role_id, 'project.edit'))
         OR EXISTS (
         SELECT 1 FROM app.shares_of_page(p.id) x
          WHERE x.group_id = s.group_id AND app.role_has_permission(x.role_id, 'project.edit')) END
$$;

-- The locks for changing a restriction, and whether the acting account may: whoever manages the place, in a
-- session. The rows of all pages it covers wait for what is being written on them, and the other way round.
CREATE FUNCTION app.lock_page_restriction(page uuid, covers boolean, accounts uuid[], groups uuid[]) RETURNS void
  LANGUAGE plpgsql
AS $$
DECLARE
  at app.page;
BEGIN
  PERFORM app.lock_page_tree(p.workspace_id) FROM app.page p WHERE p.id = page;
  SELECT * INTO at FROM app.page p WHERE p.id = page AND p.deleted_at IS NULL;
  PERFORM 1 FROM app.account_group g WHERE g.id = ANY (groups) ORDER BY g.id FOR KEY SHARE;
  -- Whoever takes the right to manage away holds it too.
  PERFORM app.lock_place_members(at.place_id);
  IF at.id IS NULL OR app.acting_token() IS NOT NULL OR NOT app.has_place_permission(at.place_id, 'project.manage') THEN
    RAISE EXCEPTION 'the page is not managed' USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'page_restriction_right';
  END IF;
  PERFORM 1 FROM app.workspace_member wm
    WHERE wm.workspace_id = at.workspace_id AND wm.user_id = ANY (accounts) ORDER BY wm.user_id FOR KEY SHARE;
  PERFORM 1 FROM app.page p
    WHERE p.id IN (
      WITH RECURSIVE below (id) AS (
        SELECT at.id
        UNION ALL
        SELECT c.id FROM below b JOIN app.page c ON c.parent_id = b.id WHERE covers OR at.protection_subpages
      )
      SELECT b.id FROM below b)
    ORDER BY p.id FOR NO KEY UPDATE;
END;
$$;

-- Restricts the page to these, or changes the list. Those of whom only the number is known stay on it. False and
-- nothing is changed when one of them is unknown, not seen or not among those who may edit.
CREATE FUNCTION app.restrict_page(page uuid, covers boolean, accounts uuid[], groups uuid[]) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  is_own boolean;
  named_before app.page_editor[] := '{}';
BEGIN
  PERFORM app.lock_page_restriction(page, covers, accounts, groups);
  is_own := app.restricting_page(page) = page;
  IF is_own THEN
    named_before := ARRAY(
      SELECT e FROM app.page_editor e JOIN app.page_editors_seen(page) s ON e.user_id = ANY (s.accounts) OR e.group_id = ANY (s.groups)
       WHERE e.page_id = page);
  END IF;
  IF EXISTS (
    SELECT a, NULL FROM unnest(accounts) a UNION ALL SELECT NULL, g FROM unnest(groups) g
    EXCEPT
    (SELECT c.user_id, c.group_id FROM app.page_editor_candidates(page) c
     UNION ALL SELECT b.user_id, b.group_id FROM unnest(named_before) b)
  ) THEN
    RETURN false;
  END IF;
  DELETE FROM app.page_editor e USING unnest(named_before) b
   WHERE e.page_id = page AND (e.user_id, e.group_id) IS NOT DISTINCT FROM (b.user_id, b.group_id)
     AND NOT COALESCE(e.user_id = ANY (accounts), e.group_id = ANY (groups));
  INSERT INTO app.page_editor (page_id, workspace_id, user_id, group_id)
  SELECT p.id, p.workspace_id, n.user_id, n.group_id
    FROM app.page p CROSS JOIN (
      SELECT a AS user_id, NULL::uuid AS group_id FROM unnest(accounts) a
      UNION SELECT NULL, g FROM unnest(groups) g) n
   WHERE p.id = page
  ON CONFLICT DO NOTHING;
  UPDATE app.page p SET protection = 'restricted', protection_subpages = covers WHERE p.id = page;
  -- Open pages are asked about again, also when only the list is another one.
  PERFORM pg_notify('buketz_access', p.workspace_id::text) FROM app.page p WHERE p.id = page;
  RETURN true;
END;
$$;

-- Ends the restriction of the page with its list. One that covers it from above stays.
CREATE FUNCTION app.unrestrict_page(page uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM app.lock_page_restriction(page, false, '{}', '{}');
  DELETE FROM app.page_editor e WHERE e.page_id = page;
  UPDATE app.page p SET protection = 'none', protection_subpages = false WHERE p.id = page AND p.protection = 'restricted';
  PERFORM pg_notify('buketz_access', p.workspace_id::text) FROM app.page p WHERE p.id = page;
END;
$$;

-- Whoever comes into a group that is named writes at once. That somebody leaves one is told already.
CREATE FUNCTION app.notify_page_editor() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.page_editor e WHERE e.group_id = NEW.group_id) THEN
    PERFORM pg_notify('buketz_access', NEW.user_id::text);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER account_group_member_page_editor AFTER INSERT ON app.account_group_member
  FOR EACH ROW EXECUTE FUNCTION app.notify_page_editor();

-- Beside app.live_page_protection, in the order asked: whether the page is restricted, and whether that keeps the
-- account from changing it.
CREATE FUNCTION app.live_page_restriction(accounts uuid[], pages uuid[]) RETURNS TABLE (restricted boolean, excluded boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT r IS NOT NULL, r IS NOT NULL AND NOT app.is_page_editor(r, c.account)
    FROM unnest(accounts, pages) WITH ORDINALITY AS c (account, page, n)
    LEFT JOIN LATERAL app.restricting_page(c.page) r ON true
   ORDER BY c.n
$$;
