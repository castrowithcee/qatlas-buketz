-- Shares: a single page for accounts and groups of its workspace, on request with everything below it,
-- without a role in its place. Nobody with a share is somebody of the place: app.place_roles and all
-- that rests on it know nothing of shares.
--
-- What a share opens is visible only while buketz.shared_pages is on, which the operations made for it
-- switch on for their own queries (src/lib/shares/access.ts). Every other way to a page, also a new
-- one, stays closed. These operations never tell the place, the page above, the position or who
-- worked when: the row of the page holds all of it.

ALTER TABLE app.invitation
  -- Issued for shares alone, so it ends with the last of them.
  ADD COLUMN only_shares boolean NOT NULL DEFAULT false;

CREATE TABLE app.page_share (
  id            uuid        NOT NULL PRIMARY KEY,
  page_id       uuid        NOT NULL,
  -- Of the page: a share never goes along to another place.
  place_id      uuid        NOT NULL,
  workspace_id  uuid        NOT NULL,
  -- Whom it is for: one of the three. An invitation becomes the account when it is accepted.
  user_id       uuid,
  group_id      uuid,
  invitation_id uuid        REFERENCES app.invitation (id) ON DELETE CASCADE,
  role_id       uuid        NOT NULL REFERENCES app.role (id) ON DELETE RESTRICT,
  -- Also for all pages below it, those included that come later.
  subpages      boolean     NOT NULL DEFAULT false,
  version       integer     NOT NULL DEFAULT 1,
  created_by    uuid        REFERENCES app.auth_user (id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT page_share_holder_check CHECK (num_nonnulls(user_id, group_id, invitation_id) = 1),
  CONSTRAINT page_share_page_fkey FOREIGN KEY (page_id, place_id, workspace_id)
    REFERENCES app.page (id, place_id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, user_id) REFERENCES app.workspace_member (workspace_id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (group_id, workspace_id) REFERENCES app.account_group (id, workspace_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX page_share_user_idx ON app.page_share (page_id, user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX page_share_group_idx ON app.page_share (page_id, group_id) WHERE group_id IS NOT NULL;
CREATE UNIQUE INDEX page_share_invitation_idx ON app.page_share (page_id, invitation_id)
  WHERE invitation_id IS NOT NULL;
CREATE INDEX page_share_page_id_idx ON app.page_share (page_id);
CREATE INDEX page_share_account_idx ON app.page_share (user_id, workspace_id) WHERE user_id IS NOT NULL;
CREATE INDEX page_share_group_id_idx ON app.page_share (group_id) WHERE group_id IS NOT NULL;
CREATE INDEX page_share_invitation_id_idx ON app.page_share (invitation_id) WHERE invitation_id IS NOT NULL;
CREATE INDEX page_share_workspace_id_idx ON app.page_share (workspace_id);
CREATE INDEX page_share_created_by_idx ON app.page_share (created_by);

-- What identifies a row never changes.
REVOKE UPDATE ON app.page_share FROM buketz_app;
GRANT UPDATE (role_id, subpages) ON app.page_share TO buketz_app;

-- The personal area that the place is, null for a place of the team. The one place that knows which
-- places are private to an account. Internal.
CREATE FUNCTION app.private_area(p uuid) RETURNS uuid
  LANGUAGE sql STABLE AS $$ SELECT pl.personal_id FROM app.place pl WHERE pl.id = p $$;
REVOKE EXECUTE ON FUNCTION app.private_area(uuid) FROM PUBLIC;

-- Asked by whoever manages the place: a personal area is only shared with people.
CREATE FUNCTION app.may_share_with_groups(p uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT app.has_place_permission(p, 'project.manage') AND app.private_area(p) IS NULL $$;

CREATE FUNCTION app.check_page_share() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF app.acting_token() IS NOT NULL THEN
    RAISE EXCEPTION 'a token shares nothing'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'page_share_token';
  END IF;
  IF app.role_has_permission(NEW.role_id, 'project.manage') OR NOT EXISTS (
       SELECT 1 FROM app.role r WHERE r.id = NEW.role_id AND r.workspace_id IS NULL AND r.level = 'project') THEN
    RAISE EXCEPTION 'not a role for a share'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'page_share_role';
  END IF;
  IF NEW.group_id IS NOT NULL AND app.private_area(NEW.place_id) IS NOT NULL THEN
    RAISE EXCEPTION 'a personal area is not shared with groups'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'page_share_group';
  END IF;
  -- Waits for whoever accepts it at the same time and then finds it accepted.
  IF TG_OP = 'INSERT' AND NEW.invitation_id IS NOT NULL THEN
    PERFORM 1 FROM app.invitation i
      WHERE i.id = NEW.invitation_id AND i.workspace_id = NEW.workspace_id AND i.accepted_at IS NULL
        FOR KEY SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not an open invitation of the workspace'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'page_share_invitation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER page_share_check BEFORE INSERT OR UPDATE ON app.page_share
  FOR EACH ROW EXECUTE FUNCTION app.check_page_share();
CREATE TRIGGER page_share_version BEFORE UPDATE ON app.page_share
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION app.count_version();

-- Only for whoever manages the place, and for a person. Those with a share learn of it through
-- app.shared_pages alone.
ALTER TABLE app.page_share ENABLE ROW LEVEL SECURITY;
CREATE POLICY page_share_select ON app.page_share FOR SELECT
  USING ((SELECT app.acting_token()) IS NULL
         AND place_id IN (SELECT app.places_with_permission('project.manage')));
CREATE POLICY page_share_insert ON app.page_share FOR INSERT
  WITH CHECK (app.acting_token() IS NULL AND created_by = app.acting_account()
              AND app.has_place_permission(place_id, 'project.manage'));
CREATE POLICY page_share_update ON app.page_share FOR UPDATE
  USING (app.acting_token() IS NULL AND app.has_place_permission(place_id, 'project.manage'))
  WITH CHECK (app.acting_token() IS NULL AND app.has_place_permission(place_id, 'project.manage'));
CREATE POLICY page_share_delete ON app.page_share FOR DELETE
  USING (app.acting_token() IS NULL AND app.has_place_permission(place_id, 'project.manage'));

-- What an account reaches through shares.

-- Its shares, of its own and through its groups. For the planner to inline, hence no definer and no
-- search_path. Internal. Both ways end with the membership in the workspace by their foreign keys.
CREATE FUNCTION app.account_shares(account uuid) RETURNS TABLE (page_id uuid, role_id uuid, subpages boolean)
  LANGUAGE sql STABLE AS $$
  SELECT s.page_id, s.role_id, s.subpages FROM app.page_share s WHERE s.user_id = account
  UNION ALL
  SELECT s.page_id, s.role_id, s.subpages
    FROM app.account_group_member gm JOIN app.page_share s ON s.group_id = gm.group_id
   WHERE gm.user_id = account
$$;

-- The pages at which its shares give the account the permission, of several shares the strongest. A
-- share never gives project.history, whatever its role has in a place. A page in the trash is out of
-- reach together with what lies below it. An archived place and the area of an owner who may not use
-- one right now leave only reading.
CREATE FUNCTION app.account_shared_pages(account uuid, perm text)
  RETURNS TABLE (page_id uuid, place_id uuid, workspace_id uuid)
  LANGUAGE sql STABLE AS $$
  WITH RECURSIVE reached (id, place_id, workspace_id, subpages) AS (
    SELECT p.id, p.place_id, p.workspace_id, s.subpages
      FROM app.account_shares(account) s
      JOIN app.role_permission rp ON rp.role_id = s.role_id AND rp.permission = perm
      JOIN app.page p ON p.id = s.page_id
     WHERE perm IN ('project.view', 'project.comment', 'project.edit') AND p.deleted_at IS NULL
    UNION
    SELECT c.id, c.place_id, c.workspace_id, true
      FROM reached r JOIN app.page c ON c.parent_id = r.id
     WHERE r.subpages AND c.deleted_at IS NULL
  )
  SELECT DISTINCT r.id, r.place_id, r.workspace_id FROM reached r
   WHERE perm = 'project.view'
      OR (NOT EXISTS (SELECT 1 FROM app.project pr WHERE pr.id = r.place_id AND pr.archived_at IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM app.teamspace ts WHERE ts.id = r.place_id AND ts.archived_at IS NOT NULL)
        AND NOT EXISTS (
          SELECT 1 FROM app.personal pe
           WHERE pe.id = app.private_area(r.place_id) AND NOT EXISTS (
             SELECT 1 FROM app.workspace_member wm
               JOIN app.role_permission u ON u.role_id = wm.role_id AND u.permission = 'personal.use'
              WHERE wm.workspace_id = pe.workspace_id AND wm.user_id = pe.owner_id)))
$$;
REVOKE EXECUTE ON FUNCTION app.account_shares(uuid), app.account_shared_pages(uuid, text) FROM PUBLIC;

-- The same for the acting account and its token, as the set that the policies ask. A token restricted
-- to places reaches no share. Neither does one that leaves out personal areas: a page missing there
-- alone would tell its place.
CREATE FUNCTION app.shared_pages(perm text) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER COST 1 ROWS 10
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT s.page_id FROM app.account_shared_pages(app.acting_account(), perm) s
   WHERE (SELECT app.acting_token()) IS NULL
      OR EXISTS (
        SELECT 1 FROM app.api_token t
         WHERE t.id = (SELECT app.acting_token()) AND t.user_id = (SELECT app.acting_account())
           AND t.revoked_at IS NULL AND NOT t.excludes_personal
           AND (t.workspace_ids IS NULL OR s.workspace_id = ANY (t.workspace_ids))
           AND (perm = 'project.view' OR NOT t.read_only))
$$;

-- The pages that are shared themselves with the acting account, without those it finds in their place.
CREATE FUNCTION app.pages_shared_with_me() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p.id FROM app.page p
   WHERE p.id IN (SELECT s.page_id FROM app.account_shares(app.acting_account()) s)
     AND p.id IN (SELECT app.shared_pages('project.view'))
     AND p.place_id NOT IN (SELECT a.place_id FROM app.account_places(app.acting_account(), 'project.view') a)
$$;

-- The shares that end when the page `root` goes to another place with `pages`, itself among them:
-- those of the pages, and those above it that reach them today. The policy hides the shares from
-- whoever moves pages without managing the place, so that only their number can be told.
CREATE FUNCTION app.shares_ending(root uuid, pages uuid[]) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  WITH RECURSIVE above (id) AS (
    SELECT p.id FROM app.page c JOIN app.page p ON p.id = c.parent_id WHERE c.id = root AND p.deleted_at IS NULL
    UNION
    SELECT p.id FROM above a JOIN app.page c ON c.id = a.id JOIN app.page p ON p.id = c.parent_id
     WHERE p.deleted_at IS NULL
  )
  SELECT s.id FROM app.page_share s
   WHERE (s.page_id = ANY (pages) OR (s.subpages AND s.page_id IN (SELECT a.id FROM above a)))
     AND app.has_place_permission(s.place_id, 'project.edit')
$$;

-- What the operations for shared pages see and write, on top of the policies for the place.

CREATE POLICY page_shared_select ON app.page FOR SELECT
  USING ((SELECT current_setting('buketz.shared_pages', true)) = 'on'
         AND deleted_at IS NULL AND id IN (SELECT app.shared_pages('project.view')));
CREATE POLICY page_shared_update ON app.page FOR UPDATE
  USING ((SELECT current_setting('buketz.shared_pages', true)) = 'on'
         AND id IN (SELECT app.shared_pages('project.edit')))
  WITH CHECK ((SELECT current_setting('buketz.shared_pages', true)) = 'on'
              AND id IN (SELECT app.shared_pages('project.edit')));

-- A policy knows no columns. Every other column is refused, also one that is added later.
CREATE FUNCTION app.refuse_shared_change() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'a share changes nothing but title and content' USING ERRCODE = 'insufficient_privilege';
END;
$$;
CREATE TRIGGER page_shared_change BEFORE UPDATE ON app.page
  FOR EACH ROW WHEN (
    current_setting('buketz.shared_pages', true) = 'on'
    AND to_jsonb(OLD) - '{title,version,title_version,titled_at}'::text[]
        IS DISTINCT FROM to_jsonb(NEW) - '{title,version,title_version,titled_at}'::text[])
  EXECUTE FUNCTION app.refuse_shared_change();

-- page_head_select and page_content_select follow app.page.
CREATE POLICY page_head_shared_update ON app.page_head FOR UPDATE
  USING ((SELECT current_setting('buketz.shared_pages', true)) = 'on'
         AND page_id IN (SELECT app.shared_pages('project.edit')))
  WITH CHECK ((SELECT current_setting('buketz.shared_pages', true)) = 'on'
              AND page_id IN (SELECT app.shared_pages('project.edit')));
CREATE POLICY page_state_shared_select ON app.page_state FOR SELECT
  USING ((SELECT current_setting('buketz.shared_pages', true)) = 'on'
         AND page_id IN (SELECT app.shared_pages('project.edit')));
CREATE POLICY page_state_shared_insert ON app.page_state FOR INSERT
  WITH CHECK ((SELECT current_setting('buketz.shared_pages', true)) = 'on'
              AND page_id IN (SELECT app.shared_pages('project.edit')));
CREATE POLICY page_change_shared_select ON app.page_change FOR SELECT
  USING ((SELECT current_setting('buketz.shared_pages', true)) = 'on'
         AND page_id IN (SELECT app.shared_pages('project.edit')));
CREATE POLICY page_change_shared_insert ON app.page_change FOR INSERT
  WITH CHECK ((SELECT current_setting('buketz.shared_pages', true)) = 'on'
              AND created_by = app.acting_account()
              AND created_by_token IS NOT DISTINCT FROM app.acting_token()
              AND page_id IN (SELECT app.shared_pages('project.edit')));
CREATE POLICY page_content_shared_insert ON app.page_content FOR INSERT
  WITH CHECK ((SELECT current_setting('buketz.shared_pages', true)) = 'on'
              AND page_id IN (SELECT app.shared_pages('project.edit')));
CREATE POLICY page_content_shared_update ON app.page_content FOR UPDATE
  USING ((SELECT current_setting('buketz.shared_pages', true)) = 'on'
         AND page_id IN (SELECT app.shared_pages('project.edit')))
  WITH CHECK ((SELECT current_setting('buketz.shared_pages', true)) = 'on'
              AND page_id IN (SELECT app.shared_pages('project.edit')));
-- The entry of a new title. The history stays closed.
CREATE POLICY page_version_shared_insert ON app.page_version FOR INSERT
  WITH CHECK ((SELECT current_setting('buketz.shared_pages', true)) = 'on'
              AND reason = 'change'
              AND created_by = app.acting_account()
              AND created_by_token IS NOT DISTINCT FROM app.acting_token()
              AND page_id IN (SELECT app.shared_pages('project.edit')));

-- These follow app.page as well, but neither reading nor writing a shared page needs them.
CREATE POLICY watch_not_shared ON app.watch AS RESTRICTIVE
  USING ((SELECT current_setting('buketz.shared_pages', true)) IS DISTINCT FROM 'on');
CREATE POLICY notification_not_shared ON app.notification AS RESTRICTIVE
  USING ((SELECT current_setting('buketz.shared_pages', true)) IS DISTINCT FROM 'on');
CREATE POLICY object_link_not_shared ON app.object_link AS RESTRICTIVE
  USING ((SELECT current_setting('buketz.shared_pages', true)) IS DISTINCT FROM 'on');
CREATE POLICY page_reference_not_shared ON app.page_reference AS RESTRICTIVE
  USING ((SELECT current_setting('buketz.shared_pages', true)) IS DISTINCT FROM 'on');
CREATE POLICY task_reference_not_shared ON app.task_reference AS RESTRICTIVE
  USING ((SELECT current_setting('buketz.shared_pages', true)) IS DISTINCT FROM 'on');
CREATE POLICY base_entry_link_not_shared ON app.base_entry_link AS RESTRICTIVE
  USING ((SELECT current_setting('buketz.shared_pages', true)) IS DISTINCT FROM 'on');

-- The functions that write what follows from the content of a page ask for the right themselves.
-- Never null, because they refuse with NOT. Internal.
CREATE FUNCTION app.may_write_page(page uuid, place uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT app.has_place_permission(place, 'project.edit')
      OR (COALESCE(current_setting('buketz.shared_pages', true), '') = 'on'
        AND EXISTS (SELECT 1 FROM app.shared_pages('project.edit') s WHERE s = page))
$$;
REVOKE EXECUTE ON FUNCTION app.may_write_page(uuid, uuid) FROM PUBLIC;

-- As before, also for whoever edits the page through a share.
CREATE OR REPLACE FUNCTION app.save_page_version(page uuid, saved integer, saved_blocks jsonb, why text, label text)
  RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  found_page record;
  -- Both of one length, one entry per actor.
  accounts uuid[];
  tokens uuid[];
  added integer;
  -- What is saved.
  found_revision integer;
  found_blocks jsonb := saved_blocks;
BEGIN
  -- The lock of the head orders the changes of the content.
  SELECT p.workspace_id, p.title, p.type_id, h.revision, COALESCE(h.covered_revision, 0) AS covered INTO found_page
    FROM app.page p JOIN app.page_head h ON h.page_id = p.id
   WHERE p.id = page AND p.deleted_at IS NULL AND app.may_write_page(p.id, p.place_id)
     FOR UPDATE OF h;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the page cannot be edited' USING ERRCODE = 'insufficient_privilege';
  END IF;
  found_revision := COALESCE(saved, found_page.revision);

  -- The changes of the content, and those of title and type since the last version with content.
  SELECT array_agg(o.account ORDER BY o.at, o.account, o.token), array_agg(o.token ORDER BY o.at, o.account, o.token)
    INTO accounts, tokens
    FROM (
      SELECT x.account, x.token, min(x.at) AS at FROM (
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
  -- The worker saves in the name of the last writer, who did not ask for it.
  INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, reason, name, revision,
                                format, blocks, created_by, created_by_token, created_at)
  VALUES (page, found_page.workspace_id, added, found_page.title, found_page.type_id, why, label, found_revision,
          (found_blocks->>'formatVersion')::integer, found_blocks,
          CASE WHEN why <> 'automatic' THEN app.acting_account() END,
          CASE WHEN why <> 'automatic' THEN app.acting_token() END, clock_timestamp());
  INSERT INTO app.page_version_actor (page_id, workspace_id, number, position, account_id, token_id, token_name)
  SELECT page, found_page.workspace_id, added, o.position, o.account, o.token,
         (SELECT t.name FROM app.api_token t WHERE t.id = o.token)
    FROM unnest(accounts, tokens) WITH ORDINALITY o (account, token, position)
   WHERE o.account IS NOT NULL;
  UPDATE app.page_head h SET covered_revision = GREATEST(found_page.covered, found_revision) WHERE h.page_id = page;
  RETURN added;
END;
$$;

CREATE OR REPLACE FUNCTION app.set_page_references(of_page uuid, blocks text[], kinds text[], targets uuid[])
  RETURNS TABLE (end_kind text, end_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  found_page record;
  wanted jsonb;
BEGIN
  SELECT p.workspace_id, p.place_id INTO found_page
    FROM app.page p WHERE p.id = of_page AND p.deleted_at IS NULL;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF app.acting_account() IS NOT NULL
     AND NOT app.may_write_page(of_page, found_page.place_id) THEN
    RAISE EXCEPTION 'may not edit the page' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT COALESCE(jsonb_agg(DISTINCT jsonb_build_object('block_id', b.block, 'target_page_id', p.id,
           'target_task_id', t.id, 'target_project_id', pr.id)), '[]')
    INTO wanted
    FROM unnest(blocks, kinds, targets) AS b (block, kind, target)
    LEFT JOIN app.page p ON b.kind = 'page' AND p.id = b.target AND p.id <> of_page
      AND p.workspace_id = found_page.workspace_id
    LEFT JOIN app.task t ON b.kind = 'task' AND t.id = b.target AND t.workspace_id = found_page.workspace_id
    LEFT JOIN app.project pr ON b.kind = 'project' AND pr.id = b.target
      AND pr.workspace_id = found_page.workspace_id
   WHERE num_nonnulls(p.id, t.id, pr.id) = 1;
  RETURN QUERY
    WITH old AS (
      SELECT DISTINCT r.target_page_id, r.target_task_id, r.target_project_id
        FROM app.page_reference r WHERE r.page_id = of_page
    ), new AS (
      SELECT DISTINCT w.target_page_id, w.target_task_id, w.target_project_id
        FROM jsonb_to_recordset(wanted)
          AS w (target_page_id uuid, target_task_id uuid, target_project_id uuid)
    )
    SELECT CASE WHEN d.target_page_id IS NOT NULL THEN 'page'
                WHEN d.target_task_id IS NOT NULL THEN 'task' ELSE 'project' END,
           COALESCE(d.target_page_id, d.target_task_id, d.target_project_id)
      FROM ((SELECT * FROM old EXCEPT SELECT * FROM new)
            UNION ALL (SELECT * FROM new EXCEPT SELECT * FROM old)) d;
  DELETE FROM app.page_reference r WHERE r.page_id = of_page;
  INSERT INTO app.page_reference
      (page_id, workspace_id, block_id, target_page_id, target_task_id, target_project_id)
    SELECT of_page, found_page.workspace_id, w.block_id, w.target_page_id, w.target_task_id,
           w.target_project_id
      FROM jsonb_to_recordset(wanted)
        AS w (block_id text, target_page_id uuid, target_task_id uuid, target_project_id uuid);
END;
$$;

CREATE OR REPLACE FUNCTION app.set_page_file_usages(of_page uuid, blocks text[], files uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  found_page record;
BEGIN
  SELECT p.workspace_id, p.place_id INTO found_page FROM app.page p WHERE p.id = of_page;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF app.acting_account() IS NOT NULL
     AND NOT app.may_write_page(of_page, found_page.place_id) THEN
    RAISE EXCEPTION 'may not edit the page' USING ERRCODE = 'insufficient_privilege';
  END IF;
  DELETE FROM app.page_file_usage u WHERE u.page_id = of_page;
  INSERT INTO app.page_file_usage (page_id, workspace_id, block_id, file_id)
    SELECT DISTINCT of_page, found_page.workspace_id, b.block, f.id
      FROM unnest(blocks, files) AS b (block, file)
      JOIN app.file f ON f.id = b.file AND f.workspace_id = found_page.workspace_id;
END;
$$;

-- How shares end.

-- With the place, on every way to another one. BEFORE, because the foreign key looks at the end of the
-- statement. First the memberships: whoever ends one holds it and waits for the shares later.
CREATE FUNCTION app.end_page_shares() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM 1 FROM app.workspace_member wm
    WHERE wm.workspace_id = OLD.workspace_id
      AND wm.user_id IN (SELECT s.user_id FROM app.page_share s WHERE s.page_id = OLD.id)
    ORDER BY wm.user_id FOR KEY SHARE;
  DELETE FROM app.page_share WHERE page_id = OLD.id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER page_end_shares BEFORE UPDATE OF place_id ON app.page
  FOR EACH ROW WHEN (OLD.place_id <> NEW.place_id) EXECUTE FUNCTION app.end_page_shares();

-- An invitation issued for shares alone ends with the last of them, or it would lead to a guest without
-- anything. One that is being accepted right now is locked and skipped.
CREATE FUNCTION app.end_share_invitation() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM app.invitation i WHERE i.id IN (
    SELECT o.id FROM app.invitation o
     WHERE o.id = OLD.invitation_id AND o.only_shares AND o.accepted_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM app.page_share s WHERE s.invitation_id = o.id)
       FOR UPDATE OF o SKIP LOCKED);
  RETURN NULL;
END;
$$;
CREATE TRIGGER page_share_invitation_ended AFTER DELETE ON app.page_share
  FOR EACH ROW WHEN (OLD.invitation_id IS NOT NULL) EXECUTE FUNCTION app.end_share_invitation();

-- As before, and the shares that wait for the invitations become those of the account.
CREATE OR REPLACE FUNCTION app.accept_open_workspace_invitations(p_accepted uuid, p_user uuid)
  RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  address text;
  invitations uuid[];
  workspaces uuid[];
BEGIN
  SELECT i.email INTO address
  FROM app.invitation i
  JOIN app.auth_user u ON u.id = p_user AND u.email = i.email
  WHERE i.id = p_accepted AND i.accepted_at = now();
  IF NOT FOUND THEN
    RETURN 0;
  END IF;

  -- Fixed here once: an invitation issued meanwhile must not add a workspace that is not locked.
  invitations := ARRAY(
    SELECT o.id
    FROM app.invitation o
    WHERE o.workspace_id IS NOT NULL
      AND (o.id = p_accepted
           OR (o.email = address AND o.accepted_at IS NULL AND o.expires_at > now()))
    ORDER BY o.id
    FOR UPDATE
  );
  workspaces := ARRAY(
    SELECT DISTINCT o.workspace_id FROM app.invitation o WHERE o.id = ANY (invitations)
  );

  -- Who holds one of them, to end it with its page, waits for the head later.
  PERFORM 1 FROM app.page_share s WHERE s.invitation_id = ANY (invitations) ORDER BY s.id FOR UPDATE;
  -- What the foreign keys of the memberships would lock later: whoever holds a head must not wait
  -- for another lock.
  PERFORM 1 FROM app.workspace w WHERE w.id = ANY (workspaces) ORDER BY w.id FOR KEY SHARE;
  -- An upsert, so that a workspace without a head yet is locked as well. It consumes no number.
  INSERT INTO app.change_head AS h (workspace_id, last_seq)
  SELECT w.id, 0 FROM app.workspace w WHERE w.id = ANY (workspaces) ORDER BY w.id
  ON CONFLICT (workspace_id) DO UPDATE SET last_seq = h.last_seq;

  INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  SELECT o.workspace_id, p_user, o.role_id
  FROM app.invitation o
  WHERE o.id = ANY (invitations)
  ON CONFLICT (workspace_id, user_id) DO NOTHING;
  -- Whoever was a member already may have a share of the page.
  DELETE FROM app.page_share s
   WHERE s.invitation_id = ANY (invitations)
     AND EXISTS (SELECT 1 FROM app.page_share o WHERE o.page_id = s.page_id AND o.user_id = p_user);
  UPDATE app.page_share s SET user_id = p_user, invitation_id = NULL WHERE s.invitation_id = ANY (invitations);
  UPDATE app.invitation SET accepted_at = now()
  WHERE id = ANY (invitations) AND accepted_at IS NULL;
  RETURN cardinality(invitations);
END;
$$;

-- Every way to lose what a share gives tells the service that keeps pages open, see app.notify_access.
-- Moving to another place, the trash and leaving a group or the workspace do so already.

CREATE TRIGGER page_share_access_account AFTER UPDATE OR DELETE ON app.page_share
  FOR EACH ROW WHEN (OLD.user_id IS NOT NULL) EXECUTE FUNCTION app.notify_access('user_id');
CREATE TRIGGER page_share_access_group AFTER UPDATE OR DELETE ON app.page_share
  FOR EACH ROW WHEN (OLD.group_id IS NOT NULL) EXECUTE FUNCTION app.notify_access('workspace_id');
-- A page that leaves the ones above it leaves their shares.
CREATE TRIGGER page_access_reparented AFTER UPDATE OF parent_id ON app.page
  FOR EACH ROW WHEN (OLD.parent_id IS DISTINCT FROM NEW.parent_id)
  EXECUTE FUNCTION app.notify_access('workspace_id');
CREATE TRIGGER project_access_archived AFTER UPDATE OF archived_at ON app.project
  FOR EACH ROW WHEN (OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL)
  EXECUTE FUNCTION app.notify_access('workspace_id');
CREATE TRIGGER teamspace_access_archived AFTER UPDATE OF archived_at ON app.teamspace
  FOR EACH ROW WHEN (OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL)
  EXECUTE FUNCTION app.notify_access('workspace_id');

-- The owner of a personal area may lose the right to use one. Those invited into the area are told by
-- app.record_personal_use.
CREATE FUNCTION app.notify_area_shares() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM pg_notify('buketz_access', s.user_id::text)
     FROM app.personal pe JOIN app.page_share s ON s.workspace_id = pe.workspace_id
    WHERE pe.workspace_id = OLD.workspace_id AND pe.owner_id = OLD.user_id
      AND s.user_id IS NOT NULL AND app.private_area(s.place_id) = pe.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER workspace_member_area_shares AFTER UPDATE OR DELETE ON app.workspace_member
  FOR EACH ROW EXECUTE FUNCTION app.notify_area_shares();
